// Weekly upgrade of the slot defaults (2026-12-09; user: 「后台的默认模型，如果系统每一周升级后的升级
// 同类里的新模型，价格同档里的最新和最好的模型，这样就能不断的升级整体的智能」).
//
// Runs after the weekly discovery (lib/models/autoDiscover.ts) has put new models in the catalogue:
//   1. prices — rows of the three first-party vendors that have no price get the public list price
//      (lib/models/publicPrices.ts), marked with its source; rows the discovery labelled by name get
//      their 费用档 from that price.
//   2. plan — per slot, which models are the same kind and the same tier (lib/models/upgradePlan.ts).
//   3. trial — the current default and the candidates do the slot's task (lib/models/trial.ts).
//   4. act — a same-line candidate on an `auto` slot becomes the default; anything else that passed is
//      a proposal an admin accepts or declines on /admin/models. Every step is a row in
//      `model_default_changes`, and the admins get one email.
// And every day (`watchRecentSwitches`): a switch whose model fails clearly more often than the one it
// replaced is taken back, and that model is not tried on that slot again.
//
// What never happens here: a change of vendor; a switch to a model with no known price or a dearer one;
// a switch on a slot whose mode is not `auto`; a second write when an admin changed the slot meanwhile.
// A user's own choice in /settings/models is untouched — this only moves the system default.
//
// Switch `app_config.model_upgrade` (no row = off): { enabled, slots: { turn | screening | classify |
// forensics: 'auto' | 'propose' | 'off' }, max_price_ratio }. Off without a deploy:
//   update public.app_config set value = jsonb_set(value, '{enabled}', 'false') where key = 'model_upgrade'
import type { SupabaseClient } from '@supabase/supabase-js'
import { MODEL_SLOTS, __resetModelConfigCaches, findModel, mergeCatalog, modelUsableForSlot, sanitize, type CatalogModel, type ModelSlot } from '@/lib/modelConfig'
import { sendEmail } from '@/lib/email'
import { fetchPublicPrices, priceSourceMark, publicPriceKey, tierFromPricing, type PublicPrice } from './publicPrices'
import { latencyAcceptable, runTrial } from './trial'
import {
  SLOT_NAMES, UPGRADE_CONFIG_KEY, WATCH_DAYS, decide, outcomeText, parseUpgradeConfig, planSlot, shouldRollBack, usd,
  type Basis, type Candidate, type SlotOutcome, type SlotPlan, type TrialResult, type UpgradeConfig, type UpgradeReport,
} from './upgradePlan'

export type ChangeStatus = 'proposed' | 'applied' | 'dismissed' | 'reverted' | 'superseded'
export type ChangeRow = {
  id: string
  created_at: string
  slot: ModelSlot
  from_model: string
  to_model: string
  basis: Basis
  status: ChangeStatus
  applied_by: 'auto' | 'admin' | null
  detail: Record<string, unknown>
  decided_at: string | null
  decided_by: string | null
  reverted_at: string | null
  revert_reason: string | null
}
const CHANGE_COLUMNS = 'id, created_at, slot, from_model, to_model, basis, status, applied_by, detail, decided_at, decided_by, reverted_at, revert_reason'

export type { SlotOutcome, UpgradeReport } from './upgradePlan'

// ── Reading the current state ────────────────────────────────────────────────
export async function readUpgradeConfig(admin: SupabaseClient): Promise<UpgradeConfig> {
  const { data, error } = await admin.from('app_config').select('value').eq('key', UPGRADE_CONFIG_KEY).maybeSingle()
  return parseUpgradeConfig(error ? null : data?.value)
}

/** The catalogue straight from the table (not the 60 s cache: this run has just written to it). null = unreadable. */
async function freshCatalog(admin: SupabaseClient): Promise<CatalogModel[] | null> {
  const { data, error } = await admin.from('model_catalog').select('*')
  return error ? null : mergeCatalog(data)
}

async function readDefaults(admin: SupabaseClient, catalog: CatalogModel[]): Promise<{ values: Record<ModelSlot, string>; updatedAt: string | null } | null> {
  const { data, error } = await admin.from('app_config').select('value, updated_at').eq('key', 'models').maybeSingle()
  if (error) return null
  return { values: sanitize(data?.value, catalog), updatedAt: (data?.updated_at as string | undefined) ?? null }
}

