// Which model a slot default may move to (2026-12-09; user: 「后台的默认模型，如果系统每一周升级后的升级
// 同类里的新模型，价格同档里的最新和最好的模型，这样就能不断的升级整体的智能」).
//
// The rule, in the order it is applied:
//   同类  — the same vendor, on the same host, with the same way of taking documents, AND the same
//           line in the id (lib/models/line.ts): gemini-3.7-flash → gemini-3.8-flash. Only this may be
//           switched without a person.
//   同档  — the candidate's list price is known and neither its input nor its output price is more than
//           `maxPriceRatio` (15%) above the current model's. A model with no price is never "the same
//           tier": that is a guess, and a wrong guess is a bigger bill.
//   最新  — the highest version on the line that passes the slot's trial (lib/models/trial.ts).
//
// When the vendor has renamed its lines (gpt-5.4 → gpt-6.2-sol) nothing in the ids says which new name
// took over which old tier. Such a model can only ever be PROPOSED: same vendor, released later, not a
// one-trade variant, priced between half and 115% of the current one (below half it is a lower tier,
// not a better model of this one), newest line first. A person accepts it once; from then on the slot
// follows the new line by itself.
//
// Never across vendors: where applicant documents are sent, what the privacy page says and how the
// prompts were tuned all hang on the vendor.
//
// Pure. The orchestration (prices, trials, writes, email) is lib/models/autoUpgrade.ts.
import { MODEL_SLOTS, VISION_SLOTS, type CatalogModel, type ModelSlot } from '@/lib/modelConfig'
import { compareVersions, isSmallerTier, isSpecialisedVariant, parseModelLine } from './line'
import { tierFromPricing } from './publicPrices'

export const UPGRADE_CONFIG_KEY = 'model_upgrade'
export const DEFAULT_PRICE_RATIO = 1.15
/** A cross-line proposal must cost at least this share of the current model: cheaper than that is another tier. */
export const SAME_VENDOR_FLOOR = 0.5
/** How many candidates of one slot get a trial in one run (each trial is a paid model call). */
export const MAX_TRIALS_PER_SLOT = 2

export type SlotMode = 'auto' | 'propose' | 'off'
export type UpgradeConfig = { enabled: boolean; slots: Record<ModelSlot, SlotMode>; maxPriceRatio: number }

/** No row, or a row that does not say so plainly = off. A slot's mode is one of three words or it is off. */
export function parseUpgradeConfig(raw: unknown): UpgradeConfig {
  const v = (raw && typeof raw === 'object' ? raw : {}) as { enabled?: unknown; slots?: unknown; max_price_ratio?: unknown }
  const given = (v.slots && typeof v.slots === 'object' ? v.slots : {}) as Record<string, unknown>
  const slots = {} as Record<ModelSlot, SlotMode>
  for (const s of MODEL_SLOTS) slots[s] = given[s] === 'auto' || given[s] === 'propose' ? given[s] : 'off'
  const r = typeof v.max_price_ratio === 'number' && Number.isFinite(v.max_price_ratio) ? v.max_price_ratio : DEFAULT_PRICE_RATIO
  return { enabled: v.enabled === true, slots, maxPriceRatio: Math.min(1.5, Math.max(1, r)) }
}

export type Basis = 'same_line' | 'same_vendor'
export type Verdict =
  | 'eligible'
  | 'no_price' // the candidate, or the current model, has no price to compare
  | 'pricier' // above the allowed ratio
  | 'higher_tier' // inside the 15%, but its price is in the next 费用档 up: the ceiling that does not move
  | 'documents' // takes PDFs or images differently from the current model
  | 'declined' // an admin said no to this very move
  | 'rolled_back' // it was tried on this slot and taken back

export type Candidate = {
  id: string
  label: string
  basis: Basis
  verdict: Verdict
  /** The larger of the input and output price ratios against the current model (1.10 = 10% dearer). */
  priceRatio?: number
  pricing?: { input: number; output: number }
  priceSource?: string
  releasedAt?: string
}

export type SlotPlan = {
  slot: ModelSlot
  mode: SlotMode
  current: string
  currentLabel: string
  currentPricing?: { input: number; output: number }
  /** Everything considered, same line first (newest first), then proposals from the vendor's other lines. */
  candidates: Candidate[]
  /** The ones worth a trial, in order. A same-vendor candidate is tried only when the line itself offers nothing. */
  toTry: Candidate[]
}

