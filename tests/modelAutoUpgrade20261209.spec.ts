// 2026-12-09 · weekly upgrade of the slot default models.
// User: 「后台的默认模型，如果系统每一周升级后的升级同类里的新模型，价格同档里的最新和最好的模型，
// 这样就能不断的升级整体的智能」.
// What must stay true: a slot moves by itself only along one vendor line, only to a model whose price is
// known and not dearer than 15%, only after the slot's trial, never across vendors; a renamed line is a
// proposal a person decides; the screening score only proposes; a switch that goes wrong is taken back.
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { compareVersions, isNewerOnSameLine, isSmallerTier, isSpecialisedVariant, parseModelLine } from '@/lib/models/line'
import { PRICED_VENDORS, parsePublicPriceList, priceSourceMark, publicPriceKey, tierFromPricing } from '@/lib/models/publicPrices'
import { DEFAULT_PRICE_RATIO, decide, outcomeText, parseUpgradeConfig, planSlot, priceRatio, shouldRollBack, type SlotOutcome, type UpgradeConfig } from '@/lib/models/upgradePlan'
import { TRIAL_EXPECTED, TRIAL_TURN_REASONING, checkDocumentAnswer, checkTurnAnswer, firstJsonObject, latencyAcceptable, trialCall } from '@/lib/models/trial'
import { pricePatches, repricedLine, withPatches } from '@/lib/models/autoUpgrade'
import { inferDefaults } from '@/lib/modelDiscovery'
import { MODEL_SLOTS, type CatalogModel } from '@/lib/modelConfig'

const read = (p: string) => readFileSync(p, 'utf8')

describe('model lines — what counts as "the same kind of model"', () => {
  it('splits an id into its line and its version', () => {
    expect(parseModelLine('gemini-3.7-flash')).toEqual({ key: 'gemini-#-flash', version: [3, 7] })
    expect(parseModelLine('claude-sonnet-4-6')).toEqual({ key: 'claude-sonnet-#', version: [4, 6] })
    expect(parseModelLine('claude-sonnet-5')).toEqual({ key: 'claude-sonnet-#', version: [5] })
    expect(parseModelLine('claude-haiku-4-5-20251001')).toEqual({ key: 'claude-haiku-#', version: [4, 5] })
    expect(parseModelLine('gpt-5.4')).toEqual({ key: 'gpt-#', version: [5, 4] })
    expect(parseModelLine('gpt-5.4-mini')).toEqual({ key: 'gpt-#-mini', version: [5, 4] })
    expect(parseModelLine('gpt-6.2-sol')).toEqual({ key: 'gpt-#-sol', version: [6, 2] })
    expect(parseModelLine('qwen3.8-max')).toEqual({ key: 'qwen#-max', version: [3, 8] })
    expect(parseModelLine('kimi-k2.6')).toEqual({ key: 'kimi-k#', version: [2, 6] })
    expect(parseModelLine('deepseek-v4-flash')).toEqual({ key: 'deepseek-v#-flash', version: [4] })
    expect(parseModelLine('qwen3.5-397b-a17b')).toEqual({ key: 'qwen#-397b-a17b', version: [3, 5] })
    expect(parseModelLine('gemini-omni-1.1-flash')).toEqual({ key: 'gemini-omni-#-flash', version: [1, 1] })
  })
  it('an alias has no version to follow or to move to', () => {
    expect(parseModelLine('gemini-flash-latest')).toBeNull()
    expect(parseModelLine('gemini-pro-latest')).toBeNull()
    expect(parseModelLine('deepseek-flash')).toBeNull()
    expect(parseModelLine('')).toBeNull()
  })
  it('orders versions number by number; 5 is older than 5.5', () => {
    expect(compareVersions([5, 5], [4, 6])).toBeGreaterThan(0)
    expect(compareVersions([3, 8], [3, 7])).toBeGreaterThan(0)
    expect(compareVersions([3, 10], [3, 9])).toBeGreaterThan(0)
    expect(compareVersions([5], [5, 5])).toBeLessThan(0)
    expect(compareVersions([6], [5, 4])).toBeGreaterThan(0)
    expect(compareVersions([4, 6], [4, 6])).toBe(0)
  })
  it('newer on the same line: the tier word must match token for token', () => {
    expect(isNewerOnSameLine('gemini-3.7-flash', 'gemini-3.8-flash')).toBe(true)
    expect(isNewerOnSameLine('claude-sonnet-4-6', 'claude-sonnet-5-5')).toBe(true)
    expect(isNewerOnSameLine('claude-haiku-4-5', 'claude-haiku-5-5')).toBe(true)
    expect(isNewerOnSameLine('gemini-3.7-flash', 'gemini-3.6-flash')).toBe(false) // older
    expect(isNewerOnSameLine('gemini-3.7-flash', 'gemini-3.8-flash-lite')).toBe(false) // a cheaper tier
    expect(isNewerOnSameLine('gemini-3.7-flash', 'gemini-3.8-flash-preview')).toBe(false)
    expect(isNewerOnSameLine('gemini-3.7-flash', 'gemini-4-hydrogen')).toBe(false) // renamed line
    expect(isNewerOnSameLine('claude-sonnet-4-6', 'claude-opus-5-5')).toBe(false) // another tier
    expect(isNewerOnSameLine('gpt-5.4', 'gpt-6.2-sol')).toBe(false) // renamed line
    expect(isNewerOnSameLine('gpt-5.4', 'gpt-5.4-mini')).toBe(false)
    expect(isNewerOnSameLine('gemini-3.7-flash', 'gemini-flash-latest')).toBe(false) // an alias
  })
  it('one-trade and preview variants are never suggested', () => {
    for (const id of ['gpt-6.2-sol-healthcare', 'glm-5.3-flashx-legal', 'gemini-3.8-flash-cyber', 'kimi-k2.7-code', 'qwen-flash-character', 'gemini-3.1-pro-preview-customtools', 'qwen-deep-research', 'gemini-omni-1.2-flash', 'gemini-3-flash-preview', 'kimi-k3.1-pro-highspeed']) expect(isSpecialisedVariant(id), id).toBe(true)
    for (const id of ['gpt-6.2-sol', 'gemini-4-hydrogen', 'claude-sonnet-5-5', 'gemini-3.8-flash', 'gpt-6.1-terra']) expect(isSpecialisedVariant(id), id).toBe(false)
  })
})