// ── 1. Prices ────────────────────────────────────────────────────────────────
/** Rows whose 费用档 nobody chose: the discovery wrote it from the model's name. */
const tierWasGuessed = (m: CatalogModel) => !m.builtin && /自动发现|由「发现新模型」加入/.test(m.note || '')

/** `priced` = a price where there was none; `repriced` = a price this job filled earlier that the table has since changed. */
export type PricePatch = { id: string; patch: Record<string, unknown>; priced: boolean; repriced?: { was: { input: number; output: number }; now: { input: number; output: number } } }

/** A price this job wrote itself: taken from the public table, and nobody has typed over it since (an admin's edit clears the mark). */
const fromPublicTable = (m: CatalogModel) => !!m.pricing && /^public:/.test(m.priceSource || '')
/** The price columns are numeric(10,4): compare what the column can hold, or a five-decimal cache price would be rewritten every week. */
const stored = (n: number | undefined): number | null => (n === undefined ? null : Math.round(n * 1e4) / 1e4)
const samePrice = (a: NonNullable<CatalogModel['pricing']>, p: PublicPrice) =>
  stored(a.input) === stored(p.input) && stored(a.output) === stored(p.output) && stored(a.cacheRead) === stored(p.cacheRead) && stored(a.cacheWrite) === stored(p.cacheWrite)

/**
 * What the public table adds to the catalogue: a price where there is none, a release date where there is
 * none — and (2026-12-10) the table's current figure for a price that came from the table in the first
 * place. A vendor's price moves (Gemini 3.8 Flash doubles on 2027-01-01); a price filled once and never
 * read again would leave the usage ledger at half the bill and the tier comparison judging against a price
 * nobody pays. A price an admin typed, and a builtin list price, are never touched. Pure.
 */
export function pricePatches(catalog: CatalogModel[], table: Map<string, PublicPrice>, nowIso: string): PricePatch[] {
  const out: PricePatch[] = []
  for (const m of catalog) {
    const key = publicPriceKey(m.apiKeyEnv, m.id)
    const p = key ? table.get(key) : undefined
    if (!p) continue
    const patch: Record<string, unknown> = {}
    const moved = fromPublicTable(m) && !samePrice(m.pricing!, p)
    if (!m.pricing || moved) {
      patch.price_input_per_m = p.input
      patch.price_output_per_m = p.output
      patch.price_cache_read_per_m = p.cacheRead ?? null
      patch.price_cache_write_per_m = p.cacheWrite ?? null
      patch.price_source = priceSourceMark(nowIso)
      if (tierWasGuessed(m)) patch.cost_tier = tierFromPricing(p)
    }
    if (!m.releasedAt && p.releasedAt) patch.released_at = p.releasedAt
    if (!Object.keys(patch).length) continue
    // Reported as repriced only when the input or output price moved; a cache price alone is updated quietly.
    const headline = moved && (stored(m.pricing!.input) !== stored(p.input) || stored(m.pricing!.output) !== stored(p.output))
    out.push({
      id: m.id, patch, priced: !m.pricing,
      ...(headline ? { repriced: { was: { input: m.pricing!.input, output: m.pricing!.output }, now: { input: p.input, output: p.output } } } : {}),
    })
  }
  return out
}

/** 「gemini-3.8-flash $0.825 / $4.125 → $1.65 / $8.25」 — one repriced model, for the report. */
export const repricedLine = (p: PricePatch): string => (p.repriced ? `${p.id} ${usd(p.repriced.was)} → ${usd(p.repriced.now)}` : p.id)

/** The same patches applied in memory — what a dry run plans against. */
export function withPatches(catalog: CatalogModel[], patches: PricePatch[]): CatalogModel[] {
  const byId = new Map(patches.map((p) => [p.id, p.patch]))
  return catalog.map((m) => {
    const p = byId.get(m.id)
    if (!p) return m
    const next = { ...m }
    if ('price_input_per_m' in p) {
      next.pricing = { input: p.price_input_per_m as number, output: p.price_output_per_m as number, cacheRead: (p.price_cache_read_per_m as number | null) ?? undefined, cacheWrite: (p.price_cache_write_per_m as number | null) ?? undefined }
      next.priceSource = p.price_source as string
      if (p.cost_tier) next.costTier = p.cost_tier as CatalogModel['costTier']
    }
    if (p.released_at) next.releasedAt = p.released_at as string
    return next
  })
}

