// A credit report forensics judged forged is not scored by what it prints
// (2026-12-10, ship183; user: 「改这一处」).
//
// Before: the scoring prompt has the model transcribe a credit report even
// when it looks fake, and the rubric priced whatever came back. The same
// forged file scored 82 on credit when its printed score was good, 0 when it
// listed collections, and 45 when the model left it out — on production the
// current model transcribed it 6 times in 8.
//
// Now: one outcome whether or not it was transcribed — credit is "not
// measured" (45), with a rule line that says why. The forgery is priced once,
// by `document_forged` and the decline band.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import {
  carriesCreditReport,
  forgedCreditFinding,
  forgedCreditReport,
  forgedCreditReportReason,
  type ForensicsFileLike,
} from '@/lib/screening/forgedCreditReport'
import { scoreRubric, type RubricFacts } from '@/lib/screening/rubric'
import { rubricObservedZh } from '@/lib/screening/localize'

const read = (p: string) => readFileSync(p, 'utf8')

// The route's own list is not exported; these are the codes that matter here.
const CODES = new Set([
  'pdf_title_indicates_image', 'paystub_generator_signature', 'pdf_producer_consumer_tool',
  'paystub_ytd_inflated', 'paystub_period_math_error', 'paystub_deduction_exceeds_legal_max',
  'credit_report_ai_judged_fake', 'credit_report_no_bureau_markers', 'bank_producer_mismatch',
  'pdf_created_before_document_date',
])

const file = (name: string, kind: string, flags: Array<[string, string]>): ForensicsFileLike => ({
  file_name: name,
  file_kind: kind,
  flags: flags.map(([code, severity]) => ({ code, severity, evidence_en: `${code} (en)`, evidence_zh: `${code}（中）` })),
})

describe('which file is a forged credit report', () => {
  it('a credit report the authenticity judge called fake', () => {
    const f = forgedCreditFinding(file('credit.pdf', 'credit_report', [['credit_report_ai_judged_fake', 'high']]), CODES)
    expect(f).toMatchObject({ file: 'credit.pdf', code: 'credit_report_ai_judged_fake' })
  })

  it('the regex fallback counts only at high severity (a judge that could not run downgrades it to medium)', () => {
    expect(forgedCreditFinding(file('c.pdf', 'credit_report', [['credit_report_no_bureau_markers', 'high']]), CODES)).not.toBeNull()
    expect(forgedCreditFinding(file('c.pdf', 'credit_report', [['credit_report_no_bureau_markers', 'medium']]), CODES)).toBeNull()
  })

  it('a finding about the whole file counts — a credit report exported from an image editor', () => {
    expect(forgedCreditFinding(file('c.pdf', 'credit_report', [['pdf_producer_consumer_tool', 'high']]), CODES)).not.toBeNull()
    expect(forgedCreditFinding(file('c.pdf', 'credit_report', [['pdf_created_before_document_date', 'critical']]), CODES)).not.toBeNull()
  })

  it('a bundle whose only forgery finding is pay-stub or bank arithmetic is not a finding about the bureau pages', () => {
    expect(forgedCreditFinding(file('all.pdf', 'employment_letter,pay_stub,credit_report', [['paystub_ytd_inflated', 'critical']]), CODES)).toBeNull()
    expect(forgedCreditFinding(file('all.pdf', 'bank_statement,credit_report', [['bank_producer_mismatch', 'high']]), CODES)).toBeNull()
  })

  it('a bundle is covered when the credit-report finding is there', () => {
    const f = forgedCreditFinding(file('all.pdf', 'pay_stub, credit_report', [['paystub_ytd_inflated', 'critical'], ['credit_report_ai_judged_fake', 'high']]), CODES)
    expect(f?.code).toBe('credit_report_ai_judged_fake')
  })

  it('other kinds of document, suspicious-but-not-forged notes and unlisted codes do not count', () => {
    expect(forgedCreditFinding(file('stub.pdf', 'pay_stub', [['pdf_producer_consumer_tool', 'high']]), CODES)).toBeNull()
    expect(forgedCreditFinding(file('c.pdf', 'credit_report', [['pdf_pure_image', 'high']]), CODES)).toBeNull()
    expect(forgedCreditFinding(file('c.pdf', 'credit_report', [['credit_report_ai_judged_fake', 'low']]), CODES)).toBeNull()
    expect(forgedCreditFinding(file('c.pdf', 'credit_report', [['credit_report_ai_verified', 'info']]), CODES)).toBeNull()
  })

  it('reads the kind list the way the route writes it', () => {
    expect(carriesCreditReport({ file_kind: 'employment_letter, credit_report' })).toBe(true)
    expect(carriesCreditReport({ file_kind: 'credit_report_summary' })).toBe(false)
    expect(carriesCreditReport({ file_kind: null })).toBe(false)
  })
})

