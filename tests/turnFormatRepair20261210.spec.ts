// 2026-12-10 — a turn model that writes its answer as plain prose instead of the JSON object.
//
// Measured on the live site and on a local build, same five questions: Gemini 4 Hydrogen did it on 4 turns of
// 25 (every one a turn with retrieved passages appended after the 输出格式 section); Gemini 3.8 Flash on 0 of
// 10. Each such turn was answered a second time by the built-in default — a different vendor, about five
// times the price of the turn, 10–18 s, and no streamed draft.
//
// Two changes, neither of them a new rule for the model:
//   1. the output contract is repeated as the LAST thing in the system prompt;
//   2. a prose answer goes back to the SAME model to be put into the contract (streamed); if that fails the
//      prose is the reply. The built-in default is asked only when there is no prose to fall back on.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { OUTPUT_FORMAT_TAIL, REFORMAT_ASK, buildSystemPrompt } from '@/lib/agent/prompts'
import { safeParseJson, salvageReply } from '@/lib/agent/turnHelpers'

const route = readFileSync('app/api/agent/turn/route.ts', 'utf8')
const WORKFLOW = { workflow_type: '', workflow_id: null, current_stage: '', completed_steps: [], status: 'active' as const }

describe('the output contract is the last thing the model reads', () => {
  it('the tail repeats the rule and adds none', () => {
    expect(OUTPUT_FORMAT_TAIL).toContain('JSON 对象')
    expect(OUTPUT_FORMAT_TAIL).toContain('reply 字段')
    expect(OUTPUT_FORMAT_TAIL).toContain('不改变输出格式')
    expect(OUTPUT_FORMAT_TAIL.length).toBeLessThan(200)
    // it points at the section that defines the object rather than defining a second one
    expect(OUTPUT_FORMAT_TAIL).toContain('「输出格式」一节')
    expect(OUTPUT_FORMAT_TAIL).not.toContain('{')
    for (const role of ['tenant', 'landlord', 'agent'] as const) expect(buildSystemPrompt(role, 'Luna', [], WORKFLOW)).toContain('# 输出格式(【铁律】')
  })

  it('it is appended once, after every block that is added to the system prompt and before the model is called', () => {
    expect(route.split('system += OUTPUT_FORMAT_TAIL').length).toBe(2)
    const tail = route.indexOf('system += OUTPUT_FORMAT_TAIL')
    for (const earlier of ['system += kbPromptBlock(', 'system += noticePromptBlock(', 'OUT_OF_PROVINCE_FACTS_HEADING}\\n（用户上传的文件地址在']) {
      const at = route.indexOf(earlier)
      expect(at, earlier).toBeGreaterThan(0)
      expect(at, earlier).toBeLessThan(tail)
    }
    expect(tail).toBeLessThan(route.indexOf('const userText = histText'))
    expect(tail).toBeLessThan(route.indexOf('const callTurn = (m: CatalogModel)'))
    // nothing is added to `system` after it (the lookup pass builds its own copy on top)
    expect(route.slice(tail + 30)).not.toMatch(/\n\s*system \+= /)
  })
})

describe('a prose answer goes back to the same model first', () => {
  const start = route.indexOf("if (!parsed || typeof parsed.reply !== 'string') {")
  const retry = route.indexOf("source: 'agent/turn-retry'")
  const reformat = route.indexOf("source: 'agent/turn-reformat'")
  const GATE = "if ((!parsed || typeof parsed.reply !== 'string') && !salvageReply(raw)) {"
  const gate = route.indexOf(GATE)
  /** The reformat step alone: from the failed parse to where the built-in default's turn begins. */
  const block = route.slice(start, gate)

  it('the reformat step sits between the parse and the built-in default, on the model that answered', () => {
    expect(start).toBeGreaterThan(0)
    expect(reformat).toBeGreaterThan(start)
    expect(reformat).toBeLessThan(retry)
    expect(block).toContain("const prose = turnDef ? salvageReply(raw) : ''")
    expect(block).toContain('if (prose && turnDef) {')
    expect(block).toContain('await callTurnModel({')
    expect(block).toContain('model: turnDef, system,')
    expect(block).toContain("{ role: 'assistant', content: raw.slice(0, 8000) }, { role: 'user', content: REFORMAT_ASK }")
    // streamed like any other call of the turn, and a draft from a failed attempt is taken back
    expect(block).not.toContain('await llmChat({')
    expect(block.split('replyStreamer?.reset()').length).toBe(3)
    // only a parsed answer replaces what there was: the prose stays in `raw` for the fallback below
    expect(block).toContain("if (fixed && typeof fixed.reply === 'string') { parsed = fixed; raw = rawFix }")
  })

  it('the built-in default is asked only when there is no prose to fall back on', () => {
    expect(route.split(GATE).length).toBe(2)
    expect(gate).toBeGreaterThan(reformat)
    expect(gate).toBeLessThan(retry)
    expect(route.slice(gate, retry)).toContain('findModel(DEFAULT_MODELS.turn, catalogForRetry)')
    // and the prose is still what the reader gets when nothing parsed
    expect(retry).toBeLessThan(route.indexOf("const salvage = parsed ? '' : salvageReply(raw)"))
  })

  it('what counts as prose: a real answer, not a broken object', () => {
    const prose = '现在就可以发 N4。在安省，只要房租逾期，房东就可以发出 N4 [K2]。'
    expect(safeParseJson(prose)).toBeNull()
    expect(salvageReply(prose)).toBe(prose)
    expect(salvageReply('```\n' + prose + '\n```')).toBe(prose)
    // a cut-off or malformed object is not prose: that is still the built-in default's case
    expect(salvageReply('{"reply": "现在就可以发 N4，只要')).toBe('')
    expect(salvageReply('{"intent": null, "memory_writes": [')).toBe('')
    expect(salvageReply('')).toBe('')
  })

  it('the ask puts the same answer into the contract; it does not ask for a new one', () => {
    expect(REFORMAT_ASK).toContain('同一份回答原样放进 reply 字段')
    expect(REFORMAT_ASK).toContain('只输出那一个 JSON 对象')
    expect(REFORMAT_ASK).toContain('不改内容')
  })
})