export type PlanContext = {
  /** Enabled, allowed for the slot, key configured (modelUsableForSlot on the server). */
  usable: (m: CatalogModel, slot: ModelSlot) => boolean
  /** `${slot}:${model}` an admin declined. */
  declined?: ReadonlySet<string>
  /** `${slot}:${model}` that was switched to and taken back. */
  rolledBack?: ReadonlySet<string>
}

/** The larger of the two price ratios; Infinity when the current price is zero and the candidate's is not. */
export function priceRatio(candidate: { input: number; output: number }, current: { input: number; output: number }): number {
  const one = (c: number, k: number) => (k > 0 ? c / k : c > 0 ? Infinity : 1)
  return Math.max(one(candidate.input, current.input), one(candidate.output, current.output))
}

const pdfMode = (m: CatalogModel) => (m.provider === 'anthropic' ? 'native' : m.pdfInput || 'text')
const sameHost = (a: CatalogModel, b: CatalogModel) => a.apiKeyEnv === b.apiKeyEnv && (a.baseUrl || '') === (b.baseUrl || '')
const bare = (p: CatalogModel['pricing']) => (p ? { input: p.input, output: p.output } : undefined)

const TIER_RANK = { 低: 0, 中: 1, 高: 2 } as const

export function planSlot(slot: ModelSlot, currentId: string, catalog: CatalogModel[], cfg: UpgradeConfig, ctx: PlanContext): SlotPlan {
  const mode: SlotMode = cfg.enabled ? cfg.slots[slot] : 'off'
  const current = catalog.find((m) => m.id === currentId)
  const plan: SlotPlan = { slot, mode, current: currentId, currentLabel: current?.label || currentId, currentPricing: bare(current?.pricing), candidates: [], toTry: [] }
  const line = current ? parseModelLine(current.id) : null
  if (!current || mode === 'off') return plan

  const pool = catalog.filter((m) => m.id !== current.id && sameHost(m, current) && ctx.usable(m, slot))
  const judge = (m: CatalogModel, basis: Basis): Candidate => {
    const c: Candidate = { id: m.id, label: m.label, basis, verdict: 'eligible', pricing: bare(m.pricing), priceSource: m.priceSource, releasedAt: m.releasedAt }
    if (m.pricing && current.pricing) c.priceRatio = priceRatio(m.pricing, current.pricing)
    const key = `${slot}:${m.id}`
    if (ctx.declined?.has(key)) c.verdict = 'declined'
    else if (ctx.rolledBack?.has(key)) c.verdict = 'rolled_back'
    // Document slots: the PDF path is part of what "works today" means. The turn slot only needs to keep reading images.
    else if ((VISION_SLOTS.includes(slot) && pdfMode(m) !== pdfMode(current)) || (current.vision && !m.vision)) c.verdict = 'documents'
    else if (c.priceRatio === undefined) c.verdict = 'no_price'
    else if (c.priceRatio > cfg.maxPriceRatio + 1e-9) c.verdict = 'pricier'
    // The relative allowance compounds release after release; the 费用档 (by output price) is the ceiling that does not.
    else if (TIER_RANK[tierFromPricing(m.pricing!)] > TIER_RANK[tierFromPricing(current.pricing!)]) c.verdict = 'higher_tier'
    return c
  }

  const sameLine = line
    ? pool
        .map((m) => ({ m, l: parseModelLine(m.id) }))
        .filter((x): x is { m: CatalogModel; l: NonNullable<ReturnType<typeof parseModelLine>> } => !!x.l && x.l.key === line.key && compareVersions(x.l.version, line.version) > 0)
        .sort((a, b) => compareVersions(b.l.version, a.l.version))
        .map((x) => judge(x.m, 'same_line'))
    : []

  // The vendor's other lines: newest release first, one per line (its highest version).
  const newestPerLine = new Map<string, { m: CatalogModel; version: number[] }>()
  for (const m of pool) {
    const l = parseModelLine(m.id)
    if (!l || (line && l.key === line.key) || isSpecialisedVariant(m.id) || isSmallerTier(current.id, m.id)) continue
    if (!m.releasedAt || !current.releasedAt || m.releasedAt <= current.releasedAt) continue
    const seen = newestPerLine.get(l.key)
    if (!seen || compareVersions(l.version, seen.version) > 0) newestPerLine.set(l.key, { m, version: l.version })
  }
  const sameVendor = [...newestPerLine.values()]
    .map((x) => judge(x.m, 'same_vendor'))
    // Outside the band it is not this tier at all, so it is not listed as a near miss either.
    .filter((c) => c.verdict !== 'no_price' && c.priceRatio !== undefined && c.priceRatio >= SAME_VENDOR_FLOOR && c.verdict !== 'pricier' && c.verdict !== 'higher_tier')
    .sort((a, b) => (b.releasedAt || '').localeCompare(a.releasedAt || '') || (b.priceRatio || 0) - (a.priceRatio || 0))

  plan.candidates = [...sameLine, ...sameVendor]
  const eligibleLine = sameLine.filter((c) => c.verdict === 'eligible')
  plan.toTry = (eligibleLine.length ? eligibleLine : sameVendor.filter((c) => c.verdict === 'eligible').slice(0, 1)).slice(0, MAX_TRIALS_PER_SLOT)
  return plan
}