// ── 4. Writing ───────────────────────────────────────────────────────────────
/**
 * Point one slot at another model — only if the slot still holds `expectFrom` and nobody saved the slots
 * since we read them (the row's updated_at is the lock). false = someone else got there first; nothing written.
 */
export async function setSlotDefault(admin: SupabaseClient, slot: ModelSlot, to: string, expectFrom: string, actorId: string | null): Promise<boolean> {
  const { data, error } = await admin.from('app_config').select('value, updated_at').eq('key', 'models').maybeSingle()
  if (error || !data) return false
  const value = (data.value && typeof data.value === 'object' ? data.value : {}) as Record<string, unknown>
  const catalog = await freshCatalog(admin)
  if (!catalog) return false
  if (sanitize(value, catalog)[slot] !== expectFrom) return false
  if (!modelUsableForSlot(findModel(to, catalog), slot)) return false
  const { data: wrote, error: werr } = await admin
    .from('app_config')
    .update({ value: { ...value, [slot]: to }, updated_at: new Date().toISOString(), updated_by: actorId })
    .eq('key', 'models')
    .eq('updated_at', data.updated_at as string)
    .select('key')
  __resetModelConfigCaches()
  return !werr && (wrote || []).length === 1
}

const trialDetail = (c: Candidate & { trial?: TrialResult }, baseline: TrialResult | undefined, plan: SlotPlan) => ({
  from_label: plan.currentLabel,
  to_label: c.label,
  from_price: plan.currentPricing ?? null,
  to_price: c.pricing ?? null,
  price_ratio: c.priceRatio ?? null,
  price_source: c.priceSource ?? null,
  trial_ms: c.trial?.latencyMs ?? null,
  baseline_ms: baseline?.latencyMs ?? null,
})

/** Open proposals for a slot other than the one just made are no longer the newest offer. */
async function supersede(admin: SupabaseClient, slot: ModelSlot, keepTo: string | null): Promise<void> {
  let q = admin.from('model_default_changes').update({ status: 'superseded', decided_at: new Date().toISOString() }).eq('slot', slot).eq('status', 'proposed')
  if (keepTo) q = q.neq('to_model', keepTo)
  await q
}

/**
 * The row for a switch that did not happen after all (the defaults were edited while the run was under way).
 * It is closed, not deleted — the table is a history. Tried twice: left as `applied` it would read as a
 * switch that took place (the watch ignores it: the slot does not hold its model).
 */
async function markNotApplied(admin: SupabaseClient, id: string): Promise<void> {
  const close = () => admin.from('model_default_changes').update({ status: 'superseded', revert_reason: 'not applied: the defaults were edited while this run was under way' }).eq('id', id).eq('status', 'applied')
  const { error } = await close()
  if (error) await close()
}

