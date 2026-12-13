// @vitest-environment jsdom
// /admin, redesigned 2026-12-12 (user: 「这个页面重新设计一下，前面这个占用了太多的空间」).
//
// Before: two full cards of figures (the all-accounts strip, then the four real-account numbers
// with the weekly chart under them) filled the first screen and every queue sat below it. Now:
//   · ONE data panel with two bands — the four numbers over real accounts lead (tiles and the
//     eight-week chart side by side from `lg`), the all-accounts strip is a thin band under them;
//   · nine compact cards, three to a row from `lg`: the five queues first, then the tools;
//   · the amber pill is kept for "something is waiting" — an idle card's count is quiet text, and
//     a card with nothing to say shows no pill at all (the partners card used to draw an empty one).
// Measured at 1090 × 826 (the user's window): the figures went from about 590px to 248px and all
// nine cards end above the fold.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import React from 'react'
import { act, cleanup, render } from '@testing-library/react'
import { all, only, textOf } from './helpers/dom'

const h = vi.hoisted(() => ({
  lang: 'zh' as 'zh' | 'en',
  waiting: null as Record<string, number> | null,
  listingsPending: 0,
  rpc: {} as Record<string, unknown>,
}))
vi.mock('next/link', () => ({ default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => React.createElement('a', { href, ...rest }, children) }))
vi.mock('@/components/Header', () => ({ default: () => null }))
vi.mock('@/lib/useAuth', () => ({ useAuth: () => ({ loading: false, user: { id: 'u-admin' } }) }))
vi.mock('@/lib/useAdmin', () => ({ useAdmin: () => ({ loading: false, role: 'admin' }) }))
vi.mock('@/lib/i18n', () => ({ useT: () => ({ lang: h.lang }) }))
vi.mock('@/lib/admin/useAdminPending', () => ({ useAdminPending: () => h.waiting }))
vi.mock('@/lib/supabase', () => ({
  supabase: {
    rpc: (name: string) => Promise.resolve({ data: h.rpc[name] ?? null, error: h.rpc[name] === undefined ? { message: 'no such rpc in this test' } : null }),
    from: () => ({ select: () => ({ eq: () => Promise.resolve({ count: h.listingsPending }) }) }),
    auth: { getSession: async () => ({ data: { session: { access_token: 'jwt-test' } } }) },
  },
}))

import AdminHomePage from '../app/admin/page'

const NORTH = {
  real_accounts: 11, real_accounts_30d: 1, screenings_real: 5, screenings_real_30d: 0, screeners_real: 2, screenings_anon: 6, screenings_total: 249,
  households_active_real: 0, households_active_total: 5, rent_recorded_real: 0, rent_confirmed_real: 0, landlords_via_agent: 0,
  signups_by_week: [{ week: '2026-11-30', n: 0 }, { week: '2026-12-07', n: 1 }],
}
const PLATFORM = {
  real_users: 31, real_users_30d: 9, anon_sessions: 2, anon_with_screenings: 2, screenings_total: 249, screenings_30d: 6, screeners_30d: 2,
  households: 5, household_invites_pending: 0, listings_public: 4, listings_pending: 0, agent_events_30d: 619,
}
const HREFS = ['/admin/verify', '/admin/agents', '/admin/providers', '/admin/consumer-requests', '/admin/knowledge', '/admin/users', '/admin/models', '/admin/usage', '/admin/partners']

const flush = async () => { await act(async () => { for (let i = 0; i < 8; i++) await Promise.resolve() }) }
const mount = async () => { const r = render(React.createElement(AdminHomePage)); await flush(); return r.container }
const card = (root: ParentNode, href: string) => only<HTMLAnchorElement>(root, `[data-testid="admin-cards"] > a[href="${href}"]`)
const statOf = (a: Element) => a.querySelector('h2')!.nextElementSibling as HTMLElement | null

beforeEach(() => {
  h.lang = 'zh'
  h.waiting = { agents: 0, listings: 0, providers: 0, disputes: 0, consumer: 0, knowledge: 0 }
  h.listingsPending = 0
  h.rpc = { admin_north_star: NORTH, admin_platform_stats: PLATFORM, admin_list_members: [{}, {}, {}] }
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ requests: [], disputes: [] }) })))
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

