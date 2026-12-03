-- 个人 agent 的连接 · 第一期（2026-12-03）
-- 方案：design/personal-agent-connect-plan-2026-12-03.md
--
-- A person's own agent (Muse, dots, Grok Bot …) connects to THEIR Stayloop account over OAuth and
-- reads what the person reads. Five tables, all written by the server only:
--   oauth_clients     who registered with us (dynamic registration) or whose identity document we read
--   agent_links       one row per (account, connected agent) — what 「已连接的 agent」 lists
--   oauth_tokens      authorization codes, access tokens, refresh tokens — SHA-256 only, never the token
--   agent_link_calls  a 30-day log of what each connection asked for (tool name, not the question)
-- and one function, agent_link_run, through which every read happens AS THE ACCOUNT ITSELF:
-- it sets the request's claims to that account and switches the role to `authenticated`, so the
-- row-level policies decide what comes back — the same answer the person's own browser gets.
-- (The facts functions the pages call are SECURITY INVOKER: called as the service role they would
-- return every account's rows. That is why the role switch is not optional.)

create table if not exists public.oauth_clients (
  id            uuid primary key default gen_random_uuid(),
  client_id     text not null unique check (char_length(client_id) between 8 and 500),
  kind          text not null check (kind in ('dcr', 'cimd')),
  client_name   text not null check (char_length(client_name) between 1 and 120),
  redirect_uris text[] not null check (cardinality(redirect_uris) between 1 and 10),
  client_uri    text check (client_uri is null or char_length(client_uri) <= 500),
  created_at    timestamptz not null default now(),
  fetched_at    timestamptz,
  last_used_at  timestamptz
);

create table if not exists public.agent_links (
  id             uuid primary key default gen_random_uuid(),
  user_id        uuid not null references auth.users(id) on delete cascade,
  client_ref     uuid not null references public.oauth_clients(id) on delete cascade,
  client_name    text not null check (char_length(client_name) between 1 and 120),
  client_host    text not null check (char_length(client_host) between 1 and 255),
  verified       boolean not null default false,
  scopes         text[] not null default '{stayloop}',
  created_at     timestamptz not null default now(),
  last_used_at   timestamptz,
  revoked_at     timestamptz,
  revoked_reason text check (revoked_reason is null or char_length(revoked_reason) <= 60)
);
create index if not exists agent_links_user_active_idx on public.agent_links (user_id) where revoked_at is null;

create table if not exists public.oauth_tokens (
  token_hash  text primary key check (token_hash ~ '^[0-9a-f]{64}$'),
  kind        text not null check (kind in ('code', 'access', 'refresh')),
  link_id     uuid references public.agent_links(id) on delete cascade,
  user_id     uuid not null references auth.users(id) on delete cascade,
  client_ref  uuid not null references public.oauth_clients(id) on delete cascade,
  -- a code carries what the exchange has to match: redirect_uri, code_challenge, resource, and what the consent page showed
  grant_data  jsonb not null default '{}'::jsonb,
  expires_at  timestamptz not null,
  used_at     timestamptz,
  created_at  timestamptz not null default now(),
  check (kind = 'code' or link_id is not null)
);
create index if not exists oauth_tokens_link_idx on public.oauth_tokens (link_id);
create index if not exists oauth_tokens_expiry_idx on public.oauth_tokens (expires_at);

create table if not exists public.agent_link_calls (
  id       bigint generated always as identity primary key,
  link_id  uuid not null references public.agent_links(id) on delete cascade,
  user_id  uuid not null references auth.users(id) on delete cascade,
  tool     text not null check (char_length(tool) <= 80),
  role     text check (role is null or role in ('tenant', 'landlord', 'agent', 'provider')),
  ok       boolean not null default true,
  at       timestamptz not null default now()
);
create index if not exists agent_link_calls_link_idx on public.agent_link_calls (link_id, at desc);
create index if not exists agent_link_calls_at_idx on public.agent_link_calls (at);

alter table public.oauth_clients    enable row level security;
alter table public.agent_links      enable row level security;
alter table public.oauth_tokens     enable row level security;
alter table public.agent_link_calls enable row level security;

-- Nothing for the browser except: the account's own connections and its own call log, named columns only.
revoke all on public.oauth_clients, public.agent_links, public.oauth_tokens, public.agent_link_calls from public, anon, authenticated;
grant select (id, user_id, client_name, client_host, verified, scopes, created_at, last_used_at, revoked_at) on public.agent_links to authenticated;
grant select (link_id, user_id, tool, role, ok, at) on public.agent_link_calls to authenticated;

drop policy if exists agent_links_self_read on public.agent_links;
create policy agent_links_self_read on public.agent_links for select to authenticated using (user_id = (select auth.uid()));
drop policy if exists agent_link_calls_self_read on public.agent_link_calls;
create policy agent_link_calls_self_read on public.agent_link_calls for select to authenticated using (user_id = (select auth.uid()));

-- ── the account's claims, for the server only (the service role cannot read auth.users) ──────────
create or replace function public.agent_link_claims(p_user uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'sub', u.id, 'role', 'authenticated', 'aud', 'authenticated', 'email', u.email,
    'app_metadata', coalesce(u.raw_app_meta_data, '{}'::jsonb),
    'user_metadata', coalesce(u.raw_user_meta_data, '{}'::jsonb),
    'is_anonymous', coalesce(u.is_anonymous, false),
    'email_confirmed', u.email_confirmed_at is not null)
  from auth.users u where u.id = p_user
$$;
revoke execute on function public.agent_link_claims(uuid) from public, anon, authenticated;
grant execute on function public.agent_link_claims(uuid) to service_role;

-- ── every read a connected agent makes ────────────────────────────────────────────────────────────
-- Called by the server (service role) with the account the connection belongs to. From the role
-- switch on, each statement runs as that account under row-level security; the calls below are a
-- fixed list — nothing the agent sends chooses a table or a column.
create or replace function public.agent_link_run(p_user uuid, p_call text, p_args jsonb default '{}'::jsonb)
returns jsonb
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare
  c jsonb;
  r jsonb;
  v_role text := nullif(p_args ->> 'role', '');
  v_thread uuid;
  v_before bigint;
  v_limit int;
  v_offset int;
begin
  if current_user not in ('service_role', 'postgres', 'supabase_admin') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  c := public.agent_link_claims(p_user);
  if c is null or coalesce((c ->> 'is_anonymous')::boolean, false) then
    raise exception 'no such account' using errcode = 'P0002';
  end if;
  perform set_config('request.jwt.claims', (c || jsonb_build_object('agent_link', true))::text, true);
  perform set_config('request.jwt.claim.sub', c ->> 'sub', true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  perform set_config('request.jwt.claim.email', coalesce(c ->> 'email', ''), true);
  perform set_config('role', 'authenticated', true);
  -- ↓ the account itself, under row-level security

  v_limit := least(greatest(coalesce(nullif(p_args ->> 'limit', '')::int, 20), 1), 50);
  v_offset := greatest(coalesce(nullif(p_args ->> 'offset', '')::int, 0), 0);

  case p_call
    when 'whoami' then
      r := jsonb_build_object(
        'hats', public.my_hats(),
        'email', c ->> 'email',
        'name', coalesce(nullif(c -> 'user_metadata' ->> 'full_name', ''), nullif(c -> 'user_metadata' ->> 'name', '')));

    when 'facts' then
      if v_role = 'landlord' then r := public.lifecycle_facts_landlord();
      elsif v_role = 'tenant' then r := public.lifecycle_facts_tenant();
      else raise exception 'role must be tenant or landlord' using errcode = '22023';
      end if;

    -- the tenancies the account is an active member of, with the rows the rent tab of /h/<id> draws
    -- from (the same three reads as lib/household/rentClient.ts)
    when 'tenancies' then
      select jsonb_build_object(
        'households', coalesce((select jsonb_agg(to_jsonb(h)) from (
          select hh.id, hh.address, hh.unit, hh.city, hh.current_lease_id, hh.next_lease_id, hh.start_date, hh.end_date,
                 hh.rent_due_day, hh.monthly_rent, hh.status, hm.role as my_role
          from public.household_members hm join public.households hh on hh.id = hm.household_id
          where hm.user_id = (select auth.uid()) and hm.status = 'active') h), '[]'::jsonb),
        'leases', coalesce((select jsonb_agg(to_jsonb(l)) from (
          select ld.id, ld.start_date, ld.end_date, ld.tenant_name, ld.status
          from public.lease_documents ld
          where ld.id in (
            select unnest(array[hh.current_lease_id, hh.next_lease_id])
            from public.household_members hm join public.households hh on hh.id = hm.household_id
            where hm.user_id = (select auth.uid()) and hm.status = 'active')) l), '[]'::jsonb),
        'payments', coalesce((select jsonb_agg(to_jsonb(p)) from (
          select rp.lease_id, rp.due_date, rp.status, rp.paid_at, rp.amount,
                 rp.confirmed_at is not null as confirmed, rp.evidence_path is not null as has_evidence
          from public.rent_payments rp
          where rp.lease_id in (
            select hh.current_lease_id
            from public.household_members hm join public.households hh on hh.id = hm.household_id
            where hm.user_id = (select auth.uid()) and hm.status = 'active')
          order by rp.due_date desc limit 600) p), '[]'::jsonb))
      into r;

    when 'threads' then
      select jsonb_build_object(
        'total', (select count(*) from public.my_threads()),
        'rows', coalesce((select jsonb_agg(to_jsonb(t)) from (
          select * from public.my_threads() order by last_at desc nulls last limit v_limit offset v_offset) t), '[]'::jsonb))
      into r;

    when 'thread' then
      v_thread := nullif(p_args ->> 'thread_id', '')::uuid;
      v_before := nullif(p_args ->> 'before', '')::bigint;
      select jsonb_build_object(
        'thread', (select to_jsonb(t) from public.my_threads() t where t.id = v_thread),
        'messages', coalesce((select jsonb_agg(x.m order by x.id) from (
          select tm.id, jsonb_build_object(
            'id', tm.id, 'at', tm.created_at, 'kind', tm.kind, 'sender_kind', tm.sender_kind,
            'sender_label', tm.sender_label, 'mine', tm.sender_id = (select auth.uid()),
            'body', tm.body, 'channel', tm.channel, 'ref_message_id', tm.ref_message_id) as m
          from public.thread_messages tm
          where tm.thread_id = v_thread and (v_before is null or tm.id < v_before)
          order by tm.id desc limit v_limit) x), '[]'::jsonb))
      into r;

    when 'tickets' then
      select jsonb_build_object(
        'total', (select count(*) from public.maintenance_tickets),
        'rows', coalesce((select jsonb_agg(to_jsonb(t)) from (
          select mt.id, mt.household_id, mt.listing_id, mt.category, mt.priority, mt.title, mt.description,
                 mt.status, mt.created_at, mt.resolved_at, mt.emergency, mt.opened_by = (select auth.uid()) as opened_by_me
          from public.maintenance_tickets mt order by mt.created_at desc limit v_limit offset v_offset) t), '[]'::jsonb))
      into r;

    when 'pending' then
      select jsonb_build_object(
        'cards', coalesce((select jsonb_agg(to_jsonb(a)) from (
          select pa.id, pa.role, pa.action_type, pa.title, pa.summary, pa.recipient_label, pa.created_at, pa.expires_at
          from public.agent_pending_actions pa
          where pa.user_id = (select auth.uid()) and pa.status = 'pending'
          order by pa.created_at desc limit 50) a), '[]'::jsonb),
        'unread_messages', public.my_unread_messages(),
        'invites', coalesce((select jsonb_agg(jsonb_build_object(
          'household_id', i.household_id, 'address', i.address, 'unit', i.unit, 'city', i.city,
          'invited_role', i.invited_role, 'expires_at', i.expires_at)) from public.my_pending_invites() i), '[]'::jsonb))
      into r;

    else
      raise exception 'unknown call' using errcode = '22023';
  end case;
  return coalesce(r, 'null'::jsonb);
end $$;
revoke execute on function public.agent_link_run(uuid, text, jsonb) from public, anon, authenticated;
grant execute on function public.agent_link_run(uuid, text, jsonb) to service_role;

-- ── a changed password disconnects every agent ───────────────────────────────────────────────────
-- Whoever changes the password (the person, a reset link, the script that voids the test accounts)
-- is saying the old credentials are no longer trusted; the connections made under them go too.
create or replace function public.agent_links_on_password_change()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  update public.agent_links set revoked_at = now(), revoked_reason = 'password_change'
   where user_id = new.id and revoked_at is null;
  if found then
    delete from public.oauth_tokens where user_id = new.id;
  end if;
  return new;
end $$;
revoke execute on function public.agent_links_on_password_change() from public, anon, authenticated, service_role;

drop trigger if exists agent_links_password_change on auth.users;
create trigger agent_links_password_change
  after update of encrypted_password on auth.users
  for each row when (old.encrypted_password is distinct from new.encrypted_password)
  execute function public.agent_links_on_password_change();

-- ── daily clean-up ────────────────────────────────────────────────────────────────────────────────
create or replace function public.agent_link_sweep()
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare n_tokens int; n_calls int; n_links int; n_gone int; n_clients int;
begin
  delete from public.oauth_tokens where expires_at < now() - interval '1 day';
  get diagnostics n_tokens = row_count;
  delete from public.agent_link_calls where at < now() - interval '30 days';
  get diagnostics n_calls = row_count;
  -- a connection nobody has used for 90 days stops working
  update public.agent_links set revoked_at = now(), revoked_reason = 'idle_90d'
   where revoked_at is null and coalesce(last_used_at, created_at) < now() - interval '90 days';
  get diagnostics n_links = row_count;
  delete from public.oauth_tokens t using public.agent_links l where t.link_id = l.id and l.revoked_at is not null;
  -- a connection that was cut off a month ago leaves nothing behind
  delete from public.agent_links where revoked_at < now() - interval '30 days';
  get diagnostics n_gone = row_count;
  -- a registration that never led to a connection
  delete from public.oauth_clients c
   where c.created_at < now() - interval '7 days'
     and not exists (select 1 from public.agent_links l where l.client_ref = c.id)
     and not exists (select 1 from public.oauth_tokens t where t.client_ref = c.id);
  get diagnostics n_clients = row_count;
  return jsonb_build_object('tokens', n_tokens, 'calls', n_calls, 'links_idled', n_links, 'links_removed', n_gone, 'clients', n_clients);
end $$;
revoke execute on function public.agent_link_sweep() from public, anon, authenticated;

select cron.unschedule('agent-link-sweep') where exists (select 1 from cron.job where jobname = 'agent-link-sweep');
select cron.schedule('agent-link-sweep', '45 13 * * *', $cron$select public.agent_link_sweep()$cron$);

-- ── the switch: on, for administrators and our own test accounts only ─────────────────────────────
insert into public.app_config (key, value) values ('agent_connect', '{"enabled": true, "audience": "test"}'::jsonb)
on conflict (key) do nothing;