// ── The weekly run ───────────────────────────────────────────────────────────
export async function runAutoUpgrade(admin: SupabaseClient, opts: { dryRun?: boolean; actorId?: string | null } = {}): Promise<UpgradeReport> {
  const dryRun = !!opts.dryRun
  const actorId = opts.actorId ?? null
  const now = new Date().toISOString()
  const report: UpgradeReport = { checked_at: now, enabled: false, dry_run: dryRun, prices: { read: false, filled: [], updated: [], dated: 0 }, slots: [] }
  const cfg = await readUpgradeConfig(admin)
  report.enabled = cfg.enabled
  if (!cfg.enabled) return report

  let catalog = await freshCatalog(admin)
  if (!catalog) return report

  // 1. prices
  const table = await fetchPublicPrices()
  if (table) {
    report.prices.read = true
    const patches = pricePatches(catalog, table, now)
    if (dryRun) {
      catalog = withPatches(catalog, patches)
      report.prices.filled = patches.filter((p) => p.priced).map((p) => p.id)
      report.prices.updated = patches.filter((p) => p.repriced).map(repricedLine)
      report.prices.dated = patches.filter((p) => 'released_at' in p.patch).length
    } else {
      const written = new Set<string>()
      for (const p of patches) {
        // update, never upsert: a builtin that has no row yet keeps its code definition (and its builtin price).
        const { data, error } = await admin.from('model_catalog').update(p.patch).eq('id', p.id).select('id')
        if (error || !(data || []).length) continue
        written.add(p.id)
        if (p.priced) report.prices.filled.push(p.id)
        if (p.repriced) report.prices.updated.push(repricedLine(p))
        if ('released_at' in p.patch) report.prices.dated++
      }
      __resetModelConfigCaches()
      // A builtin with no row of its own took no write: keep its release date for this run's planning (not a price — only what is stored counts as one).
      const unwritten = patches.filter((p) => !written.has(p.id) && 'released_at' in p.patch).map((p) => ({ id: p.id, priced: false, patch: { released_at: p.patch.released_at } }))
      catalog = withPatches((await freshCatalog(admin)) ?? catalog, unwritten)
    }
  }

  const defaults = await readDefaults(admin, catalog)
  if (!defaults) return report

  // What an admin declined and what was taken back: never offered for that slot again.
  // Unreadable is not "none": with an empty list a model that was taken back for failing passes the trial
  // again and is switched in again, and one an admin declined is proposed again. No list, no run — like an
  // unreadable catalogue or price table.
  const { data: past, error: pastError } = await admin.from('model_default_changes').select('slot, to_model, status').in('status', ['dismissed', 'reverted'])
  if (pastError) return report
  const declined = new Set<string>(), rolledBack = new Set<string>()
  for (const r of (past || []) as { slot: string; to_model: string; status: string }[]) (r.status === 'dismissed' ? declined : rolledBack).add(`${r.slot}:${r.to_model}`)

  // 2 + 3. plan and trial — the four slots side by side (they call different models).
  const cat = catalog
  const tried = await Promise.all(MODEL_SLOTS.map(async (slot) => {
    const plan = planSlot(slot, defaults.values[slot], cat, cfg, { usable: modelUsableForSlot, declined, rolledBack })
    const out: SlotOutcome = { slot, mode: plan.mode, current: plan.current, currentLabel: plan.currentLabel, currentPricing: plan.currentPricing, result: plan.mode === 'off' ? 'off' : 'none', candidates: plan.candidates.map((c) => ({ ...c })) }
    const currentDef = findModel(plan.current, cat)
    if (plan.mode === 'off' || !plan.toTry.length || !currentDef) return { plan, out, passed: null }
    // The current default first: if it cannot do the task right now, this run proves nothing about the others.
    out.baseline = await runTrial(slot, currentDef, actorId)
    if (!out.baseline.ok) { out.note = 'baseline_failed'; return { plan, out, passed: null } }
    for (const c of plan.toTry) {
      const def = findModel(c.id, cat)
      const row = out.candidates.find((x) => x.id === c.id)
      if (!def || !row) continue
      row.trial = await runTrial(slot, def, actorId)
      if (!row.trial.ok) continue
      if (!latencyAcceptable(slot, row.trial.latencyMs, out.baseline.latencyMs)) { row.slow = true; continue }
      return { plan, out, passed: row }
    }
    return { plan, out, passed: null }
  }))

  // 4. act — one slot after another: the slots share one config row, and its updated_at is the lock.
  for (const { plan, out, passed } of tried) {
    report.slots.push(out)
    if (plan.mode === 'off' || out.note === 'baseline_failed') continue
    if (!passed) { if (!dryRun) await supersede(admin, plan.slot, null); continue }
    const action = decide(plan, passed)
    out.to = passed.id; out.toLabel = passed.label; out.basis = passed.basis
    out.result = action === 'switch' ? 'switched' : 'proposed'
    if (dryRun) continue
    const detail = trialDetail(passed, out.baseline, plan)
    if (action === 'switch') {
      // The record first, the default second. The daily watch and the back office's 「换回去」 read these rows:
      // a default that moved with no row for it was watched by nobody and could not be taken back. A row that
      // cannot be written means nothing is switched this week.
      const { data: logged, error } = await admin.from('model_default_changes').insert({ slot: plan.slot, from_model: plan.current, to_model: passed.id, basis: passed.basis, status: 'applied', applied_by: 'auto', detail, decided_at: new Date().toISOString() }).select('id').maybeSingle()
      if (error || !logged) { out.result = 'none'; out.note = 'log_failed'; out.to = undefined; continue }
      if (!(await setSlotDefault(admin, plan.slot, passed.id, plan.current, null))) {
        await markNotApplied(admin, (logged as { id: string }).id)
        out.result = 'none'; out.note = 'edited_meanwhile'; out.to = undefined; continue
      }
      await supersede(admin, plan.slot, null)
      continue
    }
    await supersede(admin, plan.slot, passed.id)
    const { data: open } = await admin.from('model_default_changes').select('id').eq('slot', plan.slot).eq('status', 'proposed').eq('to_model', passed.id).maybeSingle()
    out.fresh = !open
    const { error } = open
      ? await admin.from('model_default_changes').update({ from_model: plan.current, basis: passed.basis, detail }).eq('id', (open as { id: string }).id)
      : await admin.from('model_default_changes').insert({ slot: plan.slot, from_model: plan.current, to_model: passed.id, basis: passed.basis, status: 'proposed', detail })
    // No row, no proposal: the report must not announce one the back office does not have.
    if (error) { out.result = 'none'; out.note = 'log_failed'; out.to = undefined }
  }
  __resetModelConfigCaches()
  return report
}

