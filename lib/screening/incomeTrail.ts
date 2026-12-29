// What "the bank trail supports the claimed income" means. One definition, used in two places:
// the scoring run on uploaded statements (the model reports figures, this file compares them) and the
// applicant-authorised bank connection (the backend already has the figures).
//
// Payroll deposits are take-home pay. The income claimed on an application or in an employment letter is
// gross. Until 2026-12-10 the rule compared the two one-to-one — "deposits within ±25% of the claimed
// monthly income" — and the model applied it. Two things were wrong with that:
//
//   1. An honest file fails the comparison as soon as deductions pass a quarter of gross, which in Ontario is
//      any salary above roughly $75,000. A model that read the rule literally called a fully reconciled
//      trail "partial" (ability to pay 73 → 38 on the same file). The bank-connection path had the same flaw
//      in code (deposits ÷ self-reported ≥ 0.75).
//   2. Applying a threshold is arithmetic, and the model is not reliable at it: on small cases with a known
//      answer the current scoring model read every figure correctly and still wrote the wrong verdict about
//      one time in six, differently from run to run — with the old wording and with a corrected one.
//
// So the model no longer decides whether the amounts are enough, and does no arithmetic. Its verdict is
// about the trail (is there recurring payroll from the claimed employer in a personal account of the
// applicant); it copies figures as printed — one deposit, one period's gross on the stub, how often pay
// arrives; trailFiguresFrom brings them to a month and settleIncomeTrail compares them. (A small model asked
// for monthly figures got "× 26 ÷ 12" wrong on four cases out of nine; none of the larger ones did, but
// there is no reason to depend on it.) The rule is as strict as it was — ±25% — between figures of the same
// kind:
//
//   · a pay stub is in the file and the deposits match its net pay → the stub's gross against the claim;
//   · otherwise → the deposits against the take-home to expect on the claimed gross.
//
// TAKE_HOME_BANDS is coarse on purpose. Each band carries the share at its top end for an employee with
// statutory deductions only (income tax, CPP / CPP2, EI) at Ontario 2025–2026 rates: $45,000 → 80%,
// $80,000 → 75%, $120,000 → 72%, $200,000 → 65%, $300,000 → 60%. Another province, or pension, benefit and
// union deductions, move it by a few points; the 25% tolerance is what absorbs that. Do not grow this into a
// tax calculator: where more precision is available it is the pay stub, which is the first comparison.
//
// With no claim to hold the trail against, the model's verdict stands. With a claim and no figure at all, a
// trail the model calls corroborated is partial — see settleIncomeTrail for the slips it handles.
// Guard: tests/incomeTrail20261210.spec.ts.

export const TAKE_HOME_BANDS: ReadonlyArray<{ upToAnnual: number; share: number }> = [
  { upToAnnual: 45_000, share: 0.8 },
  { upToAnnual: 80_000, share: 0.75 },
  { upToAnnual: 120_000, share: 0.72 },
  { upToAnnual: 200_000, share: 0.66 },
  { upToAnnual: Infinity, share: 0.6 },
]

/** The same tolerance for every comparison: at least 75% is corroborated, at least 50% partial. */
export const TRAIL_TOLERANCE = { corroborated: 0.75, partial: 0.5 } as const

export type TrailVerdict = 'corroborated' | 'partial' | 'uncorroborated'

const tier = (share: number): TrailVerdict =>
  share >= TRAIL_TOLERANCE.corroborated ? 'corroborated' : share >= TRAIL_TOLERANCE.partial ? 'partial' : 'uncorroborated'

/** Take-home as a share of gross, for a gross MONTHLY figure. */
export function takeHomeShare(grossMonthly: number): number {
  const annual = grossMonthly * 12
  for (const b of TAKE_HOME_BANDS) if (annual <= b.upToAnnual) return b.share
  return TAKE_HOME_BANDS[TAKE_HOME_BANDS.length - 1].share
}

