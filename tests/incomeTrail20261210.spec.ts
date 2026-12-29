// "Do the payroll deposits support the claimed income?" — deposits are take-home pay, the claim is gross.
// The rule used to compare them one-to-one (±25%) and left the comparing to the model: an honest file failed
// once deductions passed a quarter of gross, and the same file came back with different verdicts. Now the
// model reports figures and lib/screening/incomeTrail.ts compares them, for the scoring run and for the
// bank connection alike. This file pins the numbers, the comparison, the wording, and where it is used.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { INCOME_TRAIL_RULE, TAKE_HOME_BANDS, TRAIL_TOLERANCE, expectedTakeHome, monthlyEquivalent, payFrequency, settleIncomeTrail, takeHomeShare, trailFiguresFrom, trailVerdict } from '@/lib/screening/incomeTrail'

const route = readFileSync('app/api/screen-score/route.ts', 'utf8')

// The two sample files the model comparison runs on (scripts/e2e/screening-chat-flow.mjs): one bi-weekly
// stub each, and a November statement with two deposits equal to the stub's net pay.
const STRONG = { annual: 75_400, stubGross: 2_900, stubNet: 2_170.36 }
const WEAK = { annual: 53_040, stubGross: 2_040, stubNet: 1_589.16 }
const monthly = (biweekly: number) => (biweekly * 26) / 12
/** The comparison the rule used to ask for. */
const oldRuleHolds = (deposits: number, grossMonthly: number) => Math.abs(deposits / grossMonthly - 1) <= 0.25

describe('the take-home table', () => {
  it('has one share per income band, falling as income rises', () => {
    expect(takeHomeShare(3_000)).toBe(0.8)
    expect(takeHomeShare(STRONG.annual / 12)).toBe(0.75)
    expect(takeHomeShare(9_000)).toBe(0.72)
    expect(takeHomeShare(15_000)).toBe(0.66)
    expect(takeHomeShare(25_000)).toBe(0.6)
    const shares = TAKE_HOME_BANDS.map((b) => b.share)
    expect([...shares].sort((a, b) => b - a)).toEqual(shares)
    expect(TAKE_HOME_BANDS[TAKE_HOME_BANDS.length - 1].upToAnnual).toBe(Infinity)
  })

  it('a band edge belongs to the band below it', () => {
    expect(takeHomeShare(45_000 / 12)).toBe(0.8)
    expect(takeHomeShare(45_001 / 12)).toBe(0.75)
  })

  it('is within five points of what the sample stubs themselves withhold', () => {
    for (const f of [STRONG, WEAK]) {
      expect(Math.abs(takeHomeShare(f.annual / 12) - f.stubNet / f.stubGross)).toBeLessThan(0.05)
    }
  })
})

describe('deposits against the take-home to expect', () => {
  it('an honest file passes — whether the deposits are annualised or just added up for the month', () => {
    for (const f of [STRONG, WEAK]) {
      const gross = f.annual / 12
      expect(trailVerdict(monthly(f.stubNet), gross).verdict).toBe('corroborated')
      expect(trailVerdict(f.stubNet * 2, gross).verdict).toBe('corroborated')
    }
  })

  it('the old one-to-one comparison failed those same files', () => {
    expect(oldRuleHolds(STRONG.stubNet * 2, STRONG.annual / 12)).toBe(false)
    expect(oldRuleHolds(WEAK.stubNet * 2, WEAK.annual / 12)).toBe(false)
  })

  it('a high earner is not marked down for paying more tax', () => {
    // $150,000 a year: about $8,300 a month reaches the account.
    expect(oldRuleHolds(8_300, 12_500)).toBe(false)
    expect(trailVerdict(8_300, 12_500).verdict).toBe('corroborated')
    // $300,000 with a pension: about half of gross.
    expect(trailVerdict(12_500, 25_000).verdict).toBe('corroborated')
  })

  it('a real shortfall is still a shortfall', () => {
    expect(trailVerdict(3_000, STRONG.annual / 12).verdict).toBe('partial')
    expect(trailVerdict(2_400, 9_000).verdict).toBe('uncorroborated')
    expect(trailVerdict(1_400, 4_000).verdict).toBe('uncorroborated')
    expect(trailVerdict(0, 5_000).verdict).toBe('uncorroborated')
  })

  it('is the same ±25% as before, measured against the expected take-home', () => {
    const gross = 6_000
    const expected = expectedTakeHome(gross)
    expect(expected).toBe(gross * 0.75)
    expect(TRAIL_TOLERANCE).toEqual({ corroborated: 0.75, partial: 0.5 })
    expect(trailVerdict(expected * 0.75, gross).verdict).toBe('corroborated')
    expect(trailVerdict(expected * 0.75 - 1, gross).verdict).toBe('partial')
    expect(trailVerdict(expected * 0.5, gross).verdict).toBe('partial')
    expect(trailVerdict(expected * 0.5 - 1, gross).verdict).toBe('uncorroborated')
    expect(trailVerdict(7_000, gross).verdict).toBe('corroborated')
    expect(trailVerdict(4_500, gross)).toMatchObject({ expected: 4_500, ofExpected: 1 })
  })
})

