// @vitest-environment jsdom
// 2026-12-11 — /ai 「AI 助理能做什么」 (user: 「我觉得这么多 ai native 的功能，我们在首页的介绍你没有表达出来，这个要有个
// 地方表达出来」 → design/ai-agent-showcase-plan-2026-12-11.md → 「按建议做」).
//
// One page that says what the AI Agent does today; the homepage shows three of the things happening and links
// here for the rest. Its list is lib/agent/capabilities.ts, and what may be on that list is decided by one rule:
// an ordinary account of the role named can do it today. So this spec holds the page to the product:
//   · a sentence under an item really starts that item — where the card is offered by a check of the person's
//     own words, the sentence passes that very check, and no earlier card takes the turn from it;
//   · the one gated item says its gate; the features open to test accounts only are named nowhere;
//   · the routines are the product's own list, the open tools are the public MCP server's own tools;
//   · the few numbers on the page are the product's own constants;
//   · the page has no conversation of its own — its sentences are doors into the person's AI Agent.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import React from 'react'
import { act, cleanup, render } from '@testing-library/react'
import { all, only, textOf } from './helpers/dom'

const read = (p: string) => readFileSync(p, 'utf8')
vi.mock('next/link', () => ({ default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => React.createElement('a', { href, ...rest }, children) }))
vi.mock('@/components/Header', () => ({ default: () => React.createElement('header') }))
vi.mock('@/components/Footer', () => ({ default: () => React.createElement('footer') }))
vi.mock('@/lib/supabase', () => ({ supabase: { from: () => { throw new Error('no data is read on this page') }, rpc: () => { throw new Error('no data is read on this page') } } }))
// the ask bar reads who is signed in and navigates on submit
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => {}, prefetch: () => {} }), usePathname: () => '/ai' }))
vi.mock('@/lib/useAuth', () => ({ useAuth: () => ({ loading: false, user: null, role: null }), roleStorageKey: (id: string) => `role:${id}`, roleFromPath: () => null }))
vi.mock('@/lib/useHats', () => ({ useHats: () => ({ loading: false, tenant: false, landlord: false, agent: null, provider: null, admin: false, refresh: async () => {} }) }))

import { I18nProvider } from '../lib/i18n'
import AiPage from '../app/ai/page'
import { IN_CHAT, KEEPS, MODEL_CARE, OPEN_TOOLS, YOURS, type InChatCapability } from '../lib/agent/capabilities'
import { ROUTINE_KINDS } from '../lib/agent/routines'
import { MCP_TOOL_NAMES } from '../lib/mcp/tools'
import { assistantPromptHref } from '../lib/homeDeepLink'
import { wantsLeaseImport } from '../lib/agent/leaseImportIntent'
import { wantsRentRecord } from '../lib/agent/rentRecordIntent'
import { wantsScreening } from '../lib/agent/screeningIntent'
import { wantsPackFill } from '../lib/agent/packFillIntent'
import { directoryAsk } from '../lib/agent/directoryIntent'
import { WATCH_DAYS, parseUpgradeConfig } from '../lib/models/upgradePlan'
import { OVERVIEW_PAGES, PRODUCT_NAV, PRODUCT_PAGE_MODULES } from '../lib/nav/siteNav'
import { IN_CHAT_SCENES } from '../lib/home/inChat'
import type { AgentRole } from '../lib/agent/types'

beforeEach(() => { localStorage.setItem('stayloop_lang', 'zh'); vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('the page asks the server for nothing') })) })
afterEach(() => { cleanup(); vi.unstubAllGlobals(); localStorage.clear() })
const mount = async (lang: 'zh' | 'en' = 'zh') => {
  localStorage.setItem('stayloop_lang', lang)
  const r = render(<I18nProvider><AiPage /></I18nProvider>)
  await act(async () => { await Promise.resolve() })
  return r.container
}
const item = (k: InChatCapability['key']) => IN_CHAT.find((c) => c.key === k)!
const CJK = /[一-鿿]/
// what the page and its list say, without the comments that explain them
const code = (p: string) => read(p).split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n')
const WORDS = [code('lib/agent/capabilities.ts'), code('app/ai/page.tsx'), code('app/ai/layout.tsx')].join('\n')

