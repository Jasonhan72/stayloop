-- 对话里做租客筛查 · 第二期 (2026-12-08 夜里, ship177).
--
-- The screening card gains three things after phase one: the applicant-verification link (create,
-- copy, e-mail, the three steps' status), the one-time unlock when the account has no Pro access, and —
-- for an agent — 「也记在客户名下」 under a live client delegation. None of them is a new server
-- capability: the link is /api/verify/create, the unlock is /api/stripe/unlock, the delegation is
-- checked by guard_screening_delegation when the row is inserted. What is new is where they are offered.
--
-- They get a door of their own, because the main switch is open to every account that passes the gate
-- (audience: all) and closing it would take the whole of screening-in-chat away:
--
--   app_config.screening_chat.tools   only a literal true opens it; missing or anything else = closed
--
--   update public.app_config set value = jsonb_set(value, '{tools}', 'false') where key = 'screening_chat';
--
-- Closed, the card is phase one's card (it points at the full report), the assistant is told the link is
-- made on the screening page only, and the screening page does not offer 「到 AI 对话里继续」. The
-- screening page itself is untouched either way.
--
-- The gate function returns it as one more fact, so the browser and the conversation route learn it
-- from the same answer they already ask for. Nothing else about the function changes.

update public.app_config
   set value = value || jsonb_build_object('tools', true)
 where key = 'screening_chat'
   and not (value ? 'tools');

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
    ),
    'tools', coalesce((
      select c.value->'tools' = 'true'::jsonb from public.app_config c where c.key = 'screening_chat'
    ), false)
  )
$$;
revoke execute on function public.screening_chat_gate_for(uuid) from public, anon, authenticated;
grant execute on function public.screening_chat_gate_for(uuid) to service_role;
