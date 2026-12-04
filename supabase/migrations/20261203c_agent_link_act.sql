-- 个人 agent 的连接 · 第三期「做」第一批 (2026-12-03)
-- 方案 design/personal-agent-connect-plan-2026-12-03.md 第 7 节 ③。
--
-- A connected personal agent can now do four things for the account — post a message into a
-- conversation, file a repair request, record a rent period as paid, send a rent-due reminder —
-- and never in one call: the first call makes a confirmation sheet (this table), the account
-- holder confirms in the agent's own conversation, the second call carries the sheet's id.
--
-- Nothing waits inside Stayloop: the sheet is NOT a pending card. The card is made at the moment
-- of confirmation and approved in the same transaction, through decide_pending_action — the one
-- way a card is ever approved — running as the account, with the connection named in the request
-- claims so the approval and the audit row say who confirmed it.

-- ── the confirmation sheet ──────────────────────────────────────────────────────────────────────
create table if not exists public.agent_link_confirmations (
  id uuid primary key default gen_random_uuid(),
  link_id uuid not null references public.agent_links(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null check (role in ('tenant', 'landlord')),
  action text not null check (action in ('send_message', 'report_repair', 'record_rent_payment', 'send_rent_reminder')),
  -- the card this becomes when it is confirmed (action_type, title, summary, recipient_label, metadata)
  card jsonb not null,
  -- what the account holder was shown, as Stayloop wrote it
  sheet jsonb not null,
  -- SHA-256 over the card and the exact content the executor would send
  fingerprint text not null check (fingerprint ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  confirmed_at timestamptz,
  cancelled_at timestamptz,
  cancelled_reason text,
  action_id uuid,
  result jsonb,
  done_at timestamptz
);
alter table public.agent_link_confirmations enable row level security;
revoke all on public.agent_link_confirmations from public, anon, authenticated;
create index if not exists agent_link_confirmations_link_idx on public.agent_link_confirmations (link_id, created_at desc);
create index if not exists agent_link_confirmations_user_done_idx on public.agent_link_confirmations (user_id, confirmed_at desc) where confirmed_at is not null;

-- ── who is confirming ───────────────────────────────────────────────────────────────────────────
-- The connection named in the request claims, or null. Only agent_link_act puts it there: a
-- person's own sign-in token is signed by the auth server and cannot carry this claim.
create or replace function public.agent_link_via()
returns jsonb
language sql
stable
set search_path to ''
as $function$
  select case when jsonb_typeof(x.c -> 'agent_link') = 'object' then x.c -> 'agent_link' end
  from (select nullif(current_setting('request.jwt.claims', true), '')::jsonb as c) x
$function$;
revoke execute on function public.agent_link_via() from public, anon, authenticated;

-- ── decide_pending_action: say who confirmed, and keep a connection to its own cards ────────────
-- The definition is edited in place (anchors, each found exactly once) rather than retyped.
do $do$
declare
  d text := pg_get_functiondef('public.decide_pending_action(uuid, text, text)'::regprocedure);
  n text := d;
  a text;
  via constant text := ' || case when v_via is null then ''{}''::jsonb else jsonb_build_object(''via_agent_link'', v_via) end';
  anchors text[] := array[
    'v_appr public.approval_events;',
    E'  if v_act.status <> ''pending'' then raise exception ''action is not pending''; end if;\n',
    '''note'', p_note))',
    '''thread_id'', v_act.metadata->''thread_id''));'
  ];
begin
  if position('agent_link_via' in d) > 0 then return; end if;
  foreach a in array anchors loop
    if (length(d) - length(replace(d, a, ''))) / length(a) <> 1 then
      raise exception 'decide_pending_action: anchor not found exactly once: %', a;
    end if;
  end loop;
  n := replace(n, anchors[1], anchors[1] || ' v_via jsonb := public.agent_link_via();');
  n := replace(n, anchors[2], anchors[2]
    || E'  -- A connected personal agent confirms only the cards made from its own confirmation sheets.\n'
    || E'  if v_via is not null and (v_act.metadata -> ''agent_link'' ->> ''link_id'') is distinct from (v_via ->> ''link_id'') then raise exception ''unauthorized''; end if;\n');
  n := replace(n, anchors[3], '''note'', p_note)' || via || ')');
  n := replace(n, anchors[4], '''thread_id'', v_act.metadata->''thread_id'')' || via || ');');
  execute n;