describe('/admin: one data panel, then the cards', () => {
  it('the figures are one panel with two bands: real accounts lead, the all-accounts strip sits under them', async () => {
    const root = await mount()
    const panel = only(root, '[data-testid="admin-stats"]')
    const bands = Array.from(panel.children).map((c) => c.getAttribute('data-testid'))
    expect(bands).toEqual(['north-star', 'platform-strip'])
    // the top band is not a card of its own any more: the page draws the one frame
    expect(only(panel, '[data-testid="north-star"]').className).not.toMatch(/rounded-2xl|\bborder\b/)
    expect(textOf(only(panel, '[data-testid="north-star-screenings"]'))).toContain('5')
    expect(textOf(only(panel, '[data-testid="north-star-accounts"]'))).toContain('真实账号共 11 个')
    expect(only(panel, '[data-testid="north-star-weeks"]').children.length).toBe(2)
    expect(textOf(only(panel, '[data-testid="north-star-breakdown"]'))).toContain('全站 249 份筛查：真实账号 5 份')
    const strip = textOf(only(panel, '[data-testid="platform-strip"]'))
    // the strip still says whom it counts — a test account is never shown as a signup
    expect(strip).toContain('全部账号（含管理员与测试号），与匿名会话分开统计')
    for (const s of ['31', '注册账号（含测试号）', '30 天 +9', '匿名试用会话', '249', '30 天 6 单 · 2 人', '在管租约', '公开房源', '619', 'Agent 事件', '近 30 天']) expect(strip, s).toContain(s)
  })

  it('tiles and the weekly chart share a row from lg; the strip is six across', () => {
    const panel = readFileSync('components/admin/NorthStarPanel.tsx', 'utf8')
    expect(panel).toContain('lg:grid-cols-[minmax(0,1fr)_minmax(0,300px)]')
    expect(panel).toContain('grid-cols-2 content-start gap-x-5 gap-y-3 sm:grid-cols-4')
    const page = readFileSync('app/admin/page.tsx', 'utf8')
    expect(page).toContain('grid-cols-2 gap-x-5 gap-y-2 sm:grid-cols-3 lg:grid-cols-6')
    // the page stands in the back office's one frame, whose container is the site's standard one,
    // in line with the header (the frame itself is pinned by adminShellUnified20261212)
    expect(page).toContain('<AdminShell>')
    expect(readFileSync('components/admin/AdminShell.tsx', 'utf8')).toContain("'mx-auto max-w-[1320px] px-6 py-8 sm:px-8 lg:px-12'")
  })

  it('nine cards, three to a row from lg: the five queues first, then the tools', async () => {
    const root = await mount()
    const grid = only(root, '[data-testid="admin-cards"]')
    expect(grid.className).toContain('sm:grid-cols-2')
    expect(grid.className).toContain('lg:grid-cols-3')
    expect(all<HTMLAnchorElement>(grid, ':scope > a').map((a) => a.getAttribute('href'))).toEqual(HREFS)
    for (const a of all(grid, ':scope > a')) {
      expect(a.querySelectorAll('svg').length, a.getAttribute('href')!).toBe(1)
      expect(a.querySelector('p')!.className).toContain('line-clamp-2')
    }
  })

  it('a description fits two lines at the narrowest three-column width (anything longer is cut by the clamp)', async () => {
    const zh = await mount()
    for (const a of all(zh, '[data-testid="admin-cards"] > a')) {
      const d = textOf(a.querySelector('p'))
      // A coarse bound, not a layout measurement (that was done in Chrome and WebKit at 1024px, where
      // every line below fit): Latin letters count as half a CJK cell, and two lines hold about 35 cells.
      const cells = [...d].reduce((n, ch) => n + (/[⺀-鿿＀-￯　-〿「」《》]/.test(ch) ? 1 : 0.5), 0)
      expect(cells, d).toBeLessThanOrEqual(38)
    }
    cleanup()
    h.lang = 'en'
    const en = await mount()
    for (const a of all(en, '[data-testid="admin-cards"] > a')) expect(textOf(a.querySelector('p')).length, textOf(a.querySelector('p'))).toBeLessThanOrEqual(80)
  })

  it('the amber pill means something is waiting; an idle count is quiet, and no count means no pill', async () => {
    h.waiting = { agents: 2, listings: 0, providers: 0, disputes: 1, consumer: 0, knowledge: 0 }
    const root = await mount()
    const agents = statOf(card(root, '/admin/agents'))!
    expect(textOf(agents)).toBe('2 项待处理')
    expect(agents.style.color).toBe('rgb(180, 83, 9)')
    expect(textOf(statOf(card(root, '/admin/providers')))).toBe('1 项待处理') // disputes are decided on the providers page
    const listings = statOf(card(root, '/admin/verify'))!
    expect(textOf(listings)).toBe('0 条待审')
    expect(listings.getAttribute('style')).toBeNull()
    expect(textOf(statOf(card(root, '/admin/consumer-requests')))).toBe('0 待办')
    expect(textOf(statOf(card(root, '/admin/users')))).toBe('3 位成员')
    expect(statOf(card(root, '/admin/partners'))).toBeNull()
  })

  it('a count that failed to load is flagged, not shown as zero', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 500, json: async () => ({}) })))
    h.rpc = { admin_north_star: NORTH, admin_platform_stats: { error: 'forbidden' } }
    const root = await mount()
    const consumer = statOf(card(root, '/admin/consumer-requests'))!
    expect(textOf(consumer)).toBe('加载失败')
    expect(consumer.style.color).toBe('rgb(180, 83, 9)')
    expect(textOf(statOf(card(root, '/admin/users')))).toBe('加载失败')
    expect(textOf(only(root, '[data-testid="platform-strip"]'))).toContain('指标加载失败')
  })

  it('the English page has no Chinese on it', async () => {
    h.lang = 'en'
    h.waiting = { agents: 1, listings: 0, providers: 0, disputes: 0, consumer: 0, knowledge: 0 }
    const root = await mount()
    expect(textOf(root)).not.toMatch(/[一-鿿]/)
    expect(textOf(statOf(card(root, '/admin/agents')))).toBe('1 waiting')
    expect(textOf(only(root, '[data-testid="platform-strip"]'))).toContain('Accounts (incl. test)')
  })
})
