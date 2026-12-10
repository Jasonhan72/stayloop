// Claude models that think by default (2026-12-10).
//
// What went wrong: the forensics slot was switched to Claude Haiku 5.5 by the weekly upgrade. That
// model thinks before it answers unless told otherwise, the thinking counts against `max_tokens`, and
// llmChat sent the call sites' limits unchanged — limits set for a model that does not think. In the
// hour it was the default, 13 of 54 answers (all from test scoring) stopped at the limit; the
// credit-report verdict could not be parsed, and a forged report no longer capped the tier. Every
// such call was recorded as a success.
//
// What holds now, and what these tests pin:
//   1. a call site's `maxTokens` is room for the ANSWER: on a model that thinks by default llmChat
//      adds room for thinking and asks for low effort; other models get the same request as before;
//   2. an answer that still stops at the limit is asked for once more with thinking off, where the
//      model can do that; nothing visible at all is an error, never an empty success;
//   3. the weekly trial also runs each document slot at its tightest call site's limit, and a cut-off
//      answer fails it;
//   4. how an answer ended is recorded, and the daily watch counts cut-off answers as failures.
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LlmTruncatedError, THINKING_ALLOWANCE, anthropicThinkingPlan, llmChat } from '@/lib/llmChat'
import { thinkingOffSetting, thinksByDefault, type CatalogModel, type ModelDef, type ModelSlot } from '@/lib/modelConfig'
import { CUT_OFF, NEEDED_RETRY, TIGHTEST_CALL, TRIAL_EXPECTED, runTrial, trialCall, trialCalls } from '@/lib/models/trial'

const read = (p: string) => readFileSync(p, 'utf8')

const claude = (id: string): ModelDef => ({ id, label: id, note: '', provider: 'anthropic', apiKeyEnv: 'ANTHROPIC_API_KEY', vision: true, costTier: '低', allowedSlots: ['turn', 'screening', 'classify', 'forensics'] })

type Reply = { status?: number; body: unknown }
/** fetch answers with the queued replies in order; a call past the end fails the test. */
function queueFetch(replies: Reply[]) {
  const bodies: Record<string, any>[] = []
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
    const reply = replies[bodies.length]
    bodies.push(JSON.parse(String(init.body)))
    if (!reply) throw new Error(`unexpected model call #${bodies.length}`)
    const status = reply.status ?? 200
    return { ok: status < 400, status, json: async () => reply.body, text: async () => JSON.stringify(reply.body) }
  }))
  return bodies
}
const answer = (text: string, stop = 'end_turn', out = 60) => ({ body: { content: [{ type: 'text', text }], stop_reason: stop, usage: { input_tokens: 100, output_tokens: out } } })
/** What a thinking model returns when the whole limit went on thinking: one empty thinking block, no text. */
const allThinking = (out: number) => ({ body: { content: [{ type: 'thinking', thinking: '', signature: 'sig' }], stop_reason: 'max_tokens', usage: { input_tokens: 100, output_tokens: out } } })

beforeEach(() => { vi.stubEnv('ANTHROPIC_API_KEY', 'test-key') })
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs() })

describe('which models think by default, and how each is told not to', () => {
  it('the Claude 5 series thinks unless told otherwise; the 4 series only when asked', () => {
    for (const id of ['claude-haiku-5-5', 'claude-sonnet-5', 'claude-sonnet-5-5', 'claude-opus-5', 'claude-opus-5-5', 'claude-fable-5', 'claude-fable-5-2', 'claude-mythos-5-2']) expect(thinksByDefault(id), id).toBe(true)
    for (const id of ['claude-haiku-4-5', 'claude-sonnet-4-6', 'claude-opus-4-8', 'claude-opus-4-7', 'gpt-5.4', 'gemini-3.8-flash']) expect(thinksByDefault(id), id).toBe(false)
  })
  it('Sonnet 5.5 takes between_tools and nothing else does; Opus 5.5 and the Fable line cannot be turned off', () => {
    expect(thinkingOffSetting('claude-sonnet-5-5')).toEqual({ type: 'between_tools' })
    for (const id of ['claude-haiku-5-5', 'claude-sonnet-5', 'claude-opus-5']) expect(thinkingOffSetting(id), id).toEqual({ type: 'disabled' })
    for (const id of ['claude-opus-5-5', 'claude-fable-5-2', 'claude-mythos-5-2', 'claude-fable-5']) expect(thinkingOffSetting(id), id).toBeNull()
    // A model that does not think has nothing to turn off: the retry never fires for it.
    for (const id of ['claude-haiku-4-5', 'claude-sonnet-4-6', 'claude-opus-4-8']) expect(thinkingOffSetting(id), id).toBeNull()
  })
})

