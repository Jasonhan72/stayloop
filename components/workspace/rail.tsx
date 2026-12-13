'use client'

// The workbench's page list per role, the phone bottom tab bar and the icon
// set — in their own module so the public site can mount the same phone bar
// (components/MobileBottomNav.tsx) without importing the whole shell: a
// signed-in phone shows ONE bottom bar everywhere (user 2026-09-25: the public
// bar and the workbench bar side by side were "容易分不清"). The desktop rail is
// here too since 2026-12-13 (WorkspaceRail, below); the shell itself stays in
// components/WorkspaceShell.tsx.
import { useUnreadMessages } from '@/lib/messages/unread'
import { ReactNode, useEffect, useRef, useState, type FocusEvent, type MouseEvent } from 'react'
import { useOnChange } from '@/lib/ui/useOnChange'
import { noteRailShown } from '@/lib/ui/railShown'
import { useModalA11y } from '@/lib/ui/useModalA11y'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { fetchPendingCount, PENDING_CHANGED_EVENT } from '@/lib/agent/pendingCount'
import { useI18n } from '@/lib/i18n'
import { useAuth } from '@/lib/useAuth'
import { useHats } from '@/lib/useHats'
import { useAgentListingsOpen } from '@/lib/agentListings/useOpen'
import { INSTALL_HINT_DELAY_MS, INSTALL_HINT_DISMISSED_KEY, INSTALL_HINT_SHOWS_KEY, INSTALL_HINT_VISIBLE_MS, installHintBlockedOn, installHintMayShow, isTypingTarget } from '@/lib/ui/installHint'

export type WorkspaceRole = 'tenant' | 'landlord' | 'agent'

export interface RailItem {
  key: string
  href: string
  icon: ReactNode
  label: { zh: string; en: string }
  /** What the page is for — the second line of the rail's hover / focus tooltip. */
  desc: { zh: string; en: string }
  /** Where it sits (2026-10-04 regroup): 消息 · the hat's pages · records at the bottom. */
  group?: 'inbox' | 'pages' | 'records'
}

/** The AI Agent's own four pages — one definition for the desktop rail, the
 *  phone tab bar and the shell's page titles (they used to be three copies). */
export function assistantItems(role: WorkspaceRole): RailItem[] {
  return [
    { key: 'assistant', href: `/${role}/agent`, icon: <ChatIcon />, label: { zh: 'AI 助理', en: 'AI Agent' }, desc: { zh: '和 AI 助理对话', en: 'Talk to your AI Agent' } },
    { key: 'todo', href: `/${role}/todo`, icon: <TodoIcon />, label: { zh: '待办', en: 'To-do' }, desc: { zh: '等你点头的事', en: 'Waiting on you' } },
    { key: 'ideas', href: `/${role}/ideas`, icon: <BulbIcon />, label: { zh: '想法', en: 'Ideas' }, desc: { zh: '它可以替你做的事', en: 'What it can do for you' } },
    { key: 'progress', href: `/${role}/progress`, icon: <ProgressIcon />, label: { zh: '进度', en: 'Progress' }, desc: { zh: '租前 · 租中 · 租后，每件事走到哪', en: 'Leasing · living · renewal — where each matter stands' } },
  ]
}


// One entry per page, grouped (2026-10-04): 消息 (talking to people) · the hat's
// pages · records. 找人 (2026-11-16) sits under 消息 in every hat's rail: the one door to
// 「找经纪和服务商」 (agents · property maintenance · professional services). The rail stays icon-only with the name on hover (user
// 2026-10-04: 「保持只有图标」); no icon repeats within one hat's rail.
/** 找人 → 「找经纪和服务商」 (components/directory/FindHeader.tsx). The same entry for every hat. */
export const FIND_ITEM: RailItem = { key: 'find', href: '/agents', icon: <FindIcon />, label: { zh: '找人', en: 'Find people' }, desc: { zh: '找经纪、物业管理服务和专业服务', en: 'Find agents, property maintenance and professional services' }, group: 'inbox' }

