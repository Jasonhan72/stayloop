'use client'

// Chat input bar, claude.ai-style (2026-08-24): one rounded container — the
// message field on top, and a bottom rail with 「+」 attach on the left and,
// on the right, the turn-model selector (writes user_model_preferences, the
// same store as /settings/models), the mic, and a square accent send key (↑).
// Enter sends, Shift+Enter inserts a newline.
import { CATALOG_CACHE_KEY, CATALOG_CACHE_MS } from '@/lib/agent/modelCatalog'
import { useEffect, useRef, useState } from 'react'
import { useOnChange } from '@/lib/ui/useOnChange'
import { useI18n } from '@/lib/i18n'
import { useAuth } from '@/lib/useAuth'
import { getSupabaseBrowser } from '@/lib/supabase'
import type { AgentRole, ChatAttachment } from '@/lib/agent/types'
import { ROLE_THEME } from '@/lib/roleTheme'
import { ATTACH_ACCEPT, ATTACH_MAX_BYTES, ATTACH_MAX_FILES, readFilesAsAttachments } from '@/lib/agent/attachments'
import type { SendExtra } from '@/lib/agent/useAgentSession'
import { CHAT_SCREEN_MAX_FILES, stashCarry } from '@/lib/screening/chatCarry'
import { useScreeningChatGate } from '@/lib/screening/useChatGate'
import { useSyncRef } from '@/lib/ui/useLatest'

type TurnModelState = {
  options: { id: string; label: string }[]
  /** '' = follow the system default */
  selected: string
  defaultLabel: string
}

/** `attachments` (2026-11-27): files that come with the draft — a mail handed over from the AI Agent's mailbox
 *  arrives with its PDFs and pictures already on the 「+」. They replace whatever was attached; nothing is sent. */
export type ComposerDraft = { text: string; nonce: number; attachments?: ChatAttachment[] }