describe('the arithmetic is done here, not by the model', () => {
  it('reads how often pay arrives, however it is written', () => {
    expect(payFrequency('biweekly')).toBe('biweekly')
    expect(payFrequency('Bi-weekly')).toBe('biweekly')
    expect(payFrequency('every two weeks')).toBe('biweekly')
    expect(payFrequency('Semi-monthly')).toBe('semimonthly')
    expect(payFrequency('twice a month')).toBe('semimonthly')
    expect(payFrequency('WEEKLY')).toBe('weekly')
    expect(payFrequency('monthly')).toBe('monthly')
    expect(payFrequency('weekly|biweekly|semimonthly|monthly')).toBeNull()
    expect(payFrequency('irregular')).toBeNull()
    expect(payFrequency(26)).toBeNull()
    expect(payFrequency(null)).toBeNull()
  })
  // Code review 2026-12-28: the word with anything added to it was read as nothing — the figures could not be
  // brought to a month and a trail the documents bear out came out "partial" over a spelling.
  it('the word with something added to it is still the word; anything that names two, or a period we do not multiply by, is unknown', () => {
    for (const [said, is] of [
      ['Biweekly (Fridays)', 'biweekly'], ['bi-weekly pay', 'biweekly'], ['paid biweekly', 'biweekly'], ['every other week', 'biweekly'], ['Every 2 weeks (bi-weekly)', 'biweekly'], ['fortnightly, on Thursdays', 'biweekly'],
      ['Semi-monthly (15th and last day)', 'semimonthly'], ['twice monthly on the 1st and 15th', 'semimonthly'], ['paid twice per month', 'semimonthly'],
      ['Weekly (every Friday)', 'weekly'], ['paid every week', 'weekly'],
      ['Monthly salary', 'monthly'], ['once a month, on the 28th', 'monthly'],
    ] as const) expect(payFrequency(said), said).toBe(is)
    for (const said of ['weekly or biweekly', 'biweekly until March, then semi-monthly', 'bi-monthly', 'bimonthly', 'semi-weekly', '4-weekly', 'every four weeks', 'quarterly', 'annual', 'hourly', 'varies', '']) expect(payFrequency(said), said).toBeNull()
  })
  it('with the frequency read, the same documents settle as corroborated instead of partial', () => {
    const raw = { verdict: 'corroborated' as const, claimedMonthly: STRONG.annual / 12, depositAmount: STRONG.stubNet, stubGross: STRONG.stubGross, stubNetMatches: true }
    const plain = settleIncomeTrail(trailFiguresFrom({ ...raw, payFrequency: payFrequency('biweekly') }))
    const dressed = settleIncomeTrail(trailFiguresFrom({ ...raw, payFrequency: payFrequency('Biweekly (Fridays)') }))
    expect(dressed).toEqual(plain)
    expect(dressed.verdict).toBe('corroborated')
  })

  it('brings one period to a month', () => {
    expect(monthlyEquivalent(2_900, 'biweekly')).toBe(6_283.33)
    expect(monthlyEquivalent(1_300, 'biweekly')).toBe(2_816.67)
    expect(monthlyEquivalent(1_000, 'weekly')).toBe(4_333.33)
    expect(monthlyEquivalent(3_000, 'semimonthly')).toBe(6_000)
    expect(monthlyEquivalent(5_000, 'monthly')).toBe(5_000)
    expect(monthlyEquivalent(2_900, null)).toBeNull()
    expect(monthlyEquivalent(null, 'biweekly')).toBeNull()
    expect(monthlyEquivalent(0, 'biweekly')).toBeNull()
    expect(monthlyEquivalent(Number.NaN, 'biweekly')).toBeNull()
  })

  it('the sample files, from the figures as printed', () => {
    for (const f of [STRONG, WEAK]) {
      const figures = trailFiguresFrom({ verdict: 'corroborated', claimedMonthly: f.annual / 12, payFrequency: 'biweekly', depositAmount: f.stubNet, stubGross: f.stubGross, stubNetMatches: true })
      expect(figures.stubGrossMonthly).toBeCloseTo(f.annual / 12, 1)
      expect(settleIncomeTrail(figures)).toMatchObject({ verdict: 'corroborated', basis: 'stub' })
    }
  })

  it('no usable frequency: the figures cannot be brought to a month, and a corroborated trail is partial', () => {
    const figures = trailFiguresFrom({ verdict: 'corroborated', claimedMonthly: 6_283, payFrequency: null, depositAmount: 2_170.36, stubGross: 2_900, stubNetMatches: true })
    expect(figures).toMatchObject({ depositsMonthly: null, stubGrossMonthly: null })
    expect(settleIncomeTrail(figures)).toMatchObject({ verdict: 'partial', basis: 'none' })
  })

  it('a year-to-date figure in place of one period\'s gross does not vouch for anything', () => {
    // $66,700 "per period" bi-weekly would be $144,517 a month: far above what reaches the account, so the
    // stub is set aside and the deposits are held against the claim.
    const figures = trailFiguresFrom({ verdict: 'corroborated', claimedMonthly: STRONG.annual / 12, payFrequency: 'biweekly', depositAmount: STRONG.stubNet, stubGross: 66_700, stubNetMatches: true })
    expect(settleIncomeTrail(figures)).toMatchObject({ verdict: 'corroborated', basis: 'take_home' })
  })
})