describe('is the report the score would rest on the forged one', () => {
  const forged = [{ file: 'fake.pdf', code: 'credit_report_ai_judged_fake', evidence_en: 'e', evidence_zh: 'z' }]

  it('nothing forged — nothing to say', () => {
    expect(forgedCreditReport({ forged: [], creditFiles: ['a.pdf'], sourceFile: 'a.pdf' })).toBeNull()
  })

  it('the model transcribed the forged file', () => {
    expect(forgedCreditReport({ forged, creditFiles: ['fake.pdf'], sourceFile: 'fake.pdf' })?.file).toBe('fake.pdf')
    expect(forgedCreditReport({ forged, creditFiles: ['fake.pdf'], sourceFile: ' FAKE.pdf ' })?.file).toBe('fake.pdf')
  })

  it('a genuine report is not discredited by a forged one beside it', () => {
    expect(forgedCreditReport({ forged, creditFiles: ['fake.pdf', 'real.pdf'], sourceFile: 'real.pdf' })).toBeNull()
  })

  it('nothing transcribed, or a source we cannot match: any forged credit file answers the question', () => {
    expect(forgedCreditReport({ forged, creditFiles: ['fake.pdf'], sourceFile: null })?.file).toBe('fake.pdf')
    expect(forgedCreditReport({ forged, creditFiles: ['fake.pdf', 'real.pdf'], sourceFile: 'Equifax report' })?.file).toBe('fake.pdf')
    expect(forgedCreditReport({ forged, creditFiles: ['fake.pdf'], sourceFile: '' })?.file).toBe('fake.pdf')
  })

  it('the reason names the file, says nothing on it counts either way, and carries the finding', () => {
    const why = forgedCreditReportReason({ file: 'fake.pdf', code: 'x', evidence_en: 'Reasoning: no bureau letterhead.', evidence_zh: '原因：没有征信机构抬头。' })
    expect(why.en).toMatch(/fake\.pdf/)
    expect(why.en).toMatch(/for or against/)
    expect(why.en).toMatch(/no bureau letterhead/)
    expect(why.zh).toMatch(/fake\.pdf/)
    expect(why.zh).toMatch(/不加分也不减分/)
    expect(why.zh).toMatch(/没有征信机构抬头/)
    expect(why.zh).not.toMatch(/背调|背景调查/)
    const long = forgedCreditReportReason({ file: 'f.pdf', code: 'x', evidence_en: 'a'.repeat(900), evidence_zh: '字'.repeat(900) })
    expect(long.en.length).toBeLessThan(560)
    expect(long.zh.length).toBeLessThan(460)
  })
})

