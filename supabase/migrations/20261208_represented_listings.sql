-- 代客发布 · a registered agent publishes a landlord client's unit (2026-12-08).
--
-- User, 2026-12-08: 「代客发布（新能力），这个也要做」. Two decisions taken the same day:
--   · the listing lives under the AGENT's account (the landlord client needs no Stayloop account);
--   · the agent goes as far as DRAFTING the lease — the signature is the landlord's own.
--
-- What the database holds to be true, whoever writes:
--   1. A listing is "represented" when it points at a declaration (listing_representations): the
--      agent names a landlord client from their own client book and declares (a) a representation
--      agreement in force and (b) the owner's written consent to advertise this property
--      (O. Reg. 567/05 s.12.1(9)). The declaration is append-only and carries snapshots.
--   2. Only an agent whose RECO registration is current, for a landlord client whose agreement dates
--      are on file and in force, in Ontario, while the switch is open for the account.
--   3. Who the public is told is renting (listings.listed_by) is DERIVED from agent_profiles — the
--      registered name, the descriptor, the employing brokerage (s.12.1(1), (3), (4)) — never client
--      text. listed_by is non-null exactly when representation_id is.
--   4. When the registration stops being current, or the agreement runs out, the listings come off
--      the shelf (trigger on agent_profiles + daily sweep). Putting one back is re-checked.
--   5. A lease drafted for a represented listing can only ever be a draft here: no role — not even
--      the service role — can send it for signature or record a signature on it.
--
-- Not changed: publishing still needs the account's own landlords row (the listing's owner of
-- record), party_for() still calls that side 'landlord' (it is the landlord's side of the
-- conversation), the public visibility rule is still is_active AND verified.

-- ── the switch ───────────────────────────────────────────────────────────────────────────────────
insert into public.app_config (key, value) values ('agent_listings', '{"enabled": true, "audience": "test"}'::jsonb)
on conflict (key) do nothing;

-- One rule for "is it open for this account", read by the triggers, the pages and the server.
-- audience 'test' = administrators and confirmed accounts on our own domain — decided from
-- admin_users and the address, never from user_metadata.
create or replace function public.agent_listings_open_for(p_uid uuid)
returns boolean language sql stable security definer set search_path = public, auth, pg_temp as $$
  select coalesce((
    select c.value->'enabled' = 'true'::jsonb
       and (
         c.value->>'audience' = 'all'
         or exists (select 1 from public.admin_users a where a.user_id = p_uid)
         or exists (select 1 from auth.users u where u.id = p_uid and u.email_confirmed_at is not null and lower(u.email) like '%@stayloop.ai')
       )
      from public.app_config c where c.key = 'agent_listings'
  ), false) and p_uid is not null
$$;
revoke execute on function public.agent_listings_open_for(uuid) from public, anon, authenticated;
grant execute on function public.agent_listings_open_for(uuid) to service_role;

create or replace function public.agent_listings_open()
returns boolean language sql stable security definer set search_path = public, auth, pg_temp as $$
  select public.agent_listings_open_for(auth.uid())
$$;
revoke execute on function public.agent_listings_open() from public, anon, authenticated;
grant execute on function public.agent_listings_open() to authenticated, service_role;

-- ── the declaration ──────────────────────────────────────────────────────────────────────────────
create table public.listing_representations (
  id uuid primary key default gen_random_uuid(),
  agent_auth_id uuid not null,
  client_id uuid not null references public.agent_clients(id) on delete restrict,
  -- the property the owner's consent is declared for, as the agent typed it at publish
  address text not null check (char_length(address) between 3 and 300),
  unit text check (unit is null or char_length(unit) <= 40),
  agreement_confirmed boolean not null check (agreement_confirmed),
  owner_consent_confirmed boolean not null check (owner_consent_confirmed),
  basis_version text not null check (char_length(basis_version) between 3 and 80),
  -- snapshots, written by the trigger from the agent's own records at that moment
  client_name text not null,
  agreement_at date not null,
  agreement_expires_at date not null,
  agent_legal_name text not null,
  agent_category text not null,
  reco_number text not null,
  brokerage_name text not null,
  created_at timestamptz not null default now()
);
create index listing_representations_agent_idx on public.listing_representations (agent_auth_id);
create index listing_representations_client_idx on public.listing_representations (client_id);
alter table public.listing_representations enable row level security;

revoke all on table public.listing_representations from anon, authenticated;
grant select, insert on table public.listing_representations to authenticated;