// ── Fixtures: a small catalogue shaped like the live one on 2026-12-09 ─────────
const G = { provider: 'openai-compat' as const, apiKeyEnv: 'GEMINI_API_KEY', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', pdfInput: 'image_url' as const }
const O = { provider: 'openai-compat' as const, apiKeyEnv: 'OPENAI_API_KEY', baseUrl: 'https://api.openai.com/v1', pdfInput: 'file' as const }
const A = { provider: 'anthropic' as const, apiKeyEnv: 'ANTHROPIC_API_KEY' }
const m = (id: string, base: Partial<CatalogModel>, pricing?: [number, number], releasedAt?: string, extra: Partial<CatalogModel> = {}): CatalogModel => ({
  ...(base as CatalogModel),
  id, label: id, note: '', vision: true, costTier: '中', allowedSlots: [...MODEL_SLOTS], userSelectable: true, enabled: true, builtin: false, sortOrder: 500,
  pricing: pricing ? { input: pricing[0], output: pricing[1] } : undefined, releasedAt, ...extra,
})
const CATALOG: CatalogModel[] = [
  m('gemini-3.7-flash', G, [0.75, 3.75], '2026-08-13T00:00:00.000Z'),
  m('gemini-3.6-flash', G, [0.75, 3.75], '2026-07-21T00:00:00.000Z'),
  m('gemini-3.8-flash', G, [0.825, 4.125], '2026-09-02T00:00:00.000Z'),
  m('gemini-3.8-flash-lite', G, [0.3, 2.5], '2026-09-02T00:00:00.000Z'),
  m('gemini-4-hydrogen', G, [1.5, 7.5], '2026-11-12T00:00:00.000Z'),
  m('gemini-flash-latest', G),
  m('gpt-5.4', O, [2.5, 15], '2026-03-05T00:00:00.000Z'),
  m('gpt-5.5', O, [5, 30], '2026-04-24T00:00:00.000Z'),
  m('gpt-6-sol', O, [2, 10], '2026-09-22T00:00:00.000Z'),
  m('gpt-6.2-sol', O, [2, 10], '2026-11-17T00:00:00.000Z'),
  m('gpt-6.2-sol-healthcare', O, [2, 10], '2026-11-30T00:00:00.000Z'),
  m('gpt-6.2-sol-mini', O, [1.5, 8], '2026-11-24T00:00:00.000Z'), // newer than Sol and inside the band: still a step down
  m('gpt-6.1-terra', O, [1, 5], '2026-10-26T00:00:00.000Z'),
  m('gpt-6-luna', O, [0.1, 0.5], '2026-09-22T00:00:00.000Z'),
  m('gpt-6.2-astra', O, [8, 40], '2026-11-17T00:00:00.000Z'),
  m('claude-sonnet-4-6', A, [3, 15], '2026-02-17T00:00:00.000Z'),
  m('claude-sonnet-5', A, [3, 15], '2026-06-30T00:00:00.000Z'),
  m('claude-sonnet-5-5', A, [2, 10], '2026-09-28T00:00:00.000Z'),
  m('claude-opus-5-5', A, [4, 20], '2026-09-22T00:00:00.000Z'),
  m('claude-haiku-4-5', A, [1, 5], '2025-10-15T00:00:00.000Z'),
  m('claude-haiku-5-5', A, [0.1, 0.5], '2026-10-07T00:00:00.000Z'),
]
const ON: UpgradeConfig = { enabled: true, slots: { turn: 'auto', classify: 'auto', forensics: 'auto', screening: 'propose' }, maxPriceRatio: DEFAULT_PRICE_RATIO }
const usable = () => true
const ids = (cs: { id: string }[]) => cs.map((c) => c.id)

describe('the switch', () => {
  it('no row, or a row that does not say so plainly, is off; a mode is one of three words or off', () => {
    expect(parseUpgradeConfig(null).enabled).toBe(false)
    expect(parseUpgradeConfig({ enabled: 'true' }).enabled).toBe(false)
    expect(Object.values(parseUpgradeConfig(null).slots)).toEqual(['off', 'off', 'off', 'off'])
    const c = parseUpgradeConfig({ enabled: true, slots: { turn: 'auto', screening: 'propose', classify: 'yes', forensics: 'off' }, max_price_ratio: 9 })
    expect(c).toEqual({ enabled: true, slots: { turn: 'auto', screening: 'propose', classify: 'off', forensics: 'off' }, maxPriceRatio: 1.5 })
    expect(parseUpgradeConfig({ enabled: true, max_price_ratio: 0.2 }).maxPriceRatio).toBe(1) // never below "not dearer"
    expect(parseUpgradeConfig({ enabled: true }).maxPriceRatio).toBe(1.15)
  })
  it('as shipped: three slots move by themselves, the screening score only proposes', () => {
    const mig = read('supabase/migrations/20261209_model_auto_upgrade.sql')
    expect(mig).toContain(`'{"enabled": true, "slots": {"turn": "auto", "classify": "auto", "forensics": "auto", "screening": "propose"}, "max_price_ratio": 1.15}'::jsonb`)
    expect(mig).toContain('on conflict (key) do nothing')
  })
  it('switched off, nothing is planned', () => {
    const p = planSlot('turn', 'gemini-3.7-flash', CATALOG, { ...ON, enabled: false }, { usable })
    expect(p.mode).toBe('off'); expect(p.toTry).toEqual([])
  })
})

describe('planSlot — same kind, same tier, newest', () => {
  it('turn: the next version on the line, 10% dearer, is inside the tier', () => {
    const p = planSlot('turn', 'gemini-3.7-flash', CATALOG, ON, { usable })
    expect(ids(p.toTry)).toEqual(['gemini-3.8-flash'])
    expect(p.toTry[0]).toMatchObject({ basis: 'same_line', verdict: 'eligible' })
    expect(p.toTry[0].priceRatio).toBeCloseTo(1.1, 5)
    // The renamed Gemini 4 line costs twice as much: neither tried nor listed as a near miss.
    expect(ids(p.candidates)).toEqual(['gemini-3.8-flash'])
  })
  it('a dearer newer version is listed with the reason and not tried', () => {
    const p = planSlot('turn', 'gemini-3.7-flash', CATALOG, { ...ON, maxPriceRatio: 1.05 }, { usable })
    expect(p.candidates[0]).toMatchObject({ id: 'gemini-3.8-flash', verdict: 'pricier' })
    expect(p.toTry).toEqual([])
  })
  it('a model with no price is never "the same tier"', () => {
    const cat = CATALOG.map((x) => (x.id === 'gemini-3.8-flash' ? { ...x, pricing: undefined } : x))
    const p = planSlot('turn', 'gemini-3.7-flash', cat, ON, { usable })
    expect(p.candidates[0]).toMatchObject({ id: 'gemini-3.8-flash', verdict: 'no_price' })
    expect(p.toTry).toEqual([])
    // …and neither is anything when the current model itself has no price to compare with.
    const cat2 = CATALOG.map((x) => (x.id === 'gemini-3.7-flash' ? { ...x, pricing: undefined } : x))
    expect(planSlot('turn', 'gemini-3.7-flash', cat2, ON, { usable }).toTry).toEqual([])
  })
  it('classify and forensics: newest version first, cheaper is fine on the same line', () => {
    const c = planSlot('classify', 'claude-sonnet-4-6', CATALOG, ON, { usable })
    expect(ids(c.toTry)).toEqual(['claude-sonnet-5-5', 'claude-sonnet-5'])
    const f = planSlot('forensics', 'claude-haiku-4-5', CATALOG, ON, { usable })
    expect(ids(f.toTry)).toEqual(['claude-haiku-5-5'])
    expect(f.toTry[0].priceRatio).toBeCloseTo(0.1, 5)
  })
  it('screening on a renamed line: the dearer same-line model is out; the newest in-tier line is a proposal, never the cheap tiers or the one-trade variant', () => {
    const p = planSlot('screening', 'gpt-5.4', CATALOG, ON, { usable })
    expect(p.candidates.find((c) => c.id === 'gpt-5.5')).toMatchObject({ basis: 'same_line', verdict: 'pricier' })
    expect(ids(p.toTry)).toEqual(['gpt-6.2-sol'])
    expect(p.toTry[0].basis).toBe('same_vendor')
    const listed = ids(p.candidates)
    for (const no of ['gpt-6-sol', 'gpt-6.1-terra', 'gpt-6-luna', 'gpt-6.2-astra', 'gpt-6.2-sol-healthcare', 'gpt-6.2-sol-mini']) expect(listed, no).not.toContain(no)
  })
  it('a smaller tier is not an upgrade, however new and however well priced', () => {
    expect(isSmallerTier('gemini-3.7-flash', 'gemini-3.9-flash-lite')).toBe(true)
    expect(isSmallerTier('gpt-5.4', 'gpt-6.2-sol-mini')).toBe(true)
    expect(isSmallerTier('gpt-5.4-mini', 'gpt-6-mini')).toBe(false) // already on that tier
    expect(isSmallerTier('gpt-5.4', 'gemini-4-hydrogen')).toBe(false) // "gemini" is not "mini"
    expect(isSmallerTier('gemini-3.1-flash-lite', 'gemini-3.8-flash')).toBe(false) // a step up is the price band's business
    // Flash-lite is newer than 3.7 Flash and costs two thirds of it; with 3.8 Flash out of the way it is still not offered.
    const p = planSlot('turn', 'gemini-3.7-flash', CATALOG, { ...ON, maxPriceRatio: 1.05 }, { usable })
    expect(ids(p.candidates)).toEqual(['gemini-3.8-flash'])
    expect(p.toTry).toEqual([])
  })
  it('a same-vendor model is only ever proposed, whatever the slot says; a same-line model follows the slot', () => {
    const turnLike = planSlot('screening', 'gpt-5.4', CATALOG, { ...ON, slots: { ...ON.slots, screening: 'auto' } }, { usable })
    expect(decide(turnLike, turnLike.toTry[0])).toBe('propose')
    const t = planSlot('turn', 'gemini-3.7-flash', CATALOG, ON, { usable })
    expect(decide(t, t.toTry[0])).toBe('switch')
    const tp = planSlot('turn', 'gemini-3.7-flash', CATALOG, { ...ON, slots: { ...ON.slots, turn: 'propose' } }, { usable })
    expect(decide(tp, tp.toTry[0])).toBe('propose')
  })
  it('never another vendor, never another host, never a model that is not usable', () => {
    const p = planSlot('classify', 'claude-sonnet-4-6', CATALOG, ON, { usable })
    expect(ids(p.candidates).every((id) => id.startsWith('claude-'))).toBe(true)
    const moved = CATALOG.map((x) => (x.id === 'gemini-3.8-flash' ? { ...x, baseUrl: 'https://example.invalid/v1' } : x))
    expect(planSlot('turn', 'gemini-3.7-flash', moved, ON, { usable }).candidates).toEqual([])
    expect(planSlot('turn', 'gemini-3.7-flash', CATALOG, ON, { usable: (x) => x.id !== 'gemini-3.8-flash' }).candidates).toEqual([])
  })
  it('a document slot keeps the way PDFs are sent; the turn slot keeps reading images', () => {
    const textPdf = CATALOG.map((x) => (x.id === 'gpt-6.2-sol' ? { ...x, pdfInput: 'text' as const } : x))
    const s = planSlot('screening', 'gpt-5.4', textPdf, ON, { usable })
    expect(s.candidates.find((c) => c.id === 'gpt-6.2-sol')?.verdict).toBe('documents')
    expect(s.toTry).toEqual([])
    const blind = CATALOG.map((x) => (x.id === 'gemini-3.8-flash' ? { ...x, vision: false } : x))
    expect(planSlot('turn', 'gemini-3.7-flash', blind, ON, { usable }).candidates[0].verdict).toBe('documents')
  })
  it('what an admin declined, and what was switched to and taken back, is not offered again', () => {
    const d = planSlot('turn', 'gemini-3.7-flash', CATALOG, ON, { usable, declined: new Set(['turn:gemini-3.8-flash']) })
    expect(d.candidates[0].verdict).toBe('declined'); expect(d.toTry).toEqual([])
    const r = planSlot('classify', 'claude-sonnet-4-6', CATALOG, ON, { usable, rolledBack: new Set(['classify:claude-sonnet-5-5']) })
    expect(r.candidates[0]).toMatchObject({ id: 'claude-sonnet-5-5', verdict: 'rolled_back' })
    expect(ids(r.toTry)).toEqual(['claude-sonnet-5']) // the next one down, still newer than the current
    // The same model on another slot is unaffected.
    expect(planSlot('turn', 'gemini-3.7-flash', CATALOG, ON, { usable, declined: new Set(['classify:gemini-3.8-flash']) }).toTry).toHaveLength(1)
  })
  it('the 15% does not compound past the 费用档: a step that crosses into the next tier up is refused, a step down is fine', () => {
    // Output $5.60 → $6.10 is 9% dearer and crosses the 低 / 中 line at $6.
    const creep = [m('gemini-3.9-flash', G, [1.1, 5.6], '2026-12-01T00:00:00.000Z'), m('gemini-3.10-flash', G, [1.2, 6.1], '2027-01-10T00:00:00.000Z')]
    const p = planSlot('turn', 'gemini-3.9-flash', creep, ON, { usable })
    expect(p.candidates[0]).toMatchObject({ id: 'gemini-3.10-flash', verdict: 'higher_tier' })
    expect(p.candidates[0].priceRatio).toBeLessThan(1.15)
    expect(p.toTry).toEqual([])
    // The same step inside one tier is taken; a newer model in a lower tier on the same line is too.
    expect(planSlot('turn', 'gemini-3.7-flash', CATALOG, ON, { usable }).toTry[0].verdict).toBe('eligible')
    const down = [m('claude-sonnet-5-5', A, [2, 10]), m('claude-sonnet-6', A, [1, 5], '2027-03-01T00:00:00.000Z')]
    expect(planSlot('classify', 'claude-sonnet-5-5', down, ON, { usable }).toTry[0]).toMatchObject({ id: 'claude-sonnet-6', verdict: 'eligible' })
    // On a renamed line it is not even listed.
    const renamed = [m('gpt-5.4', O, [5, 19], '2026-03-05T00:00:00.000Z'), m('gpt-7-sol', O, [5, 21], '2027-02-01T00:00:00.000Z')]
    expect(planSlot('screening', 'gpt-5.4', renamed, ON, { usable }).candidates).toEqual([])
  })
  it('price ratio is the worse of input and output', () => {
    expect(priceRatio({ input: 1, output: 10 }, { input: 2, output: 5 })).toBe(2)
    expect(priceRatio({ input: 1, output: 1 }, { input: 0, output: 1 })).toBe(Infinity)
  })
})

describe('the trial', () => {
  it('uses each slot\'s real parameters', () => {
    const turn = read('app/api/agent/turn/route.ts')
    expect(turn).toContain(`const TURN_REASONING_EFFORT: 'low' | 'medium' | 'high' | undefined = '${TRIAL_TURN_REASONING}'`)
    expect(turn).toContain("maxTokens: m.provider === 'openai-compat' ? 4000 : 2500,")
    expect(turn).toContain('temperature: 0.4,')
    expect(turn).toContain("jsonMode: m.provider === 'openai-compat',")
    expect(trialCall('turn', { provider: 'openai-compat' })).toMatchObject({ stream: true, params: { maxTokens: 4000, temperature: 0.4, jsonMode: true, reasoningEffort: 'low' } })
    expect(trialCall('turn', { provider: 'anthropic' })).toMatchObject({ params: { maxTokens: 2500, jsonMode: false } })

    const classify = read('app/api/classify-files/route.ts')
    expect(classify).toMatch(/maxTokens: 2500,[^\n]*\n\s+jsonMode: true,/)
    expect(trialCall('classify', { provider: 'anthropic' })).toMatchObject({ stream: false, params: { maxTokens: 2500, jsonMode: true } })

    const ocr = read('lib/forensics/image-ocr.ts')
    expect(ocr).toContain('maxTokens: 4000,'); expect(ocr).toContain('prefillJson: true,')
    expect(trialCall('forensics', { provider: 'anthropic' })).toMatchObject({ stream: false, params: { maxTokens: 4000, prefillJson: true } })

    const score = read('app/api/screen-score/route.ts')
    expect(score).toContain('const CLAUDE_MAX_TOKENS = 6000'); expect(score).toContain('const CLAUDE_TEMPERATURE = 0')
    expect(score).toContain('streamed = await llmChatStream({')
    expect(trialCall('screening', { provider: 'openai-compat' })).toMatchObject({ stream: true, params: { maxTokens: 6000, temperature: 0, jsonMode: true } })
  })
  it('a model that refuses the thinking setting fails the turn trial: the route\'s retry-without-it is not mirrored', () => {
    const src = read('lib/models/trial.ts')
    expect(src).not.toContain('LlmHttpError')
    expect(src).toContain("meta: { userId: actorId, slot: 'test', source: `model-upgrade/trial:${slot}${i === 0 ? '' : ':tight'}` }") // never counted as the slot's own traffic
  })
  it('document answers are checked value by value, by code', () => {
    const good = JSON.stringify({ employer: 'Maple Test Foods Ltd', net_pay: 2468.13, pay_date: '2026-11-27', monthly_rent: 2150, lease_start: '2027-02-01' })
    expect(checkDocumentAnswer(good)).toBeNull()
    expect(checkDocumentAnswer('```json\n' + good + '\n```')).toBeNull()
    expect(checkDocumentAnswer(good.replace('2468.13', '"$2,468.13"'))).toBeNull()
    expect(checkDocumentAnswer(good.replace('2468.13', '3105.4'))).toBe('misread: net_pay') // the gross figure printed just above
    expect(checkDocumentAnswer(good.replace('2027-02-01', '2027-01-02'))).toBe('misread: lease_start')
    expect(checkDocumentAnswer(good.replace('Maple Test Foods Ltd', 'Maple Foods'))).toBe('misread: employer')
    expect(checkDocumentAnswer('I could not open the PDF.')).toBe('the answer is not a JSON object')
    expect(TRIAL_EXPECTED).toEqual({ employer: 'MAPLE TEST FOODS', net_pay: 2468.13, pay_date: '2026-11-27', monthly_rent: 2150, lease_start: '2027-02-01' })
  })
  it('the two documents are the generated ones, and what is printed on them is what is expected', () => {
    const gen = read('scripts/models/trial-fixtures.py')
    for (const line of ['EMPLOYER: MAPLE TEST FOODS LTD', 'PAY DATE: 2026-11-27', 'GROSS PAY: $3,105.40', 'NET PAY: $2,468.13', 'Monthly rent: $2,150.00', 'Lease start date: February 1, 2027']) expect(gen).toContain(line)
    const fx = read('lib/models/trialFixtures.ts')
    const png = Buffer.from(/TRIAL_STUB_PNG_BASE64 =\n {2}'([^']+)'/.exec(fx)![1], 'base64')
    expect(png.subarray(1, 4).toString('latin1')).toBe('PNG')
    const pdf = Buffer.from(/TRIAL_LETTER_PDF_BASE64 =\n {2}'([^']+)'/.exec(fx)![1], 'base64').toString('latin1')
    expect(pdf.startsWith('%PDF-1.4')).toBe(true)
    expect(pdf).toContain('(Monthly rent: $2,150.00) Tj')
    expect(pdf).toContain('(Lease start date: February 1, 2027) Tj')
  })
  it('the turn answer must be the JSON contract, in Chinese, with the sum done', () => {
    expect(checkTurnAnswer('{"reply":"按 1.9% 算，最多涨到 2,038 元，要提前至少 90 天书面通知。","memory_writes":[],"proposed_action":null}')).toBeNull()
    expect(checkTurnAnswer('{"reply":"最多 2040 元，提前 90 天。"}')).toContain('2038')
    expect(checkTurnAnswer('{"reply":"最多涨到 2038 元。"}')).toContain('90')
    expect(checkTurnAnswer('{"reply":"Up to 2038, with 90 days notice."}')).toContain('Chinese')
    expect(checkTurnAnswer('最多涨到 2038 元，提前 90 天。')).toBe('the answer is not a JSON object')
    expect(firstJsonObject('noise {"a": {"b": "}"}, } trailing')).toEqual({ a: { b: '}' } })
  })
  it('a candidate may be slower only within reason', () => {
    expect(latencyAcceptable('turn', 4500, 2400)).toBe(true) // 2 × or + 4 s
    expect(latencyAcceptable('turn', 6500, 2400)).toBe(false)
    expect(latencyAcceptable('classify', 17_000, 2100)).toBe(true)
    expect(latencyAcceptable('classify', 18_000, 2100)).toBe(false)
  })
})

