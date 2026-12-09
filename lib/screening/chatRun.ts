'use client'

// 对话里做租客筛查 · the run (2026-12-08). What the screening card does, as the signed-in person:
// the same steps, in the same order, with the same strings as the screening page
// (app/screening/app/page.tsx — handleFiles, classifyNewFiles, runAnalysis). The page keeps its own
// copy because that module is not to be touched; tests/screeningChat20261208.spec.ts reads the page's
// source and fails when the two drift (bucket, path, row shape, notice stamp, the notes the scoring
// model reads, the file-kind guess, the pipeline stages).
//
//   prepare   phone photos are downscaled, an oversized PDF becomes page images (lib/screening/prepareUpload.ts)
//   classify  POST /api/classify-files in batches of three: each file's kinds, the applicant's name, a lease's rent
//   run       insert the `screenings` row → stamp the s.11(3) notice → upload to `tenant-files` → write the
//             manifest → POST /api/screen-score, polling `screenings.progress` while it works
//
// Nothing is created before `startChatRun`: preparing and classifying leave no row behind.
//
// A run belongs to this module, not to the card that started it: the thread re-mounts its cards (a new
// message, a scroll, another conversation opened and closed), and a scoring request that is thrown away
// half-way leaves a row stuck at `scoring`. So the request is never aborted from here; a card that
// mounts again finds its run in the registry and carries on showing it.
import { getSupabaseBrowser } from '@/lib/supabase'
import { SCREENING_ROLE_DB_ERROR, SCREENING_ROLE_MESSAGE } from './roleGate'
import { prepareUploads, type PreparedFile } from './prepareUpload'
import { CHAT_SCREEN_MAX_FILES } from './chatCarry'
import { DELEGATION_DB_ERROR, delegationEndedText } from './chatDelegation'

export { CHAT_SCREEN_MAX_FILES } from './chatCarry'
export const CHAT_CLASSIFY_BATCH = 3
export const CHAT_SCREEN_ACCEPT = 'application/pdf,image/*,.pdf,.heic,.heif'
export const SCREEN_BUCKET = 'tenant-files'

/** The stages /api/screen-score writes into screenings.progress — the same list the page shows. */
export const CHAT_PIPELINE_STAGES: { key: string; pct: number; zh: string; en: string }[] = [
  { key: 'uploading', pct: 3, zh: '安全上传文件', en: 'Uploading files securely' },
  { key: 'signing_files', pct: 6, zh: '生成加密文件链接', en: 'Signing encrypted file URLs' },
  { key: 'court_and_forensics', pct: 16, zh: '法院记录检索 × 文件取证', en: 'Court records × document forensics' },
  { key: 'ai_scoring', pct: 38, zh: 'AI 深度分析全部文件', en: 'AI analyzing all documents' },
  { key: 'post_processing', pct: 72, zh: '计算风险门槛与扣分', en: 'Applying risk gates & penalties' },
  { key: 'supplemental_courts', pct: 86, zh: '补充法院检索（AI 提取的姓名）', en: 'Supplemental court search (AI-extracted names)' },
  { key: 'done', pct: 100, zh: '生成风险报告', en: 'Building the risk report' },
]
const stageIndex = (key: string) => CHAT_PIPELINE_STAGES.findIndex((s) => s.key === key)
export function stageLabel(key: string, zh: boolean): string {
  const s = CHAT_PIPELINE_STAGES.find((x) => x.key === key)
  return s ? (zh ? s.zh : s.en) : ''
}

/** The file-name guess used when the classifier returned nothing for a file. Same rules as the page. */
export function guessKind(name: string): string {
  const n = name.toLowerCase()
  if (n.includes('paystub') || n.includes('pay_stub') || n.includes('payslip') || n.includes('pay-stub') || n.includes('wage') || n.match(/\bpay\b/)) return 'pay_stub'
  if (n.includes('passport') || n.includes('license') || n.includes('licence') || n.includes('permit') || n.includes('driver') || n.match(/\bid[-_. ]/) || n.match(/^id[-_. ]/) || n.endsWith('_id.jpg') || n.endsWith('_id.png')) return 'id_document'
  if (n.includes('credit')) return 'credit_report'
  if (n.includes('bank') || n.includes('statement')) return 'bank_statement'
  if (n.includes('contract') || n.includes('employ') || n.includes('letter')) return 'employment_letter'
  if (n.includes('offer') || n.includes('study permit') || n.includes('admission')) return 'offer_letter'
  if (n.includes('reference') || n.includes('landlord')) return 'reference'
  return 'other'
}