export const RAIL_BY_ROLE: Record<WorkspaceRole, RailItem[]> = {
  tenant: [
    { key: 'msgs',      href: '/messages',  icon: <MailIcon />,    label: { zh: '消息', en: 'Messages' } , desc: { zh: '和房东、服务商、Stayloop 的对话', en: 'Conversations with landlords, providers and Stayloop' }, group: 'inbox' },
    FIND_ITEM,
    { key: 'passport',  href: '/tenant/passport',  icon: <PassIcon />,    label: { zh: '护照', en: 'Passport' } , desc: { zh: '材料包与只读分享链接', en: 'Your documents and a read-only share link' }, group: 'pages' },
    { key: 'apps',      href: '/tenant/applications', icon: <FileIcon />, label: { zh: '申请', en: 'Applications' } , desc: { zh: '我的申请进度', en: 'Track your applications' }, group: 'pages' },
    { key: 'lease',     href: '/tenant/lease',     icon: <LeaseIcon />,   label: { zh: '租约', en: 'Lease' } , desc: { zh: '查看与签署租约', en: 'View and sign leases' }, group: 'pages' },
    { key: 'maint',     href: '/tenant/maintenance', icon: <ToolIcon />,  label: { zh: '维修', en: 'Repairs' } , desc: { zh: '报修与进度', en: 'Report and track repairs' }, group: 'pages' },
    { key: 'pay',       href: '/tenant/payments',  icon: <CashIcon />,    label: { zh: '租金', en: 'Rent' } , desc: { zh: '租金记录 · 线下支付', en: 'Rent records · paid offline' }, group: 'pages' },
    { key: 'audit',     href: '/tenant/audit',     icon: <AuditIcon />,   label: { zh: '审计', en: 'Audit' } , desc: { zh: '你的操作和它替你做的事，逐条留痕', en: 'Everything you and your AI Agent did, line by line' }, group: 'records' },
  ],
  landlord: [
    { key: 'msgs',      href: '/messages', icon: <MailIcon />,   label: { zh: '消息', en: 'Messages' } , desc: { zh: '和租客、申请人、服务商、Stayloop 的对话', en: 'Conversations with tenants, applicants, providers and Stayloop' }, group: 'inbox' },
    FIND_ITEM,
    { key: 'listings',  href: '/dashboard',        icon: <HomeIcon />,    label: { zh: '房源', en: 'Listings' } , desc: { zh: '你发布的房源与草稿', en: 'Your listings and drafts' }, group: 'pages' },
    { key: 'apps',      href: '/landlord/applicants', icon: <FileIcon />, label: { zh: '申请', en: 'Applicants' } , desc: { zh: '收到的申请与一键筛查', en: 'Applications received and one-tap screening' }, group: 'pages' },
    { key: 'screen',    href: '/screening/app',    icon: <ScreenIcon />,  label: { zh: '筛查', en: 'Screening' } , desc: { zh: '租客筛查报告', en: 'Tenant screening reports' }, group: 'pages' },
    { key: 'lease',     href: '/landlord/leases',  icon: <LeaseIcon />,   label: { zh: '租约', en: 'Leases' } , desc: { zh: '租约、电子签与续约', en: 'Leases, e-signing and renewals' }, group: 'pages' },
    { key: 'notices',   href: '/landlord/notices', icon: <NoticeIcon />,  label: { zh: '通知', en: 'Notices' } , desc: { zh: 'N 表日期算术、填写稿与送达记录', en: 'N-form date arithmetic, fill-in sheets and service records' }, group: 'pages' },
    { key: 'maint',     href: '/landlord/maintenance', icon: <ToolIcon />,label: { zh: '维修', en: 'Repairs' } , desc: { zh: '报修工单与派单', en: 'Repair tickets and dispatch' }, group: 'pages' },
    { key: 'providers', href: '/landlord/providers', icon: <UsersIcon />, label: { zh: '服务商', en: 'Providers' } , desc: { zh: '物业管理服务商与派单策略', en: 'Maintenance providers and your dispatch policy' }, group: 'pages' },
    { key: 'fin',       href: '/landlord/finance', icon: <CashIcon />,    label: { zh: '财务', en: 'Finance' } , desc: { zh: '收支面板（示范，尚未上线）', en: 'Finance panel (sample, not live yet)' }, group: 'pages' },
    { key: 'audit',     href: '/landlord/audit',   icon: <AuditIcon />,   label: { zh: '审计', en: 'Audit' } , desc: { zh: '你的操作和它替你做的事，逐条留痕', en: 'Everything you and your AI Agent did, line by line' }, group: 'records' },
  ],
  agent: [
    { key: 'msgs',      href: '/messages',         icon: <MailIcon />,    label: { zh: '消息', en: 'Messages' } , desc: { zh: '和客户、各方的对话', en: 'Conversations with clients and other parties' }, group: 'inbox' },
    FIND_ITEM,
    { key: 'clients',   href: '/agent/clients',    icon: <UsersIcon />,   label: { zh: '客户', en: 'Clients' } , desc: { zh: '客户表、委托与代客筛查', en: 'Clients, delegations and screening for clients' }, group: 'pages' },
    { key: 'tasks',     href: '/agent/tasks',      icon: <TaskIcon />,    label: { zh: '任务', en: 'Tasks' } , desc: { zh: '客户表生成的待跟进事项', en: 'Follow-ups generated from your client book' }, group: 'pages' },
    { key: 'checklist', href: '/agent/checklist',  icon: <ChecklistIcon />, label: { zh: '核对清单', en: 'Checklist' } , desc: { zh: '要约与租约要点的确定性核对', en: 'Deterministic check of offer and lease points' }, group: 'pages' },
    // 2026-12-08 (user:「经纪的角色不能发布新房源」→「加入口」): this workspace had no way to the listing pages.
    // Publishing stays a landlord-hat action — the entry leads to the landlord's 房源管理, which shows the hat's
    // door (/landlord/become) to an agent who has not turned it on and asks for the TRESA s.32 disclosure at
    // publish. It says 自己的 because that is all an agent can publish today: a client's unit is published from
    // the landlord's own account. Where 代客发布 is open for the account (2026-12-08) the entry reads
    // 「挂牌房源」 instead — useRailItems() below; this static label is what everyone else sees.
    { key: 'own-listing', href: '/dashboard',      icon: <HomeIcon />,    label: { zh: '自己的房源', en: 'My own rental' } , desc: { zh: '自己有房出租时，在房东身份下发布和管理', en: 'Renting out your own unit: publish and manage it under the landlord hat' }, group: 'pages' },
    // 日历 and 佣金 left the rail on 2026-11-17: both pages are a one-line empty state (the commission engine is
    // frozen, the calendar is a demo). The pages stay reachable by address; they come back when they are real.
    // 2026-11-17: the RECO status and the public-profile switch had no entry from the workspace.
    { key: 'profile',   href: '/agent/verify',     icon: <BadgeIcon />,   label: { zh: '认证与主页', en: 'Verification & profile' } , desc: { zh: 'RECO 认证状态，公开或关闭你的经纪主页', en: 'RECO status; publish or hide your agent profile' }, group: 'pages' },
    { key: 'audit',     href: '/agent/audit',      icon: <AuditIcon />,   label: { zh: '审计', en: 'Audit' } , desc: { zh: '你的操作和它替你做的事，逐条留痕', en: 'Everything you and your AI Agent did, line by line' }, group: 'records' },
  ],
}