/** What happens to a candidate that passed its trial: only a same-line model on an `auto` slot is switched. */
export function decide(plan: SlotPlan, passed: Candidate): 'switch' | 'propose' {
  return plan.mode === 'auto' && passed.basis === 'same_line' ? 'switch' : 'propose'
}

// ── After a switch: was it a mistake? ────────────────────────────────────────
export const WATCH_DAYS = 7
export const WATCH_MIN_CALLS = 8
export type CallStats = { calls: number; failures: number }

/**
 * Take a switch back when the new model fails clearly more often than the one it replaced did: at least
 * WATCH_MIN_CALLS real calls on the slot, a failure rate of 30% or more, and 20 points above the old
 * model's own rate (the turn model's ordinary rate is several percent: quota and timeouts).
 */
export function shouldRollBack(now: CallStats, before: CallStats): boolean {
  if (now.calls < WATCH_MIN_CALLS) return false
  const rate = now.failures / now.calls
  const base = before.calls >= WATCH_MIN_CALLS ? before.failures / before.calls : 0
  return rate >= Math.max(0.3, base + 0.2)
}

// ── What a run reports (shared with the admin page, so it lives in this pure module) ──────────────
export type TrialResult = { ok: boolean; latencyMs: number; error?: string }

export type SlotOutcome = {
  slot: ModelSlot
  mode: SlotMode
  current: string
  currentLabel: string
  currentPricing?: { input: number; output: number }
  /** switched = the default changed; proposed = waiting for an admin; none = nothing better passed. */
  result: 'switched' | 'proposed' | 'none' | 'off'
  to?: string
  toLabel?: string
  basis?: Basis
  /** Why nothing happened, when the plan alone does not say (baseline failed, the slot was edited meanwhile…). */
  note?: 'baseline_failed' | 'edited_meanwhile' | 'log_failed'
  /** A proposal made this run, as opposed to last week's still standing. */
  fresh?: boolean
  baseline?: TrialResult
  candidates: (Candidate & { trial?: TrialResult; slow?: boolean })[]
}

export type UpgradeReport = {
  checked_at: string
  enabled: boolean
  dry_run: boolean
  /** filled = a price where there was none; updated = a price taken from the table earlier that the table has since changed (「id $a / $b → $c / $d」). */
  prices: { read: boolean; filled: string[]; updated: string[]; dated: number }
  slots: SlotOutcome[]
}

// ── Words ────────────────────────────────────────────────────────────────────
export const SLOT_NAMES: Record<ModelSlot, { zh: string; en: string }> = {
  turn: { zh: '对话推理', en: 'Agent reasoning' },
  screening: { zh: '筛查评分', en: 'Screening score' },
  classify: { zh: '材料分类', en: 'File classification' },
  forensics: { zh: '取证抽取', en: 'Forensics extraction' },
}

const pct = (r: number) => `${Math.abs(Math.round((r - 1) * 100))}%`
/** "同档" said with the number behind it: cheaper, the same, or dearer but inside the allowance. */
const tierText = (r: number | undefined, zh: boolean): string => {
  if (r === undefined) return zh ? '同档' : 'same tier'
  if (Math.abs(r - 1) < 0.005) return zh ? '单价和现用的一样' : 'priced the same as the current model'
  if (r < 1) return zh ? `比现用的便宜 ${pct(r)}` : `${pct(r)} cheaper than the current model`
  return zh ? `比现用的贵 ${pct(r)}，在同档的范围内` : `${pct(r)} dearer than the current model, inside the same-tier allowance`
}
export const usd = (p?: { input: number; output: number }) => (p ? `$${p.input} / $${p.output}` : '—')

