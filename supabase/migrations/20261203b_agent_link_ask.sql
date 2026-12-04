-- 个人 agent 的连接 · 第二期「问」（2026-12-03）
-- 方案：design/personal-agent-connect-plan-2026-12-03.md 第 8 节
--
-- A connected agent may talk to the account's own Stayloop AI Agent: it asks, the AI Agent answers
-- and drafts, nothing is done. Every exchange is kept here so the account holder can read all of
-- it (「已连接的 agent」 on the settings page) — unlike the tool-call log, which records only the
-- tool's name, this table holds what was asked and what was answered.
--
-- It is deliberately NOT stored with the person's own conversations (agent_threads): those feed
-- the AI Agent's summaries and its long-term picture of the person, and what an outside agent
-- says must never become something the AI Agent "remembers" about them.
--
-- Written by the server only; the browser reads it through /api/agent-links, never directly.

create table if not exists public.agent_link_turns (
  id               bigint generated always as identity primary key,
  link_id          uuid not null references public.agent_links(id) on delete cascade,
  user_id          uuid not null references auth.users(id) on delete cascade,
  conversation_id  uuid not null,
  role             text not null check (role in ('tenant', 'landlord')),
  question         text not null check (char_length(question) between 1 and 2000),
  reply            text not null check (char_length(reply) <= 20000),
  at               timestamptz not null default now()
);
create index if not exists agent_link_turns_link_idx on public.agent_link_turns (link_id, at desc);
create index if not exists agent_link_turns_conversation_idx on public.agent_link_turns (conversation_id, id);
create index if not exists agent_link_turns_at_idx on public.agent_link_turns (at);

alter table public.agent_link_turns enable row level security;
revoke all on public.agent_link_turns from public, anon, authenticated;

-- the daily clean-up also drops exchanges older than 90 days
create or replace function public.agent_link_sweep()
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare n_tokens int; n_calls int; n_turns int; n_links int; n_gone int; n_clients int;
begin
  delete from public.oauth_tokens where expires_at < now() - interval '1 day';
  get diagnostics n_tokens = row_count;
  delete from public.agent_link_calls where at < now() - interval '30 days';
  get diagnostics n_calls = row_count;
  delete from public.agent_link_turns where at < now() - interval '90 days';
  get diagnostics n_turns = row_count;
  update public.agent_links set revoked_at = now(), revoked_reason = 'idle_90d'
   where revoked_at is null and coalesce(last_used_at, created_at) < now() - interval '90 days';
  get diagnostics n_links = row_count;
  delete from public.oauth_tokens t using public.agent_links l where t.link_id = l.id and l.revoked_at is not null;
  -- a connection that was cut off a month ago leaves nothing behind (its calls and exchanges go with it)
  delete from public.agent_links where revoked_at < now() - interval '30 days';
  get diagnostics n_gone = row_count;
  delete from public.oauth_clients c
   where c.created_at < now() - interval '7 days'
     and not exists (select 1 from public.agent_links l where l.client_ref = c.id)
     and not exists (select 1 from public.oauth_tokens t where t.client_ref = c.id);
  get diagnostics n_clients = row_count;
  return jsonb_build_object('tokens', n_tokens, 'calls', n_calls, 'turns', n_turns, 'links_idled', n_links, 'links_removed', n_gone, 'clients', n_clients);
end $$;
revoke execute on function public.agent_link_sweep() from public, anon, authenticated;