/**
 * Is this rail item the page you are on? Its own address and anything under it — plus the pages that belong
 * to an item without living under its address (2026-12-13): 找人 is one section with several addresses
 * (/agents, /providers, /providers/professional, each profile page, and 申请加入 at /onboard); a tenancy's
 * hub (/h/<id>) and the import page are 租约's; the agent's listings entry lands on the landlord hat's door
 * (/landlord/become) until the hat is on. One rule for the desktop rail, the phone's 更多 sheet and the
 * provider's navigation, so the item stays lit on every page it leads to.
 */
const ALSO_ON: Record<string, RegExp> = {
  find: /^\/(agents|providers|onboard)(\/|$)/,
  lease: /^\/(h\/|leases\/import(\/|$))/,
  'own-listing': /^\/landlord\/become(\/|$)/,
  // a screening's own pages, opened from the screening list (2026-12-13): the report and the pages beside it
  screen: /^\/screening\/[^/]+\/(report|done|graph|ltb|share)(\/|$)/,
}
export function railItemOn(path: string, item: Pick<RailItem, 'key' | 'href'>): boolean {
  return path === item.href || path.startsWith(item.href + '/') || !!ALSO_ON[item.key]?.test(path)
}

/**
 * 代客发布 (2026-12-08): for an account the capability is open to, the agent's listings entry is no longer
 * only about their own unit. The static list keeps 「自己的房源」 — true for everyone else, and what is
 * rendered first; the wording changes after mount, once the database has said it is open for this account.
 */
export const AGENT_LISTINGS_ITEM = {
  label: { zh: '挂牌房源', en: 'My listings' },
  desc: { zh: '发布和管理你挂牌的房源：自己的，或替房东客户发布的（在房东身份下操作）', en: 'Publish and manage the homes you list — your own, or a landlord client’s (under the landlord hat)' },
}
export function useRailItems(role: WorkspaceRole, items: RailItem[]): RailItem[] {
  const open = useAgentListingsOpen(role === 'agent')
  return open ? items.map((it) => (it.key === 'own-listing' ? { ...it, ...AGENT_LISTINGS_ITEM } : it)) : items
}

/* ============= PHONE TABS (md and below) =============
   AI 助理 · 待办 (badge = cards waiting on you) · 想法 · 进度 · 更多 (a sheet with
   the rest, in the rail's groups: 消息 · 页面 · 记录与账号). */