describe('the request', () => {
  it('a model that does not think is sent exactly what it was sent before', async () => {
    const sent = queueFetch([answer('{"is_authentic": false}'), answer('"x": 1}')])
    await llmChat({ model: claude('claude-haiku-4-5'), system: 's', messages: [{ role: 'user', content: 'q' }], maxTokens: 400, jsonMode: true })
    expect(Object.keys(sent[0]).sort()).toEqual(['max_tokens', 'messages', 'model', 'system'])
    expect(sent[0].max_tokens).toBe(400)
    // … including the assistant prefill the forensics extractors rely on.
    const r = await llmChat({ model: claude('claude-haiku-4-5'), system: 's', messages: [{ role: 'user', content: 'q' }], maxTokens: 800, prefillJson: true })
    expect(sent[1].max_tokens).toBe(800)
    expect(sent[1].messages.at(-1)).toEqual({ role: 'assistant', content: '{' })
    expect(r.text).toBe('{"x": 1}')
    expect(anthropicThinkingPlan({ model: claude('claude-sonnet-4-6'), maxTokens: 2500 })).toBeNull()
  })

  it('a model that thinks by default gets the caller\'s limit plus room for thinking, at low effort, with thinking left adaptive', async () => {
    const sent = queueFetch([answer('{"is_authentic": false}')])
    await llmChat({ model: claude('claude-haiku-5-5'), system: 's', messages: [{ role: 'user', content: 'q' }], maxTokens: 400, jsonMode: true })
    expect(sent[0].max_tokens).toBe(400 + THINKING_ALLOWANCE.low)
    expect(sent[0].output_config).toEqual({ effort: 'low' })
    expect('thinking' in sent[0]).toBe(false)
    // No prefill on a model that rejects it, and no sampling parameter.
    expect(sent[0].messages.at(-1).role).toBe('user')
    expect('temperature' in sent[0]).toBe(false)
  })

  it('the allowance is real room: several times the caller\'s tightest limit, and it grows with the effort asked for', () => {
    expect(THINKING_ALLOWANCE.low).toBeGreaterThanOrEqual(4096)
    expect(THINKING_ALLOWANCE.medium).toBeGreaterThan(THINKING_ALLOWANCE.low)
    expect(THINKING_ALLOWANCE.high).toBeGreaterThan(THINKING_ALLOWANCE.medium)
    const m = claude('claude-sonnet-5-5')
    expect(anthropicThinkingPlan({ model: m, maxTokens: 1000 })).toEqual({ effort: 'low', maxTokens: 1000 + THINKING_ALLOWANCE.low })
    expect(anthropicThinkingPlan({ model: m, maxTokens: 1000, reasoningEffort: 'minimal' })?.effort).toBe('low')
    expect(anthropicThinkingPlan({ model: m, maxTokens: 1000, reasoningEffort: 'low' })?.effort).toBe('low')
    expect(anthropicThinkingPlan({ model: m, maxTokens: 1000, reasoningEffort: 'medium' })).toEqual({ effort: 'medium', maxTokens: 1000 + THINKING_ALLOWANCE.medium })
    expect(anthropicThinkingPlan({ model: m, maxTokens: 1000, reasoningEffort: 'high' })).toEqual({ effort: 'high', maxTokens: 1000 + THINKING_ALLOWANCE.high })
  })

  it('the streamed request is built by the same function', () => {
    const src = read('lib/llmChat.ts')
    expect(src).toContain('const { prefill, body } = anthropicBody(p, true)')
    expect(src).toContain('const { prefill, body } = anthropicBody(p, false, thinkingOff)')
    expect(src.match(/api\.anthropic\.com\/v1\/messages/g)?.length).toBe(2)
  })
})