export const fileKey = (f: { name: string; size: number }) => `${f.name}__${f.size}`
export const safeFileName = (name: string) => name.replace(/[^a-zA-Z0-9._-]/g, '_')
export const screeningFilePath = (authId: string, screeningId: string, stamp: number, i: number, name: string) => `screenings/${authId}/${screeningId}/${stamp}_${i}_${safeFileName(name)}`

/** One line per PDF that was turned into page images, in the wording the scoring model is given. */
export function convertedNoteLines(prepared: PreparedFile[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const a of prepared) {
    const m = a.convertedFrom
    if (!m || seen.has(m.name)) continue
    seen.add(m.name)
    out.push(`${m.name} (${(m.size / 1024 / 1024).toFixed(1)} MB) -> ${m.pageCount} page(s)`)
  }
  return out
}

/**
 * `screenings.notes` for a new row: what the scoring model must know about files it will not see whole.
 * The two sentences are the page's, word for word — the model's prompt was written against them.
 */
export function uploadNotes(rejectedNames: string[], converted: string[]): string | null {
  const parts: string[] = []
  if (rejectedNames.length > 0) parts.push(`[NOT UPLOADED — over the 25 MB per-file cap, these documents were NOT seen: ${rejectedNames.join(', ')}]`)
  if (converted.length > 0) parts.push(`[CONVERTED — these PDFs exceeded 25 MB and were rasterized client-side to image pages (original PDF structure unavailable to forensics): ${converted.join('; ')}]`)
  return parts.length > 0 ? parts.join('\n') : null
}

export type PreparedSet = { files: File[]; prepared: PreparedFile[]; rejected: { name: string; size: number }[]; compressed: number }

/** Downscale and convert, and keep to the card's limit. */
export async function prepareForChat(incoming: File[], have = 0): Promise<PreparedSet & { dropped: number }> {
  const res = await prepareUploads(incoming)
  const room = Math.max(CHAT_SCREEN_MAX_FILES - have, 0)
  const prepared = res.accepted.slice(0, room)
  return {
    files: prepared.map((a) => a.file),
    prepared,
    rejected: res.rejected.map((r) => ({ name: r.name, size: r.size })),
    compressed: prepared.filter((a) => a.originalSize != null).length,
    dropped: res.accepted.length - prepared.length,
  }
}

export type Classified = { kinds: Record<string, string[]>; applicantName: string | null; monthlyRent: number | null; failedBatches: number; batches: number; refused: string | null }

/** Ask the classifier what each file is. A batch that fails leaves its files to the file-name guess. */
export async function classifyForChat(files: File[]): Promise<Classified> {
  const sb = getSupabaseBrowser()
  const batches: File[][] = []
  for (let i = 0; i < files.length; i += CHAT_CLASSIFY_BATCH) batches.push(files.slice(i, i + CHAT_CLASSIFY_BATCH))
  const { data: { session } } = await sb.auth.getSession()
  type BatchResult = { classifications?: { index: number; kinds: string[] }[]; applicant_name?: string | null; monthly_rent?: number | null; error?: string }
  let refused: string | null = null
  const results = await Promise.allSettled(
    batches.map(async (batch): Promise<BatchResult> => {
      const form = new FormData()
      for (const f of batch) form.append('files', f, f.name)
      const res = await fetch('/api/classify-files', { method: 'POST', headers: { Authorization: `Bearer ${session?.access_token || ''}` }, body: form })
      if (!res.ok) {
        const body = await res.text().catch(() => '')
        // the role refusal and the hourly limit are worth saying; anything else falls back to the file name
        if (res.status === 403 || res.status === 429) { try { refused = String((JSON.parse(body) as { error?: string }).error || '') || `HTTP ${res.status}` } catch { refused = `HTTP ${res.status}` } }
        throw new Error(`HTTP ${res.status}: ${body.slice(0, 200)}`)
      }
      const data = (await res.json()) as BatchResult
      if (data.error) throw new Error(data.error)
      return data
    }),
  )
  const kinds: Record<string, string[]> = {}
  let applicantName: string | null = null
  let monthlyRent: number | null = null
  let failedBatches = 0
  for (let bi = 0; bi < batches.length; bi++) {
    const r = results[bi]
    if (r.status === 'fulfilled') {
      for (const c of r.value.classifications || []) {
        const f = batches[bi][c.index]
        if (f) kinds[fileKey(f)] = Array.isArray(c.kinds) ? c.kinds : []
      }
      if (!applicantName && r.value.applicant_name) applicantName = r.value.applicant_name
      if (monthlyRent === null && typeof r.value.monthly_rent === 'number' && r.value.monthly_rent > 0) monthlyRent = r.value.monthly_rent
    } else {
      failedBatches++
      for (const f of batches[bi]) kinds[fileKey(f)] = []
    }
  }
  return { kinds, applicantName, monthlyRent, failedBatches, batches: batches.length, refused }
}