describe('public list prices', () => {
  const TABLE = {
    data: [
      { id: 'anthropic/claude-sonnet-5.5', created: 1790618686, pricing: { prompt: '0.000002', completion: '0.00001', input_cache_read: '0.0000001', input_cache_write: '0.0000025' } },
      { id: 'anthropic/claude-sonnet-5.5:batch', created: 1790618686, pricing: { prompt: '0.000001', completion: '0.000005' } },
      { id: 'google/gemini-3.8-flash', created: 1788362056, pricing: { prompt: '0.000000825', completion: '0.000004125', input_cache_read: '0.0000000825', input_cache_write: '0.0000000416666666666667' } },
      { id: '~google/gemini-3.8-flash', pricing: { prompt: '0.00000001', completion: '0.00000001' } },
      { id: 'openai/gpt-6.2-sol', created: 1794938371, pricing: { prompt: '0.000002', completion: '0.00001' } },
      { id: 'openai/free-thing', pricing: { prompt: '0', completion: '0' } },
      { id: 'openai/half', pricing: { prompt: '0.000002' } },
      { id: 'deepseek/deepseek-v4-flash', pricing: { prompt: '0.00000044', completion: '0.00000132' } },
    ],
  }
  const table = parsePublicPriceList(TABLE)
  it('per-token strings become USD per million; variants, mirrors, free and half-priced rows are skipped', () => {
    expect(table.get('anthropic/claude-sonnet-5-5')).toEqual({ input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5, releasedAt: new Date(1790618686 * 1000).toISOString() })
    expect(table.get('google/gemini-3-8-flash')).toMatchObject({ input: 0.825, output: 4.125, cacheRead: 0.0825 })
    expect(table.get('google/gemini-3-8-flash')?.cacheWrite).toBeUndefined() // a storage rate, not a per-token write
    expect(table.has('openai/free-thing')).toBe(false); expect(table.has('openai/half')).toBe(false)
    expect([...table.keys()].some((k) => k.includes(':') || k.startsWith('~'))).toBe(false)
    expect(parsePublicPriceList(null).size).toBe(0); expect(parsePublicPriceList({ data: 'x' }).size).toBe(0)
  })
  it('only the three first-party vendors are priced from it; the catalogue id is matched dots or dashes', () => {
    expect(Object.keys(PRICED_VENDORS).sort()).toEqual(['ANTHROPIC_API_KEY', 'GEMINI_API_KEY', 'OPENAI_API_KEY'])
    expect(publicPriceKey('ANTHROPIC_API_KEY', 'claude-sonnet-5-5')).toBe('anthropic/claude-sonnet-5-5')
    expect(publicPriceKey('GEMINI_API_KEY', 'gemini-3.8-flash')).toBe('google/gemini-3-8-flash')
    expect(publicPriceKey('DEEPSEEK_API_KEY', 'deepseek-v4-flash')).toBeNull()
    expect(publicPriceKey('DASHSCOPE_API_KEY', 'deepseek-v4.1-flash')).toBeNull() // a reseller's price is its own
  })
  it('fills only what is empty, marks where it came from, and dates what it can', () => {
    const cat = [
      m('claude-sonnet-5-5', A, undefined, undefined, { note: 'Anthropic · 由「发现新模型」加入 · 自动发现 2026-10-12', costTier: '高' }),
      m('gemini-3.8-flash', G, [0.7, 3.5]), // priced by hand: the price stays, the date is added
      m('gpt-6.2-sol', O, undefined, undefined, { note: '手工加的', costTier: '高' }), // tier chosen by a person: kept
      m('deepseek-v4-flash', { provider: 'openai-compat', apiKeyEnv: 'DEEPSEEK_API_KEY', baseUrl: 'https://api.deepseek.com' }),
    ]
    const patches = pricePatches(cat, table, '2026-12-14T13:55:00.000Z')
    expect(patches.map((p) => p.id)).toEqual(['claude-sonnet-5-5', 'gemini-3.8-flash', 'gpt-6.2-sol'])
    expect(patches[0].patch).toMatchObject({ price_input_per_m: 2, price_output_per_m: 10, price_source: 'public:openrouter 2026-12-14', cost_tier: '中' })
    expect(patches[1]).toMatchObject({ priced: false }); expect(Object.keys(patches[1].patch)).toEqual(['released_at'])
    expect(patches[2].patch).not.toHaveProperty('cost_tier')
    const after = withPatches(cat, patches)
    expect(after[0]).toMatchObject({ pricing: { input: 2, output: 10 }, priceSource: 'public:openrouter 2026-12-14', costTier: '中' })
    expect(after[1].pricing).toEqual({ input: 0.7, output: 3.5 })
    expect(after[3].pricing).toBeUndefined()
    expect(priceSourceMark('2026-12-14T13:55:00.000Z')).toBe('public:openrouter 2026-12-14')
  })
  it('2026-12-10: a price that came from the table follows the table; a typed price and an unchanged one do not move', () => {
    const mark = 'public:openrouter 2026-12-10'
    const cat = [
      // filled from the table at the introductory price; the table now carries another figure
      m('gemini-3.8-flash', G, [0.4, 2], '2026-09-02T00:00:00.000Z', { priceSource: mark, note: 'Google · 由「发现新模型」加入 · 自动发现 2026-10-12', costTier: '低' }),
      // filled from the table and still what the table says (cache prices included): nothing to write
      m('claude-sonnet-5-5', A, undefined, '2026-09-29T00:00:00.000Z', { pricing: { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 }, priceSource: mark }),
      // typed by an admin (no mark): never touched, whatever the table says
      m('gpt-6.2-sol', O, [9, 9], '2026-11-17T00:00:00.000Z'),
    ]
    const patches = pricePatches(cat, table, '2027-01-04T13:55:00.000Z')
    expect(patches.map((p) => p.id)).toEqual(['gemini-3.8-flash'])
    expect(patches[0]).toMatchObject({ priced: false, repriced: { was: { input: 0.4, output: 2 }, now: { input: 0.825, output: 4.125 } } })
    expect(patches[0].patch).toMatchObject({ price_input_per_m: 0.825, price_output_per_m: 4.125, price_cache_read_per_m: 0.0825, price_cache_write_per_m: null, price_source: 'public:openrouter 2027-01-04' })
    expect(patches[0].patch).toMatchObject({ cost_tier: '低' }) // the label was the discovery's guess, so it follows the price ($4.125 is still 低)
    expect(repricedLine(patches[0])).toBe('gemini-3.8-flash $0.4 / $2 → $0.825 / $4.125')
    const after = withPatches(cat, patches)
    expect(after[0]).toMatchObject({ pricing: { input: 0.825, output: 4.125, cacheRead: 0.0825 }, priceSource: 'public:openrouter 2027-01-04' })
    expect(after[2].pricing).toEqual({ input: 9, output: 9 })
    // the column holds four decimals: a figure that differs only past that is the same price
    const fine = pricePatches([m('claude-sonnet-5-5', A, undefined, '2026-09-29T00:00:00.000Z', { pricing: { input: 2, output: 10, cacheRead: 0.10004, cacheWrite: 2.5 }, priceSource: mark })], table, '2027-01-04T13:55:00.000Z')
    expect(fine).toEqual([])
    // a cache price alone is corrected without being reported as a price change
    const cacheOnly = pricePatches([m('claude-sonnet-5-5', A, undefined, '2026-09-29T00:00:00.000Z', { pricing: { input: 2, output: 10, cacheRead: 0.2, cacheWrite: 2.5 }, priceSource: mark })], table, '2027-01-04T13:55:00.000Z')
    expect(cacheOnly).toHaveLength(1)
    expect(cacheOnly[0].repriced).toBeUndefined(); expect(cacheOnly[0].priced).toBe(false)
    expect(cacheOnly[0].patch).toMatchObject({ price_cache_read_per_m: 0.1 })
    // the report names what moved, and the weekly email and the back office both say so
    const src = read('lib/models/autoUpgrade.ts')
    expect(src).toContain("const fromPublicTable = (m: CatalogModel) => !!m.pricing && /^public:/.test(m.priceSource || '')")
    expect(src).toContain('if (p.repriced) report.prices.updated.push(repricedLine(p))')
    expect(src).toContain('个模型的单价跟着价目表变了')
    expect(read('components/admin/ModelUpgradePanel.tsx')).toContain('report.prices.updated')
  })
  it('an unreadable table is "not read", never "no prices"; the request carries no key', () => {
    const src = read('lib/models/publicPrices.ts')
    expect(src).toContain('if (!res.ok) return null')
    expect(src).toContain('return map.size ? map : null')
    expect(src).not.toMatch(/authorization|bearer|process\.env|headers: \{[^}]*key/i)
    expect(read('lib/models/autoUpgrade.ts')).toContain('if (table) {')
  })
  it('the tier label follows the price, and the name guess no longer calls every Gemini model cheap', () => {
    expect(tierFromPricing({ output: 4.125 })).toBe('低'); expect(tierFromPricing({ output: 5 })).toBe('低')
    expect(tierFromPricing({ output: 7.5 })).toBe('中'); expect(tierFromPricing({ output: 15 })).toBe('中')
    expect(tierFromPricing({ output: 20 })).toBe('高'); expect(tierFromPricing({ output: 40 })).toBe('高')
    expect(inferDefaults('GEMINI_API_KEY', 'gemini-4-neon').costTier).toBe('中') // was 低: ge-"mini"
    expect(inferDefaults('GEMINI_API_KEY', 'gemini-2.5-pro').costTier).toBe('高')
    expect(inferDefaults('GEMINI_API_KEY', 'gemini-3.8-flash').costTier).toBe('低')
    expect(inferDefaults('OPENAI_API_KEY', 'gpt-5.4-mini').costTier).toBe('低')
    expect(inferDefaults('ANTHROPIC_API_KEY', 'claude-fable-5-2').costTier).toBe('高')
  })
})