describe('what is on the list is what the conversation does today', () => {
  it('seven things, each for the roles that really get it', () => {
    // who gets which card is decided in app/api/agent/turn/route.ts; these are its conditions, read off it
    expect(IN_CHAT.map((c) => [c.key, c.roles, c.kind])).toEqual([
      ['lease', ['landlord', 'tenant', 'agent'], 'form'],
      ['rent', ['landlord', 'tenant'], 'form'],
      ['screening', ['landlord', 'agent'], 'form'],
      ['pack', ['tenant'], 'form'],
      ['directory', ['landlord', 'tenant', 'agent'], 'results'],
      ['listings', ['tenant'], 'results'],
      ['repair', ['tenant'], 'approval'],
    ])
    const turn = read('app/api/agent/turn/route.ts')
    expect(turn).toContain("const leaseImportOffer = !anonymous && !!turnUserId && wantsLeaseImport(own)")
    expect(turn).toContain("(role === 'landlord' || role === 'tenant') && wantsRentRecord(own)")
    expect(turn).toContain("const packFillOffer = !anonymous && !!turnUserId && role === 'tenant'")
    expect(turn).toContain("const screeningAsk = !anonymous && !!turnUserId && (role === 'landlord' || role === 'agent')")
    for (const c of IN_CHAT) expect(c.roles, c.key).toContain(c.sayAs)
  })
  it('a sentence under an item starts that item: it passes the product’s own check, as the role it is sent as', () => {
    const starts: Partial<Record<InChatCapability['key'], (s: string, r: AgentRole) => boolean>> = {
      lease: (s) => wantsLeaseImport(s),
      rent: (s) => wantsRentRecord(s),
      screening: (s, r) => wantsScreening(s, r),
      pack: (s) => wantsPackFill(s),
      directory: (s, r) => !!directoryAsk(s, r),
    }
    for (const c of IN_CHAT) for (const said of [c.say.zh, c.say.en]) {
      const check = starts[c.key]
      if (check) expect(check(said, c.sayAs), `${c.key}: ${said}`).toBe(true)
    }
    // the screening sentence works for both roles the item names
    for (const said of [item('screening').say.zh, item('screening').say.en]) expect(wantsScreening(said, 'agent'), said).toBe(true)
  })
  it('…and no card that is tried earlier in a turn takes it instead (one card a turn: import → rent → directory → pack → screening)', () => {
    const order: InChatCapability['key'][] = ['lease', 'rent', 'directory', 'pack', 'screening']
    const takes: Record<string, (s: string, r: AgentRole) => boolean> = {
      lease: (s) => wantsLeaseImport(s),
      rent: (s, r) => (r === 'landlord' || r === 'tenant') && wantsRentRecord(s),
      directory: (s, r) => !!directoryAsk(s, r),
      pack: (s, r) => r === 'tenant' && wantsPackFill(s),
      screening: (s, r) => (r === 'landlord' || r === 'agent') && wantsScreening(s, r),
    }
    for (const c of IN_CHAT) for (const said of [c.say.zh, c.say.en]) {
      const first = order.find((k) => takes[k](said, c.sayAs)) ?? null
      // finding a home and reporting a repair are the model's own turn: no card of these five may claim them
      expect(first, `${c.key}: ${said}`).toBe(order.includes(c.key) ? c.key : null)
    }
  })
  it('a sentence carries no fact about anyone — it is sent as written, to whoever presses it', () => {
    for (const c of IN_CHAT) for (const said of [c.say.zh, c.say.en]) {
      expect(said, said).not.toMatch(/\d|\$|【|】|@|Mia|Sarah|King St/)
      expect(said.length, said).toBeLessThanOrEqual(60)
    }
  })
  it('the one gated item says its gate, in the words the homepage uses for it', () => {
    expect(IN_CHAT.filter((c) => c.limit).map((c) => c.key)).toEqual(['screening'])
    const limit = item('screening').limit!
    expect(limit.zh).toMatch(/已核验房源的房东/)
    expect(limit.zh).toMatch(/RECO 注册有效的经纪/)
    expect(limit.en).toMatch(/verified listing/)
    expect(limit.en).toMatch(/RECO/)
    const scene = IN_CHAT_SCENES.find((s) => s.key === 'screening')!
    expect(scene.note!.zh).toContain(limit.zh.replace(/^只对/, '').replace(/开放。$/, ''))
    // and the gate is the database's: a verified listing of one's own, or a live RECO registration
    expect(read('lib/screening/chatGate.ts')).toMatch(/verified_listing/)
    // only finding a home is said to work without an account
    expect(IN_CHAT.filter((c) => c.openToVisitors).map((c) => c.key)).toEqual(['listings'])
  })
  it('what is open to test accounts only is not on the page: the personal-agent connection, the AI Agent’s mailbox, listing for a client', () => {
    expect(WORDS).not.toMatch(/个人 ?agent|personal agent|已连接的 agent|Muse|OAuth|api\/mcp\/me|连接你的|connect your/i)
    expect(WORDS).not.toMatch(/邮箱|收件|转发|mailbox|inbox|forward(ed|ing)? (an? )?(e-?)?mail/i)
    expect(WORDS).not.toMatch(/代客|房东客户|挂牌经纪|landlord client|on behalf of|represented/i)
    // nor the sites the home search may read — which ones is a switch, and the card names its own site
    expect(WORDS).not.toMatch(/Realtor|Rentals\.ca|Kijiji|MLS/i)
  })
  it('no promise and no borrowed word', () => {
    expect(WORDS).not.toMatch(/即将|敬请期待|coming soon|很快|soon\b|AI 原生|AI[- ]native/i)
    expect(WORDS).not.toMatch(/助手|管家|AI assistant|背调|背景调查|收租|上报|四枚章|盖章|验证一次/i)
    // no number that is not a rule of the product: 60 seconds to undo, the N4, and nothing else on the list
    const numbers = (code('lib/agent/capabilities.ts').match(/\d+/g) || []).filter((n) => n !== '4')
    expect([...new Set(numbers)]).toEqual(['60'])
    expect(read('lib/agent/useAgentSession.ts')).toContain('const UNDO_MS = 60_000')
  })
})

