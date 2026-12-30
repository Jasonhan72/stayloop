// @vitest-environment jsdom
// 2026-12-12 — 「对话里能办」 (user: 「接着做第二批」; the plan, design/ai-agent-showcase-plan-2026-12-11.md §3.3:
// 「产品页的模块、首页四个身份下面的模块，可以按这份记录带一个小标签『对话里能办』。一处数据，自动跟着变」).
//
// What was built is a line, not a tag on a module: a module is wider than what the conversation finishes of it
// (「维修与服务网络」 is not done in the conversation — a tenant's repair request is), so the line names the
// capabilities one by one, says whose each is where it is not everybody's, and says a gate where there is one.
// It is written from one index (lib/agent/inChatIndex.ts), and this spec holds that index to three things:
//   · /ai — the page is built on the same entries, so the line and the page cannot name different things;
//   · the record of how far the conversation takes each product module (lib/agent/productModules.ts `reach`);
//   · the product's own checks, where the index says a capability is narrower for one role than its name.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import React from 'react'
import { cleanup, render } from '@testing-library/react'
import { all, only, textOf } from './helpers/dom'

const read = (p: string) => readFileSync(p, 'utf8')

vi.mock('next/link', () => ({ default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => React.createElement('a', { href, ...rest }, children) }))
vi.mock('@/lib/useAdmin', () => ({ useAdmin: () => ({ role: null }) }))
vi.mock('@/lib/useHomeHref', () => ({ useHomeHref: () => ({ href: '/', onProvider: false, signedIn: false }) }))
vi.mock('@/components/Logo', () => ({ default: () => React.createElement('span', null, 'stayloop') }))
vi.mock('@/components/Header', () => ({ default: () => React.createElement('header') }))
vi.mock('@/lib/supabase', () => ({ supabase: { from: () => { throw new Error('no data is read in this spec') } } }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => {}, prefetch: () => {} }), usePathname: () => '/platform' }))
vi.mock('@/lib/useAuth', () => ({ useAuth: () => ({ loading: false, user: null, role: null }), roleStorageKey: (id: string) => `role:${id}`, roleFromPath: () => null }))
vi.mock('@/lib/useHats', () => ({ useHats: () => ({ loading: false, tenant: false, landlord: false, agent: null, provider: null, admin: false, refresh: async () => {} }) }))

import { I18nProvider } from '../lib/i18n'
import PlatformPage from '../app/platform/page'
import InChatLine from '../components/agent/InChatLine'
import { IN_CHAT } from '../lib/agent/capabilities'
import { IN_CHAT_INDEX, inChatEntry, inChatFor, inChatLabel, inChatOnPage } from '../lib/agent/inChatIndex'
import { moduleInChat } from '../lib/agent/productModules'
import { directoryAsk } from '../lib/agent/directoryIntent'
import { PRODUCT_PAGE_MODULES, SHORTCUT_NAV } from '../lib/nav/siteNav'
import type { AgentRole } from '../lib/agent/types'

const ROLES: AgentRole[] = ['landlord', 'tenant', 'agent']
const mount = (el: React.ReactElement) => render(<I18nProvider>{el}</I18nProvider>)

beforeEach(() => { localStorage.setItem('stayloop_lang', 'zh') })
afterEach(() => { cleanup(); localStorage.clear(); sessionStorage.clear() })

