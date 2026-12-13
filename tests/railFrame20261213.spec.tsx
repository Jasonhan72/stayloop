// @vitest-environment jsdom
// 2026-12-13 · every rail item leads to a page that still has the rail (user, pointing at 找人 in the
// landlord's rail: 「出来后的页面里没有了侧边栏，和其他的侧边栏点击的不一样了，你全部检查一下」).
//
// What was wrong: 找人 leads to 「找经纪和服务商」 — public pages, built with the site header and footer and
// nothing else, so one click on the rail and the rail was gone. The same one click below 租约 (a tenancy's
// hub, /h/<id>) and behind the agent's 「自己的房源」 before the landlord hat is on (/landlord/become).
// Now those pages wrap their body in components/workspace/RailFrame.tsx: signed in, from md up, the
// account's rail stands beside the page and the item it was reached from stays lit. Signed out they are
// what they were. Phones were already right (the Header mounts the account's bottom bar on public pages).
import React, { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { cleanup, fireEvent, render } from '@testing-library/react'
import { all, only } from './helpers/dom'

const read = (p: string) => readFileSync(p, 'utf8')
const t = (id: string) => `[data-testid="${id}"]`
import type { AgentStatus } from '../lib/agentProfile'

type HatState = { loading: boolean; tenant: boolean; landlord: boolean; agent: AgentStatus | null; provider: string | null; admin: boolean }
const state = vi.hoisted(() => ({
  path: '/agents',
  lang: 'zh' as 'zh' | 'en',
  auth: { user: null as null | { id: string; is_anonymous?: boolean }, loading: true, role: null as string | null },
  hats: { loading: true, tenant: false, landlord: false, agent: null, provider: null, admin: false } as { loading: boolean; tenant: boolean; landlord: boolean; agent: string | null; provider: string | null; admin: boolean },
}))

vi.mock('next/link', () => ({ default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => React.createElement('a', { href, ...rest }, children) }))
vi.mock('next/navigation', () => ({ usePathname: () => state.path, useRouter: () => ({ push: vi.fn(), replace: vi.fn() }), useSearchParams: () => new URLSearchParams() }))
vi.mock('@/lib/i18n', () => ({ useI18n: () => ({ lang: state.lang, t: (_k: string, f: string) => f }), useT: () => ({ lang: state.lang, t: (_k: string, f: string) => f }) }))
vi.mock('@/lib/supabase', () => ({ supabase: { rpc: async () => ({ data: null, error: null }), from: () => ({}) }, getSupabaseBrowser: () => ({}) }))
vi.mock('@/lib/useAuth', () => ({ useAuth: () => state.auth, roleStorageKey: (uid: string) => `sl-active-role:${uid}` }))
// The predicates are the real ones; only the hook is driven from here.
vi.mock('@/lib/useHats', async (importOriginal) => ({ ...(await importOriginal<typeof import('../lib/useHats')>()), useHats: () => state.hats }))
vi.mock('@/lib/messages/unread', () => ({ useUnreadMessages: () => 0 }))
vi.mock('@/lib/agent/pendingCount', () => ({ fetchPendingCount: async () => 0, PENDING_CHANGED_EVENT: 'sl-pending-changed' }))
vi.mock('@/lib/agentListings/useOpen', () => ({ useAgentListingsOpen: () => false }))
vi.mock('@/components/Header', () => ({ default: ({ variant = 'solid' }: { variant?: string }) => React.createElement('header', { 'data-testid': 'site-header', 'data-variant': variant }) }))
vi.mock('@/components/provider/ProviderNav', () => ({ ProviderRail: ({ phone = false }: { phone?: boolean }) => React.createElement('nav', { 'data-testid': 'provider-rail', 'data-phone': String(phone) }) }))

import { FIND_ITEM, RAIL_BY_ROLE, WorkspaceRail, assistantItems, railItemOn } from '../components/workspace/rail'

const HATS = (over: Partial<HatState> = {}): HatState => ({ loading: false, tenant: true, landlord: false, agent: null, provider: null, admin: false, ...over })
const signIn = (uid: string, hats: Partial<HatState> = {}, remembered: string | null = null) => {
  state.auth = { user: { id: uid }, loading: false, role: null }
  state.hats = HATS(hats)
  if (remembered) localStorage.setItem(`sl-active-role:${uid}`, remembered); else localStorage.removeItem(`sl-active-role:${uid}`)
}
// The frame keeps what the last page settled on in module state, so each test starts from a fresh module.
async function frame() { return import('../components/workspace/RailFrame') }

beforeEach(() => { vi.resetModules() })
afterEach(() => {
  cleanup()
  localStorage.clear()
  state.path = '/agents'
  state.lang = 'zh'
  state.auth = { user: null, loading: true, role: null }
  state.hats = { loading: true, tenant: false, landlord: false, agent: null, provider: null, admin: false }
})

describe('which rail item is lit', () => {
  const item = (role: 'tenant' | 'landlord' | 'agent', key: string) => RAIL_BY_ROLE[role].find((it) => it.key === key)!
  it('找人 is lit on every page of 「找经纪和服务商」, not only on /agents', () => {
    for (const p of ['/agents', '/agents/sheng-chu', '/providers', '/providers/professional', '/providers/8e668976', '/onboard']) expect(railItemOn(p, FIND_ITEM), p).toBe(true)
    // the provider's OWN pages are /provider/… — one letter away, and not this section
    for (const p of ['/provider/jobs', '/provider/onboard', '/agent/clients', '/agentsx', '/onboarding/name', '/messages', '/']) expect(railItemOn(p, FIND_ITEM), p).toBe(false)
  })
  it('租约 is lit on a tenancy’s hub and on the import page, for the tenant and the landlord', () => {
    for (const role of ['tenant', 'landlord'] as const) {
      for (const p of ['/h/1c9abb72', '/leases/import', item(role, 'lease').href, item(role, 'lease').href + '/new']) expect(railItemOn(p, item(role, 'lease')), `${role} ${p}`).toBe(true)
      for (const p of ['/hx', '/help', '/leases', '/messages']) expect(railItemOn(p, item(role, 'lease')), `${role} ${p}`).toBe(false)
    }
  })
  it('the agent’s listings entry is lit on the landlord hat’s door; the landlord’s own 房源 is not', () => {
    expect(railItemOn('/landlord/become', item('agent', 'own-listing'))).toBe(true)
    expect(railItemOn('/dashboard', item('agent', 'own-listing'))).toBe(true)
    expect(railItemOn('/landlord/become', item('landlord', 'listings'))).toBe(false)
  })
  it('筛查 is lit on a screening’s own pages — the report and the pages beside it — and not on the public page', () => {
    const screen = item('landlord', 'screen')
    for (const p of ['/screening/app', '/screening/abc/report', '/screening/abc/done', '/screening/abc/graph', '/screening/abc/ltb', '/screening/abc/share']) expect(railItemOn(p, screen), p).toBe(true)
    for (const p of ['/screening', '/screening/new', '/screening/abc', '/screening/abc/notice', '/landlord/applicants']) expect(railItemOn(p, screen), p).toBe(false)
  })
  it('every other item is lit on its own address and below it, and nowhere else', () => {
    for (const role of ['tenant', 'landlord', 'agent'] as const) {
      const items = [...assistantItems(role), ...RAIL_BY_ROLE[role]]
      for (const it of items) {
        expect(railItemOn(it.href, it), `${role}/${it.key}`).toBe(true)
        expect(railItemOn(it.href + '/x', it), `${role}/${it.key} child`).toBe(true)
        // at most one item is lit on any item's own address — except the two that share /dashboard by design
        const lit = items.filter((o) => railItemOn(it.href, o)).map((o) => o.key)
        expect(lit, `${role} at ${it.href}`).toEqual([it.key])
      }
    }
  })
  it('one rule for both rails and the phone’s 更多 sheet', () => {
    const rail = read('components/workspace/rail.tsx')
    expect(rail.match(/const on = railItemOn\(path, it\)/g)?.length).toBe(2) // the desktop rail and the 更多 tiles
    expect(rail).not.toMatch(/const on = path === it\.href/)
    const provider = read('components/provider/ProviderNav.tsx')
    expect(provider.match(/const on = railItemOn\(path, it\)/g)?.length).toBe(2) // its rail and its phone bar
    expect(provider).not.toMatch(/const isOn = /)
  })
})

describe('whose rail a shared page gets', () => {
  it('follows the header’s 「我是…」: the remembered hat when held, else the best one held', async () => {
    const { railIdentity } = await frame()
    expect(railIdentity('/agents', null, HATS())).toBe('tenant')
    expect(railIdentity('/agents', 'landlord', HATS())).toBe('tenant') // remembered, not held
    expect(railIdentity('/agents', null, HATS({ landlord: true }))).toBe('landlord')
    expect(railIdentity('/agents', 'tenant', HATS({ landlord: true }))).toBe('tenant')
    expect(railIdentity('/agents', 'landlord', HATS({ landlord: true, agent: 'verified' }))).toBe('landlord')
    expect(railIdentity('/agents', null, HATS({ landlord: true, agent: 'verified' }))).toBe('agent')
    expect(railIdentity('/agents', 'agent', HATS({ agent: 'pending' }))).toBe('tenant') // a registration that is not live is not a hat
  })
  it('a service provider gets the provider’s rail: when nothing else frames the account, or when it last acted as one', async () => {
    const { railIdentity } = await frame()
    expect(railIdentity('/providers', null, HATS({ provider: 'verified' }))).toBe('provider')
    expect(railIdentity('/providers', 'tenant', HATS({ provider: 'verified' }))).toBe('provider') // provider-only, whatever is remembered
    expect(railIdentity('/providers', 'provider', HATS({ provider: 'verified', landlord: true }))).toBe('provider')
    expect(railIdentity('/providers', 'landlord', HATS({ provider: 'verified', landlord: true }))).toBe('landlord')
    expect(railIdentity('/providers', null, HATS({ provider: 'verified', agent: 'verified' }))).toBe('agent')
  })
  it('on the landlord hat’s door an agent keeps the agent’s rail (the address says landlord; the account does not hold it)', async () => {
    const { railIdentity } = await frame()
    expect(railIdentity('/landlord/become', 'agent', HATS({ agent: 'verified' }))).toBe('agent')
    expect(railIdentity('/landlord/become', 'provider', HATS({ agent: 'verified', provider: 'verified' }))).toBe('agent')
    expect(railIdentity('/landlord/become', null, HATS())).toBe('tenant')
  })
})

describe('RailFrame', () => {
  function Counter() { const [n, setN] = useState(0); return <button data-testid="count" onClick={() => setN(n + 1)}>{n}</button> }

  it('a fresh load renders the public page — no rail, the header the page asked for — until the account is known', async () => {
    const { default: RailFrame } = await frame()
    const { container } = render(<RailFrame header="transparent"><p>page</p></RailFrame>)
    expect(only(container, t('site-header')).getAttribute('data-variant')).toBe('transparent')
    expect(only(container, t('rail-frame')).getAttribute('data-rail')).toBe('none')
    expect(container.querySelectorAll('nav').length).toBe(0)
  })
  it('signed out: exactly the page it was', async () => {
    state.auth = { user: null, loading: false, role: null }
    state.hats = HATS({ tenant: false })
    const { default: RailFrame } = await frame()
    const { container } = render(<RailFrame header="transparent"><p>page</p></RailFrame>)
    expect(only(container, t('site-header')).getAttribute('data-variant')).toBe('transparent')
    expect(container.querySelectorAll('nav').length).toBe(0)
    expect(only(container, t('rail-frame-body')).textContent).toBe('page')
  })
  it('an anonymous session is not an account: no rail', async () => {
    state.auth = { user: { id: 'anon', is_anonymous: true }, loading: false, role: null }
    state.hats = HATS()
    const { default: RailFrame } = await frame()
    const { container } = render(<RailFrame><p>page</p></RailFrame>)
    expect(container.querySelectorAll('nav').length).toBe(0)
  })
  it('signed in: the hat’s rail beside the page, desktop only, and the solid header every rail page has', async () => {
    signIn('u1', { landlord: true }, 'landlord')
    const { default: RailFrame } = await frame()
    const { container } = render(<RailFrame header="transparent"><p>page</p></RailFrame>)
    expect(only(container, t('site-header')).getAttribute('data-variant')).toBe('solid')
    expect(only(container, t('rail-frame')).getAttribute('data-rail')).toBe('landlord')
    const navs = Array.from(container.querySelectorAll('nav'))
    expect(navs.length).toBe(1) // the desktop rail alone: the phone bar is the Header's business on these pages
    expect(navs[0].className).toContain('sl-rail hidden md:sticky')
    // 找人 is the lit item on /agents
    const lit = Array.from(navs[0].querySelectorAll('[aria-current="page"]')).map((a) => a.getAttribute('aria-label'))
    expect(lit).toEqual(['找人'])
    // the page sits in the column beside it
    expect(only(container, t('rail-frame')).className).toBe('md:flex')
    expect(only(container, t('rail-frame-body')).className).toBe('min-w-0 flex-1')
  })
  it('a service provider gets the provider’s rail, without a second phone bar', async () => {
    signIn('p1', { provider: 'verified' })
    state.path = '/providers'
    const { default: RailFrame } = await frame()
    const { container } = render(<RailFrame><p>page</p></RailFrame>)
    expect(only(container, t('rail-frame')).getAttribute('data-rail')).toBe('provider')
    expect(only(container, t('provider-rail')).getAttribute('data-phone')).toBe('false')
    expect(container.querySelectorAll('nav').length).toBe(1)
  })
  it('while the hats are still loading nothing is guessed', async () => {
    state.auth = { user: { id: 'u1' }, loading: false, role: null }
    state.hats = { ...HATS({ landlord: true }), loading: true }
    const { default: RailFrame } = await frame()
    const { container } = render(<RailFrame><p>page</p></RailFrame>)
    expect(only(container, t('rail-frame')).getAttribute('data-rail')).toBe('none')
  })
  it('the page keeps its state when the rail arrives', async () => {
    const { default: RailFrame } = await frame()
    const { container, rerender } = render(<RailFrame><Counter /></RailFrame>)
    fireEvent.click(only(container, t('count')))
    fireEvent.click(only(container, t('count')))
    signIn('u1', { landlord: true }, 'landlord')
    rerender(<RailFrame><Counter /></RailFrame>)
    expect(only(container, t('rail-frame')).getAttribute('data-rail')).toBe('landlord')
    expect(only(container, t('count')).textContent).toBe('2')
  })
  it('a click from one framed page to the next starts with the rail in place, not one frame later', async () => {
    signIn('u1', { landlord: true }, 'landlord')
    const { default: RailFrame } = await frame()
    const first = render(<RailFrame><p>one</p></RailFrame>)
    expect(only(first.container, t('rail-frame')).getAttribute('data-rail')).toBe('landlord')
    first.unmount()
    // the next page mounts with its auth hook starting over
    state.auth = { user: null, loading: true, role: null }
    state.path = '/providers'
    const next = render(<RailFrame><p>two</p></RailFrame>)
    expect(only(next.container, t('rail-frame')).getAttribute('data-rail')).toBe('landlord')
    expect(only(next.container, t('site-header')).getAttribute('data-variant')).toBe('solid')
    // …and gives way once the page learns nobody is signed in
    state.auth = { user: null, loading: false, role: null }
    next.rerender(<RailFrame><p>two</p></RailFrame>)
    expect(only(next.container, t('rail-frame')).getAttribute('data-rail')).toBe('none')
  })
  it('a click on 找人 from a workspace page: the frame starts with the rail that page showed', async () => {
    signIn('u1', { landlord: true }, 'landlord')
    state.path = '/messages'
    const rail = await import('../components/workspace/rail')
    const shown = await import('../lib/ui/railShown')
    expect(shown.lastRailShown()).toBeNull() // nothing shown yet in this tab: a fresh load starts without one
    const shellRail = render(<rail.WorkspaceRail role="landlord" />)
    expect(shown.lastRailShown()).toBe('landlord')
    shellRail.unmount()
    // the directory page mounts; its auth hook starts over
    state.auth = { user: null, loading: true, role: null }
    state.hats = { ...HATS(), loading: true }
    state.path = '/agents'
    const { default: RailFrame } = await frame()
    const { container } = render(<RailFrame header="transparent"><p>page</p></RailFrame>)
    expect(only(container, t('rail-frame')).getAttribute('data-rail')).toBe('landlord')
    expect(only(container, t('site-header')).getAttribute('data-variant')).toBe('solid')
    // the provider's rail leaves the same note
    expect(read('components/provider/ProviderNav.tsx')).toContain("useEffect(() => { noteRailShown('provider') }, [])")
    // …and signing out forgets it, whichever of the sign-out paths was taken (every page's header hears the event)
    expect(read('lib/useAuth.ts')).toContain("if (event === 'SIGNED_OUT') noteRailShown(null)")
    shown.noteRailShown(null)
    expect(shown.lastRailShown()).toBeNull()
  })
  it('phones: where the Header mounts no bottom bar (a tenancy’s hub, the landlord hat’s door) the frame does, and leaves room for it', async () => {
    for (const [path, hats, remembered, role] of [
      ['/h/1c9abb72', { landlord: true }, 'landlord', 'landlord'],
      ['/h/1c9abb72', {}, null, 'tenant'],
      ['/landlord/become', { agent: 'verified' as const }, 'agent', 'agent'],
    ] as const) {
      vi.resetModules()
      signIn('u1', hats, remembered)
      state.path = path
      const { default: RailFrame } = await frame()
      const { container, unmount } = render(<RailFrame><p>page</p></RailFrame>)
      expect(only(container, t('rail-frame')).getAttribute('data-rail'), path).toBe(role)
      const navs = Array.from(container.querySelectorAll('nav'))
      expect(navs.map((n) => (n.className.includes('sl-rail') ? 'rail' : n.className.includes('fixed inset-x-0 bottom-0') ? 'bar' : '?')).sort(), path).toEqual(['bar', 'rail'])
      expect(document.body.classList.contains('has-bottom-nav'), path).toBe(true)
      unmount()
      expect(document.body.classList.contains('has-bottom-nav'), path).toBe(false)
    }
    // the provider's own bar on the same addresses
    vi.resetModules()
    signIn('p1', { provider: 'verified' })
    state.path = '/h/1c9abb72'
    const { default: RailFrame } = await frame()
    const { container } = render(<RailFrame><p>page</p></RailFrame>)
    expect(only(container, t('provider-rail')).getAttribute('data-phone')).toBe('true')
  })
  it('phones: no second bar on the public addresses, and none for a visitor anywhere', async () => {
    signIn('u1', { landlord: true }, 'landlord')
    for (const path of ['/agents', '/providers', '/providers/professional', '/agents/x', '/providers/8e66', '/onboard']) {
      state.path = path
      const { default: RailFrame } = await frame()
      const { container, unmount } = render(<RailFrame><p>page</p></RailFrame>)
      expect(container.querySelectorAll('nav').length, path).toBe(1)
      expect(document.body.classList.contains('has-bottom-nav'), path).toBe(false)
      unmount()
    }
    vi.resetModules()
    state.auth = { user: null, loading: false, role: null }
    state.hats = HATS({ tenant: false })
    state.path = '/h/1c9abb72'
    const { default: RailFrame } = await frame()
    const { container } = render(<RailFrame><p>page</p></RailFrame>)
    expect(container.querySelectorAll('nav').length).toBe(0)
    expect(document.body.classList.contains('has-bottom-nav')).toBe(false)
  })
  it('`fill` hands the remaining height on, with or without a rail', async () => {
    const { default: RailFrame } = await frame()
    const { container } = render(<RailFrame fill><p>page</p></RailFrame>)
    expect(only(container, t('rail-frame')).className).toBe('flex flex-1 flex-col md:flex-row')
    expect(only(container, t('rail-frame-body')).className).toBe('flex min-w-0 flex-1 flex-col')
  })
})

describe('the desktop rail on its own', () => {
  it('mounts the phone bar for the shell, and not for a framed page', () => {
    signIn('u1', { landlord: true }, 'landlord')
    state.path = '/dashboard'
    const withPhone = render(<WorkspaceRail role="landlord" />)
    expect(withPhone.container.querySelectorAll('nav').length).toBe(2)
    withPhone.unmount()
    const alone = render(<WorkspaceRail role="landlord" phone={false} />)
    expect(alone.container.querySelectorAll('nav').length).toBe(1)
    expect(all(alone.container, t('rail-label')).length).toBeGreaterThan(10)
  })
  it('lives in the rail module; the shell only mounts it', () => {
    const shell = read('components/WorkspaceShell.tsx')
    expect(shell).toContain("import { assistantItems, RAIL_BY_ROLE, WorkspaceRail as Rail, type WorkspaceRole } from './workspace/rail'")
    expect(shell).not.toMatch(/\nfunction Rail\(/)
    expect(read('components/workspace/rail.tsx')).toMatch(/\nexport function WorkspaceRail\(\{ role, phone = true \}/)
    // a public page must not pull the whole shell in to get a rail
    const frameSrc = read('components/workspace/RailFrame.tsx')
    expect(frameSrc).not.toContain('WorkspaceShell\'')
    expect(frameSrc).toContain('<WorkspaceRail role={identity} phone={phoneBar} />')
    expect(frameSrc).toContain('<ProviderRail phone={phoneBar} />')
  })
})

describe('every rail item leads to a page that carries a rail', () => {
  // The page file for an address, and everything it mounts one import away.
  const pageFile = (href: string) => `app${href}/page.tsx`
  const carriesRail = (file: string): boolean => {
    const src = read(file)
    const marks = /<WorkspaceShell\b|<ProviderShell\b|<RailFrame\b|<ProviderRail\b/
    if (marks.test(src)) return true
    // the same form under a second address (app/provider/onboard/professional)
    if (/export \{ default \} from '\.\.\/page'/.test(src)) return carriesRail(file.replace(/[^/]+\/page\.tsx$/, 'page.tsx'))
    const imports = Array.from(src.matchAll(/from '@\/(components\/[^']+)'/g)).map((m) => m[1])
    return imports.some((i) => { const f = [`${i}.tsx`, `${i}/index.tsx`].find((x) => existsSync(x)); return !!f && marks.test(read(f)) })
  }
  it('all three hats, the provider, and the settings entry', () => {
    const hrefs = new Set<string>(['/settings'])
    for (const role of ['tenant', 'landlord', 'agent'] as const) for (const it of [...assistantItems(role), ...RAIL_BY_ROLE[role]]) hrefs.add(it.href)
    // the provider's own places (its navigation module is stubbed above, so the addresses are read from its source)
    for (const m of read('components/provider/ProviderNav.tsx').matchAll(/href: '(\/[^']+)'/g)) hrefs.add(m[1])
    hrefs.add('/provider/onboard/professional')
    for (const p of ['/provider/jobs', '/provider/history', '/provider/onboard']) expect(hrefs.has(p), p).toBe(true)
    expect(hrefs.size).toBeGreaterThan(30)
    for (const href of hrefs) {
      const file = pageFile(href)
      expect(existsSync(file), `${href} has a page`).toBe(true)
      expect(carriesRail(file), `${href} (${file}) keeps the rail`).toBe(true)
    }
  })
  it('the pages below a rail item that are no hat’s own are framed, and mount no bare header', () => {
    const framed = [
      'app/agents/page.tsx', 'app/providers/page.tsx', 'app/providers/professional/page.tsx', // 找人: the three tabs
      'app/agents/[slug]/page.tsx', 'app/providers/[id]/page.tsx', // …a profile opened from them
      'app/onboard/page.tsx', // …and 申请加入
      'app/h/[id]/page.tsx', // 租约 → a tenancy's hub
      'app/landlord/become/page.tsx', // the agent's 自己的房源 before the landlord hat is on
    ]
    for (const f of framed) {
      const src = read(f)
      expect(src, f).toContain("import RailFrame from '@/components/workspace/RailFrame'")
      expect(src, f).not.toContain("from '@/components/Header'")
      expect(src, f).not.toMatch(/<Header\b/)
      const opens = (src.match(/<RailFrame\b/g) || []).length
      expect(opens, f).toBeGreaterThan(0)
      expect((src.match(/<\/RailFrame>/g) || []).length, f).toBe(opens)
    }
    // visitors keep the transparent header on the pages that had it
    for (const f of ['app/agents/page.tsx', 'app/providers/page.tsx', 'app/providers/professional/page.tsx', 'app/onboard/page.tsx']) expect(read(f), f).toContain('<RailFrame header="transparent">')
    expect(read('app/h/[id]/page.tsx')).toContain('<RailFrame header="transparent" fill>')
  })
  it('a screening’s own pages are framed too (the user, shown they had no rail: 「接上」) — and nothing else in them changed shape', () => {
    // The screening module is changed only when asked. This was asked, and it is the frame alone: the import,
    // the opening tag where the header stood, the closing tag after the footer.
    const pages: [string, number, string[]][] = [
      ['report', 3, ['<RailFrame fill>', '<RailFrame>']],
      ['done', 3, ['<RailFrame fill>', '<RailFrame>']],
      ['graph', 3, ['<RailFrame header="transparent" fill>', '<RailFrame header="transparent">']],
      ['ltb', 2, ['<RailFrame header="transparent" fill>', '<RailFrame header="transparent">']],
      ['share', 1, ['<RailFrame fill>']],
    ]
    for (const [name, count, tags] of pages) {
      const src = read(`app/screening/[id]/${name}/page.tsx`)
      expect(src, name).toContain("import RailFrame from '@/components/workspace/RailFrame'")
      expect(src, name).not.toContain("from '@/components/Header'")
      expect(src, name).not.toMatch(/<Header\b/)
      expect((src.match(/<RailFrame\b/g) || []).length, name).toBe(count)
      expect((src.match(/<\/RailFrame>/g) || []).length, name).toBe(count)
      for (const tag of tags) expect(src, `${name} ${tag}`).toContain(tag)
      // the footer stays inside the frame, the last thing in it
      expect((src.match(/<Footer \/>\n\s*<\/RailFrame>/g) || []).length, name).toBe(count)
    }
    // the printable letter is a sheet of paper: no header, no rail, no bar
    const notice = read('app/screening/[id]/notice/page.tsx')
    expect(notice).not.toMatch(/RailFrame|<Header\b/)
    expect(notice).toContain('window.print()')
    // the public page about screening is a marketing page, like the home page
    expect(read('app/screening/page.tsx')).not.toContain('RailFrame')
  })
  it('a click on 筛查: while the screening page is finding out who is signed in, the rail stays up', () => {
    // The page cannot mount its shell before it knows the account (the shell's role depends on it), and it used
    // to show a bare header meanwhile: every click on 筛查 dropped the rail for a moment. The frame stands in.
    const app = read('app/screening/app/page.tsx')
    expect(app).toMatch(/if \(authLoading\) \{\n    return \([\s\S]{0,700}<RailFrame>\n\s*<div className="screen-app"/)
    expect((app.match(/<RailFrame\b/g) || []).length).toBe(1)
    expect((app.match(/<\/RailFrame>/g) || []).length).toBe(1)
    // the signed-out card keeps the bare header: there is no account to have a rail
    expect((app.match(/<Header \/>/g) || []).length).toBe(1)
    expect(app).toMatch(/if \(needsAccount \|\| !landlord\) \{\n    return \([\s\S]{0,200}<Header \/>/)
    expect(app).toContain('<WorkspaceShell role={shellRole} hideAside>')
  })
  it('phones: on public addresses the Header’s bar still decides; the frame only fills the addresses it skips', () => {
    const pub = read('components/MobileBottomNav.tsx')
    expect(pub).toContain('return <PhoneTabs role={role} items={RAIL_BY_ROLE[role]} />')
    expect(pub).toContain("if (hats.provider && displayIdentity(path, home.onProvider, role, hats) === 'provider') return <ProviderTabs />")
    expect(read('components/workspace/RailFrame.tsx')).toContain('const phoneBar = !!identity && !shouldShowMobileNav(path)')
  })
})