create policy listing_representations_own_read on public.listing_representations
  for select to authenticated using (agent_auth_id = auth.uid() or public.is_stayloop_admin());
create policy listing_representations_own_insert on public.listing_representations
  for insert to authenticated with check (agent_auth_id = auth.uid());
-- No update / delete policy: a declaration is a record of what was declared.

-- Why a representation cannot stand right now, or null when it can. SECURITY INVOKER on purpose:
-- a signed-in agent reads their own profile and client book through RLS (someone else's ids simply
-- are not found); the sweep and the cascade call it as the owner and see everything.
create or replace function public.representation_problem_for(p_agent uuid, p_client uuid)
returns text language plpgsql stable set search_path = public, pg_temp as $$
declare
  today date := (now() at time zone 'America/Toronto')::date;
  v_status text; v_exp date;
  v_role text; v_from date; v_to date;
begin
  if p_agent is null or p_client is null then return 'representation_not_found'; end if;
  select status, expires_at into v_status, v_exp from public.agent_profiles where auth_id = p_agent;
  if not found then return 'registration_not_live'; end if;
  if coalesce(v_status, '') not in ('verified', 'renewal_due') then return 'registration_not_live'; end if;
  if v_exp is not null and v_exp < today then return 'registration_not_live'; end if;
  select client_role, representation_agreement_at, representation_agreement_expires_at into v_role, v_from, v_to
    from public.agent_clients where id = p_client and agent_auth_id = p_agent;
  if not found then return 'client_not_found'; end if;
  if coalesce(v_role, '') <> 'landlord' then return 'client_not_landlord'; end if;
  if v_from is null or v_to is null then return 'agreement_dates_missing'; end if;
  if v_from > today then return 'agreement_not_started'; end if;
  if v_to < today then return 'agreement_expired'; end if;
  return null;
end $$;
revoke execute on function public.representation_problem_for(uuid, uuid) from public, anon, authenticated;
grant execute on function public.representation_problem_for(uuid, uuid) to authenticated, service_role;

create or replace function public.representation_problem(p_rep uuid)
returns text language plpgsql stable set search_path = public, pg_temp as $$
declare v_agent uuid; v_client uuid;
begin
  select agent_auth_id, client_id into v_agent, v_client from public.listing_representations where id = p_rep;
  if not found then return 'representation_not_found'; end if;
  return public.representation_problem_for(v_agent, v_client);
end $$;
revoke execute on function public.representation_problem(uuid) from public, anon, authenticated;
grant execute on function public.representation_problem(uuid) to authenticated, service_role;

-- What the public is told: registered name, descriptor, employing brokerage, registration number,
-- and the public page when the agent has opened one. A pure formatter.
create or replace function public.listed_by_json(p_name text, p_category text, p_brokerage text, p_reco text, p_slug text)
returns jsonb language sql immutable set search_path = public, pg_temp as $$
  select jsonb_build_object('kind', 'agent', 'name', btrim(p_name), 'category', p_category, 'brokerage', btrim(p_brokerage), 'reco_number', p_reco, 'slug', p_slug)
$$;
revoke execute on function public.listed_by_json(text, text, text, text, text) from public, anon, authenticated;
grant execute on function public.listed_by_json(text, text, text, text, text) to authenticated, service_role;

create or replace function public.guard_listing_representation_row()
returns trigger language plpgsql set search_path = public, pg_temp as $$
declare why text;
begin
  if current_user in ('authenticated', 'anon') then
    new.agent_auth_id := auth.uid();
    if not public.agent_listings_open() then
      raise exception 'agent_listings_closed' using errcode = '42501';
    end if;
  end if;
  why := public.representation_problem_for(new.agent_auth_id, new.client_id);
  if why is not null then
    raise exception '%', why using errcode = '42501';
  end if;
  select legal_name, category, reco_number, brokerage_name
    into new.agent_legal_name, new.agent_category, new.reco_number, new.brokerage_name
    from public.agent_profiles where auth_id = new.agent_auth_id;
  select name, representation_agreement_at, representation_agreement_expires_at
    into new.client_name, new.agreement_at, new.agreement_expires_at
    from public.agent_clients where id = new.client_id;
  new.created_at := now();
  return new;
end $$;
revoke execute on function public.guard_listing_representation_row() from public, anon, authenticated;
create trigger trg_guard_listing_representation_row before insert on public.listing_representations
  for each row execute function public.guard_listing_representation_row();