// ── An admin's decision on one row ───────────────────────────────────────────
export type DecideResult = { ok: true; row: ChangeRow } | { ok: false; error: 'not_found' | 'not_open' | 'edited_meanwhile' | 'not_usable' | 'write_failed' }

async function loadChange(admin: SupabaseClient, id: string): Promise<ChangeRow | null> {
  const { data } = await admin.from('model_default_changes').select(CHANGE_COLUMNS).eq('id', id).maybeSingle()
  return (data as ChangeRow | null) ?? null
}

/** Accept a proposal: the slot moves to the proposed model, provided it still holds the model the proposal was made against. */
export async function applyProposal(admin: SupabaseClient, id: string, actorId: string): Promise<DecideResult> {
  const row = await loadChange(admin, id)
  if (!row) return { ok: false, error: 'not_found' }
  if (row.status !== 'proposed') return { ok: false, error: 'not_open' }
  const catalog = await freshCatalog(admin)
  if (!catalog || !modelUsableForSlot(findModel(row.to_model, catalog), row.slot)) return { ok: false, error: 'not_usable' }
  // The row is claimed first (only one accept can), the default moves second. The other order left, when the
  // row's write failed, a default that had moved under a row still saying "proposed": it could not be accepted
  // again (the slot no longer held the old model) and had no 「换回去」.
  const { data, error } = await admin.from('model_default_changes').update({ status: 'applied', applied_by: 'admin', decided_at: new Date().toISOString(), decided_by: actorId }).eq('id', id).eq('status', 'proposed').select(CHANGE_COLUMNS).maybeSingle()
  if (error) return { ok: false, error: 'write_failed' }
  if (!data) return { ok: false, error: 'not_open' }
  if (!(await setSlotDefault(admin, row.slot, row.to_model, row.from_model, actorId))) {
    // not switched: the proposal is open again, as it was
    const reopen = () => admin.from('model_default_changes').update({ status: 'proposed', applied_by: null, decided_at: null, decided_by: null }).eq('id', id).eq('status', 'applied')
    const back = await reopen()
    if (back.error) await reopen()
    return { ok: false, error: 'edited_meanwhile' }
  }
  return { ok: true, row: data as ChangeRow }
}

export async function dismissProposal(admin: SupabaseClient, id: string, actorId: string): Promise<DecideResult> {
  const { data, error } = await admin.from('model_default_changes').update({ status: 'dismissed', decided_at: new Date().toISOString(), decided_by: actorId }).eq('id', id).eq('status', 'proposed').select(CHANGE_COLUMNS).maybeSingle()
  if (error) return { ok: false, error: 'write_failed' }
  return data ? { ok: true, row: data as ChangeRow } : { ok: false, error: (await loadChange(admin, id)) ? 'not_open' : 'not_found' }
}

