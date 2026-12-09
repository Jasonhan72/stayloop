-- 个人 agent 的连接 · 房源那一批的代码审查修复 (2026-12-08, review of 5a954d8..87df2ea)
--
-- Two things the review found in the 'listings' read that 20261208c added to agent_link_run. The
-- function is edited in place at anchors (each must be found exactly once), never retyped.
--
--   · no silent cut: the listings that are not deleted come first, the cap is 500 instead of 300,
--     and the totals are returned (listings_total, clients_total), so the code can tell "it is not
--     there" from "it was not read" and refuse instead of deciding on an absence. The client book's
--     cap goes from 200 to 500 the same way.
--   · photos: counted the way the public surfaces decide (hasUsablePhotos, lib/listingVisibility.ts
--     — an http(s) or data:image entry), not by the length of the array.
--
-- Not changed, on purpose: whose listings these are stays `landlords.auth_id = auth.uid()`. The
-- review asked for the 双 ID form (`id = X or auth_id = X`) here and in agent_link_act; that rule is
-- for a lookup by a stored reference that may be either id. Here X is always the account, the
-- function runs as the account under row-level security, and the policy on listings ("Landlords
-- see own listings") is the same auth_id predicate — an `or ld.id = …` would let nothing more
-- through, and would read as a guarantee that is not there. agent_link_act is not touched.

do $do$
declare
  d text := pg_get_functiondef('public.agent_link_run(uuid, text, jsonb)'::regprocedure);
  n text := d;
  a_photos constant text := $a$                 case when jsonb_typeof(l.images) = 'array' then jsonb_array_length(l.images) else 0 end as photos,
$a$;
  b_photos constant text := $b$                 (select count(*)::int
                    from jsonb_array_elements(case when jsonb_typeof(l.images) = 'array' then l.images else '[]'::jsonb end) e
                   where jsonb_typeof(e) = 'string' and (e #>> '{}') ~* '^(https?://|data:image/)') as photos,
$b$;
  a_mine constant text := $a$          where l.landlord_id in (select ld.id from public.landlords ld where ld.auth_id = (select auth.uid()))
          order by l.created_at desc limit 300) ls), '[]'::jsonb),
$a$;
  b_mine constant text := $b$          where l.landlord_id in (select ld.id from public.landlords ld where ld.auth_id = (select auth.uid()))
          order by (coalesce(l.status, '') = 'archived'), l.created_at desc limit 500) ls), '[]'::jsonb),
        'listings_total', (select count(*)::int from public.listings l
          where l.landlord_id in (select ld.id from public.landlords ld where ld.auth_id = (select auth.uid()))),
$b$;
  a_book constant text := $a$          order by ac.name limit 200) cs), '[]'::jsonb))
$a$;
  b_book constant text := $b$          order by ac.name limit 500) cs), '[]'::jsonb),
        'clients_total', (select count(*)::int from public.agent_clients ac
          where ac.agent_auth_id = (select auth.uid()) and ac.client_role = 'landlord'))
$b$;
begin
  if position('''listings_total''' in d) > 0 then
    raise notice 'agent_link_run already has the review fixes';
    return;
  end if;
  if (length(n) - length(replace(n, a_photos, ''))) / length(a_photos) <> 1 then raise exception 'anchor a_photos not found exactly once'; end if;
  n := replace(n, a_photos, b_photos);
  if (length(n) - length(replace(n, a_mine, ''))) / length(a_mine) <> 1 then raise exception 'anchor a_mine not found exactly once'; end if;
  n := replace(n, a_mine, b_mine);
  if (length(n) - length(replace(n, a_book, ''))) / length(a_book) <> 1 then raise exception 'anchor a_book not found exactly once'; end if;
  n := replace(n, a_book, b_book);
  execute n;
end
$do$;
revoke execute on function public.agent_link_run(uuid, text, jsonb) from public, anon, authenticated;
grant execute on function public.agent_link_run(uuid, text, jsonb) to service_role;
