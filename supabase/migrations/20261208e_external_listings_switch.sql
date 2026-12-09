-- 外站房源 · 开关 (2026-12-08)
--
-- The owner's decision of 2026-12-08:「要抓取其他网站的房源的功能恢复使用，我们可以在ai对话里
-- 使用，所有人的agent都可以使用」, and on which sites:「两类都要」(Realtor.ca, and other rental
-- sites — Rentals.ca and Kijiji).
--
-- The AI conversation's home search reads list pages on those sites again and shows what
-- fits as cards that link back (lib/agent/listingSearch.ts, lib/agent/externalRentals.ts).
-- This row is the whole switch (lib/listings/externalConfig.ts reads it, 60 s cache):
--   enabled             master switch; false = the reply links to the sites, as it did from 2026-10-13
--   audience            'all' = every account and the signed-out preview; 'test' = allow_user_ids only
--   sources.<site>      one flag per site; only a literal true turns a site on
--   photos              show the source site's own photo on a card (hot-linked, never stored)
--   per_caller_per_hour searches that read other sites, per account (or per IP bucket in the preview)
--   site_wide_per_hour  the same, for the whole site
--
-- To stop reading one site (Realtor.ca is the one with a written refusal behind it — PropTx,
-- 2026-10-13):
--   update public.app_config set value = jsonb_set(value, '{sources,realtor}', 'false') where key = 'external_listings';
-- To stop all of it:
--   update public.app_config set value = jsonb_set(value, '{enabled}', 'false') where key = 'external_listings';
-- Either takes effect within a minute and needs no deploy. No row at all = off.
insert into public.app_config (key, value)
values (
  'external_listings',
  '{"enabled": true, "audience": "all", "sources": {"realtor": true, "rentals": true, "kijiji": true}, "photos": true, "per_caller_per_hour": 20, "site_wide_per_hour": 400}'::jsonb
)
on conflict (key) do nothing;