describe('settling the figures', () => {
  const figures = (over: Partial<Parameters<typeof settleIncomeTrail>[0]>) =>
    settleIncomeTrail({ verdict: 'corroborated', claimedMonthly: null, depositsMonthly: null, stubGrossMonthly: null, stubNetMatches: null, ...over })

  it('the sample files: the deposits match the stub, and the stub is the claim', () => {
    for (const f of [STRONG, WEAK]) {
      const s = figures({ claimedMonthly: f.annual / 12, depositsMonthly: monthly(f.stubNet), stubGrossMonthly: monthly(f.stubGross), stubNetMatches: true })
      expect(s).toMatchObject({ verdict: 'corroborated', basis: 'stub', amounts: 'corroborated' })
    }
  })

  it('a stub that matches the deposits does not vouch for a claim larger than the stub', () => {
    // $9,000 a month on the application, a stub and deposits that add up to $6,283.
    const s = figures({ claimedMonthly: 9_000, depositsMonthly: monthly(STRONG.stubNet), stubGrossMonthly: monthly(STRONG.stubGross), stubNetMatches: true })
    expect(s).toMatchObject({ verdict: 'partial', basis: 'stub', amounts: 'partial' })
    expect(s.note_en).toContain('$6,283/mo')
    expect(s.note_en).toContain('70% of the claimed $9,000/mo')
    expect(s.note_zh).toContain('$6,283')
    // …and one that covers less than half of it is no corroboration at all.
    expect(figures({ claimedMonthly: 15_000, depositsMonthly: monthly(STRONG.stubNet), stubGrossMonthly: monthly(STRONG.stubGross), stubNetMatches: true }).verdict).toBe('uncorroborated')
    // A claim a little above the stub (a bonus, rounding) is still the same income.
    expect(figures({ claimedMonthly: 6_450, depositsMonthly: monthly(STRONG.stubNet), stubGrossMonthly: monthly(STRONG.stubGross), stubNetMatches: true }).verdict).toBe('corroborated')
  })

  it('"the deposits match the stub" is checked against the stub\'s own gross', () => {
    // The model says they match, but $3,250 a month cannot be the net of a $6,283 gross: the stub does not
    // vouch, and the deposits are held against the claim instead.
    const s = figures({ claimedMonthly: STRONG.annual / 12, depositsMonthly: monthly(1_500), stubGrossMonthly: monthly(STRONG.stubGross), stubNetMatches: true })
    expect(s).toMatchObject({ verdict: 'partial', basis: 'take_home' })
  })

  it('a stub that does not match, or no stub: deposits against the expected take-home', () => {
    expect(figures({ claimedMonthly: 12_500, depositsMonthly: 8_342 })).toMatchObject({ verdict: 'corroborated', basis: 'take_home' })
    expect(figures({ claimedMonthly: 7_500, depositsMonthly: 2_817 })).toMatchObject({ verdict: 'partial', basis: 'take_home' })
    expect(figures({ claimedMonthly: 10_000, depositsMonthly: 2_000 })).toMatchObject({ verdict: 'uncorroborated', basis: 'take_home' })
    const s = figures({ claimedMonthly: STRONG.annual / 12, depositsMonthly: monthly(1_500), stubGrossMonthly: monthly(STRONG.stubGross), stubNetMatches: false })
    expect(s).toMatchObject({ verdict: 'partial', basis: 'take_home' })
    expect(s.note_en).toContain('take-home to expect on the claimed $6,283/mo gross')
    expect(s.note_zh).toContain('估算实得')
  })

  it('hourly pay that moves with the hours is settled like any other', () => {
    // Stub $1,568.25 gross / $1,299.85 net bi-weekly; deposits averaging $1,308; $3,400 a month claimed.
    expect(figures({ claimedMonthly: 3_400, depositsMonthly: monthly(1_308), stubGrossMonthly: monthly(1_568.25), stubNetMatches: true })).toMatchObject({ verdict: 'corroborated', basis: 'stub' })
  })

  it('never raises the model\'s verdict: a thin or untied trail stays partial however good the amounts', () => {
    const s = figures({ verdict: 'partial', claimedMonthly: STRONG.annual / 12, depositsMonthly: monthly(STRONG.stubNet), stubGrossMonthly: monthly(STRONG.stubGross), stubNetMatches: true })
    expect(s).toMatchObject({ verdict: 'partial', amounts: 'corroborated' })
  })

  it('no trail: nothing to compare', () => {
    expect(figures({ verdict: 'uncorroborated', claimedMonthly: 5_000, depositsMonthly: 4_000 })).toMatchObject({ verdict: 'uncorroborated', basis: 'none', amounts: null })
  })

  it('no claim to hold the trail against: the model\'s verdict stands', () => {
    expect(figures({})).toMatchObject({ verdict: 'corroborated', basis: 'none', note_en: '' })
    expect(figures({ depositsMonthly: 4_000 })).toMatchObject({ verdict: 'corroborated', basis: 'none', note_en: '' })
    expect(figures({ claimedMonthly: 0, depositsMonthly: 4_000 })).toMatchObject({ verdict: 'corroborated', basis: 'none' })
  })

  it('a claim and no figure at all: "corroborated" has to mean the amounts were compared', () => {
    const s = figures({ claimedMonthly: 5_000 })
    expect(s).toMatchObject({ verdict: 'partial', basis: 'none', amounts: null })
    expect(s.note_en).toContain('the amounts were not compared')
    expect(s.note_zh).toContain('金额没有比过')
    expect(figures({ claimedMonthly: 5_000, depositsMonthly: 0, stubGrossMonthly: Number.NaN })).toMatchObject({ verdict: 'partial', basis: 'none' })
    // A stub the model says does not match, and no deposit figure: the same.
    expect(figures({ claimedMonthly: 5_000, stubGrossMonthly: 5_000, stubNetMatches: false })).toMatchObject({ verdict: 'partial', basis: 'none' })
    // Already partial: left alone, nothing appended.
    expect(figures({ verdict: 'partial', claimedMonthly: 5_000 })).toMatchObject({ verdict: 'partial', basis: 'none', note_en: '' })
  })

  it('an annual figure reported as the monthly claim is read as annual — only with a stub to anchor it', () => {
    const s = figures({ claimedMonthly: STRONG.annual, depositsMonthly: monthly(STRONG.stubNet), stubGrossMonthly: monthly(STRONG.stubGross), stubNetMatches: true })
    expect(s).toMatchObject({ verdict: 'corroborated', basis: 'stub', claimWasAnnual: true })
    expect(s.claimedMonthly).toBeCloseTo(STRONG.annual / 12, 2)
    // No stub: twelve times too high is also what an invented income looks like.
    expect(figures({ claimedMonthly: 150_000, depositsMonthly: 8_342 })).toMatchObject({ verdict: 'uncorroborated', basis: 'take_home', claimWasAnnual: false })
    // An ordinary claim is passed through untouched.
    expect(figures({ claimedMonthly: 6_283.33, depositsMonthly: 4_702, stubGrossMonthly: 6_283.33, stubNetMatches: true })).toMatchObject({ claimWasAnnual: false, claimedMonthly: 6_283.33 })
  })

  it('a stub gross below what reaches the account cannot be that stub: it is set aside', () => {
    // Net pay cannot exceed gross. The deposits are held against the claim instead, and pass.
    const s = figures({ claimedMonthly: STRONG.annual / 12, depositsMonthly: monthly(STRONG.stubNet), stubGrossMonthly: STRONG.stubGross, stubNetMatches: true })
    expect(s).toMatchObject({ verdict: 'corroborated', basis: 'take_home' })
  })

  it('a stub the model vouches for with no deposit figure is taken at its word', () => {
    expect(figures({ claimedMonthly: STRONG.annual / 12, stubGrossMonthly: monthly(STRONG.stubGross), stubNetMatches: true })).toMatchObject({ verdict: 'corroborated', basis: 'stub' })
  })
})

