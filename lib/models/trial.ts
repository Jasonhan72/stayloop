// The trial a model must pass before it may become a slot default (2026-12-09).
//
// A connectivity probe ("reply OK") says the key and the URL work. It does not say the model can do the
// slot's job with the slot's parameters, and those are what break on a new model: a sampling parameter
// it rejects, a thinking setting it does not take, JSON cut off by its own reasoning, a PDF it cannot
// open. So each slot has one small task, called through the same llmChat path with the parameters the
// slot really uses, and the answer is checked by code — values read off two synthetic documents, or a
// small sum — never by another model.
//
// The CURRENT default runs the same trial first. If it fails, the trial says nothing about the candidate
// that run (the vendor is having a bad minute, or the trial itself is broken) and nothing is switched.
// A candidate must also not be much slower than the model it replaces.
//
// What a trial cannot tell: whether the new model scores an application the way the old one did. That is
// why the screening-score slot is "propose" by default (lib/models/autoUpgrade.ts).
//
// The parameters below mirror the call sites and are pinned to them by tests/modelAutoUpgrade20261209:
//   turn       app/api/agent/turn/route.ts      streamed, 0.4, json for openai-compat, reasoning 'low'
//   classify   app/api/classify-files/route.ts  jsonMode, 2500
//   forensics  lib/forensics/image-ocr.ts       prefillJson, 4000
//   screening  app/api/screen-score/route.ts    streamed, temperature 0, jsonMode, 6000
import { llmChat, llmChatStream, type ChatContentBlock, type LlmChatParams } from '@/lib/llmChat'
import type { CatalogModel, ModelSlot } from '@/lib/modelConfig'
import { TRIAL_LETTER_PDF_BASE64, TRIAL_STUB_PNG_BASE64 } from './trialFixtures'
import type { TrialResult } from './upgradePlan'

/** Must equal TURN_REASONING_EFFORT in the turn route. The trial sends it WITHOUT the route's retry-without-it:
 *  a model that refuses the setting would make every real turn two calls, one of them failed. */
export const TRIAL_TURN_REASONING = 'low' as const

/** What is printed on the two documents (scripts/models/trial-fixtures.py). */
export const TRIAL_EXPECTED = { employer: 'MAPLE TEST FOODS', net_pay: 2468.13, pay_date: '2026-11-27', monthly_rent: 2150, lease_start: '2027-02-01' } as const

const DOC_PROMPT = [
  'Two documents are attached: an image of a pay stub and a one-page PDF letter.',
  'Read both and return exactly one JSON object with these keys and nothing else:',
  '{"employer": string (as printed), "net_pay": number, "pay_date": "YYYY-MM-DD", "monthly_rent": number, "lease_start": "YYYY-MM-DD"}',
  'Numbers carry no currency sign and no thousands separator.',
].join('\n')

const TURN_SYSTEM = [
  '你是租房平台的 AI 助理。只输出一个 JSON 对象，不要 Markdown、不要别的文字：',
  '{"reply": "给用户的回答（简体中文）", "memory_writes": [], "proposed_action": null}',
  '事实：安省 2027 年的租金指导涨幅上限是 1.9%；涨租要提前至少 90 天书面通知。只按这两条事实回答。',
].join('\n')
const TURN_QUESTION = '我现在月租 2000 元。2027 年房东按指导线最多能涨到多少？要提前多少天通知？'