describe('after a switch', () => {
  it('taken back only on clear evidence: enough calls, 30% failing, and 20 points worse than before', () => {
    expect(shouldRollBack({ calls: 7, failures: 7 }, { calls: 100, failures: 0 })).toBe(false) // too few calls
    expect(shouldRollBack({ calls: 20, failures: 5 }, { calls: 100, failures: 7 })).toBe(false) // 25%
    expect(shouldRollBack({ calls: 20, failures: 6 }, { calls: 100, failures: 7 })).toBe(true) // 30% vs 7%
    expect(shouldRollBack({ calls: 20, failures: 7 }, { calls: 100, failures: 20 })).toBe(false) // 35% vs 20%: not 20 points worse
    expect(shouldRollBack({ calls: 20, failures: 8 }, { calls: 100, failures: 20 })).toBe(true)
    expect(shouldRollBack({ calls: 10, failures: 3 }, { calls: 3, failures: 3 })).toBe(true) // too little history counts as none
  })
  it('the watch only undoes what the job did by itself, counts real slot traffic, and unreadable usage is not evidence', () => {
    const src = read('lib/models/autoUpgrade.ts')
    expect(src).toContain(".eq('status', 'applied').eq('applied_by', 'auto').gte('decided_at', since)")
    expect(src).toContain("if (!row.decided_at || defaults.values[row.slot] !== row.to_model) continue")
    // The switch is the off switch for both halves; a slot taken off `auto` is left to the admin.
    const watch = src.slice(src.indexOf('export async function watchRecentSwitches'), src.indexOf('// ── Email'))
    expect(watch).toContain('if (!cfg.enabled) return out')
    expect(watch).toContain("if (cfg.slots[row.slot] !== 'auto') continue")
    expect(watch.indexOf('if (!cfg.enabled) return out')).toBeLessThan(watch.indexOf('revertChange('))
    expect(src).toContain('if (!after || !before || !shouldRollBack(after, before)) continue')
    expect(src).toContain(".eq('slot', slot).eq('model', model)")
  })
})

