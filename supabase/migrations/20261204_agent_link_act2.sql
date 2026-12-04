-- 个人 agent 的连接 · 第四期「做」第二批 (2026-12-04)
-- 方案 design/personal-agent-connect-plan-2026-12-03.md 第 7 节 ③、第 12 节。
--
-- Four more things a connected agent can do for the account, each after a confirmation sheet:
--   dispatch_repair            the landlord offers a repair ticket to a verified provider
--   approve_repair_quote       the landlord approves the quote on a work order
--   accept_repair_completion   the landlord accepts finished work
--   confirm_rent_record        the other party confirms a rent period someone recorded
-- They need a scope of their own (stayloop.act.2): a connection approved before today does not
-- get them until its owner connects again and agrees to the page that lists them.
--
-- And two reads the first three need: one repair ticket with its work orders, and the provider
-- directory the dispatch dialog reads. Both run as the account, under row-level security, like
-- every other read of agent_link_run.
--
-- agent_link_run and agent_link_act are long and decide what a connection may reach, so they are
-- edited in place at anchors (each must be found exactly once) rather than retyped.

-- ── the sheet table: four more actions ──────────────────────────────────────────────────────────
alter table public.agent_link_confirmations drop constraint if exists agent_link_confirmations_action_check;
alter table public.agent_link_confirmations add constraint agent_link_confirmations_action_check
  check (action in ('send_message', 'report_repair', 'record_rent_payment', 'send_rent_reminder',
                    'dispatch_repair', 'approve_repair_quote', 'accept_repair_completion', 'confirm_rent_record'));

-- ── agent_link_run: the repair ticket, the provider directory, and two ids the agent needs ──────
do $do$
declare
  d text := pg_get_functiondef('public.agent_link_run(uuid, text, jsonb)'::regprocedure);
  n text := d;
  a_decl constant text := E'  v_offset int;\n';
  a_tickets constant text := E'mt.status, mt.created_at, mt.resolved_at, mt.emergency, mt.opened_by = (select auth.uid()) as opened_by_me\n';
  a_pending_cols constant text := 'select pa.id, pa.role, pa.action_type, pa.title, pa.summary, pa.recipient_label, pa.created_at, pa.expires_at';
  a_pending constant text := E'    when ''pending'' then\n';
  branches constant text := $new$    when 'repair' then
      -- One repair ticket with its work orders, as this account sees them. Named by the ticket, or
      -- by one of its work orders. The columns are the ones a signed-in page may read (never the
      -- contractor's token or an outside contractor's address).
      v_id := nullif(p_args ->> 'ticket_id', '')::uuid;
      if v_id is null then
        select wo.ticket_id into v_id from public.work_orders wo where wo.id = nullif(p_args ->> 'work_order_id', '')::uuid;
      end if;
      select mt.household_id into v_hh from public.maintenance_tickets mt where mt.id = v_id;
      select jsonb_build_object(
        'ticket', (select to_jsonb(tk) from (
          select mt.id, mt.household_id, mt.category, mt.priority, mt.title, mt.description, mt.status,
                 mt.created_at, mt.resolved_at, mt.emergency, mt.entry_permission,
                 mt.opened_by = (select auth.uid()) as opened_by_me
          from public.maintenance_tickets mt where mt.id = v_id) tk),
        'household', (select to_jsonb(hs) from (
          select hh.id, hh.address, hh.unit, hh.city from public.households hh where hh.id = v_hh) hs),
        'my_role', (
          select case when hm.role in ('landlord', 'property_manager') then 'landlord' when hm.role = 'tenant' then 'tenant' end
          from public.household_members hm
          where hm.household_id = v_hh and hm.user_id = (select auth.uid()) and hm.status = 'active'
          order by hm.role limit 1),
        'work_orders', coalesce((select jsonb_agg(to_jsonb(ws)) from (
          select wo.id, wo.ticket_id, wo.household_id, wo.provider_id, wo.external_name, wo.trade, wo.scope, wo.emergency, wo.status,
                 wo.quote_amount, wo.quote_type, wo.quote_note, wo.quote_valid_until, wo.quoted_at, wo.quote_version, wo.quote_due_at,
                 wo.approved_amount, wo.approved_at, wo.schedule_start, wo.schedule_end, wo.entry_permission, wo.entry_notice_sent_at,
                 wo.arrived_at, wo.completed_at, wo.completion_note, wo.invoice_amount, wo.invoice_note,
                 coalesce(array_length(wo.completion_photos, 1), 0) as photo_count,
                 wo.tenant_confirmed_at, wo.accepted_at, wo.cancel_reason, wo.decline_code, wo.created_at,
                 wo.landlord_auth_id = (select auth.uid()) as mine,
                 (select coalesce(pd.trade_name, pd.legal_name) from public.provider_directory pd where pd.id = wo.provider_id) as provider_name
          from public.work_orders wo where wo.ticket_id = v_id
          order by wo.created_at desc limit 10) ws), '[]'::jsonb))
      into r;

    when 'providers' then
      -- The provider directory the dispatch dialog reads: public business facts of verified
      -- providers, their verified credentials, and one rating row each.
      select jsonb_build_object(
        'providers', coalesce((select jsonb_agg(to_jsonb(pv)) from (
          select pd.id, pd.legal_name, pd.trade_name, pd.trades, pd.service_cities, pd.pricing_mode,
                 pd.call_out_fee, pd.hourly_rate, pd.status, pd.verified_at
          from public.provider_directory pd limit 200) pv), '[]'::jsonb),
        'credentials', coalesce((select jsonb_agg(to_jsonb(cr)) from (
          select pc.provider_id, pc.kind, pc.expires_at, pc.verified_at
          from public.provider_credentials_public pc limit 2000) cr), '[]'::jsonb),
        'reviews', coalesce((select jsonb_agg(to_jsonb(rv)) from (
          select rs.provider_id, rs.overall, rs.reviews from public.provider_review_stats rs limit 500) rv), '[]'::jsonb))
      into r;