// ── the run ──────────────────────────────────────────────────────────────────

export type RunState = {
  phase: 'starting' | 'uploading' | 'scoring' | 'scored' | 'error'
  screeningId: string | null
  stage: string
  pct: number
  detail: { zh: string; en: string } | null
  startedAt: number
  /** files that never uploaded (the run went on without them) */
  skipped: string[]
  error: string | null
  /** the scoring route's refusal code, when it gave one: in_progress · no_documents · rate_limited … */
  code: string | null
}

export type RunInput = {
  authId: string
  files: File[]
  kinds: Record<string, string[]>
  applicantName: string
  monthlyRent: number | null
  notes: string | null
  /** the person ticked the s.11(3) box on the card — a run is never started without it */
  noticeConfirmed: true
  /** an agent chose 「也记在客户名下」 on the card (lib/screening/chatDelegation.ts). The database checks the
   *  stored delegation when the row is inserted and refuses one that is not the caller's, live and allowing
   *  screening; nothing can change it afterwards. Absent = the screening is the person's own. */
  delegationId?: string | null
}

type Run = { state: RunState; listeners: Set<(s: RunState) => void>; done: Promise<RunState> }
const RUNS = new Map<string, Run>()

/** Test seam: forget every run. */
export function forgetChatRuns() { RUNS.clear() }

export function chatRunState(key: string): RunState | null { return RUNS.get(key)?.state ?? null }

export function watchChatRun(key: string, fn: (s: RunState) => void): () => void {
  const run = RUNS.get(key)
  if (!run) return () => {}
  run.listeners.add(fn)
  fn(run.state)
  return () => { run.listeners.delete(fn) }
}

function open(key: string, screeningId: string | null): { run: Run; set: (patch: Partial<RunState>) => void; finish: () => void } {
  let finish: () => void = () => {}
  const run: Run = {
    state: { phase: 'starting', screeningId, stage: 'uploading', pct: 0, detail: null, startedAt: Date.now(), skipped: [], error: null, code: null },
    listeners: new Set(),
    done: Promise.resolve(null as unknown as RunState),
  }
  run.done = new Promise<RunState>((resolve) => { finish = () => resolve(run.state) })
  RUNS.set(key, run)
  const set = (patch: Partial<RunState>) => {
    run.state = { ...run.state, ...patch }
    for (const fn of Array.from(run.listeners)) { try { fn(run.state) } catch { /* a listener must not stop the run */ } }
  }
  return { run, set, finish }
}

/** Poll the row's progress while the scoring request is in flight. Returns the stopper. */
function trackProgress(screeningId: string, set: (patch: Partial<RunState>) => void, get: () => RunState): () => void {
  const sb = getSupabaseBrowser()
  let stop = false
  let lastServerPct = 3
  let lastStageIdx = -1
  let sawServer = false
  const poll = setInterval(async () => {
    if (stop) return
    try {
      const { data } = await sb.from('screenings').select('progress').eq('id', screeningId).maybeSingle()
      const p = (data as Record<string, unknown> | null)?.progress as { pct?: number; stage?: string; detail_zh?: string | null; detail_en?: string | null } | undefined
      if (stop || !p || typeof p.pct !== 'number' || !p.stage) return
      sawServer = true
      lastServerPct = Math.max(lastServerPct, p.pct)
      const idx = stageIndex(p.stage)
      const patch: Partial<RunState> = { pct: Math.max(get().pct, Math.min(p.pct, 99)) }
      // out-of-order answers must never move the stage backwards
      if (idx >= lastStageIdx) {
        lastStageIdx = idx
        patch.stage = p.stage
        const zh = p.detail_zh || p.detail_en || ''
        const en = p.detail_en || p.detail_zh || ''
        if (zh) patch.detail = { zh, en }
      }
      set(patch)
    } catch { /* polling must never break the run */ }
  }, 1100)
  const creep = setInterval(() => {
    if (stop) return
    const cap = sawServer ? Math.min(lastServerPct + 12, 97) : 92
    const step = sawServer ? 0.45 : 0.18
    const cur = get().pct
    if (cur < cap) set({ pct: Math.min(cap, cur + step) })
  }, 500)
  return () => { stop = true; clearInterval(poll); clearInterval(creep) }
}