export function verdictText(c: Candidate, lang: 'zh' | 'en'): string {
  const zh = lang === 'zh'
  switch (c.verdict) {
    case 'eligible': return tierText(c.priceRatio, zh)
    case 'no_price': return zh ? '查不到单价，没法判断是不是同档' : 'no price on record, so the tier cannot be judged'
    case 'pricier': return zh ? `比现用的贵 ${pct(c.priceRatio || 1)}，不算同档` : `${pct(c.priceRatio || 1)} dearer than the current model: not the same tier`
    case 'higher_tier': return zh ? '单价进了更高一档的费用档，不算同档' : 'its price is in the next cost tier up: not the same tier'
    case 'documents': return zh ? '收 PDF / 图片的方式和现用的不一样' : 'takes PDFs / images differently from the current model'
    case 'declined': return zh ? '管理员说过不换' : 'an admin declined this move'
    case 'rolled_back': return zh ? '换过，出错多，又换回来了' : 'tried before and rolled back'
  }
}

export const basisText = (b: Basis, lang: 'zh' | 'en') =>
  b === 'same_line' ? (lang === 'zh' ? '同一条型号线的新版本' : 'a newer version on the same line') : (lang === 'zh' ? '同一厂商换了名字的新型号' : "a newer model on the vendor's renamed line")

/** One slot's outcome in plain words (no markup): what it is on, what happened, and why. `dry` = a check that switched nothing. */
export function outcomeText(s: SlotOutcome, lang: 'zh' | 'en', dry = false): string {
  const zh = lang === 'zh'
  const cur = `${s.currentLabel}（${usd(s.currentPricing)}）`
  if (s.result === 'off') return zh ? `${cur} · 这一格设成了不动` : `${cur} · this slot is set to "leave alone"`
  const why = (c: SlotOutcome['candidates'][number]) =>
    c.trial && !c.trial.ok
      ? (zh ? `验收没过（${c.trial.error || 'failed'}）` : `failed the trial (${c.trial.error || 'failed'})`)
      : c.slow
        ? (zh ? `验收过了，但比现用的慢太多（${c.trial?.latencyMs} ms 对 ${s.baseline?.latencyMs} ms）` : `passed, but far slower than the current model (${c.trial?.latencyMs} ms vs ${s.baseline?.latencyMs} ms)`)
        : verdictText(c, lang)
  const to = s.candidates.find((c) => c.id === s.to)
  if (s.result === 'switched' && to) {
    return zh
      ? `${dry ? '会换成' : '已换成'} ${to.label}（${usd(to.pricing)}，${verdictText(to, 'zh')}；验收 ${to.trial?.latencyMs} ms，现用的 ${s.baseline?.latencyMs} ms）· ${dry ? '现在是' : '原来是'} ${cur}`
      : `${dry ? 'would switch to' : 'switched to'} ${to.label} (${usd(to.pricing)}, ${verdictText(to, 'en')}; trial ${to.trial?.latencyMs} ms, current ${s.baseline?.latencyMs} ms) · ${dry ? 'now' : 'was'} ${cur}`
  }
  if (s.result === 'proposed' && to) {
    const reason = s.mode === 'propose' ? (zh ? '这一格设的是「只提议」' : 'this slot only proposes') : (zh ? '换了名字的型号线要人来定' : 'a renamed line needs a person')
    return zh
      ? `${cur} → 建议换成 ${to.label}（${basisText(to.basis, 'zh')}；${usd(to.pricing)}，${verdictText(to, 'zh')}；验收通过 ${to.trial?.latencyMs} ms）· ${reason}`
      : `${cur} → proposal: ${to.label} (${basisText(to.basis, 'en')}; ${usd(to.pricing)}, ${verdictText(to, 'en')}; trial passed in ${to.trial?.latencyMs} ms) · ${reason}`
  }
  if (s.note === 'baseline_failed') return zh ? `${cur} · 现用的模型这次自己没通过验收（${s.baseline?.error || 'failed'}），所以这一格这次没有比，也没有换` : `${cur} · the current model failed its own trial this time (${s.baseline?.error || 'failed'}), so nothing was compared or switched`
  if (s.note === 'edited_meanwhile') return zh ? `${cur} · 检查期间有人改过这一格，这次没有换` : `${cur} · the slot was edited during the check; nothing switched`
  if (s.note === 'log_failed') return zh ? `${cur} · 有通过验收的新模型，但这次的记录没有写成，所以没有换、也没有提议；下次检查再试` : `${cur} · a newer model passed its trial, but the record could not be written, so nothing was switched or proposed; the next check tries again`
  if (!s.candidates.length) return zh ? `${cur} · 这条型号线上没有更新的版本` : `${cur} · no newer version on this line`
  return zh ? `${cur} · 没有换：${s.candidates.map((c) => `${c.label} ${why(c)}`).join('；')}` : `${cur} · not switched: ${s.candidates.map((c) => `${c.label} ${why(c)}`).join('; ')}`
}