describe('one index: the line and /ai name the same things', () => {
  it('/ai’s seven cards are the index’s seven entries — same order, same names, same roles', () => {
    expect(IN_CHAT.map((c) => c.key)).toEqual(IN_CHAT_INDEX.map((e) => e.key))
    for (const c of IN_CHAT) {
      const e = inChatEntry(c.key)
      expect([c.title, c.roles, c.page], c.key).toEqual([e.title, e.roles, e.page])
    }
    // /ai's cards are built on the entries, not written a second time beside them
    const src = read('lib/agent/capabilities.ts')
    expect((src.match(/\.\.\.inChatEntry\('/g) || []).length).toBe(7)
    expect(src).not.toMatch(/^\s+roles: \[/m)
  })
  it('every entry belongs to a real page: a module of the product list, or one of the header’s own two', () => {
    const pages = [...PRODUCT_PAGE_MODULES.map((m) => m.href), ...SHORTCUT_NAV.map((m) => m.href)]
    for (const e of IN_CHAT_INDEX) expect(pages, e.key).toContain(e.page)
  })
  it('a gate on the line is a limit on /ai, and the other way round', () => {
    expect(IN_CHAT_INDEX.filter((e) => e.gate).map((e) => e.key)).toEqual(IN_CHAT.filter((c) => c.limit).map((c) => c.key))
    expect(IN_CHAT_INDEX.filter((e) => e.gate).map((e) => e.key)).toEqual(['screening'])
    // the gate itself is the database's (lib/screening/chatGate.ts): the line only says there is one
    expect(read('lib/screening/chatGate.ts')).toMatch(/screening_chat_gate/)
  })
  it('the index is small enough for the homepage’s first load: no code behind it but its own', () => {
    const src = read('lib/agent/inChatIndex.ts')
    expect(src.match(/^import .*$/gm)).toEqual(["import type { AgentRole } from './types'"])
    // and the homepage reads the index, not /ai's page of words
    expect(read('components/home/HomeNext.tsx')).not.toMatch(/from '@\/lib\/agent\/capabilities'/)
  })
})

describe('the line is held to the record of what the conversation finishes', () => {
  it('for every module of the product list and every role: `reach` is “finishes” exactly when the line names something that role has', () => {
    for (const m of PRODUCT_PAGE_MODULES) {
      const rec = moduleInChat(m.href)
      expect(rec, m.href).not.toBeNull()
      for (const r of ROLES) {
        expect(inChatOnPage(m.href).some((e) => e.roles.includes(r)), `${m.href} · ${r}`).toBe(rec!.reach[r] === 'finishes')
      }
    }
  })
  it('where a capability is narrower for a role than its name, the line uses the narrower name — as the product’s own check has it', () => {
    // a tenant's broken thing is a repair request: no tradesperson from the directory
    expect(directoryAsk('帮我找个水管工', 'tenant')).toBeNull()
    expect(directoryAsk('我想找一位租赁经纪', 'tenant')?.kind).toBe('agents')
    expect(directoryAsk('帮我找个 paralegal', 'tenant')?.kind).toBe('professional')
    expect(inChatLabel(inChatEntry('directory'), true, 'tenant')).toBe('找经纪和专业服务')
    // an agent's own conversation is not where one looks for an agent
    expect(directoryAsk('我想找一位租赁经纪', 'agent')).toBeNull()
    expect(directoryAsk('帮我找个水管工', 'agent')?.kind).toBe('repairs')
    expect(directoryAsk('帮我找个 paralegal', 'agent')?.kind).toBe('professional')
    expect(inChatLabel(inChatEntry('directory'), true, 'agent')).toBe('找师傅和专业服务')
    // a landlord gets all three
    for (const [said, kind] of [['帮我找个水管工', 'repairs'], ['我想找一位租赁经纪', 'agents'], ['帮我找个 paralegal', 'professional']] as const) {
      expect(directoryAsk(said, 'landlord')?.kind, said).toBe(kind)
    }
    expect(inChatLabel(inChatEntry('directory'), true, 'landlord')).toBe('找经纪、找师傅')
  })
})

describe('what the line says', () => {
  it('on the product page, per module: each capability by name, whose it is where it is not all three’s', () => {
    const line = (href: string) => inChatOnPage(href).map((e) => inChatLabel(e, true))
    expect(Object.fromEntries(PRODUCT_PAGE_MODULES.map((m) => [m.href, line(m.href)]))).toEqual({
      '/tenant/passport': ['填申请包（租客）'],
      '/leases/import': ['导入已签的租约', '记租金（房东 · 租客）'],
      '/services': ['报修（租客）'],
      '/agents': ['找经纪、找师傅'],
      '/stayloop-api': [],
    })
  })
  it('on the homepage, per identity: what that identity’s conversation finishes, the gated one saying so', () => {
    const line = (r: AgentRole) => inChatFor(r).map((e) => inChatLabel(e, true, r)).join(' · ')
    expect(line('landlord')).toBe('导入已签的租约 · 记租金 · 租客筛查（需通过核验） · 找经纪、找师傅')
    expect(line('tenant')).toBe('导入已签的租约 · 记租金 · 填申请包 · 找经纪和专业服务 · 找房 · 报修')
    expect(line('agent')).toBe('导入已签的租约 · 租客筛查（需通过核验） · 找师傅和专业服务')
  })
  it('in English there is no Chinese in it, and the AI Agent is not called an assistant', () => {
    const every = [...IN_CHAT_INDEX.map((e) => inChatLabel(e, false)), ...ROLES.flatMap((r) => inChatFor(r).map((e) => inChatLabel(e, false, r)))]
    for (const s of every) {
      expect(s, s).not.toMatch(/[一-鿿（），]/)
      expect(s, s).not.toMatch(/assistant/i)
    }
    expect(inChatLabel(inChatEntry('rent'), false)).toBe('Record the rent (landlords and tenants)')
    expect(inChatLabel(inChatEntry('screening'), false, 'landlord')).toBe('Tenant screening (verified accounts only)')
    expect(inChatLabel(inChatEntry('screening'), false)).toBe('Tenant screening (landlords and agents, verified accounts only)')
  })
  it('nothing promised: no 「即将」, no 「AI 原生」', () => {
    for (const p of ['lib/agent/inChatIndex.ts', 'components/agent/InChatLine.tsx']) {
      const words = read(p).split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n')
      expect(words, p).not.toMatch(/即将|敬请|coming soon|AI 原生|AI[- ]native/i)
    }
  })
})

describe('the line, rendered', () => {
  it('a label that is a door to /ai, then the names; nothing at all when there is nothing to name', () => {
    const { container: c } = mount(<InChatLine items={inChatFor('landlord')} zh as="landlord" testid="t" />)
    const label = only<HTMLAnchorElement>(c, '[data-testid="t-label"]')
    expect(label.getAttribute('href')).toBe('/ai#in-chat')
    expect(textOf(label)).toBe('对话里能办')
    expect(textOf(only(c, '[data-testid="t-items"]'))).toBe('导入已签的租约 · 记租金 · 租客筛查（需通过核验） · 找经纪、找师傅')
    cleanup()
    const { container: none } = mount(<InChatLine items={[]} zh testid="t" />)
    expect(none.innerHTML).toBe('')
    cleanup()
    const { container: en } = mount(<InChatLine items={inChatOnPage('/leases/import')} zh={false} testid="t" />)
    expect(textOf(only(en, '[data-testid="t-label"]'))).toBe('Done in the conversation')
    expect(textOf(only(en, '[data-testid="t-items"]'))).toBe('Bring in a signed lease · Record the rent (landlords and tenants)')
  })
  it('the product page: each module’s block carries its line above the sentences that start it', () => {
    const { container: c } = mount(<PlatformPage />)
    const cards = all(c, '[data-testid="platform-module-card"]')
    expect(cards.map((card) => [textOf(only(card, 'h2')), all(card, '[data-testid="platform-module-inchat-items"]').map(textOf).join('')])).toEqual([
      // the header row's own two, on this page since 2026-12-30
      ['房源', '找房（租客）'],
      ['租客筛查', '租客筛查（房东 · 经纪，需通过核验）'],
      ['租客护照', '填申请包（租客）'],
      ['租约与租金记录', '导入已签的租约 · 记租金（房东 · 租客）'],
      ['维修与服务网络', '报修（租客）'],
      ['找经纪 · 服务商', '找经纪、找师傅'],
    ])
    for (const card of cards) {
      const line = only(card, '[data-testid="platform-module-inchat"]')
      const asks = only(card, '[data-testid="platform-module-asks"]')
      expect(line.compareDocumentPosition(asks) & Node.DOCUMENT_POSITION_FOLLOWING, textOf(only(card, 'h2'))).toBeTruthy()
    }
    // the API is how other AI conversations call Stayloop — nothing of it is 「在对话里办」
    expect(all(c, '[data-testid="platform-module-inchat"]').length).toBe(6)
  })
  it('the homepage: one line under each identity’s modules — and none for the provider, who has no AI Agent', () => {
    const home = read('components/home/HomeNext.tsx')
    const panel = home.slice(home.indexOf('function RolePanel('))
    const modules = panel.indexOf('data-testid="role-modules"')
    const line = panel.indexOf("{r.key !== 'provider' && <InChatLine items={inChatFor(r.key)} zh={zh} as={r.key}")
    expect(modules).toBeGreaterThan(0)
    expect(line).toBeGreaterThan(modules)
    expect(panel.slice(line, line + 200)).toContain('testid="role-inchat"')
    // it sits before the panel's own button, inside the same panel
    expect(panel.indexOf('sl-btn-secondary', line)).toBeGreaterThan(line)
  })
})