describe('the job', () => {
  const src = read('lib/models/autoUpgrade.ts')
  it('writes one slot at a time behind a lock, and only when the slot still holds what was compared', () => {
    expect(src).toContain('if (sanitize(value, catalog)[slot] !== expectFrom) return false')
    expect(src).toContain('if (!modelUsableForSlot(findModel(to, catalog), slot)) return false')
    expect(src).toContain(".eq('updated_at', data.updated_at as string)")
    // Trials side by side, writes in a plain loop: the four slots share one config row.
    expect(src.indexOf('const tried = await Promise.all(MODEL_SLOTS.map(')).toBeGreaterThan(0)
    expect(src.indexOf('for (const { plan, out, passed } of tried) {')).toBeGreaterThan(src.indexOf('const tried = await Promise.all('))
  })
  it('the current default is tried first, and its failure stops the slot for this run', () => {
    expect(src).toContain('out.baseline = await runTrial(slot, currentDef, actorId)')
    expect(src).toContain("if (!out.baseline.ok) { out.note = 'baseline_failed'; return { plan, out, passed: null } }")
    expect(src).toContain('if (!latencyAcceptable(slot, row.trial.latencyMs, out.baseline.latencyMs)) { row.slow = true; continue }')
  })
  it('a dry run writes nothing', () => {
    expect(src).toContain('if (dryRun) continue')
    expect(src).toContain('if (dryRun) {\n      catalog = withPatches(catalog, patches)')
    expect(src).toContain('if (!r.enabled || r.dry_run) return 0')
  })
  it('never upserts a catalogue row and never touches a user\'s own pick', () => {
    expect(src).not.toContain(".from('model_catalog').upsert")
    expect(src).not.toContain('user_model_preferences')
  })
  it('routes: the scheduled one takes the cron secret only; the admin one checks the admin group', () => {
    const cron = read('app/api/cron/model-upgrade/route.ts')
    expect(cron).toContain('if (!secret || !given || !(await secretMatches(given, secret))) return NextResponse.json({ error: \'Authentication required\' }, { status: 401 })')
    expect(cron).not.toContain('authorization')
    expect(cron).toContain("if (body.task === 'upgrade') {")
    const adminRoute = read('app/api/admin/model-upgrade/route.ts')
    expect(adminRoute).toContain("const { data: isAdmin } = await sb.rpc('is_stayloop_admin')")
    expect(adminRoute).toContain("if (!isAdmin) return NextResponse.json({ error: 'forbidden' }, { status: 403 })")
    expect(adminRoute).toContain("dryRun: body.action === 'check'")
    const audit = read('scripts/route-audit.mjs')
    expect(audit).toContain('/api/admin/model-upgrade'); expect(audit).toContain('/api/cron/model-upgrade')
  })
  it('the migration: server-written log readable by admins only, one open proposal per slot, two jobs', () => {
    const mig = read('supabase/migrations/20261209_model_auto_upgrade.sql')
    expect(mig).toContain('alter table public.model_default_changes enable row level security;')
    expect(mig).toContain('revoke all on table public.model_default_changes from public, anon, authenticated;')
    expect(mig).toContain('grant select on table public.model_default_changes to authenticated;')
    expect(mig).toContain('for select to authenticated using (public.is_stayloop_admin());')
    expect(mig).not.toMatch(/for (insert|update|delete|all)/i)
    expect(mig).toContain("on public.model_default_changes (slot) where status = 'proposed'")
    expect(mig).toContain("'model-upgrade-weekly',\n  '55 13 * * 1'")
    expect(mig).toContain("'model-upgrade-watch',\n  '5 14 * * *'")
    expect(mig.indexOf("select cron.unschedule('model-upgrade-weekly')")).toBeLessThan(mig.indexOf("select cron.schedule(\n  'model-upgrade-weekly'"))
    // After the weekly discovery (13:40), so this week's new models are already in the catalogue.
    expect(read('supabase/migrations/20261012_model_discover_weekly.sql')).toContain("'40 13 * * 1'")
    expect(read('scripts/e2e/db-matrix.sql')).toContain("'model-discover-weekly','model-upgrade-weekly','model-upgrade-watch'")
  })
})