describe('rubric: a forged report scores the same whatever it prints', () => {
  const base: RubricFacts = {
    monthly_rent: 2100, claimed_monthly_income: 6283, verified_monthly_income: 6283, credit: null, creditReportUnreliable: false, crossDoc: null,
    ltbCorroborated: 0, courtDefendantHits: 0, landlordRefs: 1, declaredAddresses: 2, documentKinds: ['id', 'paystub', 'bank_statement', 'credit_report'],
    contradictions: [], forgedDocuments: 1, blankApplicationFields: 0, applicationSigned: true, creditReportAgeDays: 20,
  }
  const good = { bureau: 'Equifax', credit_score: 742, report_date: '2026-11-20', tradelines: [{ creditor: 'Visa', type: 'revolving', balance: 300, credit_limit: 8000 }], collections: [], bankruptcies: [], inquiries: [] }
  const bad = { bureau: 'Equifax', credit_score: 512, report_date: '2026-11-20', tradelines: [{ creditor: 'Visa', type: 'revolving', balance: 7900, credit_limit: 8000, past_due: 400 }], collections: [{ creditor: 'Agency', balance: 2400 }], bankruptcies: [{ date_filed: '2024-01-01' }], inquiries: [] }
  const forgedFacts = (credit: object | null): RubricFacts => ({
    ...base,
    credit: (credit ? { ...credit, unreliable: true, unreliable_kind: 'judged_forged' } : null) as never,
    creditReportUnreliable: !!credit,
    creditReportForged: true,
    creditPastDue: credit === bad ? 400 : 0, creditLateAccounts: credit === bad ? 1 : 0, hardInquiries12mo: 0, tradelineCount: credit ? 1 : null, creditHistoryMonths: credit ? 40 : null,
  } as RubricFacts)

  it('what it used to do: the printed content moved the number both ways', () => {
    const asGood = scoreRubric({ ...base, credit: good as never })
    const asBad = scoreRubric({ ...base, credit: bad as never, creditPastDue: 400, creditLateAccounts: 1 } as RubricFacts)
    expect(asGood.dimensions.credit_health).toBeGreaterThanOrEqual(80)
    expect(asBad.dimensions.credit_health).toBeLessThanOrEqual(5)
  })

  it('transcribed with a good score, transcribed with collections, or not transcribed: 45 and the same rule line', () => {
    const results = [forgedFacts(good), forgedFacts(bad), forgedFacts(null)].map(scoreRubric)
    for (const r of results) {
      expect(r.dimensions.credit_health).toBe(45)
      expect(r.unknown).toContain('credit_health')
      const credit = r.hits.filter(h => h.dim === 'credit_health').map(h => h.code)
      expect(credit).toEqual(['credit_report_judged_forged'])
    }
    expect(new Set(results.map(r => r.overall)).size).toBe(1)
  })

  it('the forgery is still priced, once, where forgeries are priced', () => {
    const r = scoreRubric(forgedFacts(good))
    expect(r.hits.some(h => h.code === 'document_forged')).toBe(true)
    expect(r.band).toBe('decline')
  })

  it('holds even if a caller sets only the forged fact on a transcribed report', () => {
    const r = scoreRubric({ ...base, credit: bad as never, creditReportForged: true, creditPastDue: 400, creditLateAccounts: 1 } as RubricFacts)
    expect(r.dimensions.credit_health).toBe(45)
    expect(r.hits.filter(h => h.dim === 'credit_health').map(h => h.code)).toEqual(['credit_report_judged_forged'])
  })

  it('a report the date-of-birth check proved impossible keeps its own rule, forged or not', () => {
    const dob = scoreRubric({ ...base, credit: { ...good, unreliable: true, unreliable_kind: 'dob_contradiction' } as never, creditReportUnreliable: true, creditReportForged: true })
    expect(dob.dimensions.credit_health).toBe(20)
    expect(dob.hits.some(h => h.code === 'credit_report_unreliable')).toBe(true)
    const noKind = scoreRubric({ ...base, credit: good as never, creditReportUnreliable: true })
    expect(noKind.dimensions.credit_health).toBe(20)
  })

  it('another person\'s report in the same upload is still "the applicant\'s own report is not usable"', () => {
    const r = scoreRubric({ ...base, credit: { ...good, unreliable: true, unreliable_kind: 'subject_mismatch' } as never, creditReportUnreliable: true, creditReportForged: true })
    expect(r.dimensions.credit_health).toBe(45)
    expect(r.hits.some(h => h.code === 'credit_report_other_subject')).toBe(true)
  })

  it('no report and no forgery is still "no bureau report supplied"; a genuine report is still scored', () => {
    const none = scoreRubric({ ...base, forgedDocuments: 0 })
    expect(none.hits.some(h => h.code === 'no_credit_report')).toBe(true)
    const real = scoreRubric({ ...base, forgedDocuments: 0, credit: good as never, creditReportForged: false })
    expect(real.hits.some(h => h.code === 'bureau_score')).toBe(true)
    expect(real.dimensions.credit_health).toBeGreaterThanOrEqual(80)
  })

  it('the rule line reads in Chinese', () => {
    const r = scoreRubric(forgedFacts(good))
    const hit = r.hits.find(h => h.code === 'credit_report_judged_forged')!
    const zh = rubricObservedZh(hit.code, hit.observed)
    expect(zh).toMatch(/伪造/)
    expect(zh).toMatch(/不计入评分/)
    expect(zh).not.toMatch(/[A-Za-z]{4,}/)
  })
})