async function score(screeningId: string, set: (patch: Partial<RunState>) => void, get: () => RunState): Promise<void> {
  const sb = getSupabaseBrowser()
  set({ phase: 'scoring', stage: 'signing_files', pct: Math.max(get().pct, 5) })
  const stopTracking = trackProgress(screeningId, set, get)
  try {
    const { data: { session } } = await sb.auth.getSession()
    const res = await fetch('/api/screen-score', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session?.access_token || ''}` },
      body: JSON.stringify({ screening_id: screeningId }),
    })
    // a 502 from the edge is HTML: never let the parse error be the message
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>
    stopTracking()
    // long runs answer 200 with a keepalive stream and carry a failure as { error, __status }
    if (!res.ok || typeof data.error === 'string') {
      set({ phase: 'error', error: (data.error as string) || `Scoring failed (HTTP ${res.status})`, code: typeof data.code === 'string' ? data.code : null })
      return
    }
    if (typeof data.overall !== 'number') {
      set({ phase: 'error', error: '评分服务返回了不完整的结果,请重试。 / The scoring service returned an incomplete result. Please retry.', code: 'incomplete' })
      return
    }
    set({ phase: 'scored', stage: 'done', pct: 100, detail: null, error: null, code: null })
  } catch (e) {
    stopTracking()
    set({ phase: 'error', error: (e as Error)?.message || 'Failed to fetch', code: 'network' })
  }
}

/**
 * Create the screening, upload the files and score it. `onRow` is called as soon as the row exists, so
 * the card can remember which screening is its own even if the page is closed mid-upload.
 */
export function startChatRun(key: string, input: RunInput, onRow?: (screeningId: string) => void): Promise<RunState> {
  const existing = RUNS.get(key)
  if (existing && (existing.state.phase === 'starting' || existing.state.phase === 'uploading' || existing.state.phase === 'scoring')) return existing.done
  const { run, set, finish } = open(key, null)
  const get = () => run.state
  void (async () => {
    const sb = getSupabaseBrowser()
    try {
      // 1. the row — refused by the database for an account that may not screen (guard_screening_role)
      const { data: row, error: insertErr } = await sb
        .from('screenings')
        .insert({
          landlord_id: input.authId,
          // the page's own rule: only a live delegation that allows screening is recorded (guard_screening_delegation decides)
          delegation_id: input.delegationId || null,
          tenant_name: input.applicantName.trim() || null,
          monthly_rent: input.monthlyRent && input.monthlyRent > 0 ? input.monthlyRent : null,
          status: 'uploading',
          notes: input.notes,
        })
        .select('id')
        .single()
      if (insertErr || !row) {
        if (insertErr?.message?.includes(SCREENING_ROLE_DB_ERROR)) throw new Error(`${SCREENING_ROLE_MESSAGE.zh} / ${SCREENING_ROLE_MESSAGE.en}`)
        if (insertErr?.message?.includes(DELEGATION_DB_ERROR)) throw new Error(`${delegationEndedText(true)} / ${delegationEndedText(false)}`)
        throw new Error(insertErr?.message || 'Failed to create screening record')
      }
      const screeningId = row.id as string
      set({ phase: 'uploading', screeningId, pct: 2 })
      try { onRow?.(screeningId) } catch { /* remembering is the card's business */ }
      // s.11(3): the person's own attestation, made on the card; a failure to stamp never blocks the run
      try {
        await sb.from('screenings').update({ notice_confirmed_at: new Date().toISOString(), notice_confirmed_how: 'landlord_attested' }).eq('id', screeningId)
      } catch { /* non-blocking */ }

      // 2. uploads — one at a time, two retries each; a file that will not go is skipped, not fatal
      const stamp = Date.now()
      const MAX_RETRIES = 2
      const uploaded: { path: string; name: string; size: number; mime: string; kind: string }[] = []
      const failed: string[] = []
      await sb.auth.refreshSession()
      for (let i = 0; i < input.files.length; i++) {
        const f = input.files[i]
        const path = screeningFilePath(input.authId, screeningId, stamp, i, f.name)
        let ok = false
        for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
          try {
            const { error: upErr } = await sb.storage.from(SCREEN_BUCKET).upload(path, f, { contentType: f.type, upsert: attempt > 0 })
            if (!upErr) {
              const ai = input.kinds[fileKey(f)]
              uploaded.push({ path, name: f.name, size: f.size, mime: f.type || 'application/octet-stream', kind: ai && ai.length > 0 ? ai.join(',') : guessKind(f.name) })
              ok = true
              break
            }
          } catch { /* network-level failure: retry after a pause */ }
          if (attempt < MAX_RETRIES) await new Promise((r) => setTimeout(r, 1200 * (attempt + 1)))
        }
        if (!ok) failed.push(f.name)
        set({ pct: 2 + ((i + 1) / input.files.length) * 3, skipped: failed.slice() })
      }
      if (uploaded.length === 0) throw new Error(`所有文件上传失败（${failed.join('、')}），请检查网络后重试 / All files failed to upload (${failed.join(', ')}). Check your network and retry.`)
      await sb.from('screenings').update({ files: uploaded }).eq('id', screeningId)

      // 3. score
      await score(screeningId, set, get)
    } catch (e) {
      set({ phase: 'error', error: (e as Error)?.message || 'error', code: null })
    } finally {
      finish()
    }
  })()
  return run.done
}

/** Score a screening that already has its files (a run that failed after the uploads, or was interrupted). */
export function rescoreChatRun(key: string, screeningId: string): Promise<RunState> {
  const existing = RUNS.get(key)
  if (existing && (existing.state.phase === 'starting' || existing.state.phase === 'uploading' || existing.state.phase === 'scoring')) return existing.done
  const { run, set, finish } = open(key, screeningId)
  void score(screeningId, set, () => run.state).finally(finish)
  return run.done
}

/** Raw backend and network errors in words a person can act on — the page's own mapping. */
export function friendlyRunError(raw: string, zh: boolean): string {
  const m = (raw || '').toLowerCase()
  if (m.includes('schema cache') || m.includes('relationship')) return zh ? '服务刚刚更新,页面版本过旧。请刷新页面后重试。' : 'The service was just updated and this page is stale. Please refresh and retry.'
  if (m.includes('credit balance') || m.includes('billing') || m.includes('overloaded_error')) return zh ? 'AI 分析服务暂时不可用（服务额度用尽，管理员正在处理）。你上传的文件不受影响，稍后重试即可。' : 'The AI analysis service is temporarily unavailable (service quota exhausted — being restored). Your uploaded files are unaffected; please retry shortly.'
  if (m.includes('anthropic api error') || m.includes('invalid_request_error') || m.includes('authentication_error')) return zh ? 'AI 分析服务暂时不可用，请稍后重试。若持续出现请联系支持。' : 'The AI analysis service is temporarily unavailable. Please retry shortly; contact support if it persists.'
  if (m.includes('failed to fetch') || m.includes('network')) return zh ? '网络连接中断,请检查网络后重试。' : 'Network connection interrupted. Check your connection and retry.'
  if (m.includes('row-level security') || m.includes('permission') || m.includes('policy')) return zh ? '登录状态已过期或无权限,请重新登录后再试。' : 'Your session expired or lacks permission. Please sign in again.'
  if (m.includes('jwt') || m.includes('expired')) return zh ? '登录已过期,请重新登录。' : 'Session expired — please sign in again.'
  if (m.includes('unexpected token') || m.includes('not valid json') || m.includes('json.parse')) return zh ? '服务器返回了异常响应(可能正在部署或暂时过载),请稍后重试。' : 'The server returned an unexpected response (possibly deploying or overloaded). Please retry shortly.'
  // server messages are written 「中文 / English」 (or the reverse): show the half in the reader's language
  const parts = raw.split(' / ')
  if (parts.length === 2) {
    const zhPart = parts.find((p) => /[一-鿿]/.test(p))
    const enPart = parts.find((p) => !/[一-鿿]/.test(p))
    if (zhPart && enPart) return zh ? zhPart.trim() : enPart.trim()
  }
  return raw
}
