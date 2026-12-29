'use client'

// Tenant screening, started from the AI conversation (2026-12-08; user: 「可以直接在AI对话里打字就能开始做
// 租客筛选，比如直接输入照片，文件等，然后说一下帮我查一查这个租客…就可以开始工作」). It appears under the
// assistant's reply when a landlord or a verified agent asks to screen an applicant
// (lib/agent/screeningIntent.ts) and the account passes the gate (lib/screening/chatGate.ts).
//
//   files     the files that came with the message are taken at once — all of them, not only the three a
//             turn can show the model (lib/screening/chatCarry.ts); otherwise they are picked here
//   read      each file's kind, the applicant's name and a lease's rent are read by the screening page's own
//             classifier (/api/classify-files). Nothing exists in the database yet
//   confirm   ONE thing is the person's alone: the Consumer Reporting Act s.11(3) attestation that the
//             applicant was told in writing. Nobody else knows whether that happened, so nothing can tick
//             it for them — and the screening is not created until it is ticked
//   run       the same pipeline as the page, as the person (lib/screening/chatRun.ts): the row, the
//             uploads, /api/screen-score. Quota, role and rate limits are the route's, unchanged
//   result    the score, the tier the report gave, the four parts, what it flagged, and the way into the
//             full report. Then the card asks the assistant — once — to go through the report
//
// Phase two (2026-12-08, behind app_config.screening_chat.tools — the `tools` prop):
//   confirm   an agent with a landlord client's live delegation may also record the screening under that
//             client (lib/screening/chatDelegation.ts). Never preselected; the database checks the stored
//             delegation when the row is inserted, and nothing changes it afterwards
//   result    「申请人本人核验」: the verification link, its three steps' status, and the one-time unlock
//             when the account has no Pro access (ScreeningVerifyPanel.tsx)
//
// This is a form the person submits, not an approval card: the model proposes nothing here, cannot tick
// the box and cannot press the button. It is told a card is below and, after scoring, is given the report.
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { useT } from '@/lib/i18n'
import { useSyncRef } from '@/lib/ui/useLatest'
import { useAuth } from '@/lib/useAuth'
import { getSupabaseBrowser } from '@/lib/supabase'
import type { ScreeningOffer } from '@/lib/agent/screeningIntent'
import type { AgentRole, ChatAttachment } from '@/lib/agent/types'
import { SAMPLE_UID, sampleFile, useCardSample } from '@/lib/agent/cardSamples'
import ConsumerAlertBanner from '@/components/screening/ConsumerAlertBanner'
import CorrectionsNotice from '@/components/screening/CorrectionsNotice'
import { carriedFiles } from '@/lib/screening/chatCarry'
import {
  CHAT_SCREEN_ACCEPT, CHAT_SCREEN_MAX_FILES, chatRunState, classifyForChat, convertedNoteLines, fileKey, friendlyRunError, guessKind,
  prepareForChat, rescoreChatRun, stageLabel, startChatRun, uploadNotes, watchChatRun, type RunState,
} from '@/lib/screening/chatRun'
import type { PreparedFile } from '@/lib/screening/prepareUpload'
import { REPORT_FACT_COLUMNS, kindLabel, reportHeadline, type ReportHeadline, type ReportRow } from '@/lib/screening/reportFacts'
import { readScreenDelegations, type ScreenDelegation } from '@/lib/screening/chatDelegation'
import ScreeningVerifyPanel from './ScreeningVerifyPanel'

type Step = 'loading' | 'pick' | 'reading' | 'ready' | 'running' | 'scored' | 'error'
type Saved = { screeningId?: string; explained?: boolean }
type ReadSet = { prepared: PreparedFile[]; rejected: { name: string; size: number }[]; kinds: Record<string, string[]>; name: string | null; rent: number | null; failedBatches: number; batches: number; dropped: number; refused: string | null }

/** One read of the files a MESSAGE carried per card, however often the thread mounts it again (each read is a
 *  model call per three files). Files chosen on the card itself are never answered from here. */
const READS = new Map<string, Promise<ReadSet>>()
/** The assistant is asked to go through a report once per card. */
const EXPLAINED = new Set<string>()
/** Which card asked about a screening — so an ask the conversation never sent can be handed back to it. */
const ASKED = new Map<string, { uid: string; offerId: string }>()
/** Test seam: forget the reads and the asks made so far. */
export function forgetScreeningCards() { READS.clear(); EXPLAINED.clear(); ASKED.clear() }
/**
 * The conversation did not send the ask after all — it waited for a turn to end and the person had moved to
 * another conversation by then (components/agent/AgentChat.tsx). The card is free to ask again the next time
 * it is on screen, instead of the report never being gone through.
 */
export function screeningAskNotSent(screeningId: string) {
  const asked = ASKED.get(screeningId)
  if (!asked) return
  ASKED.delete(screeningId)
  EXPLAINED.delete(asked.offerId)
  writeSaved(asked.uid, asked.offerId, { explained: false })
}

export const screeningCardKey = (uid: string, offerId: string) => `sl-screening-chat:${uid}:${offerId}`