-- ── listings ─────────────────────────────────────────────────────────────────────────────────────
alter table public.listings
  add column representation_id uuid references public.listing_representations(id) on delete restrict,
  add column listed_by jsonb;
-- One declaration, one listing: a declaration made for one property cannot carry another.
create unique index listings_representation_key on public.listings (representation_id) where representation_id is not null;

-- Named to fire AFTER trg_guard_listing_trust (triggers run in name order): the trust guard restores
-- verification_status on an ordinary edit, and turning a listing into a represented one has to send
-- it back to review.
create or replace function public.guard_listing_representation()
returns trigger language plpgsql set search_path = public, pg_temp as $$
declare
  direct boolean := public.is_direct_client_write();
  v_agent uuid; v_owner uuid; why text;
  fresh boolean;
  recheck boolean;
begin
  if tg_op = 'UPDATE' and direct then
    -- Set once. A client can neither move a listing to another declaration nor drop the one it has.
    if old.representation_id is not null then new.representation_id := old.representation_id; end if;
    new.listed_by := old.listed_by;
  end if;
  if new.representation_id is null then
    new.listed_by := null;
    return new;
  end if;

  if tg_op = 'INSERT' then
    fresh := true; recheck := false;
  else
    fresh := old.representation_id is distinct from new.representation_id;
    -- back on the shelf, or moved to another province: a client's write is checked again
    recheck := direct and ((coalesce(new.is_active, false) and not coalesce(old.is_active, false)) or new.province is distinct from old.province);
  end if;
  if fresh or recheck then
    select agent_auth_id into v_agent from public.listing_representations where id = new.representation_id;
    if not found then
      raise exception 'representation_not_found' using errcode = '42501';
    end if;
    select la.auth_id into v_owner from public.landlords la where la.id = new.landlord_id;
    if v_owner is null or v_owner is distinct from v_agent then
      raise exception 'representation_not_owner' using errcode = '42501';
    end if;
    if upper(coalesce(new.province, '')) <> 'ON' then
      raise exception 'represented_ontario_only' using errcode = '42501';
    end if;
    if direct then
      if not public.agent_listings_open() then
        raise exception 'agent_listings_closed' using errcode = '42501';
      end if;
      why := public.representation_problem(new.representation_id);
      if why is not null then
        raise exception '%', why using errcode = '42501';
      end if;
    end if;
    select public.listed_by_json(p.legal_name, p.category, p.brokerage_name, p.reco_number, case when p.public_profile then p.profile_slug end)
      into new.listed_by from public.agent_profiles p where p.auth_id = v_agent;
    if new.listed_by is null then
      raise exception 'registration_not_live' using errcode = '42501';
    end if;
    if fresh and tg_op = 'UPDATE' and direct then
      new.verification_status := 'pending';
      new.verified_at := null;
    end if;
  end if;
  return new;
end $$;
revoke execute on function public.guard_listing_representation() from public, anon, authenticated;
create trigger trg_listing_representation before insert or update on public.listings
  for each row execute function public.guard_listing_representation();

-- The registration is the agent's standing to advertise at all. Whoever changes the profile — the
-- agent (an edit of a registration fact sends it back to pending), an administrator, the daily
-- expiry sweep — the represented listings follow in the same transaction.
create or replace function public.sync_represented_listings()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  today date := (now() at time zone 'America/Toronto')::date;
  live boolean;
begin
  if tg_op = 'DELETE' then
    update public.listings l set is_active = false
      from public.listing_representations r
     where r.id = l.representation_id and r.agent_auth_id = old.auth_id and l.is_active;
    return old;
  end if;
  live := coalesce(new.status, '') in ('verified', 'renewal_due') and (new.expires_at is null or new.expires_at >= today);
  if not live then
    update public.listings l set is_active = false
      from public.listing_representations r
     where r.id = l.representation_id and r.agent_auth_id = new.auth_id and l.is_active;
  elsif (new.legal_name, new.category, new.brokerage_name, new.reco_number, new.public_profile, coalesce(new.profile_slug, ''))
        is distinct from
        (old.legal_name, old.category, old.brokerage_name, old.reco_number, old.public_profile, coalesce(old.profile_slug, '')) then
    update public.listings l
       set listed_by = public.listed_by_json(new.legal_name, new.category, new.brokerage_name, new.reco_number, case when new.public_profile then new.profile_slug end)
      from public.listing_representations r
     where r.id = l.representation_id and r.agent_auth_id = new.auth_id;
  end if;
  return new;