describe('an answer that stops at the limit', () => {
  it('is asked for once more with thinking off, and both calls are counted', async () => {
    const sent = queueFetch([allThinking(4496), answer('{"is_authentic": false}')])
    const r = await llmChat({ model: claude('claude-haiku-5-5'), system: 's', messages: [{ role: 'user', content: 'q' }], maxTokens: 400, jsonMode: true })
    expect(sent).toHaveLength(2)
    expect('thinking' in sent[0]).toBe(false)
    expect(sent[1].thinking).toEqual({ type: 'disabled' })
    expect(sent[1].max_tokens).toBe(sent[0].max_tokens)
    expect(sent[1].output_config).toEqual({ effort: 'low' })
    expect(r).toMatchObject({ text: '{"is_authentic": false}', stopReason: 'end', retriedWithoutThinking: true })
    expect(r.usage).toMatchObject({ input_tokens: 200, output_tokens: 4556 })
  })

  it('Sonnet 5.5 is asked with between_tools', async () => {
    const sent = queueFetch([allThinking(5096), answer('{"rent": 2150}')])
    const r = await llmChat({ model: claude('claude-sonnet-5-5'), system: 's', messages: [{ role: 'user', content: 'q' }], maxTokens: 1000 })
    expect(sent[1].thinking).toEqual({ type: 'between_tools' })
    expect(r.retriedWithoutThinking).toBe(true)
  })

  it('a model that cannot stop thinking is not asked twice: nothing visible is an error, half an answer is returned as cut off', async () => {
    let sent = queueFetch([allThinking(5096)])
    await expect(llmChat({ model: claude('claude-opus-5-5'), system: 's', messages: [{ role: 'user', content: 'q' }], maxTokens: 1000 })).rejects.toBeInstanceOf(LlmTruncatedError)
    expect(sent).toHaveLength(1)
    sent = queueFetch([answer('{"rent": 21', 'max_tokens', 5096)])
    const r = await llmChat({ model: claude('claude-opus-5-5'), system: 's', messages: [{ role: 'user', content: 'q' }], maxTokens: 1000 })
    expect(sent).toHaveLength(1)
    expect(r).toMatchObject({ text: '{"rent": 21', stopReason: 'max_tokens' })
    expect(r.retriedWithoutThinking).toBeUndefined()
  })

  it('a second call that fails changes nothing: the first answer stands, or the error says nothing came back', async () => {
    queueFetch([answer('{"rent": 21', 'max_tokens', 5096), { status: 400, body: { error: { message: 'no' } } }])
    const r = await llmChat({ model: claude('claude-haiku-5-5'), system: 's', messages: [{ role: 'user', content: 'q' }], maxTokens: 1000 })
    expect(r).toMatchObject({ text: '{"rent": 21', stopReason: 'max_tokens' })
    queueFetch([allThinking(5096), { status: 529, body: { error: { message: 'overloaded' } } }])
    await expect(llmChat({ model: claude('claude-haiku-5-5'), system: 's', messages: [{ role: 'user', content: 'q' }], maxTokens: 1000 })).rejects.toBeInstanceOf(LlmTruncatedError)
  })

  it('a model that does not think is never asked twice', async () => {
    const sent = queueFetch([answer('{"rent": 21', 'max_tokens', 400)])
    const r = await llmChat({ model: claude('claude-haiku-4-5'), system: 's', messages: [{ role: 'user', content: 'q' }], maxTokens: 400 })
    expect(sent).toHaveLength(1)
    expect(r.stopReason).toBe('max_tokens')
  })
})

// ── The weekly trial ─────────────────────────────────────────────────────────
function tsFilesUnder(dir: string): string[] {
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) out.push(...tsFilesUnder(p))
    else if (/\.tsx?$/.test(name)) out.push(p)
  }
  return out
}
/** Every caller-set output limit of a slot: files that resolve the slot's model, and the number literals they pass. */
function slotLimits(slot: ModelSlot): { file: string; limit: number }[] {
  const out: { file: string; limit: number }[] = []
  for (const file of [...tsFilesUnder('app/api'), ...tsFilesUnder('lib')]) {
    if (file.startsWith('lib/models/')) continue
    const src = read(file)
    if (!src.includes(`getModel('${slot}')`)) continue
    for (const m of src.matchAll(/maxTokens:\s*(\d+)/g)) out.push({ file, limit: Number(m[1]) })
  }
  return out
}
/** The llmChat({...}) call in `src` that carries `maxTokens: <limit>`. */
function callWithLimit(src: string, limit: number): string {
  const at = src.indexOf(`maxTokens: ${limit},`)
  const from = src.lastIndexOf('llmChat({', at)
  return src.slice(from, src.indexOf('})', at))
}