describe('the rule the scoring model is given', () => {
  it('asks for a verdict on the trail and leaves the amounts to the backend', () => {
    expect(INCOME_TRAIL_RULE).toContain('Your verdict is about the TRAIL')
    expect(INCOME_TRAIL_RULE).toContain('Do NOT decide whether the AMOUNTS are enough — report the figures below and the backend compares them')
    expect(INCOME_TRAIL_RULE).not.toMatch(/within ±25% of the claimed monthly income/)
  })

  it('says the two figures are not the same kind of number, and that the gap is not a finding', () => {
    expect(INCOME_TRAIL_RULE).toContain('TAKE-HOME pay')
    expect(INCOME_TRAIL_RULE).toContain('the claimed income is GROSS')
    expect(INCOME_TRAIL_RULE).toContain('that gap is NOT a discrepancy — never lower the verdict or a score for it, and never raise it as a flag or a contradiction')
    expect(INCOME_TRAIL_RULE).toContain('Pay that varies with the hours worked is not a discrepancy either')
  })

  it('asks for figures as printed, and for no arithmetic', () => {
    expect(INCOME_TRAIL_RULE).toContain('copy them as printed and do NOT do the arithmetic, the backend does')
    for (const k of [
      'claimed_monthly — the GROSS monthly income claimed',
      'pay_frequency — weekly | biweekly | semimonthly | monthly',
      'deposit_amount — ONE recurring payroll deposit as it appears on the statement, NOT a monthly total',
      'stub_gross — the gross pay for ONE pay period printed on a pay stub of the claimed employer, NOT the year-to-date figure',
      'stub_net_matches — true when the deposits match the NET pay printed on that stub',
    ]) expect(INCOME_TRAIL_RULE).toContain(k)
    expect(INCOME_TRAIL_RULE).toContain("hourly or variable pay: deposits within about 15% of the stub's net also match")
    expect(INCOME_TRAIL_RULE).toContain('NEVER invent')
    expect(INCOME_TRAIL_RULE).toContain('Emit {claimed_monthly, pay_frequency, deposit_amount, stub_gross, stub_net_matches, personal_payroll_seen, observed_pattern, verdict: corroborated|partial|uncorroborated, detail}')
    // Measured 2026-12-10: asked for monthly equivalents, a small model got "× 26 ÷ 12" wrong.
    expect(INCOME_TRAIL_RULE).not.toMatch(/× 26 ÷ 12/)
    expect(INCOME_TRAIL_RULE).not.toMatch(/deposits_monthly|stub_gross_monthly/)
  })

  it('keeps what the rule always carried', () => {
    expect(INCOME_TRAIL_RULE.startsWith('INCOME CORROBORATION — in PERSONAL accounts only')).toBe(true)
    expect(INCOME_TRAIL_RULE).toContain('If no personal payroll trail exists, verdict=uncorroborated')
    expect(INCOME_TRAIL_RULE).toContain('ability_to_pay MUST NOT exceed 60')
    expect(INCOME_TRAIL_RULE).toContain('income_stability sub_coverage MUST be "action_pending" (backend enforces both).')
  })

  it('does not teach the sample files: its worked example uses other figures', () => {
    for (const f of [STRONG, WEAK]) {
      expect(INCOME_TRAIL_RULE).not.toContain(f.stubNet.toLocaleString('en-US'))
      expect(INCOME_TRAIL_RULE).not.toContain(f.annual.toLocaleString('en-US'))
    }
  })

  it('cannot break out of the prompt it is placed in', () => {
    expect(INCOME_TRAIL_RULE).not.toContain('`')
    expect(INCOME_TRAIL_RULE).not.toContain('${')
  })
})