end
$do$;

-- ── writes as the account ───────────────────────────────────────────────────────────────────────
-- The counterpart of agent_link_run for the few writes a connection may make. Service role only.
-- It sets the request claims to the account's (plus the connection), switches to `authenticated`,
-- and runs one of a fixed list — so every write passes the same row-level rules, guards and
-- definer functions it would pass coming from the person's own browser.
create or replace function public.agent_link_act(p_user uuid, p_link uuid, p_call text, p_args jsonb default '{}'::jsonb)
returns jsonb
language plpgsql
set search_path to 'public', 'pg_temp'
as $function$
declare
  c jsonb;
  r jsonb;
  v_link public.agent_links%rowtype;
  v_sheet public.agent_link_confirmations%rowtype;
  v_card uuid;
  v_thread uuid;
  v_hh uuid;
  v_lease uuid;
  v_pay public.rent_payments%rowtype;
begin
  if current_user not in ('service_role', 'postgres', 'supabase_admin') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  select * into v_link from public.agent_links where id = p_link and user_id = p_user and revoked_at is null;
  if not found then
    raise exception 'no such connection' using errcode = 'P0002';
  end if;
  if not ('stayloop.act' = any (coalesce(v_link.scopes, '{}'::text[]))) then
    raise exception 'insufficient scope' using errcode = '42501';
  end if;
  c := public.agent_link_claims(p_user);
  if c is null or coalesce((c ->> 'is_anonymous')::boolean, false) then
    raise exception 'no such account' using errcode = 'P0002';
  end if;

  -- Confirming: the sheet is claimed first, while still the service role (the table is not
  -- readable by anyone else). One sheet, one confirmation, only while it is open and unchanged.
  if p_call = 'confirm' then
    v_card := gen_random_uuid();
    update public.agent_link_confirmations
       set confirmed_at = now(), action_id = v_card
     where id = nullif(p_args ->> 'confirmation_id', '')::uuid
       and link_id = p_link and user_id = p_user
       and confirmed_at is null and cancelled_at is null and expires_at > now()
       and fingerprint = p_args ->> 'fingerprint'
    returning * into v_sheet;
    if not found then
      return jsonb_build_object('ok', false, 'reason', 'not_open');
    end if;
  end if;

  perform set_config('request.jwt.claims', (c || jsonb_build_object('agent_link', jsonb_build_object('link_id', v_link.id, 'name', v_link.client_name)))::text, true);
  perform set_config('request.jwt.claim.sub', c ->> 'sub', true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  perform set_config('request.jwt.claim.email', coalesce(c ->> 'email', ''), true);
  perform set_config('role', 'authenticated', true);

  case p_call
    when 'confirm' then
      insert into public.agent_pending_actions (id, user_id, role, action_type, title, summary, recipient_label, risk_level, metadata, expires_at)
      values (
        v_card, (select auth.uid()), v_sheet.role, v_sheet.card ->> 'action_type',
        left(coalesce(v_sheet.card ->> 'title', ''), 300), v_sheet.card ->> 'summary', v_sheet.card ->> 'recipient_label',
        case when v_sheet.card ->> 'risk_level' in ('low', 'medium', 'high') then v_sheet.card ->> 'risk_level' else 'medium' end,
        coalesce(v_sheet.card -> 'metadata', '{}'::jsonb)
          || jsonb_build_object('agent_link', jsonb_build_object('link_id', v_link.id, 'name', v_link.client_name, 'confirmation_id', v_sheet.id)),
        now() + interval '10 minutes');
      perform public.decide_pending_action(v_card, 'approved', 'agent_link');
      r := jsonb_build_object('ok', true, 'action_id', v_card);

    when 'thread' then
      -- Where a message would go and as whom: decided by the stored conversation, never by the caller.
      v_thread := nullif(p_args ->> 'thread_id', '')::uuid;
      v_hh := nullif(p_args ->> 'tenancy_id', '')::uuid;
      if v_thread is null and v_hh is not null then
        if coalesce((p_args ->> 'open')::boolean, false) then
          v_thread := public.open_thread('tenancy', v_hh);
        else
          v_thread := public.find_thread('tenancy', v_hh);
        end if;
        if v_thread is null then
          -- no conversation yet (a dry run): can this account open one?
          select jsonb_build_object('party', (
            select case when hm.role in ('landlord', 'property_manager') then 'landlord' when hm.role = 'tenant' then 'tenant' end
            from public.household_members hm
            where hm.household_id = v_hh and hm.user_id = (select auth.uid()) and hm.status = 'active'
            order by hm.role limit 1), 'label', null, 'thread', null)
          into r;
          return r;
        end if;
      end if;
      select jsonb_build_object(
        'party', public.thread_party(v_thread),
        'label', public.my_sender_label(v_thread),
        'thread', (select to_jsonb(t) from (
          select th.id, th.kind, th.ref_id, th.household_id, th.title, th.listing_id, th.subject_user, th.provider_id
          from public.threads th where th.id = v_thread) t))
      into r;

    when 'rent_check' then
      -- The tenancy a lease is the running lease of, if this account is an active member of it.
      v_lease := nullif(p_args ->> 'lease_id', '')::uuid;
      select jsonb_build_object('household_id', h.id, 'monthly_rent', h.monthly_rent, 'my_role', (
        select hm.role from public.household_members hm
        where hm.household_id = h.id and hm.user_id = (select auth.uid()) and hm.status = 'active'
        order by hm.role limit 1))
      into r
      from public.households h
      where h.current_lease_id = v_lease and public.is_household_member(h.id)
      limit 1;

    when 'rent_paid' then
      select * into v_pay from public.mark_rent_paid(
        nullif(p_args ->> 'lease_id', '')::uuid, nullif(p_args ->> 'due', '')::date, nullif(p_args ->> 'paid_on', '')::date);
      r := jsonb_build_object(
        'status', v_pay.status,
        'paid_on', to_char(v_pay.paid_at at time zone 'America/Toronto', 'YYYY-MM-DD'),
        'amount', v_pay.amount,
        'recorded_by_me', v_pay.tenant_id = (select auth.uid()));

    else
      raise exception 'unknown call' using errcode = '22023';
  end case;
  return coalesce(r, 'null'::jsonb);
end
$function$;
revoke execute on function public.agent_link_act(uuid, uuid, text, jsonb) from public, anon, authenticated;
grant execute on function public.agent_link_act(uuid, uuid, text, jsonb) to service_role;

-- ── housekeeping: sheets nobody confirmed go after a day, the rest after 90 ─────────────────────
create or replace function public.agent_link_sweep()
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare n_tokens int; n_calls int; n_turns int; n_sheets int; n_links int; n_gone int; n_clients int;
begin
  delete from public.oauth_tokens where expires_at < now() - interval '1 day';
  get diagnostics n_tokens = row_count;
  delete from public.agent_link_calls where at < now() - interval '30 days';
  get diagnostics n_calls = row_count;
  delete from public.agent_link_turns where at < now() - interval '90 days';
  get diagnostics n_turns = row_count;
  delete from public.agent_link_confirmations
   where (confirmed_at is null and created_at < now() - interval '1 day')
      or created_at < now() - interval '90 days';
  get diagnostics n_sheets = row_count;
  update public.agent_links set revoked_at = now(), revoked_reason = 'idle_90d'
   where revoked_at is null and coalesce(last_used_at, created_at) < now() - interval '90 days';
  get diagnostics n_links = row_count;
  delete from public.oauth_tokens t using public.agent_links l where t.link_id = l.id and l.revoked_at is not null;
  delete from public.agent_links where revoked_at < now() - interval '30 days';
  get diagnostics n_gone = row_count;
  delete from public.oauth_clients c
   where c.created_at < now() - interval '7 days'
     and not exists (select 1 from public.agent_links l where l.client_ref = c.id)
     and not exists (select 1 from public.oauth_tokens t where t.client_ref = c.id);
  get diagnostics n_clients = row_count;
  return jsonb_build_object('tokens', n_tokens, 'calls', n_calls, 'turns', n_turns, 'sheets', n_sheets, 'links_idled', n_links, 'links_removed', n_gone, 'clients', n_clients);
end
$function$;
revoke execute on function public.agent_link_sweep() from public, anon, authenticated;