/** The monthly take-home to expect on a gross monthly figure. */
export function expectedTakeHome(grossMonthly: number): number {
  return grossMonthly * takeHomeShare(grossMonthly)
}

/**
 * Do recurring payroll deposits of `monthlyDeposits` (a monthly equivalent, take-home) support a gross of
 * `grossMonthly`? Deposits above the expected take-home are not a shortfall.
 */
export function trailVerdict(monthlyDeposits: number, grossMonthly: number): { verdict: TrailVerdict; expected: number; ofExpected: number } {
  const expected = expectedTakeHome(grossMonthly)
  const ofExpected = expected > 0 ? monthlyDeposits / expected : 0
  return { verdict: tier(ofExpected), expected, ofExpected }
}

export type PayFrequency = 'weekly' | 'biweekly' | 'semimonthly' | 'monthly'
const PERIODS_PER_YEAR: Record<PayFrequency, number> = { weekly: 52, biweekly: 26, semimonthly: 24, monthly: 12 }

/** The model's word for how often pay arrives, as one of the four we can multiply by — or null. */
export function payFrequency(v: unknown): PayFrequency | null {
  if (typeof v !== 'string') return null
  const k = v.toLowerCase().replace(/[^a-z0-9]+/g, '')
  if (k === 'weekly' || k === 'everyweek') return 'weekly'
  if (k === 'biweekly' || k === 'everytwoweeks' || k === 'every2weeks' || k === 'fortnightly') return 'biweekly'
  if (k === 'semimonthly' || k === 'twicemonthly' || k === 'twiceamonth' || k === 'twicepermonth') return 'semimonthly'
  if (k === 'monthly' || k === 'everymonth') return 'monthly'
  // The model sometimes adds to the word — "Biweekly (Fridays)", "paid semi-monthly", "every other week".
  // Read as nothing, the figures could not be brought to a month, and a trail the documents bear out was
  // marked down to partial over a spelling (code review 2026-12-28). Taken only when the text names exactly
  // one of the four: one that names two (the template echoed back, "weekly or biweekly") or a period we do
  // not multiply by ("bi-monthly", "4-weekly") stays unknown, as before.
  let t = v.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
  const named = new Set<PayFrequency>()
  const take = (re: RegExp, f: PayFrequency) => { const rest = t.replace(re, ' '); if (rest !== t) { named.add(f); t = rest } }
  take(/\b(?:bi ?weekly|every (?:two|2|other|second) weeks?|fortnight(?:ly)?)\b/g, 'biweekly')
  take(/\b(?:semi ?monthly|twice (?:a |per |each |every )?month(?:ly)?|(?:two|2) times (?:a|per|each) month)\b/g, 'semimonthly')
  if (/\b(?:bi|semi|tri|two|three|four|six|\d+) ?(?:weekly|monthly)\b/.test(t)) return null
  take(/\b(?:weekly|every week|each week|once a week)\b/g, 'weekly')
  take(/\b(?:monthly|every month|each month|once a month)\b/g, 'monthly')
  return named.size === 1 ? Array.from(named)[0] : null
}

/** One period's amount as a monthly equivalent. Null without a usable amount or frequency. */
export function monthlyEquivalent(amount: number | null | undefined, frequency: PayFrequency | null): number | null {
  if (typeof amount !== 'number' || !Number.isFinite(amount) || amount <= 0 || !frequency) return null
  return Math.round(((amount * PERIODS_PER_YEAR[frequency]) / 12) * 100) / 100
}

/** What the model copied off the documents → the monthly figures settleIncomeTrail compares. */
export function trailFiguresFrom(raw: { verdict: TrailVerdict; claimedMonthly: number | null; payFrequency: PayFrequency | null; depositAmount: number | null; stubGross: number | null; stubNetMatches: boolean | null }): TrailFigures {
  return {
    verdict: raw.verdict,
    claimedMonthly: raw.claimedMonthly,
    depositsMonthly: monthlyEquivalent(raw.depositAmount, raw.payFrequency),
    stubGrossMonthly: monthlyEquivalent(raw.stubGross, raw.payFrequency),
    stubNetMatches: raw.stubNetMatches,
  }
}