export function PhoneTabs({ role, items: staticItems }: { role: WorkspaceRole; items: RailItem[] }) {
  const items = useRailItems(role, staticItems)
  const path = usePathname() || ''
  const { lang } = useI18n()
  const zh = lang === 'zh'
  const auth = useAuth()
  const hats = useHats()
  const [more, setMore] = useState(false)
  const [pendingCount, setPendingCount] = useState(0)
  useEffect(() => {
    if (auth.loading || !auth.user) { setPendingCount(0); return }
    let cancelled = false
    const load = () => fetchPendingCount(role).then((n) => { if (!cancelled) setPendingCount(n) })
    void load()
    window.addEventListener(PENDING_CHANGED_EVENT, load)
    return () => { cancelled = true; window.removeEventListener(PENDING_CHANGED_EVENT, load) }
  }, [auth.loading, auth.user, role, path])
  useOnChange(path, () => setMore(false))
  const sheetRef = useRef<HTMLDivElement>(null)
  useModalA11y(more, () => setMore(false), sheetRef)
  // Install hint + service-worker registration live here because every
  // signed-in phone visit passes through the shell (PWA, benchmark item F).
  useEffect(() => {
    if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
      navigator.serviceWorker.register('/sw.js').catch(() => {})
    }
  }, [])
  const tabs: { key: string; href: string; label: string; icon: ReactNode; badge?: number }[] = assistantItems(role).map((it) => ({
    key: it.key === 'assistant' ? 'agent' : it.key, href: it.href, label: zh ? it.label.zh : it.label.en, icon: it.icon, badge: it.key === 'todo' ? pendingCount : undefined,
  }))
  // Messages live under 更多 on phones: its tab and the 消息 tile carry the unread count (找得到人 2026-09-30).
  const unreadMessages = useUnreadMessages(!auth.loading && !!auth.user)
  const cell = 'flex min-w-0 flex-1 flex-col items-center justify-center gap-1 rounded-lg text-[16px] transition'
  const moreOn = more || (!tabs.some((t) => path === t.href || path.startsWith(t.href + '/')) && path !== `/${role}/agent`)
  return (
    <>
      {/* The safe-area padding sits OUTSIDE the 64px row: with border-box sizing, padding inside
          `h-16` squeezed the icons + labels into ~29px on a home-screen iPhone (review 2026-09-25). */}
      <nav className="fixed inset-x-0 bottom-0 z-40 border-t border-line-divider md:hidden" style={{ background: '#FFFFFF', paddingBottom: 'env(safe-area-inset-bottom)' }} aria-label={zh ? '工作台' : 'Workspace'}>
       <div className="flex h-16 items-stretch justify-between px-1">
        {tabs.map((t) => {
          const on = path === t.href || path.startsWith(t.href + '/')
          return (
            <Link key={t.key} href={t.href} className={cell} style={{ color: on ? '#1B1B3C' : '#6E6E8A', background: on ? '#EEF5FA' : undefined }}>
              <span className="relative">
                {t.icon}
                {!!t.badge && <span className="absolute -right-2.5 -top-1.5 min-w-[16px] rounded-full bg-red-500 px-1 text-center text-[10px] font-bold leading-4 text-white">{t.badge > 9 ? '9+' : t.badge}</span>}
              </span>
              <span className="max-w-full truncate text-[11px] font-medium leading-none">{t.label}</span>
            </Link>
          )
        })}
        <button type="button" onClick={() => setMore((v) => !v)} className={cell} style={{ color: moreOn ? '#1B1B3C' : '#6E6E8A', background: moreOn ? '#EEF5FA' : undefined }} aria-expanded={more}>
          <span className="relative">
            <MoreIcon />
            {unreadMessages > 0 && <span data-testid="more-unread" className="absolute -right-2.5 -top-1.5 min-w-[16px] rounded-full bg-red-500 px-1 text-center text-[10px] font-bold leading-4 text-white">{unreadMessages > 9 ? '9+' : unreadMessages}</span>}
          </span>
          <span className="text-[11px] font-medium leading-none">{zh ? '更多' : 'More'}</span>
        </button>
       </div>
      </nav>
      {more && (
        <div className="fixed inset-0 z-[45] bg-black/35 md:hidden" onClick={() => setMore(false)}>
          <div ref={sheetRef} className="absolute inset-x-0 overflow-y-auto overscroll-contain rounded-t-2xl bg-white px-4 pb-4 pt-3" style={{ bottom: 'calc(4rem + env(safe-area-inset-bottom))', maxHeight: 'calc(100dvh - 4rem - env(safe-area-inset-bottom) - 12px)' }} onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-label={zh ? '更多页面' : 'More pages'}>
            <div className="mx-auto mb-3 h-1 w-9 rounded-full bg-line-strong" />
            {(() => {
              // Same groups and order as the desktop rail (2026-10-04): 消息 · the hat's pages · records & account.
              const tile = 'relative flex min-h-[64px] flex-col items-center justify-center gap-1.5 rounded-xl px-1.5 py-2.5 text-[11.5px] font-medium'
              const tileCls = (on: boolean) => tile + ' ' + (on ? 'bg-brand/10 text-brand' : 'bg-surface text-body-2')
              const grid = 'grid grid-cols-3 gap-2 min-[360px]:grid-cols-4'
              const cap = 'mb-1.5 mt-3 px-0.5 text-[11px] font-medium text-body-3 first:mt-0'
              const itemTile = (it: RailItem) => {
                const on = railItemOn(path, it)
                return (
                  <Link key={it.key} href={it.href} className={tileCls(on)}>
                    {it.icon}
                    {it.key === 'msgs' && unreadMessages > 0 && <span className="absolute right-2 top-1.5 min-w-[16px] rounded-full bg-red-500 px-1 text-center text-[10px] font-bold leading-4 text-white">{unreadMessages > 9 ? '9+' : unreadMessages}</span>}
                    <span className="max-w-full truncate">{zh ? it.label.zh : it.label.en}</span>
                  </Link>
                )
              }
              const pages = items.filter((it) => it.group === 'pages')
              // The hat already has a tile for its own listings (the landlord's 房源, the agent's 自己的房源): the
              // public browse page is then named 浏览房源 with its own icon, so two house tiles never sit side by side.
              const hasListings = pages.some((it) => it.href === '/dashboard')
              return (
                <>
                  <div className={cap}>{zh ? '消息 · 找人' : 'Messages · find people'}</div>
                  <div className={grid}>{items.filter((it) => it.group === 'inbox').map(itemTile)}</div>
                  <div className={cap}>{zh ? '页面' : 'Pages'}</div>
                  <div className={grid}>
                    {pages.map(itemTile)}
                    <Link href="/listings" className={tileCls(path.startsWith('/listings'))}>{hasListings ? <SearchIcon /> : <HomeIcon />}<span className="max-w-full truncate">{hasListings ? (zh ? '浏览房源' : 'Browse') : (zh ? '房源' : 'Listings')}</span></Link>
                    {/* Fifth hat: a provider account reaches its jobs from every role's drawer (entry proposal 2026-09-26). */}
                    {hats.provider && (
                      <Link href="/provider/jobs" data-testid="drawer-provider-jobs" className={tileCls(path.startsWith('/provider'))}><BriefcaseIcon /><span>{zh ? '工单' : 'Jobs'}</span></Link>
                    )}
                  </div>
                  <div className={cap}>{zh ? '记录与账号' : 'Records & account'}</div>
                  <div className={grid}>
                    {items.filter((it) => it.group === 'records').map(itemTile)}
                    <Link href="/settings" className={tileCls(path === '/settings')}><GearIcon /><span className="max-w-full truncate">{zh ? '账号设置' : 'Account'}</span></Link>
                  </div>
                </>
              )
            })()}
          </div>
        </div>
      )}
      <InstallHint zh={zh} />
    </>
  )
}

