-- 代客发布 · who a listing is listed by, for the applicant's own pages (2026-12-08).
--
-- An applicant's pages (the application's progress page, the conversation) say 「房东」 for the
-- other side. On a listing an agent published for a landlord client that is the listing agent,
-- and the applicant has to be told so there too — including that the lease will not arrive from
-- Stayloop as a signing link. The applicant cannot read `listings` (no SELECT since 2026-10-11),
-- and the listing may already be off the shelf, so the attribution comes through this function,
-- the same way listing_sources() tells them a listing is a Realtor.ca import.
--
-- What it returns is what the public listing page shows anyway: the agent's registered name,
-- category, brokerage, RECO number and public page — written by the database from the RECO
-- registration (listings.listed_by). Only rows that have one; at most 200.
create or replace function public.listing_listers(p_ids uuid[])
returns table (id uuid, listed_by jsonb) language sql stable security definer set search_path = public as $$
  select l.id, l.listed_by from public.listings l
   where l.id = any(p_ids) and l.listed_by is not null and l.representation_id is not null
   limit 200
$$;
revoke execute on function public.listing_listers(uuid[]) from public, anon, authenticated;
grant execute on function public.listing_listers(uuid[]) to authenticated;
