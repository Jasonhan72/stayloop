-- 个人 agent 的连接 · 第三期「做」: a confirmed action whose run was cut short.
--
-- agent_link_act('confirm') approves the card; the Worker then runs it at once. If that request dies
-- in between (it is rare: the run rides waitUntil), the card is left approved with nothing run. A
-- connected agent's action must never wait inside Stayloop, so:
--   · the page never offers such a card (readApprovedUnexecuted skips cards carrying agent_link) and
--     the executor route refuses to run one from a browser session;
--   · lib/agentLink/act.ts closes it the next time that connection calls;
--   · and here, once a day, for a connection that never comes back.
-- Only a card that was never claimed (executed_at is null) is closed: one whose run had begun keeps
-- its own record.

create or replace function public.agent_link_sweep()
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare n_tokens int; n_calls int; n_turns int; n_sheets int; n_links int; n_gone int; n_clients int; n_cut int;
begin
  delete from public.oauth_tokens where expires_at < now() - interval '1 day';
  get diagnostics n_tokens = row_count;
  delete from public.agent_link_calls where at < now() - interval '30 days';
  get diagnostics n_calls = row_count;
  delete from public.agent_link_turns where at < now() - interval '90 days';
  get diagnostics n_turns = row_count;

  with cut as (
    update public.agent_pending_actions a
       set status = 'expired',
           execution_result = jsonb_build_object('ok', false, 'reason', 'agent_link_interrupted', 'at', now())
     where a.status = 'approved' and a.executed_at is null
       and a.metadata ? 'agent_link'
       and coalesce(a.decided_at, a.created_at) < now() - interval '15 minutes'
    returning a.id
  )
  update public.agent_link_confirmations c
     set result = jsonb_build_object('ok', false, 'reason', 'agent_link_interrupted'), done_at = now()
    from cut
   where c.action_id = cut.id and c.done_at is null;
  get diagnostics n_cut = row_count;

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
  return jsonb_build_object('tokens', n_tokens, 'calls', n_calls, 'turns', n_turns, 'sheets', n_sheets, 'interrupted', n_cut,
    'links_idled', n_links, 'links_removed', n_gone, 'clients', n_clients);
end
$function$;
revoke execute on function public.agent_link_sweep() from public, anon, authenticated;