describe('the rules it keeps and how its models are kept are the product’s own', () => {
  it('six rules, four lines about whose it is, four about the models — each in both languages', () => {
    expect(KEEPS.length).toBe(6)
    expect(YOURS.length).toBe(4)
    expect(MODEL_CARE.length).toBe(4)
    for (const w of [...KEEPS.flatMap((k) => [k.title, k.text]), ...YOURS, ...MODEL_CARE, ...IN_CHAT.flatMap((c) => [c.title, c.say, ...c.points, ...(c.limit ? [c.limit] : [])]), ...OPEN_TOOLS.map((t) => t.label)]) {
      expect(w.zh.length, w.en).toBeGreaterThan(1)
      expect(w.en, w.en).not.toMatch(CJK)
    }
  })
  it('the model lines say what the weekly task does', () => {
    const zh = MODEL_CARE.map((m) => m.zh).join('\n'), en = MODEL_CARE.map((m) => m.en).join('\n')
    // watched for as many days as the watch really runs
    expect(WATCH_DAYS).toBe(7)
    expect(zh).toContain('头七天')
    expect(en).toContain('seven days')
    // the screening slot is set to propose-only where the switch is created (an admin can change it; a slot nobody set is off)
    expect(read('supabase/migrations/20261209_model_auto_upgrade.sql')).toContain('"screening": "propose"')
    expect(parseUpgradeConfig({ enabled: true, slots: { screening: 'propose' } }).slots.screening).toBe('propose')
    expect(parseUpgradeConfig({ enabled: true }).slots.screening).not.toBe('auto')
    expect(zh).toMatch(/出筛查报告用的模型默认不自动换/)
    // same vendor, same line, a trial, the same price tier — and never across vendors
    expect(zh).toMatch(/同一家厂商、同一条型号线/)
    expect(zh).toMatch(/不跨厂商/)
  })
  it('the open tools are the public MCP server’s tools, one line each, in its order', () => {
    expect(OPEN_TOOLS.map((t) => t.tool)).toEqual(MCP_TOOL_NAMES)
  })
  it('applicants’ documents: the three vendors the privacy page names, and nothing kept in memory', () => {
    const k = KEEPS.find((x) => /申请人的材料/.test(x.title.zh))!
    for (const v of ['Anthropic', 'OpenAI', 'Google']) { expect(k.text.zh).toContain(v); expect(read('app/privacy/page.tsx')).toContain(v) }
    expect(read('lib/screening/applicantModel.ts')).toMatch(/pinForApplicantData/)
  })
})

