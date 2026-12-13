'use client'

// The proactive-AI surface used across workspace feature pages: the user's
// own agent "notices" something on this page and offers to act. Every action
// deep-links into the role's console with ?prompt=<task>, which auto-sends —
// one tap and the AI is actually working, not just decorating the page.
import Link from 'next/link'
import { useAIName } from '@/lib/aiName'
import { useT } from '@/lib/i18n'
import { ROLE_THEME } from '@/lib/roleTheme'
import type { AgentRole } from '@/lib/agent/types'

const HOME: Record<AgentRole, string> = {
  tenant: '/tenant/agent',
  landlord: '/landlord/agent',
  agent: '/agent/agent',
}

function themeFor(role: AgentRole): { accent: string; deep: string; orb: string; border: string; bg: string } {
  const t = ROLE_THEME[role]
  return { accent: t.accent, deep: t.deeper, orb: t.orbRadial, border: t.borderRgba, bg: t.bgRgba }
}

export type AIInsight = {
  // What the agent noticed on this page. `{ai}` is replaced with the
  // user's agent name.
  text: { zh: string; en: string }
  // Optional one-tap task: deep-links to the console and auto-sends.
  action?: { label: { zh: string; en: string }; prompt: { zh: string; en: string } }
  // Optional plain link action (navigate instead of prompting).
  link?: { label: { zh: string; en: string }; href: string }
}

export default function AIProactive({
  role,
  insights,
  // 'banner' = the original full-width block above page content.
  // 'rail'   = stacked cards for the right rail, so advice no longer pushes
  //            the actual work below the fold (design/v9-workspace-*).
  // 'strip'  = one row above page content, for a page with no right rail: who noticed, what,
  //            and the one action, on a line (2026-12-12 — as a banner it took a fifth of the
  //            first screen on /dashboard before a single listing showed).
  variant = 'banner',
}: {
  role: AgentRole
  insights: AIInsight[]
  variant?: 'banner' | 'rail' | 'strip'
}) {
  const { lang } = useT()
  const zh = lang === 'zh'
  const aiName = useAIName()
  const t = themeFor(role)
  if (!insights.length) return null

  const fill = (s: string) => s.replaceAll('{ai}', aiName)

  if (variant === 'rail') {
    return (
      <div className="space-y-2.5">
        {insights.map((ins, i) => (
          <div key={i} className="rounded-xl border p-3" style={{ borderColor: t.border, background: t.bg }}>
            <div className="mb-1.5 flex items-center gap-1.5">
              <span className="h-4 w-4 flex-none rounded-full" style={{ background: t.orb }} />
              <span className="font-mono text-[9.5px] font-bold uppercase tracking-eyebrow" style={{ color: t.accent }}>
                {aiName}
              </span>
            </div>
            <p className="text-[12.5px] leading-relaxed" style={{ color: t.deep }}>
              {fill(ins.text[lang])}
            </p>
            {ins.action && (
              <Link
                href={`${HOME[role]}?prompt=${encodeURIComponent(fill(ins.action.prompt[lang]))}`}
                className="mt-2 block rounded-lg px-3 py-1.5 text-center text-[12px] font-bold text-white transition active:translate-y-px"
                style={{ background: t.accent }}
              >
                {fill(ins.action.label[lang])} →
              </Link>
            )}
            {ins.link && (
              <Link
                href={ins.link.href}
                className="mt-2 block rounded-lg border bg-white px-3 py-1.5 text-center text-[12px] font-bold transition"
                style={{ borderColor: t.border, color: t.accent }}
              >
                {fill(ins.link.label[lang])} →
              </Link>
            )}
          </div>
        ))}
      </div>
    )
  }

  if (variant === 'strip') {
    return (
      <div className="mb-4 space-y-2 rounded-xl border px-3.5 py-2.5" style={{ borderColor: t.border, background: t.bg }} data-testid="ai-proactive-strip">
        {insights.map((ins, i) => (
          <div key={i} className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <span className="flex flex-none items-center gap-1.5">
              <span className="h-4 w-4 flex-none rounded-full" style={{ background: t.orb }} />
              <span className="font-mono text-[10px] font-bold uppercase tracking-eyebrow" style={{ color: t.accent }}>{aiName}</span>
            </span>
            <p className="min-w-0 flex-1 basis-[16rem] text-[13px] leading-snug" style={{ color: t.deep }}>
              {fill(ins.text[lang])}
            </p>
            {ins.action && (
              <Link
                href={`${HOME[role]}?prompt=${encodeURIComponent(fill(ins.action.prompt[lang]))}`}
                className="flex-none rounded-lg px-3 py-1.5 text-[12.5px] font-bold text-white transition active:translate-y-px"
                style={{ background: t.accent }}
              >
                {fill(ins.action.label[lang])} →
              </Link>
            )}
            {ins.link && (
              <Link
                href={ins.link.href}
                className="flex-none rounded-lg border bg-white px-3 py-1.5 text-[12.5px] font-bold transition"
                style={{ borderColor: t.border, color: t.accent }}
              >
                {fill(ins.link.label[lang])} →
              </Link>
            )}
          </div>
        ))}
      </div>
    )
  }

  return (
    <div className="mb-6 rounded-xl border px-4 py-3.5" style={{ borderColor: t.border, background: t.bg }}>
      <div className="flex items-center gap-2">
        <span className="h-5 w-5 flex-none rounded-full" style={{ background: t.orb }} />
        <span className="font-mono text-[10.5px] font-bold uppercase tracking-eyebrow" style={{ color: t.accent }}>
          {zh ? `${aiName} 主动发现` : `${aiName} noticed`}
        </span>
        <span className="flex items-center gap-1 font-mono text-[9.5px] uppercase text-body-3">
          <span className="h-1.5 w-1.5 animate-pulse rounded-full" style={{ background: '#34D399' }} />
          {zh ? '持续监测中' : 'watching'}
        </span>
      </div>
      <div className="mt-2.5 space-y-2.5">
        {insights.map((ins, i) => (
          <div key={i} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
            <p className="min-w-0 basis-full text-[13px] leading-relaxed sm:flex-1 sm:basis-0" style={{ color: t.deep }}>
              {fill(ins.text[lang])}
            </p>
            {ins.action && (
              <Link
                href={`${HOME[role]}?prompt=${encodeURIComponent(fill(ins.action.prompt[lang]))}`}
                className="flex-none rounded-lg px-3.5 py-[7px] text-[12.5px] font-bold text-white transition active:translate-y-px"
                style={{ background: t.accent }}
              >
                {fill(ins.action.label[lang])} →
              </Link>
            )}
            {ins.link && (
              <Link
                href={ins.link.href}
                className="flex-none rounded-lg border bg-white px-3.5 py-[7px] text-[12.5px] font-bold transition"
                style={{ borderColor: t.border, color: t.accent }}
              >
                {fill(ins.link.label[lang])} →
              </Link>
            )}
          </div>
        ))}
      </div>
    </div>
  )
}
