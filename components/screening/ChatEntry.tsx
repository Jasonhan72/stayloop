'use client'

// The way from the screening page into the conversation (2026-12-08): one line above the upload panel, only
// for an account that may screen in the AI conversation (lib/screening/chatGate.ts — the switch, a registered
// account and KYC). Pure addition to the screening page: it reads nothing of the page's state but whether
// files are already picked, and renders nothing for everybody else.
import Link from 'next/link'
import { useT } from '@/lib/i18n'
import { useScreeningChatGate } from '@/lib/screening/useChatGate'

export default function ScreeningChatEntry({ role, hidden = false }: { role: string; hidden?: boolean }) {
  const { lang } = useT()
  const zh = lang === 'zh'
  const side = role === 'agent' ? 'agent' : role === 'landlord' ? 'landlord' : null
  const gate = useScreeningChatGate(side)
  if (!side || hidden || !gate.eligible) return null
  return (
    <div data-testid="screening-chat-entry" className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-2xl border border-[#D3E3EF] bg-[#F3F8FC] px-4 py-3 text-[13px] leading-relaxed text-[#1B1B3C]">
      <span className="min-w-0 flex-1 basis-[240px]">
        {zh
          ? '也可以在 AI 对话里做：把申请人的材料发给 AI 助理，说一句「帮我查一查这个租客」，评分和这里是同一套流程，出了报告它还能帮你解读。'
          : 'You can also do this in the AI conversation: send the applicant’s documents to your AI Agent and say “screen this applicant”. It is the same pipeline as here, and the AI Agent can go through the report with you.'}
      </span>
      <Link href={`/${side}/agent`} className="flex-none font-bold text-[#0284B5] underline-offset-2 hover:underline">
        {zh ? '去 AI 对话 →' : 'Open the conversation →'}
      </Link>
    </div>
  )
}
