'use client'

// The way from a finished report into the conversation (对话里做租客筛查 · 第二期, 2026-12-08): one link in
// the result view's button row, beside 「再筛查一位申请人」. Pure addition to the screening page — it reads
// which screening is open and the role, nothing else — and it renders nothing unless the account may
// screen in the conversation and phase two's door is open (lib/screening/chatGate.ts `tools`).
//
// Which screening it is travels as a URL parameter and is read off by the conversation page
// (lib/agent/usePromptDeepLink.ts); the sentence that gets sent names nobody, so an applicant's name never
// becomes the text of a message. The conversation route then reads that screening under the person's own
// session and puts its card — the result, and 「申请人本人核验」 — under the reply.
import Link from 'next/link'
import { useT } from '@/lib/i18n'
import { assistantPromptHref } from '@/lib/homeDeepLink'
import { SCREENING_CONTINUE_ASK } from '@/lib/agent/screeningIntent'
import { isScreeningId } from '@/lib/screening/reportFacts'
import { useScreeningChatGate } from '@/lib/screening/useChatGate'

/** `/<role>/agent?prompt=…&send=1&screening=<id>&new=1` — the one place this link is spelled.
 *  `new=1`: the report gets a conversation of its own (lib/agent/useAgentSession.ts resolveThread). Without it
 *  the sentence would land in whichever conversation was open last, and a second visit would stack a second
 *  card for the same screening under it. */
export function screeningContinueHref(side: 'landlord' | 'agent', screeningId: string, zh: boolean): string {
  return `${assistantPromptHref(side, SCREENING_CONTINUE_ASK[zh ? 'zh' : 'en'])}&screening=${encodeURIComponent(screeningId)}&new=1`
}

export default function ScreeningChatContinue({ role, screeningId }: { role: string; screeningId?: string | null }) {
  const { lang } = useT()
  const zh = lang === 'zh'
  const side = role === 'agent' ? 'agent' : role === 'landlord' ? 'landlord' : null
  const gate = useScreeningChatGate(side)
  if (!side || !gate.tools || !isScreeningId(screeningId)) return null
  return (
    <Link
      href={screeningContinueHref(side, screeningId, zh)}
      data-testid="screening-chat-continue"
      className="inline-flex items-center gap-2 rounded-[10px] border border-[#E4E8F0] bg-white px-6 py-2.5 text-[13px] font-semibold tracking-[0.02em] text-[#0B1736] transition-colors hover:bg-[#F3F8FC]"
    >
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
      </svg>
      {zh ? '到 AI 对话里继续' : 'Continue in the AI conversation'}
    </Link>
  )
}
