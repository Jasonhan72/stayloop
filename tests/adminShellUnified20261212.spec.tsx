// @vitest-environment jsdom
// One frame for the back office, and a shorter top for /dashboard (2026-12-12; user:
// 「把九个后台子页也统一一下，另外，这个也看一下，类似的问题，/dashboard」).
//
// THE BACK OFFICE. Before: the ten /admin pages drew three grounds (white, #F3F8FC, bg-surface),
// six container widths (860–1320px), headings from 24 to 30px with the way back written four ways
// or missing, three "no access" blocks and three looks for a two-way switch. Now every page stands
// in `AdminShell` (the site's standard container), opens with `AdminHead`, and says "loading" and
// "no access" through the shared components. What this file holds on to:
//   · no /admin page draws its own frame again;
//   · the heading's switch stays on the title's row when the lead is long (the left block has a
//     flex basis, not its content width — as content width a long lead pushed the switch down);
//   · "no access" sends a signed-out visitor to sign in and back to the page they came for.
//
// /dashboard. Before: a 40px title, an assistant banner with its own header line, and four 108px
// stat cards — the first listing started about 490px down (1090 × 826, with the banner). Now a
// 26px title, the notice on one row, one strip of four numbers: the listings start at 332px.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import React from 'react'
import { cleanup, fireEvent, render } from '@testing-library/react'
import { all, only, textOf } from './helpers/dom'

const h = vi.hoisted(() => ({ user: null as { id: string } | null, lang: 'zh' as 'zh' | 'en' }))
vi.mock('next/link', () => ({ default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => React.createElement('a', { href, ...rest }, children) }))
vi.mock('@/components/Header', () => ({ default: () => React.createElement('header', { 'data-testid': 'site-header' }) }))
vi.mock('@/lib/useAuth', () => ({ useAuth: () => ({ loading: false, user: h.user }) }))
vi.mock('@/lib/i18n', () => ({ useT: () => ({ lang: h.lang }) }))
vi.mock('@/lib/aiName', () => ({ useAIName: () => 'Juno' }))

import { ADMIN_CONTAINER, AdminHead, AdminLoading, AdminNoAccess, AdminShell, AdminTabs } from '../components/admin/AdminShell'
import AIProactive from '../components/AIProactive'

afterEach(() => { cleanup(); h.user = null; h.lang = 'zh' })

const PAGES: Array<[file: string, next: string]> = [
  ['app/admin/page.tsx', '/admin'],
  ['app/admin/agents/page.tsx', '/admin/agents'],
  ['app/admin/consumer-requests/page.tsx', '/admin/consumer-requests'],
  ['app/admin/knowledge/page.tsx', '/admin/knowledge'],
  ['app/admin/models/page.tsx', '/admin/models'],
  ['app/admin/partners/page.tsx', '/admin/partners'],
  ['app/admin/providers/page.tsx', '/admin/providers'],
  ['app/admin/usage/page.tsx', '/admin/usage'],
  ['app/admin/users/page.tsx', '/admin/users'],
  ['app/admin/verify/page.tsx', '/admin/verify'],
]