/** Take a switch back: the slot returns to the model it had before, provided it still holds the one switched to. */
export async function revertChange(admin: SupabaseClient, id: string, actorId: string | null, reason: string): Promise<DecideResult> {
  const row = await loadChange(admin, id)
  if (!row) return { ok: false, error: 'not_found' }
  if (row.status !== 'applied') return { ok: false, error: 'not_open' }
  const catalog = await freshCatalog(admin)
  if (!catalog || !modelUsableForSlot(findModel(row.from_model, catalog), row.slot)) return { ok: false, error: 'not_usable' }
  // The default goes back first — the safe side — and the row second. The row is what keeps the weekly run
  // from switching to the same model again, so its write is tried twice; and a default that is already back
  // on the old model (an earlier attempt got that far) only needs the row, so trying again finishes the job
  // instead of answering "edited meanwhile" for ever.
  const defaults = await readDefaults(admin, catalog)
  const alreadyBack = !!defaults && defaults.values[row.slot] === row.from_model
  if (!alreadyBack && !(await setSlotDefault(admin, row.slot, row.from_model, row.to_model, actorId))) return { ok: false, error: 'edited_meanwhile' }
  const mark = () => admin.from('model_default_changes').update({ status: 'reverted', reverted_at: new Date().toISOString(), revert_reason: reason.slice(0, 200), decided_by: actorId ?? row.decided_by }).eq('id', id).eq('status', 'applied').select(CHANGE_COLUMNS).maybeSingle()
  let marked = await mark()
  if (marked.error) marked = await mark()
  return marked.error || !marked.data ? { ok: false, error: 'write_failed' } : { ok: true, row: marked.data as ChangeRow }
}

// ── The daily watch ──────────────────────────────────────────────────────────
export type WatchReport = { checked_at: string; watched: number; reverted: { slot: ModelSlot; from: string; to: string; calls: number; failures: number; ok: boolean }[] }

async function callStats(admin: SupabaseClient, slot: string, model: string, fromIso: string, toIso: string): Promise<{ calls: number; failures: number } | null> {
  const base = () => admin.from('ai_usage').select('id', { count: 'exact', head: true }).eq('slot', slot).eq('model', model).gte('created_at', fromIso).lt('created_at', toIso)
  // A failure is a call that errored, or one whose answer stopped at the output limit: the provider
  // counts the second as a success and the caller still got half an answer (ai_usage.stop_reason,
  // 2026-12-10). The two never overlap — an errored call has no stop reason — so the counts add up.
  const [all, bad, cut] = await Promise.all([base(), base().eq('ok', false), base().eq('ok', true).eq('stop_reason', 'max_tokens')])
  if (all.error || bad.error || cut.error) return null
  return { calls: all.count ?? 0, failures: (bad.count ?? 0) + (cut.count ?? 0) }
}

/** Switches of the last WATCH_DAYS days whose model is still the slot's default: taken back when it fails clearly more often than the old one did. */
export async function watchRecentSwitches(admin: SupabaseClient): Promise<WatchReport> {
  const now = new Date()
  const out: WatchReport = { checked_at: now.toISOString(), watched: 0, reverted: [] }
  // The switch stops this half too: off means no default moves by itself, in either direction.
  const cfg = await readUpgradeConfig(admin)
  if (!cfg.enabled) return out
  const since = new Date(now.getTime() - WATCH_DAYS * 86_400_000).toISOString()
  // Only what this job switched by itself: a proposal an admin accepted is the admin's decision to undo.
  const { data } = await admin.from('model_default_changes').select(CHANGE_COLUMNS).eq('status', 'applied').eq('applied_by', 'auto').gte('decided_at', since)
  const catalog = await freshCatalog(admin)
  if (!catalog) return out
  const defaults = await readDefaults(admin, catalog)
  if (!defaults) return out
  for (const row of (data || []) as ChangeRow[]) {
    if (!row.decided_at || defaults.values[row.slot] !== row.to_model) continue
    // A slot an admin has since taken off `auto` is theirs to move.
    if (cfg.slots[row.slot] !== 'auto') continue
    out.watched++
    const after = await callStats(admin, row.slot, row.to_model, row.decided_at, now.toISOString())
    const before = await callStats(admin, row.slot, row.from_model, new Date(Date.parse(row.decided_at) - 30 * 86_400_000).toISOString(), row.decided_at)
    // Unreadable usage is not evidence of anything.
    if (!after || !before || !shouldRollBack(after, before)) continue
    const r = await revertChange(admin, row.id, null, `auto: ${after.failures}/${after.calls} calls failed or were cut off (before: ${before.failures}/${before.calls})`)
    out.reverted.push({ slot: row.slot, from: row.from_model, to: row.to_model, calls: after.calls, failures: after.failures, ok: r.ok })
  }
  return out
}

// ── Email ────────────────────────────────────────────────────────────────────
async function adminEmails(admin: SupabaseClient): Promise<string[]> {
  const { data: admins } = await admin.from('admin_users').select('user_id')
  const emails: string[] = []
  for (const a of (admins || []) as { user_id: string }[]) {
    const { data } = await admin.auth.admin.getUserById(a.user_id)
    if (data?.user?.email) emails.push(data.user.email)
  }
  return emails
}