describe('what the admin reads', () => {
  const base: SlotOutcome = { slot: 'turn', mode: 'auto', current: 'gemini-3.7-flash', currentLabel: 'Gemini 3.7 Flash', currentPricing: { input: 0.75, output: 3.75 }, result: 'none', candidates: [] }
  const cand = { id: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash', basis: 'same_line' as const, verdict: 'eligible' as const, priceRatio: 1.1, pricing: { input: 0.825, output: 4.125 }, trial: { ok: true, latencyMs: 2816 } }
  it('says what happened and why, in one sentence per slot', () => {
    expect(outcomeText(base, 'zh')).toBe('Gemini 3.7 Flash（$0.75 / $3.75） · 这条型号线上没有更新的版本')
    const sw: SlotOutcome = { ...base, result: 'switched', to: cand.id, baseline: { ok: true, latencyMs: 2367 }, candidates: [cand] }
    expect(outcomeText(sw, 'zh')).toBe('已换成 Gemini 3.8 Flash（$0.825 / $4.125，比现用的贵 10%，在同档的范围内；验收 2816 ms，现用的 2367 ms）· 原来是 Gemini 3.7 Flash（$0.75 / $3.75）')
    expect(outcomeText(sw, 'zh', true)).toContain('会换成 Gemini 3.8 Flash') // a check changes nothing and says so
    const failed: SlotOutcome = { ...base, baseline: { ok: true, latencyMs: 2000 }, candidates: [{ ...cand, trial: { ok: false, latencyMs: 900, error: 'misread: net_pay' } }] }
    expect(outcomeText(failed, 'zh')).toContain('没有换：Gemini 3.8 Flash 验收没过（misread: net_pay）')
    expect(outcomeText({ ...base, note: 'baseline_failed', baseline: { ok: false, latencyMs: 1, error: 'llm http 503' }, candidates: [cand] }, 'zh')).toContain('现用的模型这次自己没通过验收（llm http 503）')
    expect(outcomeText({ ...base, candidates: [{ ...cand, verdict: 'no_price', priceRatio: undefined, pricing: undefined, trial: undefined }] }, 'zh')).toContain('查不到单价，没法判断是不是同档')
    const en = outcomeText(sw, 'en')
    expect(en).toContain('switched to Gemini 3.8 Flash'); expect(en).not.toMatch(/[一-鿿]/)
  })
  it('the panel sits under the slot defaults, says the rule, and marks public prices as unverified', () => {
    const page = read('app/admin/models/page.tsx')
    expect(page).toContain('<ModelUpgradePanel zh={zh} catalog={catalog} values={savedValues} onChanged={load} />')
    expect(page.indexOf('<ModelUpgradePanel')).toBeLessThan(page.indexOf('data-testid="catalogue-head"'))
    expect(page).toContain("price_source: num(f.price_in) === null || num(f.price_out) === null ? null : f.price_source,")
    expect(page).toContain("{zh ? '待核对' : 'unverified'}")
    expect(page).toContain('data-testid="price-source-note"')
    expect(page.match(/price_source: null \}\)\}/g)?.length).toBeGreaterThanOrEqual(4) // typing any of the four prices clears the mark
    const panel = read('components/admin/ModelUpgradePanel.tsx')
    for (const t of ['model-upgrade-enabled', 'model-upgrade-rules', 'model-upgrade-proposals', 'model-upgrade-history', 'model-upgrade-check', 'model-upgrade-run', 'model-upgrade-report']) expect(panel).toContain(`data-testid="${t}"`)
    expect(panel).toContain('单价查不到、或比现用的贵 15% 以上的不换，也不会换进更高一档的费用档')
    expect(panel).toContain('厂商换了型号线名字的，只提议、不自动换')
    expect(panel).toContain('const canRevert = (r: Row) => r.status === \'applied\' && values[r.slot] === r.to_model')
    expect(panel).not.toMatch(/window\.(confirm|alert)|[^.]confirm\(/)
    // The panel is a client component: it may import the pure rules, never the server job.
    expect(panel).not.toContain("@/lib/models/autoUpgrade'"); expect(panel).not.toContain("@/lib/models/trial'")
    expect(read('lib/models/upgradePlan.ts')).not.toMatch(/from '@\/lib\/(llmChat|email)'|from '\.\/(trial|autoUpgrade)'/)
  })
})