describe('the scoring route is wired to it', () => {
  const route = read('app/api/screen-score/route.ts')

  it('collects forged credit files in the same loop that counts forged documents', () => {
    const loop = route.slice(route.indexOf('let forgedDocCount = 0'), route.indexOf('// Apply the zeroing'))
    expect(loop).toMatch(/const forgedCreditFiles: ForgedCreditFile\[\] = \[\]/)
    expect(loop).toMatch(/forgedDocCount\+\+\s+const forgedCredit = forgedCreditFinding\(pf, FORGERY_INDICATING_CODES\)\s+if \(forgedCredit\) forgedCreditFiles\.push\(forgedCredit\)/)
  })

  it('marks the report before anything reads its content', () => {
    const mark = route.indexOf("creditReport.unreliable_kind = 'judged_forged'")
    expect(mark).toBeGreaterThan(-1)
    for (const later of ['collection_agency_on_file', 'scanBureauDelinquencies(bureauText)', 'checkTradelineAges(', 'buildLandlordReadings(forensicsReport.per_file', 'analyzeCreditReport(cr as never', 'rubric = scoreRubric(rubricFacts)']) {
      expect(route.indexOf(later, mark), later).toBeGreaterThan(mark)
    }
    // …and after the report is built and the "whose report is it" check
    expect(mark).toBeGreaterThan(route.indexOf("creditReport.unreliable_kind = 'subject_mismatch'"))
  })

  it('leaves an applicant-authorised bureau pull alone, and does not overwrite an earlier verdict', () => {
    expect(route).toMatch(/const forgedCreditUpload = creditReport\?\.source === 'bureau_pull' \? null : forgedCreditReport\(\{/)
    expect(route).toMatch(/if \(creditReport && forgedCreditUpload && !creditReport\.unreliable\) \{/)
  })

  it('tells the rubric whether or not the model transcribed the report', () => {
    expect(route).toMatch(/creditReportUnreliable: creditReport\?\.unreliable === true,\s+creditReportForged: !!forgedCreditUpload,/)
  })

  it('the date-of-birth proof takes the report back from the forged rule', () => {
    expect(route).toMatch(/creditReport\.unreliable = true\s+\/\/ The deterministic proof[^\n]*\n[^\n]*\n\s+if \(creditReport\.unreliable_kind !== 'subject_mismatch'\) creditReport\.unreliable_kind = 'dob_contradiction'/)
  })

  it('every content read of the report still checks that it is evidence', () => {
    // The lines that use the report's content after the mark must go through
    // `unreliable` (or be the two that hand the whole object on).
    const after = route.slice(route.indexOf("creditReport.unreliable_kind = 'judged_forged'"))
    expect(after).toMatch(/if \(creditReport && !creditReport\.unreliable\) \{\s+const hits = \[/)
    expect(after).toMatch(/if \(creditReport && !creditReport\.unreliable\) \{\s+const bureauText/)
    expect(after).toMatch(/creditReport: creditReport && !creditReport\.unreliable \? creditReport : null,/)
    expect(after).toMatch(/const cr = creditReport && !creditReport\.unreliable \? creditReport : null/)
    expect(after).toMatch(/tradelines: creditReport\?\.unreliable \? null : creditReport\?\.tradelines \?\? null/)
  })

  it('the model is still asked to transcribe a fake report — the landlord checks it against the original', () => {
    expect(route).toMatch(/If the document is a fake\/edited credit report, still transcribe what is shown/)
  })

  it('the report page and the PDF already say such a report was not credited', () => {
    for (const p of ['app/screening/[id]/report/page.tsx', 'lib/generateReport.ts']) {
      const src = read(p)
      expect(src, p).toMatch(/cr\.unreliable/)
      expect(src, p).toMatch(/分数、账户与查询均未计入评分/)
    }
  })

  it('the type knows the new kind', () => {
    expect(read('lib/screening-types.ts')).toMatch(/unreliable_kind\?: 'dob_contradiction' \| 'subject_mismatch' \| 'judged_forged'/)
  })
})
