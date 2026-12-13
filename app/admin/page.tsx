'use client'

// Stayloop back-office console — the single admin entry point.
import { useEffect, useState } from 'react'
import Link from 'next/link'
import Header from '@/components/Header'
import { supabase } from '@/lib/supabase'
import { useAuth } from '@/lib/useAuth'
import { useAdmin } from '@/lib/useAdmin'
import { useT } from '@/lib/i18n'
import { useAdminPending } from '@/lib/admin/useAdminPending'
import NorthStarPanel from '@/components/admin/NorthStarPanel'

export default function AdminHomePage() {
  const { lang } = useT()
  const zh = lang === 'zh'
  const auth = useAuth()
  const { loading, role } = useAdmin()
  const [pending, setPending] = useState<number | null>(null)
  const [stats, setStats] = useState<Record<string, number> | 'error' | null>(null)
  // null = loading, number = count, 'error' = RPC failed (show an error
  // state instead of a forever-spinning "…").
  const [members, setMembers] = useState<number | 'error' | null>(null)
  // V0.8: open consumer file requests + open disputes (Consumer Reporting Act s.12 / s.13 queue).
  const [consumerOpen, setConsumerOpen] = useState<number | 'error' | null>(null)
  // What is waiting per queue (same read as the header's count and the sign-in notice).
  const waiting = useAdminPending(!!role)
  const waitingStat = (n: number | undefined, idle: string) => (n ? (zh ? `${n} 项待处理` : `${n} waiting`) : idle)

  useEffect(() => {
    if (!role) return
    supabase
      .from('listings')
      .select('id', { count: 'exact', head: true })
      .eq('verification_status', 'pending')
      .then(({ count }) => setPending(count ?? 0))
    supabase.rpc('admin_list_members').then(({ data, error }) => setMembers(!error && Array.isArray(data) ? data.length : 'error'))
    supabase.rpc('admin_platform_stats').then(({ data, error }) =>
      setStats(!error && data && !(data as Record<string, unknown>).error ? (data as Record<string, number>) : 'error'))
    ;(async () => {
      try {
        const { data: sess } = await supabase.auth.getSession()
        const res = await fetch('/api/admin/consumer', { headers: { Authorization: `Bearer ${sess.session?.access_token ?? ''}` } })
        const j = (await res.json().catch(() => ({}))) as { requests?: Array<{ status?: string }>; disputes?: Array<{ status?: string }> }
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        const reqs = (j.requests ?? []).filter((r) => r.status !== 'fulfilled' && r.status !== 'closed').length
        const disp = (j.disputes ?? []).filter((d) => d.status === 'open').length
        setConsumerOpen(reqs + disp)
      } catch { setConsumerOpen('error') }
    })()
  }, [role])

  if (auth.loading || loading) {
    return <Shell><div className="flex min-h-[50vh] items-center justify-center text-body-3">{zh ? '加载中…' : 'Loading…'}</div></Shell>
  }

  if (!auth.user || !role) {
    return (
      <Shell>
        <div className="mx-auto max-w-[520px] py-24 text-center">
          <div className="font-mono text-[11px] font-bold uppercase tracking-eyebrowLg text-body-3">STAYLOOP ADMIN</div>
          <h1 className="mt-3 text-[26px] font-extrabold tracking-tight">{zh ? '无访问权限' : 'No access'}</h1>
          <p className="mt-3 text-[14px] text-body-2">
            {!auth.user
              ? (zh ? '请先登录,并使用属于 Stayloop 管理组的账号。' : 'Sign in with a Stayloop admin-group account first.')
              : (zh ? '这个账号不在 Stayloop 后台管理组里。' : 'This account is not in the Stayloop admin group.')}
          </p>
          <Link href={auth.user ? '/' : '/login?redirect=/admin'} className="sl-btn-primary mt-6">
            {auth.user ? (zh ? '返回首页' : 'Back home') : (zh ? '去登录' : 'Sign in')}
          </Link>
        </div>
      </Shell>
    )
  }

  // The five queues first, then the tools. `stat` is quiet text unless `hot`: the amber pill is kept
  // for "something is waiting on you" (or a count that failed to load), so it stands out.
  const cards: Array<{ href: string; icon: string; title: string; desc: string; stat?: string; hot?: boolean }> = [
    {
      href: '/admin/verify',
      icon: ICON.home,
      title: zh ? '房源验证' : 'Listing verification',
      desc: zh ? '审核房东发布的房源，通过后公开并带 VERIFIED 标。' : 'Review landlord listings; approved ones go public with a VERIFIED badge.',
      stat: pending == null ? '…' : zh ? `${pending} 条待审` : `${pending} pending`,
      hot: (pending ?? 0) > 0,
    },
    {
      href: '/admin/agents',
      icon: ICON.badge,
      title: zh ? '经纪认证' : 'Agent verification',
      desc: zh ? '对照 RECO 公开注册库人工核验；通过后带「注册已核」标记进入目录。' : 'Check agents against the RECO public register by hand; verified ones are listed.',
      stat: waitingStat(waiting?.agents, zh ? '人工核验' : 'manual check'),
      hot: (waiting?.agents ?? 0) > 0,
    },
    {
      href: '/admin/providers',
      icon: ICON.tool,
      title: zh ? '服务商核验' : 'Provider verification',
      desc: zh ? '对照 STO / ESA / TSSA / WSIB 公开注册库核验资质；工单争议也在这里裁定。' : 'Check trades against the STO / ESA / TSSA / WSIB registers; resolve disputes.',
      stat: waitingStat((waiting?.providers ?? 0) + (waiting?.disputes ?? 0), zh ? '人工核验' : 'manual check'),
      hot: (waiting?.providers ?? 0) + (waiting?.disputes ?? 0) > 0,
    },
    {
      href: '/admin/consumer-requests',
      icon: ICON.folder,
      title: zh ? '消费者档案请求' : 'Consumer file requests',
      desc: zh ? '《消费者报告法》s.12 / s.13：档案索取（2 个工作日内）与逐项争议。' : 'File requests (s.12, within 2 business days) and item disputes (s.13).',
      stat: consumerOpen == null ? '…' : consumerOpen === 'error' ? (zh ? '加载失败' : 'load failed') : zh ? `${consumerOpen} 待办` : `${consumerOpen} open`,
      hot: consumerOpen === 'error' || (typeof consumerOpen === 'number' && consumerOpen > 0),
    },
    {
      href: '/admin/knowledge',
      icon: ICON.book,
      title: zh ? '知识库' : 'Knowledge base',
      desc: zh ? '助理引用的官方原文：各来源的版本与新鲜度，原文修订后的变动队列。' : 'Official texts the AI Agent cites: versions, freshness, change queue.',
      stat: waitingStat(waiting?.knowledge, zh ? '来源 · 变动队列' : 'sources · changes'),
      hot: (waiting?.knowledge ?? 0) > 0,
    },
    {
      href: '/admin/users',
      icon: ICON.users,
      title: zh ? '用户与权限' : 'Users & permissions',
      desc: zh ? '全站用户名册（注册 / 匿名 / 角色 / 筛查量）与后台管理组成员。' : 'User roster (real / anon, role, screenings) and admin-group members.',
      stat:
        members == null
          ? '…'
          : members === 'error'
            ? (zh ? '加载失败' : 'load failed')
            : zh
              ? `${members} 位成员`
              : `${members} members`,
      hot: members === 'error',
    },
    {
      href: '/admin/models',
      icon: ICON.chip,
      title: zh ? 'AI 模型' : 'AI models',
      desc: zh ? '模型目录、四个能力槽位的默认模型，和每周升级的提议。' : 'Model catalogue, the default per AI slot, and weekly upgrade proposals.',
      stat: zh ? '目录 + 4 个槽位' : 'catalogue + 4 slots',
    },
    {
      href: '/admin/usage',
      icon: ICON.chart,
      title: zh ? 'AI 用量与成本' : 'AI usage & cost',
      desc: zh ? '每次模型调用的 token 与美元成本：按天、模型、槽位、用户。' : 'Tokens and USD cost per model call: by day, model, slot and user.',
      stat: zh ? '计量看板' : 'metering',
    },
    {
      href: '/admin/partners',
      icon: ICON.key,
      title: zh ? 'Stayloop API 合作方' : 'Stayloop API partners',
      desc: zh ? '发放 / 停用合作方密钥，绑定房东账号，看 30 天调用量。' : 'Issue or disable partner keys, bind a landlord account, see 30-day use.',
    },
  ]

  const platform: Array<[string, number, string]> | null =
    stats && stats !== 'error'
      ? [
          [zh ? '注册账号（含测试号）' : 'Accounts (incl. test)', stats.real_users, zh ? `30 天 +${stats.real_users_30d}` : `+${stats.real_users_30d} /30d`],
          [zh ? '匿名试用会话' : 'Anon sessions', stats.anon_sessions, zh ? `${stats.anon_with_screenings} 个跑过筛查` : `${stats.anon_with_screenings} screened`],
          [zh ? '筛查总量' : 'Screenings', stats.screenings_total, zh ? `30 天 ${stats.screenings_30d} 单 · ${stats.screeners_30d} 人` : `${stats.screenings_30d} /30d by ${stats.screeners_30d}`],
          [zh ? '在管租约' : 'Households', stats.households, zh ? `${stats.household_invites_pending} 邀请待接受` : `${stats.household_invites_pending} invites pending`],
          [zh ? '公开房源' : 'Public listings', stats.listings_public, zh ? `${stats.listings_pending} 待审` : `${stats.listings_pending} pending`],
          [zh ? 'Agent 事件' : 'Agent events', stats.agent_events_30d, zh ? '近 30 天' : 'last 30 days'],
        ]
      : null

  return (
    <Shell>
      <div className="mx-auto max-w-[1320px] px-6 py-8 sm:px-8 lg:px-12">
        <div className="font-mono text-[11px] font-bold uppercase tracking-eyebrowLg text-brand">
          STAYLOOP ADMIN · {role === 'superadmin' ? 'SUPERADMIN' : 'ADMIN'}
        </div>
        <h1 className="mt-1.5 text-[26px] font-extrabold tracking-tight">{zh ? '后台管理' : 'Back office'}</h1>

        {/* One data panel, two bands (2026-12-12: as two full cards these filled the first screen and
            pushed every queue below it). */}
        <section className="mt-5 overflow-hidden rounded-2xl border border-line-divider bg-white" data-testid="admin-stats">
          {/* The four numbers over real accounts only (V0.9) lead: they are what says outside people use the site. */}
          <NorthStarPanel zh={zh} enabled={!!role} />

          {/* Platform truth — real accounts and anonymous sessions NEVER share a
              number (the "33 signups" incident, 2026-08-12). This strip counts admins and test accounts in. */}
          <div className="border-t border-line-divider bg-surface/60 px-4 py-3 sm:px-5" data-testid="platform-strip">
            <div className="font-mono text-[10px] font-bold uppercase tracking-wider text-body-3">
              {zh ? '平台实况 · 全部账号（含管理员与测试号），与匿名会话分开统计' : 'Platform · all accounts (admins and test accounts included), counted apart from anonymous sessions'}
            </div>
            {stats === 'error' ? (
              <p className="mt-2 text-[13px] text-red-600">{zh ? '指标加载失败' : 'Stats failed to load'}</p>
            ) : platform == null ? (
              <p className="mt-2 text-[13px] text-body-3 lg:min-h-[36px]">…</p>
            ) : (
              <div className="mt-2 grid grid-cols-2 gap-x-5 gap-y-2 sm:grid-cols-3 lg:grid-cols-6">
                {platform.map(([label, val, sub]) => (
                  <div key={label} className="min-w-0">
                    <div className="flex flex-wrap items-baseline gap-x-1.5">
                      <span className="font-mono text-[16px] font-extrabold leading-none">{val}</span>
                      <span className="text-[11.5px] font-semibold leading-snug text-body-2">{label}</span>
                    </div>
                    <div className="text-[10.5px] leading-snug text-body-3">{sub}</div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>

        <div className="mt-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-3" data-testid="admin-cards">
          {cards.map((c) => (
            <Link
              key={c.href}
              href={c.href}
              className="group flex items-start gap-3 rounded-2xl border border-line-divider bg-white p-4 transition hover:border-brand/50 hover:shadow-card"
            >
              <div aria-hidden className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-surface-chip text-body-2 transition group-hover:bg-brand-wash group-hover:text-brand-strong">
                <Glyph d={c.icon} />
              </div>
              <div className="min-w-0 flex-1">
                {/* The count wraps under the title when the two do not fit: neither is ever cut. */}
                <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5">
                  <h2 className="text-[15px] font-extrabold tracking-tight group-hover:text-brand-strong">{c.title}</h2>
                  {c.stat &&
                    (c.hot ? (
                      <span className="shrink-0 rounded-md px-2 py-0.5 text-[11px] font-bold" style={{ background: 'rgba(180,83,9,0.12)', color: '#B45309' }}>
                        {c.stat}
                      </span>
                    ) : (
                      <span className="shrink-0 text-[11px] text-body-3">{c.stat}</span>
                    ))}
                </div>
                <p className="mt-1 line-clamp-2 text-[12.5px] leading-snug text-body-2" title={c.desc}>{c.desc}</p>
              </div>
            </Link>
          ))}
        </div>
      </div>
    </Shell>
  )
}

// Monoline glyphs in the workbench rail's style (24-unit box, `|` separates sub-paths).
const ICON = {
  home: 'M3 9l9-7 9 7v11a2 2 0 0 1-2 2h-4v-7h-6v7H5a2 2 0 0 1-2-2z',
  badge: 'M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z|M9 11a2 2 0 1 0 0-4 2 2 0 0 0 0 4z|M5.5 17a3.5 3.5 0 0 1 7 0|M15 9h3|M15 13h3',
  tool: 'M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z',
  folder: 'M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z',
  book: 'M4 19.5A2.5 2.5 0 0 1 6.5 17H20|M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z',
  users: 'M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2|M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8|M23 21v-2a4 4 0 0 0-3-3.87|M16 3.13a4 4 0 0 1 0 7.75',
  chip: 'M6 4h12a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z|M9 9h6v6H9z|M9 1v3|M15 1v3|M9 20v3|M15 20v3|M20 9h3|M20 14h3|M1 9h3|M1 14h3',
  chart: 'M18 20V10|M12 20V4|M6 20v-6',
  key: 'M21 2l-2 2m-7.61 7.61a5.5 5.5 0 1 1-7.778 7.778 5.5 5.5 0 0 1 7.777-7.777zm0 0L15.5 7.5m0 0l3 3L22 7l-3-3m-3.5 3.5L19 4',
} as const

function Glyph({ d }: { d: string }) {
  return (
    <svg className="h-[18px] w-[18px]" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      {d.split('|').map((p, i) => <path key={i} d={p} />)}
    </svg>
  )
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-screen bg-surface text-body">
      <Header />
      {children}
    </div>
  )
}