/** The first balanced top-level object in a model reply, fences and trailing commas tolerated — what the product's own parsers accept. */
export function firstJsonObject(raw: string): Record<string, unknown> | null {
  const t = String(raw || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```\s*$/i, '')
  const start = t.indexOf('{')
  if (start < 0) return null
  let depth = 0, inStr = false, esc = false
  for (let i = start; i < t.length; i++) {
    const ch = t[i]
    if (inStr) {
      if (esc) esc = false
      else if (ch === '\\') esc = true
      else if (ch === '"') inStr = false
      continue
    }
    if (ch === '"') inStr = true
    else if (ch === '{') depth++
    else if (ch === '}' && --depth === 0) {
      try {
        const v = JSON.parse(t.slice(start, i + 1).replace(/,(\s*[}\]])/g, '$1'))
        return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null
      } catch { return null }
    }
  }
  return null
}

const asNumber = (v: unknown): number => (typeof v === 'number' ? v : typeof v === 'string' ? Number(v.replace(/[$,\s]/g, '')) : NaN)

/** null = every value read correctly; otherwise what was wrong, for the report. */
export function checkDocumentAnswer(raw: string): string | null {
  const o = firstJsonObject(raw)
  if (!o) return 'the answer is not a JSON object'
  const wrong: string[] = []
  if (typeof o.employer !== 'string' || !o.employer.toUpperCase().includes(TRIAL_EXPECTED.employer)) wrong.push('employer')
  if (asNumber(o.net_pay) !== TRIAL_EXPECTED.net_pay) wrong.push('net_pay')
  if (o.pay_date !== TRIAL_EXPECTED.pay_date) wrong.push('pay_date')
  if (asNumber(o.monthly_rent) !== TRIAL_EXPECTED.monthly_rent) wrong.push('monthly_rent')
  if (o.lease_start !== TRIAL_EXPECTED.lease_start) wrong.push('lease_start')
  return wrong.length ? `misread: ${wrong.join(', ')}` : null
}

export function checkTurnAnswer(raw: string): string | null {
  const o = firstJsonObject(raw)
  if (!o) return 'the answer is not a JSON object'
  const reply = typeof o.reply === 'string' ? o.reply.replace(/[,，\s]/g, '') : ''
  if (!reply) return 'no "reply" string in the answer'
  if (!/[一-鿿]/.test(reply)) return 'the reply is not in Chinese'
  if (!reply.includes('2038')) return 'the reply does not give 2038 (2000 × 1.019)'
  if (!reply.includes('90')) return 'the reply does not give the 90 days'
  return null
}

function documentContent(): ChatContentBlock[] {
  return [
    { type: 'image', source: { type: 'base64', media_type: 'image/png', data: TRIAL_STUB_PNG_BASE64 } },
    { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: TRIAL_LETTER_PDF_BASE64 }, title: 'offer-letter.pdf' },
    { type: 'text', text: DOC_PROMPT },
  ]
}

type Call = { params: Omit<LlmChatParams, 'model' | 'signal' | 'meta'>; stream: boolean; check: (raw: string) => string | null; timeoutMs: number }

export function trialCall(slot: ModelSlot, model: Pick<CatalogModel, 'provider'>): Call {
  const compat = model.provider === 'openai-compat'
  const docs = { messages: [{ role: 'user' as const, content: documentContent() }], check: checkDocumentAnswer }
  switch (slot) {
    case 'turn':
      return { params: { system: TURN_SYSTEM, messages: [{ role: 'user', content: TURN_QUESTION }], maxTokens: compat ? 4000 : 2500, temperature: 0.4, jsonMode: compat, reasoningEffort: TRIAL_TURN_REASONING }, stream: true, check: checkTurnAnswer, timeoutMs: 60_000 }
    case 'classify':
      return { params: { system: 'You read rental-application documents. Output strictly the JSON schema requested. No markdown, no prose.', messages: docs.messages, maxTokens: 2500, jsonMode: true }, stream: false, check: docs.check, timeoutMs: 60_000 }
    case 'forensics':
      return { params: { system: 'You are a document OCR engine. Output strictly the JSON requested — no markdown, no prose.', messages: docs.messages, maxTokens: 4000, prefillJson: true }, stream: false, check: docs.check, timeoutMs: 60_000 }
    case 'screening':
      return { params: { system: 'You read rental-application documents. Output strictly the JSON requested — no markdown, no prose.', messages: docs.messages, maxTokens: 6000, temperature: 0, jsonMode: true }, stream: true, check: docs.check, timeoutMs: 90_000 }
  }
}

/** One trial of one model on one slot's task. Never throws. Recorded in ai_usage under slot `test`, so it never counts as the slot's own traffic. */
export async function runTrial(slot: ModelSlot, model: CatalogModel, actorId: string | null = null): Promise<TrialResult> {
  const call = trialCall(slot, model)
  const base: LlmChatParams = { ...call.params, model, signal: AbortSignal.timeout(call.timeoutMs), meta: { userId: actorId, slot: 'test', source: `model-upgrade/trial:${slot}` } }
  const t0 = Date.now()
  try {
    let text: string
    if (call.stream) {
      const r = await llmChatStream(base)
      if (r.streamError) return { ok: false, latencyMs: Date.now() - t0, error: `stream error: ${r.streamError}` }
      if (!r.sawStop) return { ok: false, latencyMs: Date.now() - t0, error: 'the stream ended without a clean stop' }
      text = r.text
    } else {
      text = (await llmChat(base)).text
    }
    const wrong = call.check(text || '')
    return wrong ? { ok: false, latencyMs: Date.now() - t0, error: wrong } : { ok: true, latencyMs: Date.now() - t0 }
  } catch (e) {
    return { ok: false, latencyMs: Date.now() - t0, error: String(e instanceof Error ? e.message : e).slice(0, 300) }
  }
}

/**
 * A candidate may be slower than the model it replaces, within reason: at most twice as slow or four
 * seconds slower on the interactive turn slot (whichever allows more), three times or fifteen seconds
 * on the document slots.
 */
export function latencyAcceptable(slot: ModelSlot, candidateMs: number, currentMs: number): boolean {
  const [factor, slack] = slot === 'turn' ? [2, 4000] : [3, 15_000]
  return candidateMs <= Math.max(currentMs * factor, currentMs + slack)
}
