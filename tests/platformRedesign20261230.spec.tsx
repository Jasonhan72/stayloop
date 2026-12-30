// @vitest-environment jsdom
// 2026-12-30 — the product page rebuilt (user: 「产品这个菜单的页面，需要重做，第1，介绍我们的主要产品，要带图片，可以和
// 首页一样的 3d 动画图，要你自己安排做好再合成进去，第2，每个主要产品都要有介绍，也要有入口，第3，所有的 UI/UX 都需要
// 重新设计制作，现在的太简单。要和首页类似的」).
//
// What this holds:
//   · six products, each with a picture, an introduction and a door: the AI Agent first, then the list's five;
//   · the pictures are the film's cast (public/home/products) with the PRODUCT in front — the homepage's phone
//     playing real scenes, the real approval card, a real API answer — never a drawing of a screen; the page
//     itself still has no conversation of its own;
//   · the ring at the top starts on the first product on every render (no clock, no browser state);
//   · the page still says only what an ordinary account has today, and 房源 / 租客筛查 are still not on it
//     (tests/siteNav20261124 holds that; this spec holds the new block to the same rule).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, readFileSync, statSync } from 'node:fs'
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
import { PRODUCT_PAGE_MODULES } from '../lib/nav/siteNav'
import { IN_CHAT_SCENES } from '../lib/home/inChat'

beforeEach(() => { localStorage.setItem('stayloop_lang', 'zh') })
afterEach(() => { cleanup(); localStorage.clear(); sessionStorage.clear() })
const mount = () => render(<I18nProvider><PlatformPage /></I18nProvider>).container
const page = read('app/platform/page.tsx')
const stage = read('components/platform/ProductStage.tsx')
const orbit = read('components/platform/ProductOrbit.tsx')

describe('eight products, each with a picture, an introduction and a door', () => {
  it('the AI Agent is the first, then the header’s two (房源, 租客筛查), then the five modules of the list, then the flow — and every one is reachable from the top', () => {
    const c = mount()
    const ids = ['agent', 'listings', 'screening', 'passport', 'leases', 'services', 'directory', 'api']
    for (const id of ids) expect(c.querySelector(`#${id}`), id).not.toBeNull()
    // in that order on the page
    const tops = ids.map((id) => c.querySelector(`#${id}`)!)
    for (let i = 1; i < tops.length; i++) expect(tops[i - 1].compareDocumentPosition(tops[i]) & Node.DOCUMENT_POSITION_FOLLOWING, ids[i]).toBeTruthy()
    // the ring names all six and links each to its block
    const ring = all<HTMLAnchorElement>(c, '[data-testid="platform-orbit-card"]')
    expect(ring.map((a) => a.getAttribute('href'))).toEqual(ids.map((id) => `#${id}`))
    expect(ring.map((a) => textOf(a).replace(/↓/g, '')).map((x) => x.slice(0, 5))).toEqual(['AI 助理', '房源核验过', '租客筛查把', '租客护照一', '租约与租金', '维修与服务', '找经纪 ·', 'Stayl'])
    expect(textOf(only(c, 'h1'))).toContain('八个产品')
    expect(ids.length).toBe(1 + 2 + PRODUCT_PAGE_MODULES.length)
  })
  it('each has a scene with words for it, a name, a line, a paragraph, three points and a door', () => {
    const c = mount()
    const blocks = [only(c, '[data-testid="platform-agent"]'), ...all(c, '[data-testid="platform-module-card"]')]
    expect(blocks.length).toBe(7)
    for (const b of blocks) {
      const img = only<HTMLImageElement>(only(b, '[data-testid="platform-stage"]'), 'img')
      expect(img.getAttribute('src')).toMatch(/^\/home\/products\/[a-z]+\.webp$/)
      expect(img.getAttribute('alt')!.length, img.getAttribute('src')!).toBeGreaterThan(8)
      expect(textOf(only(b, 'h2')).length).toBeGreaterThan(0)
      expect(all(b, 'ul li').length, textOf(only(b, 'h2'))).toBe(3)
      expect(all(b, 'p').some((p) => textOf(p).length > 30), textOf(only(b, 'h2'))).toBe(true)
    }
    const api = only(c, '[data-testid="platform-api"]')
    expect(only<HTMLImageElement>(only(api, '[data-testid="platform-stage"]'), 'img').getAttribute('src')).toBe('/home/products/api.webp')
    // the doors: /ai for the AI Agent, each module's own page for the rest
    expect(only<HTMLAnchorElement>(c, '[data-testid="platform-to-ai"]').getAttribute('href')).toBe('/ai')
    expect(all<HTMLAnchorElement>(c, '[data-testid="platform-module"]').map((a) => a.getAttribute('href'))).toEqual(['/listings', '/screening', ...PRODUCT_PAGE_MODULES.map((m) => m.href)])
    // and the four role pages, as picture cards
    expect(all<HTMLAnchorElement>(c, '[data-testid="platform-door"]').map((a) => a.getAttribute('href'))).toEqual(['/tenant', '/landlord', '/agent', '/services'])
  })
  it('the scenes are on disk, the film’s size, and small', () => {
    for (const n of ['agent', 'passport', 'lease', 'repair', 'directory', 'api']) {
      const f = `public/home/products/${n}.webp`
      expect(existsSync(f), f).toBe(true)
      expect(statSync(f).size, f).toBeLessThan(120_000)
      expect(page).toContain(`/home/products/${n}.webp`)
    }
    // how they were drawn is in the repository, with no key in it
    const script = read('scripts/demo/product-scenes.mjs')
    expect(script).toContain("readFileSync('.env.local', 'utf8')")
    expect(script).not.toMatch(/sk-[A-Za-z0-9_-]{12,}/)
  })
})