end $$;
revoke execute on function public.sync_represented_listings() from public, anon, authenticated;
create trigger trg_agent_profile_sync_listings after update or delete on public.agent_profiles
  for each row execute function public.sync_represented_listings();

-- The agreement running out (or the client record changing under a listing) has no row event to
-- hang on, so a daily pass takes down whatever can no longer stand.
create or replace function public.represented_listings_sweep()
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare n int := 0;
begin
  update public.listings l set is_active = false
   where l.representation_id is not null and l.is_active
     and public.representation_problem(l.representation_id) is not null;
  get diagnostics n = row_count;
  return jsonb_build_object('taken_down', n);
end $$;
revoke execute on function public.represented_listings_sweep() from public, anon, authenticated;

select cron.unschedule('represented-listings-sweep') where exists (select 1 from cron.job where jobname = 'represented-listings-sweep');
select cron.schedule('represented-listings-sweep', '22 13 * * *', $cron$select public.represented_listings_sweep()$cron$);

-- ── leases ───────────────────────────────────────────────────────────────────────────────────────
-- A lease drafted for a represented listing is the agent's draft for the landlord. The landlord is
-- not the account, so nothing here may count as the landlord's signature, and nothing may go to the
-- tenant as if the landlord had sent it: draft only, for every role.
alter table public.lease_documents
  add column representation_id uuid references public.listing_representations(id) on delete restrict;
grant select (representation_id) on public.lease_documents to authenticated;

create or replace function public.guard_lease_representation()
returns trigger language plpgsql set search_path = public, pg_temp as $$
declare v uuid; keep boolean := false;
begin
  if tg_op = 'UPDATE' then
    if old.representation_id is not null then
      keep := true;
      new.representation_id := old.representation_id;
    elsif old.sent_at is not null or old.signed_at is not null or old.landlord_signature is not null
       or old.tenant_signature is not null or coalesce(old.status, 'draft') <> 'draft' then
      -- Already out of draft as an ordinary lease: what the listing became later does not reach back.
      keep := true;
      new.representation_id := null;
    end if;
  end if;
  if not keep then
    v := null;
    if new.listing_id is not null then
      select l.representation_id into v from public.listings l where l.id = new.listing_id;
    end if;
    if v is null and new.application_id is not null then
      select l.representation_id into v
        from public.applications a join public.listings l on l.id = a.listing_id
       where a.id = new.application_id;
    end if;
    new.representation_id := v;
  end if;
  if new.representation_id is not null and (
       new.landlord_signature is not null or new.tenant_signature is not null or new.signed_at is not null
    or new.sent_at is not null or new.sign_token is not null or coalesce(new.status, 'draft') <> 'draft'
  ) then
    raise exception 'represented_lease_is_draft_only' using errcode = '42501';
  end if;
  return new;
end $$;
revoke execute on function public.guard_lease_representation() from public, anon, authenticated;
-- Fires after trg_guard_lease_document (name order), which has already cleared what a client may not set.
create trigger trg_lease_representation before insert or update on public.lease_documents
  for each row execute function public.guard_lease_representation();

-- ── conversations: who the applicant is told they are talking to ─────────────────────────────────
-- people_for() names the landlord side of an application / listing-question conversation. On a
-- represented listing that person is the listing agent: registered name, role 'agent'. party_for()
-- is untouched — permissions do not change, only what the other side is shown.
-- Patched in place from the live definition (never retyped): the one line both branches share.
do $patch$
declare
  def text := pg_get_functiondef('public.people_for(text, uuid, uuid, uuid)'::regprocedure);
  a constant text := $a$public.person_name(la.auth_id), 'landlord'::text, 'app'::text, false, la.auth_id = uid$a$;
  b constant text := $b$coalesce(case when l.representation_id is not null then nullif(btrim(l.listed_by->>'name'), '') end, public.person_name(la.auth_id)), case when l.representation_id is not null then 'agent'::text else 'landlord'::text end, 'app'::text, false, la.auth_id = uid$b$;
  n int;
begin
  n := (length(def) - length(replace(def, a, ''))) / length(a);
  if n = 0 and position(b in def) > 0 then return; end if;   -- already applied
  if n <> 2 then raise exception 'people_for: expected the landlord line twice, found %', n; end if;
  execute replace(def, a, b);
end $patch$;
