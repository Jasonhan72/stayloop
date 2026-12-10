// A credit report that forensics judged forged is not scored by what it prints
// (2026-12-10, ship183; user: 「改这一处」).
//
// What was wrong. The scoring prompt tells the model to transcribe a credit
// report even when it looks fake ("still transcribe what is shown but ALSO
// trigger the flag"), so the landlord can check the transcription against the
// original. Whether the model actually transcribed it varied run to run — and
// the rubric priced whatever came back: the same forged file scored 82 on
// credit when its printed score was good, 0 when it listed collections, and 45
// when the model left it out. A document we have just called a forgery was
// moving the number in both directions.
//
// What happens now. One outcome, whether or not the model transcribed it:
// the credit dimension is "not measured" (45, same as no report), with a rule
// line that says why. The forgery itself is priced where forgeries are priced
// — `document_forged` on verification and the decline band — not a second time
// here. The transcription is still stored and shown under the report's
// "not credible" banner.
//
// Two cases this does NOT touch:
//  · a report a deterministic check proved cannot be the applicant's (accounts
//    opened in childhood) keeps its own rule and its own number;
//  · an applicant-authorised bureau pull is the bureau's data, not the upload —
//    a forged upload beside it does not discredit it.

export interface ForensicsFileLike {
  file_name: string
  file_kind?: string | null
  flags: Array<{ code: string; severity: string; evidence_en?: string; evidence_zh?: string }>
}

export interface ForgedCreditFile {
  file: string
  code: string
  evidence_en: string
  evidence_zh: string
}

const SEVERITY_ORDER: Record<string, number> = { critical: 0, high: 1 }

/** Forgery codes that speak about another kind of document in the same file. */
const OTHER_DOCUMENT_CODE = /^(paystub|bank)_/

const kindsOf = (kind: string | null | undefined) => (kind || '').split(',').map(k => k.trim()).filter(Boolean)

export function carriesCreditReport(pf: { file_kind?: string | null }): boolean {
  return kindsOf(pf.file_kind).includes('credit_report')
}

/**
 * The finding that makes this file a forged credit report, or null.
 *
 * Same test the scoring route uses to count a forged document (a critical or
 * high flag whose code indicates fabrication), narrowed to files that carry a
 * credit report and to codes that are about the file as a whole or about the
 * credit report. A bundle whose only forgery finding is pay-stub arithmetic is
 * a forged document, but it is not a finding about the bureau pages.
 */
export function forgedCreditFinding(pf: ForensicsFileLike, forgeryCodes: ReadonlySet<string>): ForgedCreditFile | null {
  if (!carriesCreditReport(pf)) return null
  const hits = pf.flags
    .filter(f => (f.severity === 'critical' || f.severity === 'high') && forgeryCodes.has(f.code) && !OTHER_DOCUMENT_CODE.test(f.code))
    .sort((a, b) => (SEVERITY_ORDER[a.severity] ?? 9) - (SEVERITY_ORDER[b.severity] ?? 9))
  const top = hits[0]
  if (!top) return null
  return { file: pf.file_name, code: top.code, evidence_en: top.evidence_en || '', evidence_zh: top.evidence_zh || '' }
}

const norm = (s: string) => s.trim().toLowerCase()

/**
 * Is the credit report the score would rest on a forged one?
 *
 * `sourceFile` is the file the model says it transcribed. When it names one of
 * the uploaded credit-report files, only that file's finding counts — a genuine
 * report is not discredited by a forged one beside it. When it names nothing
 * we can match (or nothing was transcribed), any forged credit-report file
 * answers the question: we cannot show the content came from a genuine one.
 */
export function forgedCreditReport(args: {
  forged: ForgedCreditFile[]
  creditFiles: string[]
  sourceFile: string | null | undefined
}): ForgedCreditFile | null {
  const { forged, creditFiles, sourceFile } = args
  if (!forged.length) return null
  const src = typeof sourceFile === 'string' && sourceFile.trim() ? norm(sourceFile) : null
  if (src && creditFiles.some(f => norm(f) === src)) {
    return forged.find(f => norm(f.file) === src) ?? null
  }
  return forged[0]
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s)

/** The line under the report's "not credible" banner, and what the chat model is told. */
export function forgedCreditReportReason(f: ForgedCreditFile): { en: string; zh: string } {
  const en = `Forensics judged the uploaded credit report (${f.file}) to be forged. Nothing printed on it — score, accounts, collections — is counted for or against the applicant.`
  const zh = `取证判定上传的信用报告（${f.file}）为伪造。上面印的分数、账户和催收记录都不计入评分，不加分也不减分。`
  return {
    en: f.evidence_en ? `${en} ${clip(f.evidence_en, 360)}` : en,
    zh: f.evidence_zh ? `${zh}${clip(f.evidence_zh, 360)}` : zh,
  }
}