describe('the page', () => {
  it('seven items, each with its three lines and its door into the person’s own AI Agent', async () => {
    const c = await mount()
    expect(textOf(only(c, '[data-testid="ai-title"]'))).toBe('AI 助理能做什么')
    const cards = all(c, '[data-testid="ai-capability"]')
    expect(cards.map((x) => x.dataset.key)).toEqual(IN_CHAT.map((x) => x.key))
    cards.forEach((card, i) => {
      const cap = IN_CHAT[i]
      expect(textOf(only(card, 'h3'))).toBe(cap.title.zh)
      expect(all(card, 'ul li').map(textOf)).toEqual(cap.points.map((p) => p.zh))
      expect(all(card, '[data-testid="ai-capability-who"] > span').length).toBe(cap.roles.length)
      const say = only<HTMLAnchorElement>(card, '[data-testid="ai-capability-say"]')
      expect(say.getAttribute('href')).toBe(assistantPromptHref(cap.sayAs, cap.say.zh))
      expect(say.dataset.role).toBe(cap.sayAs)
      expect(textOf(say)).toContain(`「${cap.say.zh}」`)
      expect(all(card, '[data-testid="ai-capability-limit"]').map(textOf)).toEqual(cap.limit ? [cap.limit.zh] : [])
    })
    // a door is a link that sends the sentence on arrival — the page keeps no conversation of its own
    for (const a of all<HTMLAnchorElement>(c, '[data-testid="ai-capability-say"]')) expect(a.getAttribute('href')).toMatch(/^\/(landlord|tenant|agent)\/agent\?prompt=.+&send=1$/)
    expect(code('app/ai/page.tsx')).not.toMatch(/AgentChat|useAgentSession|api\/agent\/turn/)
  })
  it('the routines are the product’s list, role by role, word for word', async () => {
    const c = await mount()
    const blocks = all(c, '[data-testid="ai-routines"]')
    expect(blocks.map((b) => b.dataset.role)).toEqual(['landlord', 'tenant', 'agent'])
    for (const b of blocks) {
      const role = b.dataset.role as AgentRole
      expect(ROUTINE_KINDS[role].length, role).toBeGreaterThan(0)
      expect(all(b, 'li > div').map(textOf), role).toEqual(ROUTINE_KINDS[role].map((k) => k.zh))
      expect(all(b, 'li > p').map(textOf), role).toEqual(ROUTINE_KINDS[role].map((k) => k.descZh))
    }
    // what reaches someone else waits for approval — said once, above the list
    expect(textOf(only(c, '[data-testid="ai-follows-up"]'))).toMatch(/要发给别人的，先出一张卡片等你批准/)
    // the daily look at leases ending within 120 days is the landlord's, and is the proactive scan's own window
    expect(textOf(only(c, '[data-testid="ai-follows-up"]'))).toMatch(/替房东看一遍在管租约：租约 120 天内到期/)
    expect(read('app/api/agent/proactive/route.ts')).toMatch(/ending within 120 days/)
  })
  it('the open tools and the links out of the page', async () => {
    const c = await mount()
    expect(all(c, '[data-testid="ai-open-tools"] li').map(textOf)).toEqual(OPEN_TOOLS.map((t) => t.label.zh))
    const hrefs = all<HTMLAnchorElement>(c, 'a[href^="/"]').map((a) => a.getAttribute('href')!.split('?')[0])
    for (const h of ['/rules', '/stayloop-api', '/privacy', '/platform']) { expect(hrefs, h).toContain(h); expect(existsSync(`app${h}/page.tsx`), h).toBe(true) }
    expect(only<HTMLAnchorElement>(c, '[data-testid="ai-to-platform"]').getAttribute('href')).toBe('/platform')
    // every jump lands on a section of this page
    const jumps = all<HTMLAnchorElement>(c, '[data-testid="ai-jump"] a').map((a) => a.getAttribute('href')!)
    expect(jumps.length).toBe(6)
    for (const j of jumps) expect(c.querySelector(j), j).not.toBeNull()
    // one ask bar, the same component the product page uses
    expect(all(c, '[data-testid="ai-ask-bar"]').length).toBe(1)
  })
  it('in English there is no Chinese on it, and the sentences are the English ones', async () => {
    const c = await mount('en')
    expect(textOf(only(c, '[data-testid="ai-title"]'))).toBe('What the AI Agent does')
    expect(textOf(c)).not.toMatch(CJK)
    const says = all<HTMLAnchorElement>(c, '[data-testid="ai-capability-say"]')
    expect(says.map((a) => a.getAttribute('href'))).toEqual(IN_CHAT.map((cap) => assistantPromptHref(cap.sayAs, cap.say.en)))
    for (const a of says) expect(a.getAttribute('aria-label')).not.toMatch(CJK)
  })
  it('first paint does not branch on the browser: no storage, no window, no navigator read while rendering', () => {
    const page = code('app/ai/page.tsx')
    expect(page).not.toMatch(/localStorage|sessionStorage|navigator\.|typeof window|window\./)
    expect(page).toContain("'use client'")
    expect(read('app/ai/layout.tsx')).toMatch(/title: 'AI 助理能做什么 · Stayloop'/)
  })
})