describe('where it is used', () => {
  it('the scoring prompt takes rule 2 from it, once, and still has the lines around it', () => {
    expect(route.split('2. ${INCOME_TRAIL_RULE}').length - 1).toBe(1)
    expect(route).not.toContain('±25% of the claimed monthly income')
    const at = route.indexOf('2. ${INCOME_TRAIL_RULE}')
    expect(route.slice(at, at + 400)).toContain('OUTSOURCED PAYROLL:')
    expect(route.slice(at - 1200, at)).toContain('1. BANK ACCOUNT OWNERSHIP')
  })

  it('the output format asks for the figures, and the sanitiser keeps them', () => {
    expect(route).toContain('"income_corroboration":{"claimed_monthly":<number or null>,"pay_frequency":"weekly|biweekly|semimonthly|monthly or null","deposit_amount":<number or null>,"stub_gross":<number or null>,"stub_net_matches":<true|false|null>,"personal_payroll_seen":<bool>,')
    expect(route).toContain('pay_frequency: payFrequency(ic.pay_frequency),')
    expect(route).toContain('deposit_amount: num(ic.deposit_amount),')
    expect(route).toContain('stub_gross: num(ic.stub_gross),')
    expect(route).toContain("stub_net_matches: typeof ic.stub_net_matches === 'boolean' ? ic.stub_net_matches : null,")
  })

  it('the figures are settled before the backstops that can still override the verdict', () => {
    const settle = route.indexOf('const figures = trailFiguresFrom({')
    const business = route.indexOf('if (!hasPersonalApplicantAccount && !crossDocVerification.income_corroboration.personal_payroll_seen) {')
    const processor = route.indexOf("codes.has('payroll_processor_recognized') && (codes.has('deposits_match_paystub_net')")
    const cap = route.indexOf("if (crossDocVerification?.income_corroboration?.verdict === 'uncorroborated') {")
    expect(settle).toBeGreaterThan(0)
    expect(business).toBeGreaterThan(settle)
    expect(processor).toBeGreaterThan(business)
    expect(cap).toBeGreaterThan(processor)
    const block = route.slice(settle, settle + 1400)
    expect(block).toContain('const settled = settleIncomeTrail(figures)')
    expect(block).toContain('ic.deposits_monthly = figures.depositsMonthly')
    expect(block).toContain('ic.stub_gross_monthly = figures.stubGrossMonthly')
    expect(block).toContain('if (settled.claimWasAnnual && settled.claimedMonthly) ic.claimed_monthly = Math.round(settled.claimedMonthly * 100) / 100')
    expect(block).toContain('claimedMonthly: ic.claimed_monthly ?? (monthlyIncome || null),')
    expect(block).toContain('ic.amount_basis = settled.basis')
    expect(block).toContain('if (settled.verdict !== ic.verdict) {')
  })

  it('the bank-connection comparison uses the same function, not deposits ÷ gross', () => {
    expect(route).toContain("import { INCOME_TRAIL_RULE, payFrequency, settleIncomeTrail, trailFiguresFrom, trailVerdict } from '@/lib/screening/incomeTrail'")
    expect(route).toContain('const trail = claimed ? trailVerdict(est, claimed) : null')
    expect(route).not.toMatch(/ratio >= 0\.75/)
    expect(route).not.toMatch(/est \/ claimed : null/)
  })

  it('only a corroborated verdict unlocks the verified income band — that did not change', () => {
    const rubric = readFileSync('lib/screening/rubric.ts', 'utf8')
    expect(rubric).toContain("if (ic?.verdict === 'corroborated' && f.claimed_monthly_income) {")
    expect(route).toContain("?? (crossDocVerification?.income_corroboration?.verdict === 'corroborated'")
  })

  it('the stored report has room for the figures', () => {
    const types = readFileSync('lib/screening-types.ts', 'utf8')
    for (const k of ["pay_frequency?: 'weekly' | 'biweekly' | 'semimonthly' | 'monthly' | null", 'deposit_amount?: number | null', 'stub_gross?: number | null', 'deposits_monthly?: number | null', 'stub_gross_monthly?: number | null', 'stub_net_matches?: boolean | null', "amount_basis?: 'stub' | 'take_home' | 'none'"]) expect(types).toContain(k)
  })
})
