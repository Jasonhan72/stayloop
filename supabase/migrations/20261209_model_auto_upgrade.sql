-- 2026-12-09: weekly upgrade of the slot default models (lib/models/autoUpgrade.ts).
-- User: 「后台的默认模型，如果系统每一周升级后的升级同类里的新模型，价格同档里的最新和最好的模型，
-- 这样就能不断的升级整体的智能」.
--
-- Turn the whole thing off without a deploy (within a minute of the next run reading it):
--   update public.app_config set value = jsonb_set(value, '{enabled}', 'false') where key = 'model_upgrade';
-- One slot to "only propose" or "leave alone":
--   update public.app_config set value = jsonb_set(value, '{slots,turn}', '"propose"') where key = 'model_upgrade';

-- 1. Where a catalogue price came from when nobody typed it in, and when the vendor released the model.
alter table public.model_catalog
  add column if not exists price_source text,
  add column if not exists released_at timestamptz;

comment on column public.model_catalog.price_source is 'Set when the price was filled from a public price table (public:<table> <date>); null = entered by an admin.';
comment on column public.model_catalog.released_at is 'The vendor''s release date as the public price table gives it; orders models of one vendor by age.';

-- 2. Every default-model move this job made, proposed, or took back. Written by the server only.
create table if not exists public.model_default_changes (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  slot text not null check (slot in ('turn', 'screening', 'classify', 'forensics')),
  from_model text not null,
  to_model text not null,
  basis text not null check (basis in ('same_line', 'same_vendor')),
  status text not null check (status in ('proposed', 'applied', 'dismissed', 'reverted', 'superseded')),
  applied_by text check (applied_by in ('auto', 'admin')),
  detail jsonb not null default '{}'::jsonb,
  decided_at timestamptz,
  decided_by uuid,
  reverted_at timestamptz,
  revert_reason text,
  check (from_model <> to_model)
);

-- One open proposal per slot: a newer offer replaces the standing one.
create unique index if not exists model_default_changes_one_open on public.model_default_changes (slot) where status = 'proposed';
create index if not exists model_default_changes_recent on public.model_default_changes (created_at desc);

alter table public.model_default_changes enable row level security;
revoke all on table public.model_default_changes from public, anon, authenticated;
grant select on table public.model_default_changes to authenticated;

drop policy if exists "Admins read model_default_changes" on public.model_default_changes;
create policy "Admins read model_default_changes" on public.model_default_changes
  for select to authenticated using (public.is_stayloop_admin());

-- 3. The switch. turn / classify / forensics move by themselves; the screening score only proposes:
-- a trial can check that a model reads documents and returns the JSON, not that it scores an
-- application the way the old one did.
insert into public.app_config (key, value)
values ('model_upgrade', '{"enabled": true, "slots": {"turn": "auto", "classify": "auto", "forensics": "auto", "screening": "propose"}, "max_price_ratio": 1.15}'::jsonb)
on conflict (key) do nothing;

-- 4. Two jobs: the weekly upgrade a quarter of an hour after the weekly discovery, and a daily look at
-- what was switched in the last seven days.
select cron.unschedule('model-upgrade-weekly') where exists (select 1 from cron.job where jobname = 'model-upgrade-weekly');
select cron.schedule(
  'model-upgrade-weekly',
  '55 13 * * 1',
  $$ select net.http_post(
       url := 'https://www.stayloop.ai/api/cron/model-upgrade',
       headers := jsonb_build_object('x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'cron_secret'), 'content-type', 'application/json'),
       body := '{"task": "upgrade"}'::jsonb,
       timeout_milliseconds := 300000) $$
);

select cron.unschedule('model-upgrade-watch') where exists (select 1 from cron.job where jobname = 'model-upgrade-watch');
select cron.schedule(
  'model-upgrade-watch',
  '5 14 * * *',
  $$ select net.http_post(
       url := 'https://www.stayloop.ai/api/cron/model-upgrade',
       headers := jsonb_build_object('x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'cron_secret'), 'content-type', 'application/json'),
       body := '{"task": "watch"}'::jsonb,
       timeout_milliseconds := 120000) $$
);