// "Add to Home Screen" nudge — once, only on phones, only in a browser tab
// (not when already running standalone). Dismissal is remembered locally.
function InstallHint({ zh }: { zh: boolean }) {
  const [show, setShow] = useState(false)
  const [ios, setIos] = useState(false)
  const [typing, setTyping] = useState(false)
  // The assistant page keeps its input bar at the bottom; the nudge would sit on top of it (I-D4).
  const onAgentPage = /\/agent(\/|$)/.test(usePathname() || '')
  // So do message threads and the tenancy hub (2026-10-21): no nudge there either.
  const onComposerPage = installHintBlockedOn(usePathname() || '')
  const blocked = onAgentPage || onComposerPage
  useEffect(() => {
    if (blocked) return
    try {
      if (localStorage.getItem(INSTALL_HINT_DISMISSED_KEY) === '1') return
      const standalone = window.matchMedia('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true
      if (standalone || window.innerWidth >= 768) return
      // A few appearances, each leaving on its own, then never again — even if never dismissed.
      const stored = localStorage.getItem(INSTALL_HINT_SHOWS_KEY)
      if (!installHintMayShow(stored)) return
      setIos(/iphone|ipad|ipod/i.test(navigator.userAgent))
      let hide: ReturnType<typeof setTimeout> | undefined
      const t = setTimeout(() => {
        setShow(true)
        try { localStorage.setItem(INSTALL_HINT_SHOWS_KEY, String((Number(stored) || 0) + 1)) } catch { /* no-op */ }
        hide = setTimeout(() => setShow(false), INSTALL_HINT_VISIBLE_MS)
      }, INSTALL_HINT_DELAY_MS)
      return () => { clearTimeout(t); if (hide) clearTimeout(hide) }
    } catch { /* no-op */ }
  }, [blocked])
  // Never over a field the person is typing into.
  useEffect(() => {
    const update = () => setTyping(isTypingTarget(document.activeElement))
    const later = () => setTimeout(update, 0)
    document.addEventListener('focusin', update)
    document.addEventListener('focusout', later)
    return () => { document.removeEventListener('focusin', update); document.removeEventListener('focusout', later) }
  }, [])
  if (!show || onAgentPage) return null
  if (onComposerPage || typing) return null
  const dismiss = () => { try { localStorage.setItem(INSTALL_HINT_DISMISSED_KEY, '1') } catch {}; setShow(false) }
  return (
    <div className="fixed inset-x-3 bottom-[76px] z-[44] flex items-start gap-3 rounded-xl border border-line-divider bg-white p-3 text-[12.5px] leading-snug text-body-2 shadow-[0_10px_30px_rgba(27,27,60,.18)] md:hidden">
      {/* eslint-disable-next-line @next/next/no-img-element -- our own 192px app icon */}
              <img src="/icons/icon-192.png" alt="" className="h-9 w-9 flex-none rounded-lg" />
      <div className="min-w-0 flex-1">
        <b className="text-body">{zh ? '把 Stayloop 放到主屏' : 'Add Stayloop to your Home Screen'}</b>
        <div className="mt-0.5">
          {ios
            ? (zh ? '在 Safari 里点「分享」→「添加到主屏幕」，像 App 一样打开。' : 'In Safari tap Share → “Add to Home Screen” to open it like an app.')
            : (zh ? '浏览器菜单里选「安装应用」或「添加到主屏幕」。' : 'Choose “Install app” or “Add to Home screen” in the browser menu.')}
        </div>
      </div>
      <button type="button" onClick={dismiss} aria-label={zh ? '关闭' : 'Close'} className="flex h-8 w-8 flex-none items-center justify-center rounded-full text-[16px] text-body-3">×</button>
    </div>
  )
}
export function TodoIcon() { return I('M4 4h16v16H4z|M8 12l3 3 5-6') }
export function PlusIcon() { return I('M12 5v14|M5 12h14') }
export function ProgressIcon() { return I('M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z|M12 7v5l3 2') }
export function BulbIcon() { return I('M9 18h6|M10 21h4|M12 3a6 6 0 0 0-4 10.5c.7.6 1 1.3 1 2.5h6c0-1.2.3-1.9 1-2.5A6 6 0 0 0 12 3z') }
export function MoreIcon() { return I('M5 12h.01|M12 12h.01|M19 12h.01') }
export function BellSmall() { return I('M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9|M13.7 21a2 2 0 0 1-3.4 0') }

/* ============= DESKTOP RAIL (md and up) =============
   Lived in components/WorkspaceShell.tsx until 2026-12-13. It moved here when pages that are not a hat's own
   began to carry it (components/workspace/RailFrame.tsx: 找人, a tenancy's hub) — those pages are public or
   shared and must not import the whole shell. `phone` also mounts the phone tab bar: the shell wants it
   (its Header is told not to), a framed page does not (its Header mounts the bar itself). */
export function WorkspaceRail({ role, phone = true }: { role: WorkspaceRole; phone?: boolean }) {
  const path = usePathname() || ''
  const { lang } = useI18n()
  const en = lang === 'en'
  const items = useRailItems(role, RAIL_BY_ROLE[role])
  const auth = useAuth()
  // a framed page opened from here starts with this rail in place (lib/ui/railShown.ts)
  useEffect(() => { noteRailShown(role) }, [role])
  // 待办 badge = cards waiting on this hat (same shared fetch as the phone tabs).
  const [pendingCount, setPendingCount] = useState(0)
  useEffect(() => {
    if (auth.loading || !auth.user) { setPendingCount(0); return }
    let cancelled = false
    const load = () => fetchPendingCount(role).then((n) => { if (!cancelled) setPendingCount(n) })
    void load()
    window.addEventListener(PENDING_CHANGED_EVENT, load)
    return () => { cancelled = true; window.removeEventListener(PENDING_CHANGED_EVENT, load) }
  }, [auth.loading, auth.user, role, path])
  // 消息 carries the unread count on the desktop rail too (it only showed on the phone's 更多).
  const unreadMessages = useUnreadMessages(!auth.loading && !!auth.user)
  // md+ (Muse web reference, user 2026-09-25): a 64px icon column, light, no
  // text labels — the name appears on hover / focus (kept on 2026-10-04: 「保持
  // 只有图标」). Where the device cannot hover (a tablet) the name sits under the icon
  // instead (user 2026-11-18: 「加上名字」) — CSS only, globals.css `.sl-rail-label`. Grouped (2026-10-04): ＋ 新对话 · the AI Agent's four pages ·
  // 消息 · the hat's pages · at the bottom 审计 and 账号设置. One definition of
  // the four pages (assistantItems) for the rail, the phone bar and page titles.
  const assistant = assistantItems(role)
  const inbox = items.filter((it) => it.group === 'inbox')
  const pages = items.filter((it) => it.group === 'pages')
  const records = items.filter((it) => it.group === 'records')
  const settingsItem: RailItem = { key: 'settings', href: '/settings', icon: <GearIcon />, label: { zh: '账号设置', en: 'Account settings' }, desc: { zh: '账号、登录方式、语言、推送', en: 'Account, sign-in, language, notifications' } }
  // The name (and what the page is for) appears beside the icon on hover / focus. It is drawn
  // position:fixed so the rail itself can scroll on short screens without clipping it (review
  // 2026-10-04: the landlord rail is ~700px tall and used to push the whole page into a scroll).
  const [tip, setTip] = useState<{ label: string; desc?: string; x: number; y: number } | null>(null)
  const showTip = (el: HTMLElement, label: string, desc?: string) => {
    // Touch screens show the name under the icon instead (globals.css `.sl-rail-label`); a tooltip there would only
    // appear after a tap, on the page being left.
    if (typeof window !== 'undefined' && window.matchMedia?.('(hover: none)').matches) return
    const r = el.getBoundingClientRect()
    const railRight = el.closest('nav')?.getBoundingClientRect().right ?? r.right
    setTip({ label, desc, x: railRight + 6, y: r.top + r.height / 2 })
  }
  useOnChange(path, () => setTip(null))
  const tipHandlers = (label: string, desc?: string) => ({
    onMouseEnter: (e: MouseEvent<HTMLElement>) => showTip(e.currentTarget, label, desc),
    onMouseLeave: () => setTip(null),
    onFocus: (e: FocusEvent<HTMLElement>) => showTip(e.currentTarget, label, desc),
    onBlur: () => setTip(null),
  })
  const link = (it: RailItem, badge = 0) => {
    const on = railItemOn(path, it)
    const label = en ? it.label.en : it.label.zh
    const desc = en ? it.desc.en : it.desc.zh
    // The badge is part of the name for screen readers (the red dot is drawn aria-hidden).
    const named = badge > 0 ? (en ? `${label}, ${badge} new` : `${label}，${badge} 条新的`) : label
    return (
      <Link
        key={it.key}
        href={it.href}
        aria-label={named}
        aria-current={on ? 'page' : undefined}
        {...tipHandlers(label, desc)}
        className="sl-rail-item relative flex h-11 w-11 flex-none items-center justify-center rounded-[10px] transition hover:bg-white"
        style={on ? { background: '#FFFFFF', color: '#1B1B3C', boxShadow: '0 1px 2px rgba(27,27,60,0.10)' } : { color: '#6E6E8A' }}
      >
        {it.icon}
        {/* Shown only where there is no hover (tablets): globals.css `.sl-rail-label`. With a mouse the rail stays icons only. */}
        <span className="sl-rail-label" data-testid="rail-label">{label}</span>
        {badge > 0 && (
          <span aria-hidden className="sl-rail-badge absolute right-1 top-1 min-w-[16px] rounded-full px-1 text-center text-[10px] font-extrabold leading-4 text-white" style={{ background: '#EF4444' }}>{badge > 99 ? '99+' : badge}</span>
        )}
      </Link>
    )
  }
  return (
    <>
    {phone && <PhoneTabs role={role} items={items} />}
    <nav
      className="sl-rail hidden md:sticky md:top-[66px] md:flex md:h-[calc(100vh-66px)] md:w-16 md:flex-none md:flex-col md:items-center md:gap-0.5 md:self-start md:overflow-y-auto md:border-r md:border-line-divider md:px-2 md:py-3"
      style={{ background: '#F3F8FC', scrollbarWidth: 'none' }}
      aria-label={en ? 'Workspace' : '工作台'}
    >
      {/* ＋ 新对话 (user 2026-09-25, as on claude.ai): on the assistant page it starts
          one in place; elsewhere it opens the page with ?new=1. The only new-chat
          control beside the AI chats column (2026-10-04). No role marker here —
          hats switch in the Header's identity menu only (user 2026-09-25). */}
      <Link
        href={`/${role}/agent?new=1`}
        onClick={(e) => { if (path === `/${role}/agent`) { e.preventDefault(); window.dispatchEvent(new Event('sl-new-thread')) } }}
        aria-label={en ? 'New chat' : '新对话'}
        {...tipHandlers(en ? 'New chat' : '新对话')}
        className="relative flex h-11 w-11 flex-none items-center justify-center rounded-xl text-white transition hover:opacity-90"
        style={{ background: '#1B1B3C' }}
      >
        <PlusIcon />
      </Link>
      <div className="h-1.5 flex-none" />
      {assistant.map((it) => link(it, it.key === 'todo' ? pendingCount : 0))}
      <div className="my-1.5 h-px w-7 flex-none" style={{ background: '#D3E3EF' }} />
      {inbox.map((it) => link(it, it.key === 'msgs' ? unreadMessages : 0))}
      <div className="my-1.5 h-px w-7 flex-none" style={{ background: '#D3E3EF' }} />
      {pages.map((it) => link(it))}
      <div className="mt-auto" />
      {records.map((it) => link(it))}
      {link(settingsItem)}
    </nav>
    {tip && (
      <span role="tooltip" className="pointer-events-none fixed z-[70] hidden max-w-[260px] -translate-y-1/2 rounded-[8px] px-2.5 py-1.5 text-white shadow-lg md:block" style={{ left: tip.x, top: tip.y, background: '#1B1B3C' }}>
        <span className="block whitespace-nowrap text-[12px] font-semibold">{tip.label}</span>
        {tip.desc && <span className="mt-0.5 block text-[11px] leading-snug text-white/75">{tip.desc}</span>}
      </span>
    )}
    </>
  )
}

/* ============= ICON SET (compact, monoline) ============= */

const I = (d: string) => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    {d.split('|').map((p, i) => <path key={i} d={p} />)}
  </svg>
)