describe('what stands in front of a scene is the product, not a drawing of it', () => {
  it('the phone is the homepage’s — real chat, real cards, a sample’s state — and plays only scenes that exist', () => {
    expect(stage).toContain("import('@/components/home/InChatShowcase')")
    expect(stage).not.toMatch(/CardSamplesProvider|api\/agent|fetch\(/)
    const keys = IN_CHAT_SCENES.map((s) => s.key)
    const used = [...page.matchAll(/scenes: \[([^\]]+)\]/g)].flatMap((m) => m[1].split(',').map((x) => x.trim().replace(/'/g, '')))
    expect(used).toEqual(['screening', 'pack', 'lease', 'rent', 'directory'])
    for (const k of used) expect(keys, k).toContain(k)
  })
  it('the phone is mounted only near the viewport — and not at all without IntersectionObserver (jsdom, old browsers) or below sm', () => {
    expect(stage).toContain("!('IntersectionObserver' in window)) return")
    expect(stage).toMatch(/sl-stage-front absolute bottom-0 z-\[3\] hidden sm:block/)
    // …and the chat is not even loaded there (found in WebKit at 390px: two chats mounted inside boxes that were display:none)
    expect(stage).toContain("if (!window.matchMedia?.('(min-width: 640px)').matches) return")
    const c = mount()
    expect(c.querySelector('[data-testid="home-inchat-frame"]')).toBeNull()
  })
  it('the AI Agent’s is the real approval card; the API’s is what the endpoint answers', () => {
    expect(page).toContain("dynamic(() => import('@/components/home/ApprovalSample')")
    const c = mount()
    const answer = textOf(only(c, '[data-testid="platform-api-answer"]'))
    // the guideline for an increase taking effect in 2027 — the rule table's own number
    expect(answer).toContain('GET /api/v1/guideline?effective=2027-03-01')
    expect(answer).toContain('"pct": 1.9')
    expect(read('lib/ontario/rules.ts')).toMatch(/2027[^\n]*1\.9/)
    expect(answer).toContain('"n1_deadline": "2026-12-01"')
  })
  it('the page still has no conversation of its own', () => {
    expect(page).not.toMatch(/api\/agent\/turn|useAgentSession|AgentChat|CardSamplesProvider/)
  })
})

describe('the ring and the stage behave', () => {
  it('the first render always has the first product in front; it turns by itself only without reduced motion, and stops when pointed at', () => {
    expect(orbit).toContain('const [front, setFront] = useState(0)')
    expect(orbit).toContain("window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return")
    expect(orbit).toContain('if (held ||')
    expect(orbit).not.toMatch(/Date\.now|new Date|localStorage|Math\.random/)
    const c = mount()
    const cards = all<HTMLAnchorElement>(c, '[data-testid="platform-orbit-card"]')
    expect(cards.map((a) => a.getAttribute('aria-current'))).toEqual(['true', null, null, null, null, null, null, null])
    // the card that stands behind the ring cannot be tabbed to
    expect(cards.filter((a) => a.getAttribute('tabindex') === '-1').length).toBe(3)
  })
  it('the motion is CSS, off under reduced motion; the mouse only moves CSS variables', () => {
    const css = read('app/globals.css')
    const block = css.slice(css.indexOf('.sl-stage {'))
    expect(block).toMatch(/@media \(prefers-reduced-motion: no-preference\) \{\s+\.sl-float \{/)
    expect(block).toContain('.sl-kenburns { animation: sl-kenburns')
    expect(block).toContain('@media (max-width: 639px) { .sl-stage-plate, .sl-stage-front { transform: none; } }')
    expect(stage).toContain("el.style.setProperty('--mx'")
    expect(stage).toContain("e.pointerType !== 'mouse'")
    expect(stage).not.toMatch(/useState\(.*mx/)
  })
})

describe('it says only what an ordinary account has today', () => {
  it('nothing that is open to test accounts only, nothing 「即将」, no 「AI 原生」, no numbers nobody measured', () => {
    const code = page.split('\n').filter((l) => !l.trim().startsWith('//')).join('\n')
    // the connection of personal agents, the assistant's mailbox and listing for a client are test-only
    expect(code).not.toMatch(/个人 agent|Muse|ChatGPT|助理的邮箱|AI 助理邮箱|代客发布|挂牌经纪/)
    expect(code).not.toMatch(/AI 原生|AI native|AI-native/i)
    expect(code).not.toMatch(/即将上线|coming soon/i)
    expect(code).not.toMatch(/\d+\s*%\s*(的|of)|\d[\d,]*\+?\s*(位|名|家)(用户|房东|租客|客户)/)
    const c = mount()
    const agent = only(c, '[data-testid="platform-agent"]')
    // the AI Agent block is not a second door to 租客筛查 or 房源: each has its own block
    expect(textOf(agent)).not.toMatch(/租客筛查|筛查|房源发布/)
    for (const a of all<HTMLAnchorElement>(agent, 'a')) expect(a.getAttribute('href') ?? '').not.toMatch(/^\/(listings|screening)/)
  })
  it('in English the new blocks are English', () => {
    localStorage.setItem('stayloop_lang', 'en')
    const c = mount()
    return new Promise<void>((done) => setTimeout(() => {
      expect(textOf(only(c, 'h1'))).toBe('One AI Agent, eight products, one flow')
      expect(textOf(only(c, '[data-testid="platform-agent"]'))).not.toMatch(/[一-鿿]/)
      expect(textOf(only(c, '[data-testid="platform-orbit"]'))).not.toMatch(/[一-鿿]/)
      for (const d of all(c, '[data-testid="platform-door"]')) expect(textOf(d)).not.toMatch(/[一-鿿]/)
      done()
    }, 0))
  })
})