describe('the trial covers the call that breaks first', () => {
  it('each document slot is also tried at the smallest limit any of its call sites uses', () => {
    const classify = slotLimits('classify'), forensics = slotLimits('forensics')
    // If a tighter call site is added, or one of these is loosened, the trial has to follow.
    expect(classify.length).toBeGreaterThanOrEqual(5)
    expect(forensics.length).toBeGreaterThanOrEqual(3)
    expect(Math.min(...classify.map((x) => x.limit))).toBe(TIGHTEST_CALL.classify!.maxTokens)
    expect(Math.min(...forensics.map((x) => x.limit))).toBe(TIGHTEST_CALL.forensics!.maxTokens)
    expect(classify.find((x) => x.limit === 1000)?.file).toBe('app/api/household/extract/route.ts')
    expect(forensics.find((x) => x.limit === 400)?.file).toBe('lib/forensics/index.ts')
  })

  it('with that call site\'s JSON flags, not the main trial\'s', () => {
    const lease = callWithLimit(read('app/api/household/extract/route.ts'), 1000)
    expect(lease).not.toMatch(/jsonMode|prefillJson/)
    expect(TIGHTEST_CALL.classify).toEqual({ maxTokens: 1000 })
    const judge = callWithLimit(read('lib/forensics/index.ts'), 400)
    expect(judge).toContain('jsonMode: true,')
    expect(judge).not.toContain('prefillJson')
    expect(TIGHTEST_CALL.forensics).toEqual({ maxTokens: 400, jsonMode: true })

    const m = { provider: 'anthropic' as const }
    const [cMain, cTight] = trialCalls('classify', m)
    expect(cMain).toEqual(trialCall('classify', m))
    expect(cTight.params.maxTokens).toBe(1000)
    expect('jsonMode' in cTight.params).toBe(false)
    const [fMain, fTight] = trialCalls('forensics', m)
    expect(fMain.params).toMatchObject({ maxTokens: 4000, prefillJson: true })
    expect(fTight.params).toMatchObject({ maxTokens: 400, jsonMode: true })
    expect('prefillJson' in fTight.params).toBe(false)
    // The same two documents and the same checked answer.
    expect(fTight.params.messages).toBe(fMain.params.messages)
    expect(fTight.check).toBe(fMain.check)
    // One caller-set limit each on the other two slots: the main trial already uses it.
    expect(trialCalls('turn', m)).toHaveLength(1)
    expect(trialCalls('screening', { provider: 'openai-compat' })).toHaveLength(1)
  })

  const good = JSON.stringify(TRIAL_EXPECTED)
  const catalogModel = (id: string) => ({ ...claude(id), enabled: true, builtin: false, userSelectable: true, sortOrder: 1 }) as unknown as CatalogModel

  it('passes when both calls read the documents and end cleanly', async () => {
    const sent = queueFetch([answer(good), answer(good)])
    const r = await runTrial('forensics', catalogModel('claude-haiku-5-5'))
    expect(r).toMatchObject({ ok: true })
    expect(sent.map((b) => b.max_tokens)).toEqual([4000 + THINKING_ALLOWANCE.low, 400 + THINKING_ALLOWANCE.low])
  })

  it('an answer cut off at the limit fails, even when the values in it are right', async () => {
    // Haiku 4.5 takes the assistant prefill on the main call: it answers from after the "{".
    queueFetch([answer(good.slice(1)), answer(good, 'max_tokens', 400)])
    const r = await runTrial('forensics', catalogModel('claude-haiku-4-5'))
    expect(r.ok).toBe(false)
    expect(r.error).toContain(CUT_OFF)
    expect(r.error).toContain('smallest limit, 400')
  })

  it('a model that only fits on the second call, with thinking off, fails: it thinks past the allowance on a five-value answer', async () => {
    queueFetch([answer(good), allThinking(4496), answer(good)])
    const r = await runTrial('forensics', catalogModel('claude-haiku-5-5'))
    expect(r.ok).toBe(false)
    expect(r.error).toContain(NEEDED_RETRY)
  })

  it('a misread at the tight limit is reported as such', async () => {
    queueFetch([answer(good), answer(good.replace('2468.13', '2468.31'))])
    const r = await runTrial('classify', catalogModel('claude-sonnet-5-5'))
    expect(r).toMatchObject({ ok: false })
    expect(r.error).toContain('misread: net_pay')
    expect(r.error).toContain('smallest limit, 1000')
  })
})

describe('a cut-off answer is on the record', () => {
  it('every call records how it ended', () => {
    const chat = read('lib/llmChat.ts')
    expect(chat).toContain('latencyMs: Date.now() - t0, ok: true, stopReason: r.stopReason, meta: p.meta })')
    expect(chat).toContain('ok: !r.streamError, error: r.streamError, stopReason: r.stopReason, meta: p.meta })')
    expect(read('lib/llmUsage.ts')).toContain("stop_reason: rec.stopReason ? String(rec.stopReason).slice(0, 40) : null,")
    const sql = read('supabase/migrations/20261210_ai_usage_stop_reason.sql')
    expect(sql).toContain('alter table public.ai_usage add column if not exists stop_reason text;')
  })

  it('the daily watch counts it as a failure of the switched model', () => {
    const src = read('lib/models/autoUpgrade.ts')
    const stats = src.slice(src.indexOf('async function callStats'), src.indexOf('export async function watchRecentSwitches'))
    expect(stats).toContain("base().eq('ok', false)")
    expect(stats).toContain("base().eq('ok', true).eq('stop_reason', 'max_tokens')")
    expect(stats).toContain('failures: (bad.count ?? 0) + (cut.count ?? 0)')
    // Unreadable usage is still not evidence.
    expect(stats).toContain('if (all.error || bad.error || cut.error) return null')
  })
})