const esc = (s: string) => s.replace(/[&<>]/g, (c) => (c === '&' ? '&amp;' : c === '<' ? '&lt;' : '&gt;'))
const WRAP = 'font-family:-apple-system,Segoe UI,Helvetica,Arial,sans-serif;font-size:14px;line-height:1.6;color:#1B1B3C'
const li = (s: string) => `<li style="margin:0 0 6px">${s}</li>`

/** One line per slot for the email: the slot's name, then the same sentence the back office shows. */
export function slotLine(s: SlotOutcome): string {
  const tail = s.result === 'proposed' ? '，到后台点「换成它」' : ''
  return `<b>${SLOT_NAMES[s.slot].zh}</b>：${esc(outcomeText(s, 'zh'))}${tail}`
}

/** One email to every admin after the weekly run — only when a default changed, something is waiting, or a slot could not be judged. */
export async function emailUpgradeSummary(admin: SupabaseClient, r: UpgradeReport): Promise<number> {
  if (!r.enabled || r.dry_run) return 0
  // Not every week: a candidate that is simply dearer stays dearer, and last week's proposal is still on the page.
  const worth = r.slots.some((s) => s.result === 'switched' || (s.result === 'proposed' && s.fresh) || !!s.note || s.candidates.some((c) => (c.trial && !c.trial.ok) || c.slow || c.verdict === 'no_price'))
  if (!worth) return 0
  const emails = await adminEmails(admin)
  if (!emails.length) return 0
  const switched = r.slots.filter((s) => s.result === 'switched').length
  const proposed = r.slots.filter((s) => s.result === 'proposed').length
  const html = `<div style="${WRAP}">
<p>默认模型每周检查（${r.checked_at.slice(0, 16).replace('T', ' ')} UTC）。只在同一家厂商、同一条型号线上换更新的版本；单价查不到、比现用的贵 15% 以上、或进了更高一档费用档的不换；换之前先做一遍这一格的验收。</p>
<ul>${r.slots.map((s) => li(slotLine(s))).join('')}</ul>
<p>${r.prices.read ? `公开价目表补了 ${r.prices.filled.length} 个模型的单价${r.prices.filled.length ? `（${r.prices.filled.map(esc).join('、')}）——来自第三方价目表，后台标着「待核对」` : ''}。${r.prices.updated.length ? `有 ${r.prices.updated.length} 个模型的单价跟着价目表变了：${r.prices.updated.map(esc).join('；')}——用量记账和「同档」的比较从现在起按新价算。` : ''}` : '这次没读到公开价目表，没有单价的模型照旧不参与比较。'}</p>
<p>自动换的每一格之后七天里出错明显变多会自动换回来。要手动换回、接受或拒绝建议、改每一格的方式：<a href="https://www.stayloop.ai/admin/models">/admin/models</a></p></div>`
  const res = await sendEmail({ to: emails, subject: `Stayloop 默认模型：换了 ${switched} 格 · ${proposed} 条建议等你定`, html, text: JSON.stringify(r, null, 1) })
  return res.ok ? emails.length : 0
}

export async function emailRollbacks(admin: SupabaseClient, w: WatchReport): Promise<number> {
  if (!w.reverted.length) return 0
  const emails = await adminEmails(admin)
  if (!emails.length) return 0
  const html = `<div style="${WRAP}">
<p>自动换上去的默认模型出错明显变多，已经换回原来的：</p>
<ul>${w.reverted.map((x) => li(`<b>${SLOT_NAMES[x.slot].zh}</b>：${esc(x.to)} 换上之后 ${x.calls} 次调用里有 ${x.failures} 次失败或回答被截断 → ${x.ok ? `已换回 ${esc(x.from)}` : `<b>换回没有成功</b>（这一格被改过，或 ${esc(x.from)} 已停用），请到后台看一下`}`)).join('')}</ul>
<p>这个型号不会再自动换到这一格上。<a href="https://www.stayloop.ai/admin/models">/admin/models</a></p></div>`
  const res = await sendEmail({ to: emails, subject: `Stayloop 默认模型：${w.reverted.length} 格已自动换回`, html, text: JSON.stringify(w, null, 1) })
  return res.ok ? emails.length : 0
}