export interface TrailFigures {
  /** The model's verdict on the trail. */
  verdict: TrailVerdict
  claimedMonthly: number | null
  depositsMonthly: number | null
  stubGrossMonthly: number | null
  stubNetMatches: boolean | null
}

export interface TrailSettlement {
  verdict: TrailVerdict
  /** What the amounts were compared on; 'none' = there were no figures to compare. */
  basis: 'stub' | 'take_home' | 'none'
  /** What the amounts alone say. */
  amounts: TrailVerdict | null
  /** The claim the comparison used — the reported one, or a twelfth of it (see claimWasAnnual). */
  claimedMonthly: number | null
  /** The model reported an annual figure as the monthly claim; it was divided by twelve. */
  claimWasAnnual: boolean
  /** Appended to the report's detail when the verdict changed. */
  note_en: string
  note_zh: string
}

const RANK: Record<TrailVerdict, number> = { uncorroborated: 0, partial: 1, corroborated: 2 }
const pos = (n: number | null | undefined): n is number => typeof n === 'number' && Number.isFinite(n) && n > 0
const pct = (x: number) => `${Math.round(x * 100)}%`
const dollars = (n: number) => `$${String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ',')}`

/**
 * The model's verdict on the trail, and the amounts compared here: the lower of the two stands.
 *
 * The figures come from a model, so three slips are handled here rather than trusted away:
 *
 *   · A pay stub vouches for the deposits only when the model says they match its net pay AND the deposits
 *     are in line with that stub's own gross — not far below it (a different stub), and not above it (net
 *     pay cannot exceed gross: a year-to-date or mismatched figure). Otherwise the deposits are held
 *     against the claim directly.
 *   · A claim twelve times the stub's monthly gross is an annual figure reported as monthly. Only with a
 *     stub to anchor it: without one, "twelve times too high" is also what an invented income looks like.
 *   · A trail the model calls corroborated, with a claim and no figure at all to hold against it, is
 *     partial: "corroborated" has to mean the amounts were compared.
 */
export function settleIncomeTrail(f: TrailFigures): TrailSettlement {
  const none: TrailSettlement = { verdict: f.verdict, basis: 'none', amounts: null, claimedMonthly: f.claimedMonthly, claimWasAnnual: false, note_en: '', note_zh: '' }
  // No trail, or no claim to hold it against: nothing to compare.
  if (f.verdict === 'uncorroborated' || !pos(f.claimedMonthly)) return none

  const claimWasAnnual = pos(f.stubGrossMonthly) && Math.abs(f.claimedMonthly / 12 / f.stubGrossMonthly - 1) <= 0.1
  const claimed = claimWasAnnual ? f.claimedMonthly / 12 : f.claimedMonthly

  const stubVouches = f.stubNetMatches === true && pos(f.stubGrossMonthly)
    && (!pos(f.depositsMonthly) || (f.depositsMonthly <= f.stubGrossMonthly && trailVerdict(f.depositsMonthly, f.stubGrossMonthly).verdict === 'corroborated'))

  let amounts: TrailVerdict
  let basis: 'stub' | 'take_home'
  let note_en: string
  let note_zh: string
  if (stubVouches) {
    const gross = f.stubGrossMonthly as number
    const share = gross / claimed
    amounts = tier(share)
    basis = 'stub'
    note_en = `[backend: the deposits match a pay stub whose gross comes to ${dollars(gross)}/mo — ${pct(share)} of the claimed ${dollars(claimed)}/mo; the trail supports the stub's figure, not the claim]`
    note_zh = `〔系统核对：入账对得上工资单，工资单的税前收入折合每月 ${dollars(gross)}，是所报月收入 ${dollars(claimed)} 的 ${pct(share)}——入账能佐证的是工资单上的数，不是所报的数〕`
  } else if (pos(f.depositsMonthly)) {
    const t = trailVerdict(f.depositsMonthly, claimed)
    amounts = t.verdict
    basis = 'take_home'
    note_en = `[backend: payroll deposits of about ${dollars(f.depositsMonthly)}/mo are ${pct(t.ofExpected)} of the ~${dollars(t.expected)}/mo take-home to expect on the claimed ${dollars(claimed)}/mo gross]`
    note_zh = `〔系统核对：工资入账折合每月约 ${dollars(f.depositsMonthly)}，是所报税前月收入 ${dollars(claimed)} 估算实得（约 ${dollars(t.expected)}）的 ${pct(t.ofExpected)}〕`
  } else {
    if (f.verdict !== 'corroborated') return none
    return {
      ...none,
      verdict: 'partial',
      note_en: '[backend: a payroll trail was reported, but no deposit or pay-stub figure to hold against the claimed income — the amounts were not compared]',
      note_zh: '〔系统核对：报告了工资入账，但没有可以和所报收入比对的入账金额或工资单数字——金额没有比过〕',
    }
  }
  return { verdict: RANK[amounts] < RANK[f.verdict] ? amounts : f.verdict, basis, amounts, claimedMonthly: claimed, claimWasAnnual, note_en, note_zh }
}

