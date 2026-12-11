// 2026-12-10 — 「月租 2400，2027 年最多能涨到多少」 got no guideline facts.
//
// The landlord's renewal facts and the tenant's 涨租 pointer hung on fixed words (涨租 / 加租 / 租金上涨 …).
// A question that never used one of them reached the model with no guideline figure: on the live site three
// models answered that the 2027 guideline was not published, and the default model worked an answer out at
// 2.5% ($2,460 instead of $2,445.60). The wider net (lib/agent/rentIncreaseAsk.ts) only ADDS facts.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { RENT_INCREASE_ASK_RE, asksAboutRentIncrease } from '@/lib/agent/rentIncreaseAsk'
import { RENEWAL_INTENT_RE, landlordRenewalFacts } from '@/lib/agent/prompts'
import { tenantFactKeys, tenantFactsFor } from '@/lib/agent/tenantFacts'
import { GUIDELINE_TEXT, RENT_GUIDELINE } from '@/lib/ontario/rules'

const THE_QUESTION = '我的房子现在月租 2400，2027 年最多能涨到多少？要提前多久通知？'

describe('asking how far rent may go up, in words the renewal lane does not know', () => {
  it.each([
    THE_QUESTION,
    '房租明年能加多少',
    '租金有没有上限',
    '我想提高租金，最多多少',
    '明年打算上调房租',
    '房东最多能涨多少',
    '他说要涨 8%，涨幅合法吗',
    '2027 年的指导比例是多少',
    '續約時月租可以漲到多少',
    'How much can my rent go up next year?',
    'What is the 2027 guideline?',
    'Can the landlord hike the rent twice a year?',
  ])('yes: %s', (text) => { expect(asksAboutRentIncrease(text)).toBe(true) })

  it.each([
    '押金加上月租一共要交多少',
    '我的预算可以涨到 2500，有两居室吗',
    '租客这个月的房租晚了 5 天还没交',
    '帮我写一段给租客的消息：下周二水管师傅要进屋',
    '这套房的租金是多少',
    '想提高曝光，房源照片怎么拍',
    'Is rent due on the first of the month?',
    'I want to raise a repair issue with my landlord',
    '',
  ])('no: %s', (text) => { expect(asksAboutRentIncrease(text)).toBe(false) })

  it('reads only the words given: no state between calls, nothing but a test', () => {
    expect(RENT_INCREASE_ASK_RE.global).toBe(false)
    expect(RENT_INCREASE_ASK_RE.sticky).toBe(false)
    expect(asksAboutRentIncrease(undefined as unknown as string)).toBe(false)
  })
})

describe('what the wider net switches on — and what it does not', () => {
  it('the question that showed the gap is not one the old list caught', () => {
    expect(RENEWAL_INTENT_RE.test(THE_QUESTION)).toBe(false)
    expect(asksAboutRentIncrease(THE_QUESTION)).toBe(true)
  })

  it('a landlord asking it gets the renewal facts, which carry the guideline for every published year', () => {
    const r = readFileSync('app/api/agent/turn/route.ts', 'utf8')
    expect(r).toContain("import { asksAboutRentIncrease } from '@/lib/agent/rentIncreaseAsk'")
    const at = r.indexOf('let landlordRenewalCtx =')
    const cond = r.slice(at, at + 260)
    expect(cond).toContain("role === 'landlord' &&")
    expect(cond).toContain('RENEWAL_INTENT_RE.test(message)')
    expect(cond).toContain('asksAboutRentIncrease(message) || asksAboutRentIncrease(histUserText)')
    expect(r).toContain("(landlordRenewalCtx ? landlordRenewalFacts() : '')")
    // another province's listing still turns it off
    expect(r).toContain('if (nonOntarioProvince(messageProvince)) landlordRenewalCtx = false')
    const facts = landlordRenewalFacts()
    expect(facts).toContain(GUIDELINE_TEXT.zh)
    for (const [year, pct] of Object.entries(RENT_GUIDELINE)) if (Number(year) >= 2026) expect(facts).toContain(`${year} 年 ${pct}%`)
  })

  it('a tenant asking it gets the one-line pointer with the same figures', () => {
    expect(tenantFactKeys('房东明年最多能涨多少')).toContain('rentIncrease')
    expect(tenantFactKeys('月租 2400，明年最多能涨到多少')).toContain('rentIncrease')
    expect(tenantFactsFor('房东明年最多能涨多少')).toContain(GUIDELINE_TEXT.zh)
    // the words it always answered to still do
    for (const t of ['房东要涨租', 'rent increase notice', '收到 N1 了', '今年的指导线']) expect(tenantFactKeys(t)).toContain('rentIncrease')
    // and the renewal lane still replaces the pointer with its own pack
    expect(tenantFactKeys('房东明年最多能涨多少', { renewalLane: true })).not.toContain('rentIncrease')
    expect(tenantFactKeys('押金加上月租一共要交多少')).not.toContain('rentIncrease')
  })

  it('the tenant renewal lane (lease lookup, market card, no listing cards) hangs on the old list alone', () => {
    const r = readFileSync('app/api/agent/turn/route.ts', 'utf8')
    const at = r.indexOf('const renewalCtx =')
    const cond = r.slice(at, r.indexOf('let landlordRenewalCtx', at))
    expect(cond).toContain("role === 'tenant' && (RENEWAL_INTENT_RE.test(message) || RENEWAL_INTENT_RE.test(histUserText))")
    expect(cond.split('\n').filter((l) => !l.trim().startsWith('//')).join('\n')).not.toContain('asksAboutRentIncrease')
    // a budget that can go up is not a renewal
    expect(RENEWAL_INTENT_RE.test('月租预算能涨到 2500 的房子有吗')).toBe(false)
  })
})
