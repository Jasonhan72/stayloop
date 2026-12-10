-- ai_usage.stop_reason — how each model answer ended (2026-12-10).
--
-- A call that stops at its output limit is a successful call as far as the provider is concerned
-- (`ok = true`) and is still not a whole answer. 2026-12-09: the forensics slot ran for an hour on a
-- model that thinks by default; 13 of 54 answers (all from test scoring) stopped at the limit with
-- the JSON unfinished, every one recorded as ok, so a watch over switched defaults could see nothing.
--
-- Written by lib/llmUsage.ts (service role only, like the rest of the row); values are normalised:
-- 'end', 'max_tokens', or the provider's own word ('refusal', 'content_filter', …). Null on rows
-- written before this column existed and on calls that never returned.
--
-- Read by lib/models/autoUpgrade.ts `callStats`: a switched default's failures now include answers
-- cut off at the limit.
alter table public.ai_usage add column if not exists stop_reason text;

comment on column public.ai_usage.stop_reason is
  'How the answer ended: end | max_tokens | provider word. ok=true with max_tokens is a cut-off answer.';

-- The watch counts (slot, model, created_at window) with and without this filter; the cut-off rows
-- are few, so a partial index keeps that count from scanning the window.
create index if not exists ai_usage_cut_off_idx on public.ai_usage (slot, model, created_at)
  where stop_reason = 'max_tokens';