describe('the back office has one frame', () => {
  it.each(PAGES)('%s stands in the shared frame and draws none of its own', (file, next) => {
    const s = readFileSync(file, 'utf8')
    expect(s).toContain("from '@/components/admin/AdminShell'")
    expect(s).toContain('<AdminShell>')
    expect(s).toContain('<AdminHead')
    expect(s).toContain('<AdminLoading zh={zh} />')
    // signed out → sign in → back to THIS page
    expect(s).toContain(`<AdminNoAccess zh={zh} next="${next}" />`)
    // its own frame, ground or container is gone
    expect(s).not.toMatch(/function Shell\(/)
    expect(s).not.toContain("from '@/components/Header'")
    expect(s).not.toContain('bg-surface-nav text-body')
    expect(s).not.toContain("background: '#F3F8FC', minHeight")
    expect(s).not.toMatch(/mx-auto max-w-\[\d+px\]/)
    // one page title, and it comes from the shared heading
    expect(s).not.toMatch(/<h1\b/)
  })

  it('every sub-page offers the way back; only the home page, with nowhere to go back to, has an eyebrow instead', () => {
    for (const [file] of PAGES) {
      const s = readFileSync(file, 'utf8')
      if (file === 'app/admin/page.tsx') expect(s).toContain('eyebrow={')
      else expect(s).not.toContain('eyebrow={')
    }
  })

  it('the frame is the site’s standard container on the back office’s ground', () => {
    expect(ADMIN_CONTAINER).toBe('mx-auto max-w-[1320px] px-6 py-8 sm:px-8 lg:px-12')
    const r = render(<AdminShell><p>inside</p></AdminShell>)
    const shell = only(r.container, '[data-testid="admin-shell"]')
    expect(shell.className).toContain('bg-surface')
    expect(shell.className).not.toContain('bg-surface-nav')
    only(shell, '[data-testid="site-header"]')
    expect(only(shell, 'main').className).toBe(ADMIN_CONTAINER)
    expect(textOf(only(shell, 'main'))).toBe('inside')
  })

  it('the heading: way back, one h1, the lead, and the right side kept on the title’s row', () => {
    const r = render(<AdminHead title="经纪认证队列" lead="一段很长的说明" leadTestId="the-lead" right={<button type="button">刷新</button>} />)
    const head = only(r.container, '[data-testid="admin-head"]')
    const back = only(head, '[data-testid="admin-back"]')
    expect(back.getAttribute('href')).toBe('/admin')
    expect(textOf(back)).toBe('← STAYLOOP ADMIN')
    const h1 = only(head, 'h1')
    expect(textOf(h1)).toBe('经纪认证队列')
    expect(h1.className).toContain('text-[26px]')
    expect(textOf(only(head, '[data-testid="the-lead"]'))).toBe('一段很长的说明')
    // The left block takes a flex BASIS and grows; the right block never shrinks. As plain content
    // width, a long lead claimed the whole row and the switch dropped to a line of its own.
    const [left, right] = Array.from(head.children) as HTMLElement[]
    expect(left.className).toContain('flex-1')
    expect(left.className).toContain('basis-[20rem]')
    expect(left.className).toContain('min-w-0')
    expect(right.className).toContain('flex-none')
  })

  it('the home page’s eyebrow replaces the way back', () => {
    const r = render(<AdminHead title="后台管理" eyebrow="STAYLOOP ADMIN · ADMIN" />)
    expect(all(r.container, '[data-testid="admin-back"]')).toHaveLength(0)
    expect(textOf(only(r.container, '[data-testid="admin-head"]'))).toBe('STAYLOOP ADMIN · ADMIN后台管理')
    // no lead, no right side → neither is drawn
    expect(all(r.container, 'p')).toHaveLength(0)
    expect(only(r.container, '[data-testid="admin-head"]').children).toHaveLength(1)
  })

  it('one switch for "pending / all" and for a day range: the chosen side is marked, a click reports the key', () => {
    const picked: Array<string | number> = []
    const r = render(<AdminTabs tabs={[{ key: 7, label: '7 天' }, { key: 30, label: '30 天' }, { key: 90, label: '90 天' }]} value={30} onChange={(k) => picked.push(k)} testid="range" />)
    const tabs = all(only(r.container, '[data-testid="range"]'), '[role="tab"]')
    expect(tabs.map((t) => t.getAttribute('aria-selected'))).toEqual(['false', 'true', 'false'])
    expect(tabs[1].className).toContain('bg-ink text-white')
    expect(tabs[0].className).not.toContain('bg-ink')
    fireEvent.click(tabs[2])
    expect(picked).toEqual([90])
    // buttons inside a page that has forms must not submit them
    expect(tabs.every((t) => t.getAttribute('type') === 'button')).toBe(true)
  })

  it('the four pages with a switch use the shared one', () => {
    for (const file of ['app/admin/agents/page.tsx', 'app/admin/providers/page.tsx', 'app/admin/verify/page.tsx', 'app/admin/usage/page.tsx']) {
      const s = readFileSync(file, 'utf8')
      expect(s).toContain('<AdminTabs')
      // the old pill buttons painted with inline ink
      expect(s).not.toContain("borderColor: '#1B1B3C'")
    }
  })

  it('no access, signed out: sign in, and come back to the page asked for', () => {
    const r = render(<AdminNoAccess zh next="/admin/users" />)
    const block = only(r.container, '[data-testid="admin-no-access"]')
    expect(textOf(only(block, 'h1'))).toBe('无访问权限')
    expect(textOf(block)).toContain('请先登录')
    const link = only(block, 'a')
    expect(link.getAttribute('href')).toBe('/login?redirect=/admin/users')
    expect(textOf(link)).toBe('去登录')
  })

  it('no access, signed in with an account outside the group: say so, and go home', () => {
    h.user = { id: 'u-tenant' }
    const r = render(<AdminNoAccess zh={false} next="/admin/users" />)
    const block = only(r.container, '[data-testid="admin-no-access"]')
    expect(textOf(block)).toContain('This account is not in the Stayloop admin group.')
    const link = only(block, 'a')
    expect(link.getAttribute('href')).toBe('/')
    expect(textOf(link)).toBe('Back home')
    // English page, no Chinese
    expect(textOf(block)).not.toMatch(/[一-鿿]/)
  })

  it('loading is the same line on every page', () => {
    expect(textOf(only(render(<AdminLoading zh />).container, '[data-testid="admin-loading"]'))).toBe('加载中…')
    cleanup()
    expect(textOf(only(render(<AdminLoading zh={false} />).container, '[data-testid="admin-loading"]'))).toBe('Loading…')
  })

  it('the users page uses the width: the admin group and the full roster side by side from lg', () => {
    const s = readFileSync('app/admin/users/page.tsx', 'utf8')
    expect(s).toContain('lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]')
    // both columns can shrink, so a long email wraps inside its column
    expect(s).toContain('<div className="min-w-0">')
    expect(s).toContain('<div className="sl-card min-w-0 p-5">')
  })
})

describe('/dashboard starts its listings in the first third of the screen', () => {
  const page = readFileSync('app/dashboard/page.tsx', 'utf8')

  it('a 26px title, not the 40px one', () => {
    expect(page).toContain('<h1 className="mt-1.5 text-[24px] font-bold tracking-tight sm:text-[26px]">')
    expect(page).not.toContain('sm:text-[40px]')
    expect(page).toContain('data-testid="dashboard-head"')
  })

  it('four numbers in one strip, not four cards', () => {
    expect(page).toContain('data-testid="dashboard-stats"')
    expect(page).toContain('grid grid-cols-2 overflow-hidden rounded-2xl border border-line-divider bg-white sm:grid-cols-4')
    // the dividers for two-across and four-across both come from these per-cell borders
    expect(page).toContain("['', 'border-l', 'border-t sm:border-l sm:border-t-0', 'border-l border-t sm:border-t-0'][i]")
    expect(page).not.toContain("'mt-1 text-[32px] font-bold tracking-tight '")
    // the court-flag count still turns amber when there is one
    expect(page).toContain("(s.warn ? 'text-warning' : 'text-body')")
    for (const k of ['总申请数', '已批准', '待处理', 'LTB / 法庭标记']) expect(page).toContain(k)
  })

  it('the assistant’s notice is the one-row strip here', () => {
    expect(page).toMatch(/<AIProactive\s+role="landlord"\s+variant="strip"/)
  })

  const insight = {
    text: { zh: '「100 King St W #1207」上架 12 天还没有申请。{ai} 可以诊断。', en: '"100 King St W #1207" has been live for 12 days. {ai} can diagnose.' },
    action: { label: { zh: '诊断这套房源', en: 'Diagnose this listing' }, prompt: { zh: '帮我诊断 100 King St W #1207', en: 'Diagnose 100 King St W #1207' } },
  }

  it('the strip: who noticed, what, and the one action — with no header line of its own', () => {
    const r = render(<AIProactive role="landlord" variant="strip" insights={[insight]} />)
    const strip = only(r.container, '[data-testid="ai-proactive-strip"]')
    expect(textOf(strip)).toContain('Juno')
    expect(textOf(strip)).toContain('上架 12 天还没有申请。Juno 可以诊断。')
    // the banner's "主动发现 · 持续监测中" line is what made it tall
    expect(textOf(strip)).not.toContain('主动发现')
    expect(textOf(strip)).not.toContain('持续监测中')
    const go = only(strip, 'a')
    expect(textOf(go)).toBe('诊断这套房源 →')
    expect(go.getAttribute('href')).toBe(`/landlord/agent?prompt=${encodeURIComponent('帮我诊断 100 King St W #1207')}`)
    // name, text and button share a row and wrap as whole pieces on a phone
    const row = only(strip, 'div')
    expect(row.className).toContain('flex-wrap')
    expect(only(row, 'p').className).toContain('basis-[16rem]')
    expect(go.className).toContain('flex-none')
  })

  it('nothing to say → nothing drawn; the banner other pages use is unchanged', () => {
    expect(render(<AIProactive role="landlord" variant="strip" insights={[]} />).container.innerHTML).toBe('')
    cleanup()
    const r = render(<AIProactive role="landlord" insights={[insight]} />)
    expect(all(r.container, '[data-testid="ai-proactive-strip"]')).toHaveLength(0)
    expect(textOf(r.container)).toContain('Juno 主动发现')
    expect(textOf(r.container)).toContain('持续监测中')
  })

  it('the strip in English carries no Chinese', () => {
    h.lang = 'en'
    const r = render(<AIProactive role="landlord" variant="strip" insights={[insight]} />)
    expect(textOf(only(r.container, '[data-testid="ai-proactive-strip"]'))).not.toMatch(/[一-鿿]/)
  })
})