describe('where the page is reached from', () => {
  it('the footer’s product column and the product page — not the header row', () => {
    expect(PRODUCT_NAV.map((m) => m.href).slice(0, 2)).toEqual(['/platform', '/ai'])
    expect(OVERVIEW_PAGES).toEqual(['/platform', '/ai'])
    // an overview, not a module: the product page gives it a link and no block, and the assistant no guide line
    expect(PRODUCT_PAGE_MODULES.map((m) => m.href)).not.toContain('/ai')
    const platform = read('app/platform/page.tsx')
    expect(platform).toContain('<Link href="/ai"')
    expect(platform).toContain('data-testid="platform-to-ai"')
    expect(read('components/Header.tsx')).not.toMatch(/href="\/ai"|foot\.aiAgent/)
    // the label is the page's own title, in both languages
    const dict = read('lib/i18n.tsx')
    expect(dict).toContain("'foot.aiAgent': { en: 'What the AI Agent does', zh: 'AI 助理能做什么' }")
  })
  it('the homepage block links to it; the sitemap and the route audit know it', () => {
    const home = read('components/home/HomeNext.tsx')
    expect(home.slice(home.indexOf('function InChat('))).toContain('<Link href="/ai"')
    expect(read('app/sitemap.ts')).toMatch(/'\/platform',\n\s+'\/ai',/)
    expect(read('scripts/route-audit.mjs')).toMatch(/const PUBLIC = \[[^\]]*'\/ai'/)
  })
})