/** The files a chat message carried, rebuilt from what the turn held: used when the files themselves were not kept. */
export function screeningFilesFromAttachments(attachments: ChatAttachment[] | undefined): File[] {
  const out: File[] = []
  for (const a of attachments ?? []) {
    if (out.length >= CHAT_SCREEN_MAX_FILES) break
    const m = /^data:([^;,]+);base64,(.+)$/.exec(a.dataUrl || '')
    if (!m || !(m[1] === 'application/pdf' || m[1].startsWith('image/'))) continue
    try {
      const bin = atob(m[2])
      const bytes = new Uint8Array(bin.length)
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
      out.push(new File([bytes], a.name || 'document', { type: m[1] }))
    } catch { /* not a file we can rebuild */ }
  }
  return out
}

function readSaved(uid: string, offerId: string): Saved {
  try {
    const raw = window.localStorage.getItem(screeningCardKey(uid, offerId))
    const v = raw ? (JSON.parse(raw) as Saved) : null
    return v && typeof v === 'object' ? v : {}
  } catch { return {} }
}
function writeSaved(uid: string, offerId: string, patch: Saved) {
  try { window.localStorage.setItem(screeningCardKey(uid, offerId), JSON.stringify({ ...readSaved(uid, offerId), ...patch })) } catch { /* no storage: the card starts over after a reload */ }
}