/**
 * Rule 2 of CROSS-DOCUMENT EVIDENCE VERIFICATION in the scoring prompt (app/api/screen-score/route.ts).
 * From "If no personal payroll trail exists" on, it is the text the rule has always carried: the no-trail
 * example and the two things the backend enforces on an uncorroborated verdict.
 */
export const INCOME_TRAIL_RULE =
  `INCOME CORROBORATION — in PERSONAL accounts only, look for RECURRING payroll deposits from the claimed employer (or its payroll processor). Your verdict is about the TRAIL: corroborated = a recurring payroll trail from the claimed employer reaches a personal account of the applicant; partial = payroll-like deposits exist but the trail is thin or cannot be tied to the claimed employer; uncorroborated = no personal payroll trail. Do NOT decide whether the AMOUNTS are enough — report the figures below and the backend compares them. Payroll deposits are TAKE-HOME pay (after income tax, CPP/QPP, EI and any pension, benefit or union deductions) and the claimed income is GROSS, so on an honest file the deposits sit 15–40% below the claim: that gap is NOT a discrepancy — never lower the verdict or a score for it, and never raise it as a flag or a contradiction. Pay that varies with the hours worked is not a discrepancy either.
   Figures — copy them as printed and do NOT do the arithmetic, the backend does (null when the documents do not give one — NEVER invent):
   · claimed_monthly — the GROSS monthly income claimed on the application, employment letter or offer (an annual figure ÷ 12).
   · pay_frequency — weekly | biweekly | semimonthly | monthly: how often the payroll deposits arrive (from the pay stub, or from the dates of the deposits).
   · deposit_amount — ONE recurring payroll deposit as it appears on the statement, NOT a monthly total. Hourly or variable pay: the average deposit.
   · stub_gross — the gross pay for ONE pay period printed on a pay stub of the claimed employer, NOT the year-to-date figure.
   · stub_net_matches — true when the deposits match the NET pay printed on that stub (salaried pay: the same amount every period; hourly or variable pay: deposits within about 15% of the stub's net also match); false when they do not; null when there is no stub.
   Emit {claimed_monthly, pay_frequency, deposit_amount, stub_gross, stub_net_matches, personal_payroll_seen, observed_pattern, verdict: corroborated|partial|uncorroborated, detail}. detail names the figures (e.g. "bi-weekly deposits of $1,846.12 equal the stub net pay; stub gross $2,500 a period"). If no personal payroll trail exists, verdict=uncorroborated and detail states plainly what WAS observed (e.g. "only a business account receiving ~$18,194/mo from the employer, then transferring $2,000/mo to the applicant"). When verdict=uncorroborated: ability_to_pay MUST NOT exceed 60 and income_stability sub_coverage MUST be "action_pending" (backend enforces both).`