export default function AgentInputBar({
  agentName,
  role,
  disabled,
  onSend,
  draft,
  pill = false,
}: {
  agentName: string
  role?: AgentRole
  disabled?: boolean
  onSend: (message: string, attachments?: ChatAttachment[], extra?: SendExtra) => void | Promise<void>
  /** Prefill the composer (quick-action templates, workspace deep links) — the
   *  user edits and sends; nothing goes out on its own. `nonce` retriggers. */
  draft?: ComposerDraft | null
  /** Web assistant page (2026-09-25): one row [+] [text] [mic] [send] in a 28px
   *  pill at every width; the model picker moves to a small line under the bar. */
  pill?: boolean
}) {
  const { lang } = useI18n()
  const auth = useAuth()
  const accent = role ? ROLE_THEME[role].accent : ROLE_THEME.tenant.accent
  const [value, setValue] = useState('')
  const [sending, setSending] = useState(false)
  const [atts, setAtts] = useState<ChatAttachment[]>([])
  // 对话里做租客筛查 (2026-12-08): an account that may screen in the conversation can attach a screening's
  // worth of files. The turn still shows the model three of four megabytes; the files themselves are kept
  // (by the chip that stands for them) and handed to the screening card under the reply.
  const screenGate = useScreeningChatGate(role)
  const wide = screenGate.eligible
  const [fileOf] = useState(() => new WeakMap<ChatAttachment, File>())
  const attsRef = useRef<ChatAttachment[]>([])
  useSyncRef(attsRef, atts)
  const [recording, setRecording] = useState(false)
  const [voiceOk, setVoiceOk] = useState(false)
  const [models, setModels] = useState<TurnModelState | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const taRef = useRef<HTMLTextAreaElement>(null)
  const recRef = useRef<any>(null)

  // Draft → composer: put the text in, focus, and select the first 【…】
  // placeholder so typing replaces it.
  useOnChange(draft, () => { if (draft) { setValue(draft.text); if (draft.attachments) setAtts(draft.attachments.slice(0, ATTACH_MAX_FILES)) } })
  useEffect(() => {
    if (!draft) return
    const place = () => {
      const ta = taRef.current
      if (!ta) return
      ta.focus()
      const m = /【[^】]*】/.exec(draft.text)
      if (m) ta.setSelectionRange(m.index, m.index + m[0].length)
      else ta.setSelectionRange(draft.text.length, draft.text.length)
      ta.style.height = 'auto'
      ta.style.height = `${Math.min(ta.scrollHeight, 200)}px`
    }
    // Twice: once after the value commits, once after focus handlers (which
    // move the caret to the end on some browsers) have run.
    requestAnimationFrame(place)
    const t = setTimeout(place, 60)
    return () => clearTimeout(t)
  }, [draft])

  useEffect(() => {
    const SR = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition
    setVoiceOk(!!SR)
  }, [])

  // Turn-model selector data: the SAME catalogue + preference store as
  // /settings/models — picking here is picking there. Signed-in users only.
  useEffect(() => {
    if (!auth.user || auth.user.is_anonymous) return
    let dead = false
    type Catalog = { defaults: Record<string, string>; models: { id: string; label: string; slots: string[] }[]; prefs: Record<string, string> }
    const applyCatalog = (j: Catalog) => {
      const options = j.models.filter((m) => m.slots.includes('turn')).map((m) => ({ id: m.id, label: m.label }))
      const def = options.find((o) => o.id === j.defaults.turn)
      if (!dead && options.length) {
        setModels({ options, selected: j.prefs.turn || '', defaultLabel: def?.label || j.defaults.turn || 'Auto' })
      }
    }
    // The catalogue is the slowest call on the agent page (~1 s on a far
    // network) and changes rarely: reuse a per-user copy for a while instead
    // of refetching on every refresh (perf review 2026-09-23). Choosing a
    // model clears it (see chooseModel).
    const cacheKey = `${CATALOG_CACHE_KEY}:${auth.user.id}`
    try {
      const raw = sessionStorage.getItem(cacheKey)
      if (raw) {
        const c = JSON.parse(raw) as { at: number; j: Catalog }
        if (Date.now() - c.at < CATALOG_CACHE_MS) { applyCatalog(c.j); return () => { dead = true } }
      }
    } catch { /* storage unavailable → just fetch */ }
    ;(async () => {
      try {
        const sb = getSupabaseBrowser()
        const { data: sess } = await sb.auth.getSession()
        const token = sess.session?.access_token
        if (!token) return
        const res = await fetch('/api/models/catalog', { headers: { Authorization: `Bearer ${token}` } })
        if (!res.ok) return
        const j = (await res.json()) as Catalog
        try { sessionStorage.setItem(cacheKey, JSON.stringify({ at: Date.now(), j })) } catch { /* ignore */ }
        applyCatalog(j)
      } catch { /* selector is optional chrome — never break the input bar */ }
    })()
    return () => { dead = true }
  }, [auth.user])

  const chooseModel = async (id: string) => {
    if (!models || !auth.user) return
    setModels({ ...models, selected: id })
    try { sessionStorage.removeItem(`${CATALOG_CACHE_KEY}:${auth.user.id}`) } catch { /* ignore */ }
    try {
      const sb = getSupabaseBrowser()
      if (id) {
        await sb.from('user_model_preferences').upsert(
          { user_id: auth.user.id, slot: 'turn', model_id: id, updated_at: new Date().toISOString() },
          { onConflict: 'user_id,slot' },
        )
      } else {
        await sb.from('user_model_preferences').delete().eq('user_id', auth.user.id).eq('slot', 'turn')
      }
    } catch { /* best-effort; the server falls back to the default anyway */ }
  }

  const submit = async () => {
    const msg = value.trim()
    if ((!msg && atts.length === 0) || sending) return
    setSending(true)
    const payload = atts
    setValue('')
    setAtts([])
    recRef.current?.stop?.()
    // the files behind the chips go with the message, for the screening card if the reply brings one
    const kept = payload.map((a) => fileOf.get(a)).filter((f): f is File => !!f)
    const extra: SendExtra | undefined = kept.length ? { carryId: stashCarry(kept), carryCount: kept.length } : undefined
    try {
      await onSend(msg, payload.length ? payload : undefined, extra)
    } finally {
      setSending(false)
    }
  }

  const addFiles = async (files: FileList | null) => {
    if (wide) {
      // Every file is kept, up to a screening's worth. The first three that fit are also read for the
      // turn (the assistant looks at those); the rest are a name on a chip until the card takes them.
      const picked = Array.from(files ?? []).slice(0, Math.max(CHAT_SCREEN_MAX_FILES - attsRef.current.length, 0))
      let readable = attsRef.current.filter((a) => !!a.dataUrl).length
      const next: ChatAttachment[] = []
      for (const f of picked) {
        let att: ChatAttachment | null = null
        if (f.size <= ATTACH_MAX_BYTES && readable < ATTACH_MAX_FILES) {
          const [r] = await readFilesAsAttachments([f])
          if (r) { att = r; readable++ }
        }
        if (!att) att = { name: f.name, mediaType: f.type || 'application/octet-stream', dataUrl: '', isImage: f.type.startsWith('image/') }
        fileOf.set(att, f)
        next.push(att)
      }
      if (next.length) setAtts((prev) => [...prev, ...next].slice(0, CHAT_SCREEN_MAX_FILES))
      return
    }
    // Same reader and limits as the guided-intake card (lib/agent/attachments.ts).
    const read = await readFilesAsAttachments(files)
    if (read.length) setAtts((prev) => [...prev, ...read].slice(0, ATTACH_MAX_FILES))
  }

  const toggleVoice = () => {
    const SR = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition
    if (!SR) return
    if (recording) {
      recRef.current?.stop?.()
      return
    }
    const rec = new SR()
    rec.lang = lang === 'en' ? 'en-US' : 'zh-CN'
    rec.interimResults = true
    rec.continuous = false
    const base = value
    rec.onresult = (e: any) => {
      let t = ''
      for (let i = 0; i < e.results.length; i++) t += e.results[i][0].transcript
      setValue((base ? base + ' ' : '') + t)
    }
    rec.onend = () => setRecording(false)
    rec.onerror = () => setRecording(false)
    recRef.current = rec
    setRecording(true)
    rec.start()
  }

  // Auto-grow like claude.ai: one quiet line at rest, expands with content.
  const autoGrow = () => {
    const ta = taRef.current
    if (!ta) return
    ta.style.height = 'auto'
    ta.style.height = Math.min(ta.scrollHeight, 240) + 'px'
  }
  useEffect(autoGrow, [value])

  const canSend = !disabled && !sending && (!!value.trim() || atts.length > 0)

  return (
    <>
    <div className={`border border-line-strong bg-white shadow-sm transition focus-within:border-brand focus-within:shadow-md ${pill ? 'rounded-[28px]' : 'rounded-2xl'}`}>
      {atts.length > 0 && (
        <div className="flex flex-wrap gap-2 px-3 pt-3">
          {atts.map((a, i) => (
            <div key={a.dataUrl.slice(0, 48) + a.name + i} className="flex items-center gap-2 rounded-lg border border-line-divider bg-surface-chip py-1 pl-1 pr-2" data-testid="composer-attachment">
              {a.isImage && a.dataUrl ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={a.dataUrl} alt={a.name} className="h-9 w-9 rounded object-cover" />
              ) : (
                <span className="flex h-9 w-9 items-center justify-center rounded bg-white text-[15px]">{a.isImage ? '🖼' : '📄'}</span>
              )}
              <span className="max-w-[120px] truncate text-[11.5px] text-body-2">{a.name}</span>
              <button
                type="button"
                onClick={() => setAtts((p) => p.filter((_, j) => j !== i))}
                className="text-[14px] leading-none text-body-3 transition hover:text-danger"
                aria-label={lang === 'zh' ? '移除附件' : 'Remove attachment'}
              >
                ×
              </button>
            </div>
          ))}
        </div>
      )}
      {wide && atts.some((a) => !a.dataUrl) && (() => {
        const seen = atts.filter((a) => !!a.dataUrl).length
        return (
          <p className="px-3 pt-1.5 text-[11.5px] leading-relaxed text-body-3" data-testid="composer-carry-note">
            {lang === 'zh'
              ? `共 ${atts.length} 个文件。说一句「帮我查一查这个租客」，全部文件会交给筛查卡；${seen ? `对话里 AI 助理只先看其中 ${seen} 个（每个不超过 4 MB）。` : '它们都超过 4 MB，对话里 AI 助理看不到，只有筛查卡会读。'}`
              : `${atts.length} files. Say “screen this applicant” and all of them go to the screening card; ${seen ? `in the conversation the AI Agent only looks at ${seen} of them (4 MB each at most).` : 'they are each over 4 MB, so the AI Agent cannot see them here — only the screening card reads them.'}`}
          </p>
        )
      })()}

      {/* Phone (2026-09-24): one row — [+] [textarea] [mic] [send]; the model
          picker lives in Settings. md+: textarea on its own row, controls below. */}
      <div className={pill ? 'flex flex-wrap items-end gap-1 px-2 py-1.5' : 'flex flex-wrap items-end gap-1 px-2 py-1.5 md:gap-0 md:px-0 md:py-0'}>
      <textarea
        ref={taRef}
        rows={1}
        value={value}
        disabled={disabled || sending}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => {
          // claude.ai convention: Enter sends, Shift+Enter breaks the line.
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault()
            submit()
          }
        }}
        aria-label={lang === 'zh' ? `给 ${agentName} 发消息` : `Message ${agentName}`}
        placeholder={lang === 'zh' ? '写点什么…' : 'Write a message…'}
        className={pill ? 'order-2 block max-h-60 min-h-[40px] min-w-0 flex-1 basis-0 resize-none bg-transparent px-2 py-2 text-[15px] leading-relaxed text-body outline-none placeholder:text-body-4' : 'order-2 block max-h-60 min-h-[40px] min-w-0 flex-1 basis-0 resize-none bg-transparent px-2 py-2 text-[15px] leading-relaxed text-body outline-none placeholder:text-body-4 md:order-1 md:min-h-[52px] md:basis-full md:px-4 md:pb-0 md:pt-4'}
      />

      <input
        ref={fileRef}
        type="file"
        accept={ATTACH_ACCEPT}
        multiple
        className="hidden"
        onChange={(e) => {
          addFiles(e.target.files)
          e.target.value = ''
        }}
      />

      <div className={pill ? 'order-1 contents' : 'order-1 contents md:order-2 md:flex md:w-full md:items-center md:justify-between md:gap-2 md:px-2.5 md:pb-2.5 md:pt-1'}>
        <div className={pill ? 'order-1 flex items-center gap-1' : 'order-1 flex items-center gap-1 md:order-none'}>
          <button
            type="button"
            onClick={() => fileRef.current?.click()}
            disabled={disabled || sending}
            title={lang === 'zh' ? '上传图片 / PDF' : 'Upload image / PDF'}
            aria-label={lang === 'zh' ? '上传文件' : 'Upload file'}
            className="flex h-9 w-9 items-center justify-center rounded-lg text-[20px] leading-none text-body-3 transition hover:bg-surface-chip hover:text-body disabled:opacity-50"
          >
            +
          </button>
          {recording && (
            <span className="ml-1 font-mono text-[11px] text-danger">
              {lang === 'zh' ? '● 录音中… 再点停止' : '● Recording… tap to stop'}
            </span>
          )}
        </div>

        <div className={pill ? 'order-3 flex items-center gap-1.5' : 'order-3 flex items-center gap-1.5 md:order-none'}>
          {models && (
            <label className={`relative cursor-pointer items-center gap-1 rounded-lg px-2 py-1.5 text-[12.5px] text-body-2 transition hover:bg-surface-chip ${pill ? 'hidden' : 'hidden md:flex'}`} title={lang === 'zh' ? '本对话使用的 AI 模型（与设置 → AI 模型同步）' : 'Model for your conversations (synced with Settings → AI models)'}>
              <span className="max-w-[140px] truncate font-medium">
                {models.selected
                  ? models.options.find((o) => o.id === models.selected)?.label || models.selected
                  : models.defaultLabel}
              </span>
              <ChevronIcon />
              <select
                aria-label={lang === 'zh' ? '选择 AI 模型' : 'Choose AI model'}
                value={models.selected}
                onChange={(e) => chooseModel(e.target.value)}
                className="absolute inset-0 cursor-pointer opacity-0"
              >
                <option value="">{lang === 'zh' ? `默认 · ${models.defaultLabel}` : `Default · ${models.defaultLabel}`}</option>
                {models.options.map((o) => (
                  <option key={o.id} value={o.id}>{o.label}</option>
                ))}
              </select>
            </label>
          )}
          {voiceOk && (
            <button
              type="button"
              onClick={toggleVoice}
              disabled={disabled || sending}
              title={lang === 'zh' ? '语音输入' : 'Voice input'}
              aria-label={lang === 'zh' ? '语音输入' : 'Voice input'}
              className={
                'flex h-9 w-9 items-center justify-center rounded-lg transition disabled:opacity-50 ' +
                (recording ? 'bg-danger/10 text-danger' : 'text-body-3 hover:bg-surface-chip hover:text-body')
              }
            >
              <MicIcon recording={recording} />
            </button>
          )}
          <button
            type="button"
            onClick={submit}
            disabled={!canSend}
            title={lang === 'zh' ? '发送（Enter）' : 'Send (Enter)'}
            aria-label={lang === 'zh' ? '发送' : 'Send'}
            className="flex h-9 w-9 flex-none items-center justify-center rounded-lg text-white transition disabled:opacity-35"
            style={{ background: accent }}
          >
            {sending ? <span className="text-[13px]">…</span> : <ArrowUpIcon />}
          </button>
        </div>
      </div>
      </div>
    </div>
    {pill && models && (
      <div className="mt-1.5 hidden justify-end md:flex">
        <label className="relative flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 font-mono text-[10.5px] text-body-3 transition hover:bg-surface-chip" title={lang === 'zh' ? '本对话使用的 AI 模型（与设置 → AI 模型同步）' : 'Model for your conversations (synced with Settings → AI models)'}>
          <span className="max-w-[160px] truncate">{lang === 'zh' ? '模型' : 'Model'} · {models.selected ? models.options.find((o) => o.id === models.selected)?.label || models.selected : models.defaultLabel}</span>
          <ChevronIcon />
          <select aria-label={lang === 'zh' ? '选择 AI 模型' : 'Choose AI model'} value={models.selected} onChange={(e) => chooseModel(e.target.value)} className="absolute inset-0 cursor-pointer opacity-0">
            <option value="">{lang === 'zh' ? `默认 · ${models.defaultLabel}` : `Default · ${models.defaultLabel}`}</option>
            {models.options.map((o) => (<option key={o.id} value={o.id}>{o.label}</option>))}
          </select>
        </label>
      </div>
    )}
    </>
  )
}

function ArrowUpIcon() {
  return (
    <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
      <path d="M12 19V5M5 12l7-7 7 7" />
    </svg>
  )
}

function ChevronIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="text-body-3">
      <path d="M6 9l6 6 6-6" />
    </svg>
  )
}

function MicIcon({ recording }: { recording: boolean }) {
  return (
    <svg width="17" height="17" viewBox="0 0 24 24" fill={recording ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <rect x="9" y="2" width="6" height="12" rx="3" />
      <path d="M5 10a7 7 0 0 0 14 0M12 19v3" fill="none" />
    </svg>
  )
}