$new$;
begin
  if position('when ''repair'' then' in d) > 0 then
    raise notice 'agent_link_run already has the repair branch';
    return;
  end if;
  if (length(n) - length(replace(n, a_decl, ''))) / length(a_decl) <> 1 then raise exception 'anchor a_decl not found exactly once'; end if;
  n := replace(n, a_decl, a_decl || E'  v_id uuid;\n  v_hh uuid;\n');
  if (length(n) - length(replace(n, a_tickets, ''))) / length(a_tickets) <> 1 then raise exception 'anchor a_tickets not found exactly once'; end if;
  n := replace(n, a_tickets,
    E'mt.status, mt.created_at, mt.resolved_at, mt.emergency, mt.opened_by = (select auth.uid()) as opened_by_me,\n'
    || E'                 (select jsonb_build_object(''id'', wo.id, ''status'', wo.status) from public.work_orders wo\n'
    || E'                   where wo.ticket_id = mt.id order by wo.created_at desc limit 1) as work_order\n');
  if (length(n) - length(replace(n, a_pending_cols, ''))) / length(a_pending_cols) <> 1 then raise exception 'anchor a_pending_cols not found exactly once'; end if;
  n := replace(n, a_pending_cols, a_pending_cols || E',\n                 pa.metadata ->> ''work_order_id'' as work_order_id, pa.metadata ->> ''ticket_id'' as ticket_id');
  if (length(n) - length(replace(n, a_pending, ''))) / length(a_pending) <> 1 then raise exception 'anchor a_pending not found exactly once'; end if;
  n := replace(n, a_pending, branches || a_pending);
  execute n;
end
$do$;
revoke execute on function public.agent_link_run(uuid, text, jsonb) from public, anon, authenticated;
grant execute on function public.agent_link_run(uuid, text, jsonb) to service_role;

-- ── agent_link_act: the second batch needs its own scope; confirming a recorded rent period ─────
do $do$
declare
  d text := pg_get_functiondef('public.agent_link_act(uuid, uuid, text, jsonb)'::regprocedure);
  n text := d;
  a_claimed constant text := E'      return jsonb_build_object(''ok'', false, ''reason'', ''not_open'');\n    end if;\n';
  a_rent_paid constant text := E'    when ''rent_paid'' then\n';
  scope_check constant text := $new$    -- The second batch was offered later, under a scope of its own: a connection that was never
    -- asked about it cannot confirm one of its sheets (raising undoes the claim above).
    if v_sheet.action in ('dispatch_repair', 'approve_repair_quote', 'accept_repair_completion', 'confirm_rent_record')
       and not ('stayloop.act.2' = any (coalesce(v_link.scopes, '{}'::text[]))) then
      raise exception 'insufficient scope' using errcode = '42501';
    end if;
$new$;
  branches constant text := $new$    when 'rent_confirm' then
      -- The other party's confirmation of a recorded period — confirm_rent_payment is the only way
      -- one is ever confirmed (it refuses the recorder, and returns an earlier confirmation as it is).
      select * into v_pay from public.confirm_rent_payment(
        nullif(p_args ->> 'lease_id', '')::uuid, nullif(p_args ->> 'due', '')::date);
      r := jsonb_build_object(
        'status', v_pay.status,
        'paid_on', to_char(v_pay.paid_at at time zone 'America/Toronto', 'YYYY-MM-DD'),
        'amount', v_pay.amount,
        'confirmed_by_me', v_pay.confirmed_by = (select auth.uid()),
        'confirmed_at', v_pay.confirmed_at);

$new$;
begin
  if position('when ''rent_confirm'' then' in d) > 0 then
    raise notice 'agent_link_act already has the rent_confirm branch';
    return;
  end if;
  if (length(n) - length(replace(n, a_claimed, ''))) / length(a_claimed) <> 1 then raise exception 'anchor a_claimed not found exactly once'; end if;
  n := replace(n, a_claimed, a_claimed || scope_check);
  if (length(n) - length(replace(n, a_rent_paid, ''))) / length(a_rent_paid) <> 1 then raise exception 'anchor a_rent_paid not found exactly once'; end if;
  n := replace(n, a_rent_paid, branches || a_rent_paid);
  execute n;
end
$do$;
revoke execute on function public.agent_link_act(uuid, uuid, text, jsonb) from public, anon, authenticated;
grant execute on function public.agent_link_act(uuid, uuid, text, jsonb) to service_role;

-- ── agent_link_run · rent periods say whether the account recorded them itself ──────────────────
-- Only the OTHER party can confirm a recorded period, so the reader has to know which side recorded it.
do $do$
declare
  d text := pg_get_functiondef('public.agent_link_run(uuid, text, jsonb)'::regprocedure);
  a_pay constant text := 'rp.confirmed_at is not null as confirmed, rp.evidence_path is not null as has_evidence';
begin
  if position('as recorded_by_me' in d) > 0 then
    raise notice 'agent_link_run already says who recorded a period';
    return;
  end if;
  if (length(d) - length(replace(d, a_pay, ''))) / length(a_pay) <> 1 then raise exception 'anchor a_pay not found exactly once'; end if;
  execute replace(d, a_pay, a_pay || E',\n                 rp.tenant_id = (select auth.uid()) as recorded_by_me');
end
$do$;
revoke execute on function public.agent_link_run(uuid, text, jsonb) from public, anon, authenticated;
grant execute on function public.agent_link_run(uuid, text, jsonb) to service_role;
