// 「对话里能办」 — one line that names what the AI conversation finishes, for a module of the product page or for
// one identity on the homepage (2026-12-12; the entries are lib/agent/inChatIndex.ts). The label is a link to
// /ai, where each of them is spelled out: who has it, what the card does, what stays the person's own.
//
// It names capabilities, never a whole module: 「维修与服务网络」 is not done in the conversation — a tenant's
// repair request is. A capability that is not everybody's says whose it is; a gated one says so.
import Link from 'next/link'
import { inChatLabel, type InChatEntry } from '@/lib/agent/inChatIndex'
import type { AgentRole } from '@/lib/agent/types'

export default function InChatLine({ items, zh, as, className = '', testid = 'in-chat-line' }: {
  items: InChatEntry[]
  zh: boolean
  /** the role the line is written for; without one, each capability says whose it is */
  as?: AgentRole
  className?: string
  testid?: string
}) {
  if (!items.length) return null
  return (
    <p className={`flex flex-wrap items-baseline gap-x-2 gap-y-1 text-[13px] leading-[1.6] text-body-2 ${className}`} data-testid={testid}>
      <Link
        href="/ai#in-chat"
        className="inline-flex flex-none items-center gap-1 self-center rounded-full bg-[#E6F6FC] px-2.5 py-[3px] text-[12px] font-semibold leading-none text-[#0E7FAE] transition hover:bg-[#D3EEF9]"
        data-testid={`${testid}-label`}
      >
        <svg aria-hidden width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z" /></svg>
        {zh ? '对话里能办' : 'Done in the conversation'}
      </Link>
      <span className="min-w-0" data-testid={`${testid}-items`}>{items.map((e) => inChatLabel(e, zh, as)).join(' · ')}</span>
    </p>
  )
}