const INPUT = 'w-full rounded-lg border border-line-divider bg-white px-3 py-2 text-[14px] text-ink outline-none transition focus:border-brand'
const LABEL = 'mb-1 mt-3 block text-[12px] font-semibold text-body-2'
const mb = (n: number) => (n < 100 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`)

export default function ScreeningChatCard({
  offer, role, attachments, carryId, fromMail = false, resultRef, onScored, tools = false,
}: {
  offer: ScreeningOffer
  role: AgentRole
  /** what the message itself held (the first three small files) */
  attachments?: ChatAttachment[]
  /** every file the composer kept for this card (lib/screening/chatCarry.ts) */
  carryId?: string
  /** the message was a forwarded e-mail: its attachments are not taken (转来的邮件不进筛查) — the person adds the files here */
  fromMail?: boolean
  /** the screening a later reply in the thread went through: this card finished, on this device or another */
  resultRef?: string
  /** called once, when this card's screening is scored and nobody has gone through the report yet */
  onScored?: (screeningId: string) => void
  /** phase two's door is open for this account (lib/screening/chatGate.ts `tools`): the verification link and the
   *  unlock on the result, an agent's 「也记在客户名下」 before the start. Closed, the card points at the full report */
  tools?: boolean
}) {
  const { lang } = useT()
  const zh = lang === 'zh'
  const { user } = useAuth()
  // On the homepage the card shows a sample (lib/agent/cardSamples.tsx): the files it lists have no bytes, and
  // every effect and handler below that reads, uploads, scores or stores returns first.
  const sample = useCardSample('screening')
  const uid = sample ? SAMPLE_UID : (user?.id ?? null)
  const mine = role === 'landlord' || role === 'agent'
  const fid = useId()
  const fileRef = useRef<HTMLInputElement>(null)
  const boxRef = useRef<HTMLDivElement>(null)
  const acted = useRef(false)
  const started = useRef<string | null>(null)
  /** stops following the run, or waiting for the row — only when the card leaves the thread */
  const unfollow = useRef<(() => void) | null>(null)

  const [step, setStep] = useState<Step>('loading')
  const [prepared, setPrepared] = useState<PreparedFile[]>([])
  const [rejected, setRejected] = useState<{ name: string; size: number }[]>([])
  const [kinds, setKinds] = useState<Record<string, string[]>>({})
  const [name, setName] = useState('')
  const [nameRead, setNameRead] = useState(false)
  const [rent, setRent] = useState('')
  const [rentRead, setRentRead] = useState(false)
  const [noticed, setNoticed] = useState(false)
  const [note, setNote] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [run, setRun] = useState<RunState | null>(null)
  const [screeningId, setScreeningId] = useState<string | null>(null)
  const [head, setHead] = useState<ReportHeadline | null>(null)
  const [elapsed, setElapsed] = useState(0)
  /** an agent's landlord clients whose live delegation allows screening, and the one chosen ('' = the agent's own) */
  const [delegations, setDelegations] = useState<ScreenDelegation[] | null>(null)
  const [delegationId, setDelegationId] = useState('')
  const nameRef = useRef(''); useSyncRef(nameRef, name)
  const rentRef = useRef(''); useSyncRef(rentRef, rent)

  const given = useMemo(() => carriedFiles(carryId) ?? (fromMail ? [] : screeningFilesFromAttachments(attachments)), [carryId, fromMail, attachments])

  // after the person (or the files they sent) set it going, keep the new step in view — never when an old thread merely restores a result
  useEffect(() => { if (acted.current) { try { boxRef.current?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' }) } catch { /* not scrollable here */ } } }, [step])

  useEffect(() => {
    if (!sample) return
    const files = sample.files.map(sampleFile)
    setPrepared(files.map((file) => ({ file })))
    setKinds(Object.fromEntries(files.map((f, i) => [fileKey(f), sample.files[i].kinds])))
    setName(sample.name); setNameRead(!!sample.name)
    setRent(sample.rent); setRentRead(!!sample.rent)
    setStep(sample.step)
  }, [sample])

  // ── the result ──────────────────────────────────────────────────────────
  // 'unread' = the row could not be read this time. That says nothing about the screening: it is never
  // "the scoring did not finish" (a failed read used to end the wait and offer a second, real scoring).
  const showResult = useCallback(async (id: string): Promise<'scored' | 'scoring' | 'other' | 'unread'> => {
    let data: unknown = null
    try {
      const res = await getSupabaseBrowser().from('screenings').select(REPORT_FACT_COLUMNS).eq('id', id).maybeSingle()
      if (res.error) return 'unread'
      data = res.data
    } catch { return 'unread' }
    const row = data as unknown as ReportRow | null
    if (!row) return 'other'
    if (row.status === 'scored') { setHead(reportHeadline(row, zh)); setScreeningId(id); setStep('scored'); return 'scored' }
    if (row.status === 'scoring') return 'scoring'
    return 'other'
  }, [zh])

  // the assistant goes through the report once: when this card's own run ends, or when the person comes back to it
  const askOnce = useCallback((id: string) => {
    if (!uid || resultRef || !onScored || EXPLAINED.has(offer.id) || readSaved(uid, offer.id).explained) return
    EXPLAINED.add(offer.id)
    writeSaved(uid, offer.id, { screeningId: id, explained: true })
    ASKED.set(id, { uid, offerId: offer.id })
    onScored(id)
  }, [uid, resultRef, onScored, offer.id])

  // ── the run ─────────────────────────────────────────────────────────────
  // a screening that is being scored somewhere this tab cannot see (another tab, or this page was reloaded mid-way)
  const waitFor = useCallback((id: string) => {
    unfollow.current?.()
    setScreeningId(id); setStep('running'); setRun(null)
    let tries = 0
    const t = setInterval(async () => {
      tries++
      // a read that failed ('unread') is tried again on the next tick, like a row still being scored
      const r = await showResult(id).catch(() => 'unread' as const)
      if (r === 'scored') { clearInterval(t); askOnce(id) }
      else if (r === 'other' || tries > 120) { clearInterval(t); setError(zh ? '这次评分没有完成。文件已经上传，可以直接再评一次。' : 'The scoring did not finish. The files are uploaded: you can run it again.'); setStep('error') }
    }, 3000)
    unfollow.current = () => clearInterval(t)
  }, [showResult, askOnce, zh])

  const follow = useCallback(() => {
    unfollow.current?.()
    unfollow.current = watchChatRun(offer.id, (s) => {
      setRun(s)
      if (s.screeningId) setScreeningId(s.screeningId)
      if (s.phase === 'scored' && s.screeningId) {
        const id = s.screeningId
        // scored, but the row could not be read just now: keep looking instead of sitting on the progress bar
        void showResult(id).then((r) => { if (r === 'scored') askOnce(id); else if (r === 'unread') waitFor(id) }, () => waitFor(id))
      }
      else if (s.phase === 'error') {
        // being scored already (a second tab, a double start): wait for that run instead of failing this one
        if (s.code === 'in_progress' && s.screeningId) { waitFor(s.screeningId); return }
        // the row has no files (the uploads never finished): it cannot be scored again — start over with the files
        if (s.code === 'no_documents' && uid) { writeSaved(uid, offer.id, { screeningId: undefined }); setScreeningId(null) }
        setError(friendlyRunError(s.error || '', zh)); setStep('error')
      } else setStep('running')
    })
  }, [offer.id, uid, showResult, askOnce, waitFor, zh])

  // ── reading the files ───────────────────────────────────────────────────
  // `fromMessage`: these are the files the message carried, read when the card mounts. Only that read is
  // remembered per card. Files chosen on the card are read afresh every time — answering them from the
  // remembered set put the first files back in place of the ones just chosen (and an empty first read made
  // every later choice fail).
  const read = useCallback(async (incoming: File[], have: PreparedFile[], fromMessage = false) => {
    if (sample || !incoming.length) return
    acted.current = true
    setError(null); setNote(null); setStep('reading')
    const job = async (): Promise<ReadSet> => {
      const p = await prepareForChat(incoming, have.length)
      const c = p.files.length ? await classifyForChat(p.files) : { kinds: {}, applicantName: null, monthlyRent: null, failedBatches: 0, batches: 0, refused: null }
      return { prepared: p.prepared, rejected: p.rejected, kinds: c.kinds, name: c.applicantName, rent: c.monthlyRent, failedBatches: c.failedBatches, batches: c.batches, dropped: p.dropped, refused: c.refused }
    }
    let pending = fromMessage ? READS.get(offer.id) : undefined
    if (!pending) { pending = job(); if (fromMessage) READS.set(offer.id, pending) }
    let set: ReadSet
    try { set = await pending } catch { if (fromMessage) READS.delete(offer.id); setError(zh ? '这些文件没有读出来，请重试。' : 'The files could not be read. Please try again.'); setStep(have.length ? 'ready' : 'pick'); return }
    if (fromMessage && set.refused && !set.prepared.length) READS.delete(offer.id)
    const all = [...have, ...set.prepared]
    setPrepared(all)
    setRejected((r) => [...r, ...set.rejected])
    setKinds((k) => ({ ...k, ...set.kinds }))
    // what the person typed is never replaced by what was read
    if (set.name && !nameRef.current.trim()) { setName(set.name); setNameRead(true) }
    if (set.rent && !rentRef.current.trim()) { setRent(String(Math.round(set.rent))); setRentRead(true) }
    const notes: string[] = []
    if (set.dropped > 0) notes.push(zh ? `一次筛查最多 ${CHAT_SCREEN_MAX_FILES} 个文件，多出的 ${set.dropped} 个没有加入。` : `A screening takes up to ${CHAT_SCREEN_MAX_FILES} files; ${set.dropped} more were left out.`)
    if (set.failedBatches > 0 && set.failedBatches >= set.batches) notes.push(zh ? '文件类别没有认出来，先按文件名猜；不影响评分。' : 'The file kinds could not be recognised, so they are guessed from the file names; scoring is not affected.')
    setNote(notes.length ? notes.join(' ') : null)
    if (!all.length) { setError(zh ? '能读的是 PDF 或照片（单个文件不超过 25 MB）。' : 'What can be read is a PDF or a photo (25 MB a file at most).'); setStep('pick'); return }
    setStep('ready')
  }, [offer.id, zh, sample])

  // ── start: a result or a run of this card's, else the files that came with the message ──
  useEffect(() => {
    if (sample || !uid || !mine || started.current === `${uid}:${offer.id}`) return
    started.current = `${uid}:${offer.id}`
    if (chatRunState(offer.id)) { follow(); return }
    const known = resultRef || readSaved(uid, offer.id).screeningId
    if (known) {
      void showResult(known).then((r) => {
        if (r === 'scored') askOnce(known)
        // not read this time: look again shortly, never "it did not finish"
        else if (r === 'scoring' || r === 'unread') waitFor(known)
        else { setScreeningId(known); setError(zh ? '这次筛查没有做完。如果文件已经上传，可以直接再评一次；否则请重新添加文件。' : 'This screening did not finish. If the files were uploaded you can run it again; otherwise please add them again.'); setStep('error') }
      }, () => waitFor(known))
      return
    }
    if (given.length) void read(given, [], true)
    else setStep('pick')
  }, [uid, mine, offer.id, resultRef, given, follow, showResult, askOnce, waitFor, read, zh, sample])

  // An agent's delegations are read once the card has files to confirm — never for a landlord's conversation.
  const wantsDelegations = !sample && tools && role === 'agent' && !!uid && step === 'ready' && delegations === null
  useEffect(() => {
    if (!wantsDelegations || !uid) return
    let on = true
    void readScreenDelegations(uid).then((list) => { if (on) setDelegations(list) })
    return () => { on = false }
  }, [wantsDelegations, uid])

  // Leaving the thread stops the card listening — never the run, which belongs to lib/screening/chatRun.ts.
  // (A card that is not on screen must not start the assistant's turn: it would land in whichever conversation is open.)
  useEffect(() => () => { unfollow.current?.(); unfollow.current = null; started.current = null }, [])

  // elapsed seconds while it runs
  useEffect(() => {
    if (step !== 'running') return
    const from = run?.startedAt ?? Date.now()
    setElapsed(Math.max(0, Math.round((Date.now() - from) / 1000)))
    const t = setInterval(() => setElapsed(Math.max(0, Math.round((Date.now() - from) / 1000))), 1000)
    return () => clearInterval(t)
  }, [step, run?.startedAt])

  if (!uid || !mine) return null

  const begin = () => {
    if (sample || !noticed || !prepared.length || step !== 'ready') return
    acted.current = true
    const files = prepared.map((p) => p.file)
    const rentNum = Number(rent.replace(/[^\d.]/g, ''))
    void startChatRun(
      offer.id,
      {
        authId: uid, files, kinds, applicantName: name, monthlyRent: Number.isFinite(rentNum) && rentNum > 0 ? rentNum : null, notes: uploadNotes(rejected.map((r) => r.name), convertedNoteLines(prepared)), noticeConfirmed: true,
        // only a delegation the card itself listed for this agent; the database decides whether it still stands
        delegationId: tools && role === 'agent' && (delegations ?? []).some((d) => d.id === delegationId) ? delegationId : null,
      },
      (id) => writeSaved(uid, offer.id, { screeningId: id }),
    )
    setStep('running')
    follow()
  }
  const again = () => {
    if (sample) return
    if (!screeningId) { setError(null); setStep(prepared.length ? 'ready' : 'pick'); return }
    acted.current = true
    setError(null)
    const id = screeningId
    setRun(null); setStep('running')
    // Look before scoring again: the first run may have finished after this tab stopped hearing from it (the
    // request was cut when the phone slept, a poll failed). Scoring again is a real run — it costs a scoring
    // and counts against this screening's runs for the month. A row still marked as being scored goes to the
    // scoring route as before: it answers in_progress, or takes over a run that got stuck.
    void showResult(id).catch(() => 'unread' as const).then((r) => {
      if (r === 'scored') { askOnce(id); return }
      if (r === 'unread') { setError(zh ? '现在读不到这份筛查的状态，请检查网络后再试。' : 'The screening could not be read just now. Check your connection and try again.'); setStep('error'); return }
      void rescoreChatRun(offer.id, id)
      follow()
    })
  }
  const remove = (i: number) => { const next = prepared.filter((_, j) => j !== i); setPrepared(next); if (!next.length) setStep('pick') }
  const kindOf = (f: File) => { const k = kinds[fileKey(f)]; return (k && k.length ? k : [guessKind(f.name)]).map((x) => kindLabel(x, zh)).join(zh ? '、' : ', ') }
  const tag = (on: boolean) => on && <span data-testid="screening-chat-read" className="ml-1.5 inline-flex items-center rounded-full bg-brand/10 px-1.5 py-[1px] align-middle text-[10.5px] font-semibold leading-[1.5] text-brand">{zh ? 'AI 读出' : 'AI read'}</span>
  const reportHref = screeningId ? `/screening/app?screening=${screeningId}` : '/screening/app'
  const tierTone = head?.tier === 'approve' ? 'text-[#047857] bg-[#ECFDF5]' : head?.tier === 'decline' ? 'text-[#B91C1C] bg-[#FEF2F2]' : 'text-[#92400E] bg-[#FFFBEB]'

  return (
    <div ref={boxRef} className="w-full max-w-[460px] scroll-mb-4 scroll-mt-4 rounded-xl border border-line-divider bg-white p-4 text-left" data-testid="screening-chat-card" data-step={step}>
      <div className="flex items-center gap-2">
        <span className="flex h-7 w-7 flex-none items-center justify-center rounded-lg bg-[#E6F7FC] text-[#0284B5]" aria-hidden>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round"><path d="M12 3l7 3v5c0 4.5-3 8.2-7 10-4-1.8-7-5.5-7-10V6l7-3z" /><path d="M9 12l2 2 4-4" /></svg>
        </span>
        <div className="text-[14px] font-bold text-ink">{zh ? '租客筛查' : 'Tenant screening'}</div>
        <Link href={step === 'scored' ? reportHref : '/screening/app'} className="ml-auto text-[12.5px] font-semibold text-brand underline-offset-2 hover:underline" data-testid="screening-chat-open-page">
          {step === 'scored' ? (zh ? '完整报告 →' : 'Full report →') : (zh ? '筛查页 →' : 'Screening page →')}
        </Link>
      </div>

      {error && step !== 'error' && <div className="mt-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-[12.5px] text-red-700" role="alert" data-testid="screening-chat-error">{error}</div>}

      {step === 'loading' && <div className="py-6 text-center text-[12.5px] text-body-3" role="status">{zh ? '正在准备…' : 'Getting ready…'}</div>}

      {step === 'pick' && (
        <div className="mt-3" data-testid="screening-chat-pick">
          <p className="text-[12.5px] leading-relaxed text-body-2">
            {fromMail
              ? (zh ? '转来的邮件里的附件不会自动进筛查。请在这里把申请人的材料加进来（PDF 或照片）。' : 'Attachments of a forwarded e-mail are not taken into a screening automatically. Please add the applicant’s documents here (PDFs or photos).')
              : (zh ? '把申请人自愿提交的材料加进来（PDF 或照片）：证件、工资单或在职信、信用报告、银行流水、前房东推荐信。我会认出每份是什么、读出姓名和月租。' : 'Add the documents the applicant chose to give you (PDFs or photos): ID, pay stubs or an employment letter, a credit report, bank statements, a landlord reference. I work out what each one is and read the name and the rent.')}
          </p>
          <button type="button" onClick={() => fileRef.current?.click()} className="mt-3 w-full rounded-lg border-2 border-dashed border-line-divider bg-[#F8FAFC] px-4 py-5 text-center transition hover:border-brand" data-testid="screening-chat-choose">
            <span className="block text-[13.5px] font-bold text-ink">{zh ? '选择文件' : 'Choose files'}</span>
            <span className="mt-0.5 block text-[11.5px] text-body-3">{zh ? `PDF 或照片 · 最多 ${CHAT_SCREEN_MAX_FILES} 个 · 单个 25 MB 以内` : `PDFs or photos · up to ${CHAT_SCREEN_MAX_FILES} files · 25 MB each`}</span>
          </button>
        </div>
      )}
      <input
        ref={fileRef}
        type="file"
        accept={CHAT_SCREEN_ACCEPT}
        multiple
        className="hidden"
        aria-label={zh ? '选择申请人的材料' : 'Choose the applicant’s documents'}
        data-testid="screening-chat-file"
        onChange={(e) => { const list = Array.from(e.target.files ?? []); e.target.value = ''; if (list.length) void read(list, prepared) }}
      />

      {step === 'reading' && (
        <div className="py-7 text-center" data-testid="screening-chat-reading" role="status">
          <div className="inline-block h-7 w-7 animate-spin rounded-full border-2 border-[#00ACE4] border-t-transparent" />
          <p className="mt-2.5 text-[12.5px] text-body-3">{zh ? '正在读这些文件：认类别、读姓名和月租…' : 'Reading the files: their kinds, the name and the rent…'}</p>
        </div>
      )}

      {step === 'ready' && (
        <div className="mt-1" data-testid="screening-chat-ready">
          <p className="mt-2 text-[12px] leading-relaxed text-body-3">
            {zh ? `${prepared.length} 个文件已经读过。核对一下，勾选下面那一项，就可以开始。` : `${prepared.length} file${prepared.length === 1 ? '' : 's'} read. Check them, tick the box below, and it can start.`}
          </p>
          <ul className="mt-2 space-y-1.5" data-testid="screening-chat-files">
            {prepared.map((p, i) => (
              <li key={`${fileKey(p.file)}-${i}`} className="flex items-center gap-2 rounded-lg border border-line-divider bg-white px-3 py-1.5" data-testid="screening-chat-file-row">
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13px] text-ink">{p.file.name}</span>
                  <span className="block truncate text-[11.5px] text-body-3">{kindOf(p.file)} · {mb(p.file.size)}{p.originalSize != null ? (zh ? ' · 已压缩' : ' · compressed') : ''}{p.convertedFrom ? (zh ? ' · 由大 PDF 转成图片' : ' · from an oversized PDF') : ''}</span>
                </span>
                <button type="button" onClick={() => remove(i)} className="flex-none text-[15px] leading-none text-body-3 transition hover:text-danger" aria-label={zh ? `移除 ${p.file.name}` : `Remove ${p.file.name}`}>×</button>
              </li>
            ))}
          </ul>
          {prepared.length < CHAT_SCREEN_MAX_FILES && (
            <button type="button" onClick={() => fileRef.current?.click()} className="mt-2 text-[12.5px] font-semibold text-brand underline-offset-2 hover:underline" data-testid="screening-chat-add">{zh ? '＋ 再加文件' : '+ Add more files'}</button>
          )}
          {rejected.length > 0 && (
            <p className="mt-2 rounded-lg bg-amber-50 px-3 py-2 text-[12px] leading-relaxed text-amber-800" data-testid="screening-chat-rejected">
              {zh ? `这 ${rejected.length} 个文件太大（单个上限 25 MB），没有加入，报告里会注明没看到它们：` : `${rejected.length} file${rejected.length === 1 ? ' is' : 's are'} over the 25 MB limit and left out; the report will say it did not see ${rejected.length === 1 ? 'it' : 'them'}: `}{rejected.map((r) => r.name).join(zh ? '、' : ', ')}
            </p>
          )}
          {note && <p className="mt-2 text-[12px] leading-relaxed text-body-3" data-testid="screening-chat-note">{note}</p>}

          <label htmlFor={`${fid}-name`} className={LABEL}>{zh ? '申请人姓名' : 'Applicant’s name'}{tag(nameRead)}</label>
          <input id={`${fid}-name`} className={INPUT} value={name} onChange={(e) => { setName(e.target.value); setNameRead(false) }} placeholder={zh ? '可以留空，报告会从文件里读' : 'May be left blank: the report reads it from the files'} autoComplete="off" data-testid="screening-chat-name" />
          <label htmlFor={`${fid}-rent`} className={LABEL}>{zh ? '月租（加元）' : 'Monthly rent (CAD)'}{tag(rentRead)}</label>
          <input id={`${fid}-rent`} className={INPUT} value={rent} onChange={(e) => { setRent(e.target.value); setRentRead(false) }} inputMode="numeric" placeholder={zh ? '填了才能算收入与租金的比例' : 'Needed to work out income against rent'} autoComplete="off" data-testid="screening-chat-rent" />

          {role === 'agent' && tools && delegations && delegations.length > 0 && (
            <div data-testid="screening-chat-delegation">
              <label htmlFor={`${fid}-deleg`} className={LABEL}>{zh ? '报告记在谁名下' : 'Who the report is recorded under'}</label>
              <select id={`${fid}-deleg`} className={INPUT} value={delegationId} onChange={(e) => setDelegationId(e.target.value)} data-testid="screening-chat-delegation-select">
                <option value="">{zh ? '只记在我（经纪）名下' : 'Me (the agent) only'}</option>
                {delegations.map((d) => <option key={d.id} value={d.id}>{zh ? `也记在客户 ${d.who} 名下（委托到 ${d.until}）` : `Also under my client ${d.who} (delegation until ${d.until})`}</option>)}
              </select>
              <p className="mt-1 text-[11.5px] leading-relaxed text-body-3" data-testid="screening-chat-delegation-note">
                {delegationId
                  ? (zh ? '这位客户在自己的账号里也能看到这份报告。委托到期或被撤销之后，你就看不到它了，客户仍然看得到。开始以后不能改。' : 'This client will also be able to read the report in their own account. Once the delegation expires or is revoked you can no longer read it; the client still can. It cannot be changed after the start.')
                  : (zh ? '可选。选了客户，客户在自己的账号里也能看到这份报告；这一项只由你来选，开始以后不能改。' : 'Optional. With a client chosen, they can also read the report in their own account. This is yours alone to choose, and it cannot be changed after the start.')}
              </p>
            </div>
          )}
          {role === 'agent' && tools && delegations && delegations.length === 0 && (
            <p className="mt-3 text-[11.5px] leading-relaxed text-body-3" data-testid="screening-chat-agent-own">
              {zh ? <>这次筛查记在你（经纪）名下。想让房东客户在自己的账号里也看到报告：在 <Link href="/agent/clients" className="font-semibold text-brand underline-offset-2 hover:underline">客户表</Link> 发起委托，客户确认后这里会多出一个选项。</> : <>This screening is recorded in your account. For a landlord client to see the report in theirs, propose a delegation from the <Link href="/agent/clients" className="font-semibold text-brand underline-offset-2 hover:underline">client table</Link>; once they confirm, an option appears here.</>}
            </p>
          )}

          <label className={`mt-4 flex cursor-pointer items-start gap-2.5 rounded-xl border px-3 py-2.5 text-[12.5px] leading-relaxed text-ink ${noticed ? 'border-[#BBF7D0] bg-[#F0FDF4]' : 'border-[#D3E3EF] bg-[#F3F8FC]'}`} data-testid="screening-chat-notice">
            <input type="checkbox" checked={noticed} onChange={(e) => setNoticed(e.target.checked)} className="mt-[3px] h-4 w-4 flex-none accent-[#00ACE4]" data-testid="screening-chat-notice-box" />
            <span>
              {zh ? '申请人已收到书面通知，知道会被筛查（Form 410 / 申请页同意 / 收件链接授权）· 《消费者报告法》s.11(3)' : 'The applicant has been notified in writing that they will be screened (Form 410 / the application page consent / an intake-link authorisation) · Consumer Reporting Act s.11(3)'}
              <span className="mt-1 block text-[11.5px] text-body-3">
                {zh ? '只有这一项要你自己勾：申请人有没有收到书面通知，只有你知道，AI 助理不能替你确认。读文件、上传、评分都是自动的。勾选会记录在这份筛查上。' : 'This is the one thing that is yours to tick: only you know whether the applicant was told in writing, so the AI Agent cannot confirm it for you. Reading, uploading and scoring are automatic. The attestation is recorded on the screening.'}
              </span>
            </span>
          </label>

          <button type="button" onClick={begin} disabled={!noticed || !prepared.length} className="mt-3 w-full rounded-lg py-2.5 text-[14px] font-bold text-white transition hover:brightness-95 disabled:opacity-50" style={{ background: '#00ACE4' }} data-testid="screening-chat-start">
            {zh ? '开始筛查' : 'Start screening'}
          </button>
          <p className="mt-2 text-center text-[11.5px] leading-relaxed text-body-3">
            {zh ? '开始之前什么都不会上传或保存。筛查计入你本月的额度；费用不能向申请人收取（RTA s.134）。' : 'Nothing is uploaded or saved before you start. The screening counts toward this month’s allowance; its cost may not be charged to the applicant (RTA s.134).'}
          </p>
        </div>
      )}

      {step === 'running' && (
        <div className="mt-3" data-testid="screening-chat-running" role="status">
          <div className="flex items-baseline justify-between gap-3">
            <span className="min-w-0 truncate text-[13px] font-semibold text-ink">{run ? (run.phase === 'uploading' || run.phase === 'starting' ? (zh ? '安全上传文件' : 'Uploading files securely') : stageLabel(run.stage, zh)) : (zh ? '正在评分' : 'Scoring')}</span>
            <span className="flex-none text-[12px] tabular-nums text-body-3">{run ? `${Math.round(run.pct)}% · ` : ''}{elapsed}s</span>
          </div>
          <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-[#E8EEF3]"><div className="h-full rounded-full bg-[#00ACE4] transition-[width] duration-500" style={{ width: `${Math.max(3, Math.min(100, run?.pct ?? 8))}%` }} /></div>
          {run?.detail && <p className="mt-1.5 truncate text-[11.5px] text-body-3">{zh ? run.detail.zh : run.detail.en}</p>}
          {run && run.skipped.length > 0 && <p className="mt-1.5 text-[11.5px] text-amber-800">{zh ? `没有传上去、已跳过：${run.skipped.join('、')}` : `Not uploaded, skipped: ${run.skipped.join(', ')}`}</p>}
          <p className="mt-2 text-[11.5px] leading-relaxed text-body-3">{zh ? '一般需要一到三分钟。这期间请不要关闭或刷新这个页面；可以继续在对话里问别的。' : 'This usually takes one to three minutes. Please do not close or reload the page meanwhile; you can go on asking other things in the conversation.'}</p>
        </div>
      )}

      {step === 'error' && (
        <div className="mt-3" data-testid="screening-chat-failed">
          <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-[12.5px] leading-relaxed text-red-700" role="alert">{error || (zh ? '没有做成。' : 'It did not go through.')}</p>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <button type="button" onClick={again} className="rounded-lg border border-line-divider px-3 py-1.5 text-[12.5px] font-semibold text-body" data-testid="screening-chat-retry">{screeningId ? (zh ? '再评一次' : 'Run it again') : (zh ? '重试' : 'Retry')}</button>
            <Link href={reportHref} className="text-[12.5px] font-semibold text-brand underline-offset-2 hover:underline">{zh ? '到筛查页处理 →' : 'Handle it on the screening page →'}</Link>
          </div>
        </div>
      )}

      {step === 'scored' && head && screeningId && (
        <div className="mt-3" data-testid="screening-chat-result">
          <ConsumerAlertBanner screeningId={screeningId} zh={zh} className="mb-3" />
          <div className="flex items-center gap-3">
            <div className="flex h-14 w-14 flex-none flex-col items-center justify-center rounded-xl bg-[#F3F8FC]">
              <span className="text-[20px] font-extrabold leading-none text-ink" data-testid="screening-chat-score">{head.overall ?? '—'}</span>
              <span className="mt-0.5 text-[10px] text-body-3">/ 100</span>
            </div>
            <div className="min-w-0">
              <div className="truncate text-[14px] font-bold text-ink">{head.name || (zh ? '申请人' : 'Applicant')}</div>
              {head.tierText && <span className={`mt-1 inline-flex rounded-full px-2 py-[2px] text-[11.5px] font-semibold ${tierTone}`} data-testid="screening-chat-tier">{zh ? '报告给的档位：' : 'Tier in the report: '}{head.tierText}</span>}
            </div>
          </div>
          <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-1.5" data-testid="screening-chat-dims">
            {head.dims.map((d) => (
              <div key={d.key} className="flex items-baseline justify-between gap-2 border-b border-line-divider/60 pb-1">
                <dt className="min-w-0 truncate text-[12px] text-body-2">{d.label}</dt>
                <dd className="flex-none text-[12.5px] font-semibold tabular-nums text-ink">{d.unknown || d.score == null ? (zh ? '证据不足' : 'Not enough evidence') : d.score}</dd>
              </div>
            ))}
          </dl>
          <p className="mt-2 text-[11.5px] leading-relaxed text-body-3">
            {[
              head.coveragePct != null ? (zh ? `证据覆盖 ${head.coveragePct}%` : `Evidence coverage ${head.coveragePct}%`) : '',
              zh ? `外部核验 ${head.verified.n}/3` : `Third-party checks ${head.verified.n}/3`,
              head.fileCount ? (zh ? `${head.fileCount} 个文件` : `${head.fileCount} file${head.fileCount === 1 ? '' : 's'}`) : '',
            ].filter(Boolean).join(' · ')}
          </p>
          {head.flags.length > 0 && (
            <div className="mt-2" data-testid="screening-chat-flags">
              <div className="text-[12px] font-semibold text-body-2">{zh ? '报告标出的事项' : 'What the report flagged'}</div>
              <ul className="mt-1 space-y-0.5">
                {head.flags.slice(0, 5).map((f) => <li key={f} className="text-[12.5px] leading-relaxed text-ink">· {f}</li>)}
                {head.flags.length > 5 && <li className="text-[12px] text-body-3">{zh ? `还有 ${head.flags.length - 5} 项，见完整报告` : `${head.flags.length - 5} more in the full report`}</li>}
              </ul>
            </div>
          )}
          <CorrectionsNotice screeningId={screeningId} zh={zh} className="mt-3" />
          {tools && (role === 'landlord' || role === 'agent') && <ScreeningVerifyPanel uid={uid} screeningId={screeningId} role={role} applicantName={head.name} zh={zh} />}
          <p className="mt-3 text-[11.5px] leading-relaxed text-body-3">
            {tools
              ? (zh ? '档位是报告给的参考，录取与否由你决定。深度核查、导出 PDF 在完整报告里。' : 'The tier is the report’s reading, for reference: whether to accept is your decision. The deep check and the PDF export are in the full report.')
              : (zh ? '档位是报告给的参考，录取与否由你决定。深度核查、给申请人发核验链接、导出 PDF 都在完整报告里。' : 'The tier is the report’s reading, for reference: whether to accept is your decision. The deep check, the applicant verification link and the PDF export are in the full report.')}
          </p>
          <Link href={reportHref} className="mt-3 inline-flex min-h-[40px] items-center rounded-lg px-4 text-[13.5px] font-bold text-white transition hover:brightness-95" style={{ background: '#00ACE4' }} data-testid="screening-chat-open">
            {zh ? '打开完整报告 →' : 'Open the full report →'}
          </Link>
        </div>
      )}
    </div>
  )
}