export function HomeIcon()  { return I('M3 9l9-7 9 7v11a2 2 0 0 1-2 2h-4v-7h-6v7H5a2 2 0 0 1-2-2z') }
export function ChatIcon()  { return I('M21 15a2 2 0 0 1-2 2H8l-5 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z') }
export function MailIcon()  { return I('M4 4h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z|M22 6l-10 7L2 6') }
export function ListIcon()  { return I('M3 6h18|M3 12h18|M3 18h18') }
export function FileIcon()  { return I('M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z|M14 2v6h6|M16 13H8|M16 17H8|M10 9H8') }
export function PassIcon()  { return I('M19 4H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2z|M3 10h18|M9 16h.01') }
export function LeaseIcon() { return I('M9 17H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h6l2 2h6a2 2 0 0 1 2 2v3|M14 14l3 3 6-6') }
/** A dated notice: a sheet with a calendar-style header and a line of text (notice toolbox, 2026-10-16). */
export function NoticeIcon() { return I('M6 3h9l5 5v13a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z|M15 3v5h5|M8 12h8|M8 16h5|M8 3v3|M12 3v3') }
export function ToolIcon()  { return I('M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z') }
export function CashIcon()  { return I('M12 1v22|M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6') }
export function ScreenIcon() { return I('M10.5 17a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13z|M21 21l-5.6-5.6|M7.8 10.6l1.8 1.8 3.4-3.6') }
/** A person with a magnifier: 找人 (2026-11-16). */
export function FindIcon() { return I('M10 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z|M2 21v-2a4 4 0 0 1 4-4h4|M17 20a3 3 0 1 0 0-6 3 3 0 0 0 0 6z|M22 22l-2.8-2.8') }
/** An ID badge: 认证与主页 (2026-11-17). */
export function BadgeIcon() { return I('M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z|M9 11a2 2 0 1 0 0-4 2 2 0 0 0 0 4z|M5.5 17a3.5 3.5 0 0 1 7 0|M15 9h3|M15 13h3') }
export function SearchIcon() { return I('M10.5 17a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13z|M21 21l-5.6-5.6') }
export function TaskIcon() { return I('M9 6h11|M9 12h11|M9 18h11|M4 6l1 1 2-2|M4 12l1 1 2-2|M4 18l1 1 2-2') }
export function ChecklistIcon() { return I('M9 4h6a1 1 0 0 1 1 1v1H8V5a1 1 0 0 1 1-1z|M16 5h2a2 2 0 0 1 2 2v13a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h2|M8.5 13.5l2.2 2.2 4.8-5') }
export function CalendarIcon() { return I('M5 4h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z|M16 2v4|M8 2v4|M3 10h18') }
export function AuditIcon() { return I('M12 2l8 4v6c0 5-3.5 8-8 10-4.5-2-8-5-8-10V6z|M9 12l2 2 4-4') }
export function UsersIcon() { return I('M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2|M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8|M23 21v-2a4 4 0 0 0-3-3.87|M16 3.13a4 4 0 0 1 0 7.75') }
export function BriefcaseIcon() { return I('M20 7H4a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2z|M16 21V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16') }
export function GearIcon()  { return I('M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z|M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z') }
