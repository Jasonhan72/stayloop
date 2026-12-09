-- 对话里做租客筛查 · 开关与闸门 (2026-12-08)
--
-- The owner's words, 2026-12-08:「可以直接在Ai对话里打字就能开始做租客筛选，比如直接输入照片，文件等，
-- 然后说一下帮我查一查这个租客，或者帮我做一下租客筛选等，就可以开始工作」, and on privacy:「申请人的
-- 材料和报告肯定要可以给对话模型的，要不然没法做这个功能，对于隐私的考虑，这些功能只对完成了注册和
-- KYC流程的用户开放。」 Asked what counts as KYC for a landlord, the owner chose:「有通过核验的房源就算」.
--
-- What this file adds is the one place that decides who gets it. Nothing about how a screening is scored
-- changes: the card in the conversation creates the same `screenings` row, uploads to the same bucket and
-- calls the same /api/screen-score as the screening page. What IS new, and what this gate guards, is the
-- conversation model being handed an applicant's documents and the finished report
-- (app/api/agent/turn/route.ts reads the gate with the caller's own session on every turn that could).
--
--   registered         a real account: not an anonymous session, e-mail confirmed, not banned or deleted
--   KYC, either of
--     agent_live       RECO registration checked by hand at /admin/agents and still live
--     verified_listing at least one listing this account published itself that passed the manual check at
--                      /admin/verify. Not counted: rows imported from Realtor.ca (they were marked verified
--                      in bulk by a 2026-07 migration — nobody looked at the owner), and listings an agent
--                      holds for a landlord client (that check was of the client's property; the agent's own
--                      standing is the RECO line above, and it lapses when the registration does).
--
-- The switch is app_config.screening_chat (no row = off):
--   enabled   master switch
--   audience  'test' = administrators and confirmed @stayloop.ai accounts; 'all' = everybody who passes the gate
-- To turn it off without a deploy (takes effect within a minute):
--   update public.app_config set value = jsonb_set(value, '{enabled}', 'false') where key = 'screening_chat';
insert into public.app_config (key, value)
values ('screening_chat', '{"enabled": true, "audience": "test"}'::jsonb)
on conflict (key) do nothing;

create or replace function public.screening_chat_gate_for(p_uid uuid)
returns jsonb language sql stable security definer set search_path = public, auth, pg_temp as $$
  select jsonb_build_object(
    'open', p_uid is not null and coalesce((
      select c.value->'enabled' = 'true'::jsonb
         and (
           c.value->>'audience' = 'all'
           or exists (select 1 from public.admin_users a where a.user_id = p_uid)
           or exists (select 1 from auth.users u where u.id = p_uid and u.email_confirmed_at is not null and lower(u.email) like '%@stayloop.ai')
         )
        from public.app_config c where c.key = 'screening_chat'
    ), false),
    'registered', exists (
      select 1 from auth.users u
       where u.id = p_uid
         and u.email_confirmed_at is not null
         and coalesce(u.is_anonymous, false) = false
         and u.deleted_at is null
         and (u.banned_until is null or u.banned_until < now())
    ),
    'landlord', exists (select 1 from public.landlords l where l.auth_id = p_uid),
    'agent_live', exists (select 1 from public.agent_profiles a where a.auth_id = p_uid and a.status in ('verified', 'renewal_due')),
    'verified_listing', exists (
      select 1
        from public.listings li
        join public.landlords l on l.id = li.landlord_id
       where l.auth_id = p_uid
         and li.verification_status = 'verified'
         and li.source = 'stayloop'
         and li.representation_id is null
    )
  )
$$;
revoke execute on function public.screening_chat_gate_for(uuid) from public, anon, authenticated;
grant execute on function public.screening_chat_gate_for(uuid) to service_role;

-- What a signed-in caller may ask: only about themselves.
create or replace function public.screening_chat_gate()
returns jsonb language sql stable security definer set search_path = public, auth, pg_temp as $$
  select public.screening_chat_gate_for(auth.uid())
$$;
revoke execute on function public.screening_chat_gate() from public, anon, authenticated;
grant execute on function public.screening_chat_gate() to authenticated, service_role;
