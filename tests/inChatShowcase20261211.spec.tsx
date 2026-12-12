// @vitest-environment jsdom
// 2026-12-11 — 「在对话里办完」 on the homepage (user: 「我觉得这么多 ai native 的功能，我们在首页的介绍你没有表达出来，
// 这个要有个地方表达出来」 → design/ai-agent-showcase-plan-2026-12-11.md → 「按建议做」).
//
// Between the film and 「它提议，你决定」 the homepage shows what a sentence and a file do in the conversation:
// one phone that plays five short scenes — a signed lease brought in, a month's rent recorded, an applicant
// screened, a pay stub put into the application pack, a plumber looked for in the directory (the second and the
// last since 2026-12-12: 「接着做第二批」). The rule for a demo of the product is that it uses the product's real
// components, so the phone is the product's own chat and the product's own five cards. What keeps that honest and harmless:
//   · the cards are given a sample (lib/agent/cardSamples.tsx) and, with one, read nobody's rows, call no model,
//     upload nothing and store nothing — signed out or signed in, and even if a control in them were pressed;
//   · only the homepage's picture mounts a sample: everywhere else the cards are exactly what they were;
//   · the phone is a picture — inert, hidden from assistive technology, marked 「示例」;
//   · a scene says only what the product does today for an ordinary account of that role: its sentence is one
//     the product's own check answers with that card, and the assistant's reply never says a thing was done.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import React from 'react'
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { all, only, textOf } from './helpers/dom'

const read = (p: string) => readFileSync(p, 'utf8')
const db = vi.hoisted(() => ({ user: null as null | { id: string; email: string }, calls: [] as string[] }))
vi.mock('next/link', () => ({ default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => React.createElement('a', { href, ...rest }, children) }))
vi.mock('@/lib/useAuth', () => ({ useAuth: () => ({ loading: false, user: db.user, role: null }) }))
// Every way a component can reach the database is recorded. Nothing is thrown, so a card that tried would be
// seen in `db.calls` rather than hidden behind an error boundary.
vi.mock('@/lib/supabase', () => {
  type Chain = ((...a: unknown[]) => Chain) & { [k: string]: unknown }
  const chain: Chain = new Proxy(function () {} as unknown as Chain, {
    get: (_t, k) => (k === 'then' ? (res: (v: unknown) => void) => res({ data: null, error: null }) : chain),
    apply: () => chain,
  })
  const supabase = {
    auth: { getSession: async () => ({ data: { session: db.user ? { access_token: 'tok' } : null } }) },
    rpc: async (name: string) => { db.calls.push(`rpc:${name}`); return { data: null, error: null } },
    from: (table: string) => { db.calls.push(`from:${table}`); return chain },
    storage: { from: (bucket: string) => { db.calls.push(`storage:${bucket}`); return chain } },
  }
  return { supabase, getSupabaseBrowser: () => supabase }
})

import { I18nProvider } from '../lib/i18n'
import InChatShowcase from '../components/home/InChatShowcase'
import { useCardSample } from '../lib/agent/cardSamples'
import { IN_CHAT_SCENES, type SceneKey } from '../lib/home/inChat'
import { SAMPLE_PAY, sceneMessages, sceneSample } from '../lib/home/inChatPlay'
import { monthlyFromPay } from '../lib/profile/packExtract'
import { wantsLeaseImport } from '../lib/agent/leaseImportIntent'
import { wantsScreening } from '../lib/agent/screeningIntent'
import { wantsPackFill } from '../lib/agent/packFillIntent'
import { wantsRentRecord } from '../lib/agent/rentRecordIntent'
import { directoryAsk } from '../lib/agent/directoryIntent'
import { torontoDate } from '../lib/household/ledger'
import { replyClaimsExecution } from '../lib/agent/guardrail'

const CARD: Record<SceneKey, { testid: string; step: string }> = {
  lease: { testid: 'lease-import-card', step: 'form' },
  rent: { testid: 'rent-record-card', step: 'pick' },
  screening: { testid: 'screening-chat-card', step: 'ready' },
  pack: { testid: 'pack-fill-card', step: 'form' },
  // the directory card calls it its state
  directory: { testid: 'directory-chat-card', step: 'ready' },
}
// What the composer of a signed-in visitor asks — the same two things the film's composers on this page already
// ask, each cached: may this account screen in the conversation, and which models may it pick. Not the cards.
const COMPOSER = ['rpc:screening_chat_gate']
const COMPOSER_FETCH = ['/api/models/catalog']
const fetched: string[] = []
let reduce = true

beforeEach(() => {
  localStorage.setItem('stayloop_lang', 'zh')
  db.user = null; db.calls.length = 0; fetched.length = 0; reduce = true
  vi.stubGlobal('fetch', vi.fn(async (url: string) => { fetched.push(String(url)); return { ok: false, status: 500, json: async () => ({}) } }))
  vi.stubGlobal('matchMedia', (q: string) => ({ matches: reduce && /reduced-motion/.test(q), media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }))
  // jsdom lays nothing out; the picture only ever scrolls its own thread
  if (!Element.prototype.scrollTo) Element.prototype.scrollTo = function (this: Element, o?: ScrollToOptions | number) { this.scrollTop = typeof o === 'object' ? Number(o?.top ?? 0) : Number(o ?? 0) } as Element['scrollTo']
})
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); localStorage.clear(); sessionStorage.clear() })

const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve() })
const mount = (sceneKey: SceneKey, zh = true, onPlayed?: () => void) => render(<I18nProvider><InChatShowcase sceneKey={sceneKey} zh={zh} onPlayed={onPlayed} /></I18nProvider>)
const frame = (c: ParentNode) => only<HTMLElement>(c, '[data-testid="home-inchat-frame"]')
const cardsIn = (c: ParentNode) => all<HTMLElement>(c, '[data-testid="lease-import-card"], [data-testid="rent-record-card"], [data-testid="screening-chat-card"], [data-testid="pack-fill-card"], [data-testid="directory-chat-card"]')
const stepOf = (x: HTMLElement) => x.dataset.step ?? x.dataset.state
const cardCalls = () => db.calls.filter((x) => !COMPOSER.includes(x))
const cardFetches = () => fetched.filter((x) => !COMPOSER_FETCH.includes(x))

describe('the phone shows the product’s own cards, filled from a sample', () => {
  it('each scene ends on its card with the sample’s values in it — nothing asked of the server, nothing stored', async () => {
    for (const scene of IN_CHAT_SCENES) {
      const { container: c, unmount } = mount(scene.key)
      await flush()
      const f = frame(c)
      expect([f.dataset.scene, f.dataset.phase]).toEqual([scene.key, 'shown'])
      const cards = cardsIn(f)
      expect(cards.map((x) => [x.dataset.testid, stepOf(x)]), scene.key).toEqual([[CARD[scene.key].testid, CARD[scene.key].step]])
      // the sentence and its files are in the thread, above the reply
      expect(textOf(f)).toContain(scene.say.zh)
      for (const file of scene.files) expect(textOf(f), file.name).toContain(file.name)
      expect(textOf(f)).toContain(scene.reply.zh)
      expect(cardCalls(), scene.key).toEqual([])
      expect(fetched, scene.key).toEqual([])
      expect(Object.keys(localStorage)).toEqual(['stayloop_lang'])
      expect(Object.keys(sessionStorage)).toEqual([])
      unmount()
    }
  })
  it('the lease: what was “read” is marked so and can be told from what was not', async () => {
    const { container: c } = mount('lease')
    await flush()
    const v = (k: string) => only<HTMLInputElement>(c, `[data-testid="lease-import-${k}"]`).value
    expect([v('address'), v('unit'), v('city'), v('monthly_rent'), v('tenant_name')]).toEqual(['King St W', '1207', 'Toronto', '2800', 'Mia Chen'])
    // a tenant's e-mail is never read from a lease, so the sample does not pretend one was
    expect(v('tenant_email')).toBe('')
    expect(textOf(only(c, '[data-testid="lease-import-card"]'))).toContain('AI 读出')
    expect(textOf(c)).toContain('Lease_King-St-W_1207.pdf')
  })
  it('the screening: the files are named, the name and rent are filled — and the notice box is not ticked for anyone', async () => {
    const { container: c } = mount('screening')
    await flush()
    expect(only<HTMLInputElement>(c, '[data-testid="screening-chat-name"]').value).toBe('Mia Chen')
    expect(only<HTMLInputElement>(c, '[data-testid="screening-chat-rent"]').value).toBe('2800')
    expect(only<HTMLInputElement>(c, '[data-testid="screening-chat-notice-box"]').checked).toBe(false)
    // and so the card cannot be started
    expect(only<HTMLButtonElement>(c, '[data-testid="screening-chat-start"]').disabled).toBe(true)
  })
  it('the application pack: the monthly figure is the product’s own conversion of the pay on the stub, and says so', async () => {
    const { container: c } = mount('pack')
    await flush()
    const card = only(c, '[data-testid="pack-fill-card"]')
    const monthly = monthlyFromPay(SAMPLE_PAY)
    expect(monthly).toBe(6717)
    const values = all<HTMLInputElement>(card, 'input').map((i) => i.value)
    for (const want of ['Harbourfront Design Co.', 'Product Designer', String(monthly)]) expect(values, want).toContain(want)
    expect(textOf(card)).toContain('$3,100')
    // what the person had already entered is said to be left alone
    expect(textOf(card)).toMatch(/没有动/)
  })
  it('the rent: one tenancy, this month’s period ticked, the day it was due as the day it came in — and nothing recorded', async () => {
    const { container: c } = mount('rent')
    await flush()
    const card = only(c, '[data-testid="rent-record-card"]')
    expect(textOf(only(card, '[data-testid="rent-record-tenancy-one"]'))).toBe('King St W · 1207 · Mia Chen')
    const periods = all<HTMLElement>(card, '[data-testid="rent-record-period"]')
    expect(periods.map((p) => p.dataset.on)).toEqual(['1'])
    const due = periods[0].dataset.due!
    // the first of this month, by Toronto's calendar — what the tenancy page's rent tab would offer
    expect(due).toBe(`${torontoDate().slice(0, 7)}-01`)
    expect(textOf(periods[0])).toContain('$2,800')
    expect(only<HTMLInputElement>(card, '[data-testid="rent-record-paid-on"]').value).toBe(due)
    // paid on the day it was due: the card has nothing to warn about
    expect(all(card, '[data-testid="rent-record-date-note"]')).toEqual([])
    expect(textOf(only(card, '[data-testid="rent-record-confirm"]'))).toBe('确认记为已收')
    expect(textOf(card)).toContain('确认之前什么都不会记')
    expect(textOf(card)).toContain('Stayloop 不经手资金')
  })
  it('the directory: its own cards in its own words — two providers nobody could take for a real business, no rating, no ranking', async () => {
    const { container: c } = mount('directory')
    await flush()
    const card = only(c, '[data-testid="directory-chat-card"]')
    expect(card.dataset.kind).toBe('repairs')
    const rows = all<HTMLElement>(card, '[data-testid="provider-card"]')
    expect(rows.map((r) => textOf(only(r, '[data-testid="provider-card-name"]')))).toEqual(['Sample Plumbing & Drain', 'Example Pipeworks'])
    for (const r of rows) {
      // the badge is the directory's own working-out from the sample's credentials
      expect(textOf(only(r, '[data-testid="provider-card-badge"]'))).toMatch(/^资质已核 · \d{4}-\d{2}-\d{2}$/)
      // nobody reviewed a sample
      expect(textOf(only(r, '[data-testid="provider-rating"]'))).toBe('还没有评价')
      expect(textOf(r)).not.toMatch(/★/)
      // an address on a reserved domain and a number from the range kept for fiction
      const contact = textOf(only(r, '[data-testid="provider-card-contact"]'))
      expect(contact).toMatch(/@[a-z-]+\.example/)
      expect(contact).toMatch(/\d{3}-555-01\d{2}$/)
    }
    expect(textOf(only(card, '[data-testid="directory-chat-filter-trade"]'))).toContain('工种：水管')
    expect(textOf(only(card, '[data-testid="directory-chat-count"]'))).toContain('不是推荐，也不收排名费')
    expect(textOf(card)).toContain('试点 · 多伦多及周边')
  })
  it('signed in, the cards still ask for nothing — and pressing what is in them does nothing', async () => {
    db.user = { id: 'u-landlord', email: 'landlord@example.org' }
    for (const scene of IN_CHAT_SCENES) {
      const { container: c, unmount } = mount(scene.key)
      await flush()
      expect(cardsIn(c).map(stepOf), scene.key).toEqual([CARD[scene.key].step])
      // `inert` keeps a visitor's pointer and keyboard out; these events go past it on purpose
      if (scene.key === 'lease') fireEvent.click(only(c, '[data-testid="lease-import-confirm"]'))
      if (scene.key === 'pack') fireEvent.click(only(c, '[data-testid="pack-fill-confirm"]'))
      if (scene.key === 'rent') fireEvent.click(only(c, '[data-testid="rent-record-confirm"]'))
      if (scene.key === 'directory') {
        for (const b of all(c, '[data-testid="provider-card-message"]')) fireEvent.click(b)
        await flush()
        // no form to write to anybody opens in a picture
        expect(all(c, '[data-testid="directory-chat-write"]')).toEqual([])
      }
      if (scene.key === 'screening') {
        fireEvent.click(only(c, '[data-testid="screening-chat-notice-box"]'))
        await flush()
        fireEvent.click(only(c, '[data-testid="screening-chat-start"]'))
      }
      await flush()
      expect(cardsIn(c).map(stepOf), scene.key).toEqual([CARD[scene.key].step])
      expect(cardCalls(), scene.key).toEqual([])
      expect(cardFetches(), scene.key).toEqual([])
      expect(Object.keys(localStorage)).toEqual(['stayloop_lang'])
      unmount()
    }
  })
  it('in English the phone carries no Chinese', async () => {
    localStorage.setItem('stayloop_lang', 'en')
    for (const scene of IN_CHAT_SCENES) {
      const { container: c, unmount } = mount(scene.key, false)
      await flush()
      expect(cardsIn(c).length, scene.key).toBe(1)
      expect(textOf(frame(c)), scene.key).not.toMatch(/[一-鿿]/)
      expect(textOf(frame(c))).toContain('Sample')
      unmount()
    }
  })
})

describe('the phone is a picture', () => {
  it('inert and hidden from assistive technology, with 「示例」 on it', async () => {
    const { container: c } = mount('lease')
    await flush()
    const f = frame(c)
    const box = only<HTMLElement>(f, '[inert]')
    expect(box.getAttribute('aria-hidden')).toBe('true')
    expect(box.className).toContain('pointer-events-none')
    // every control the chat and the card bring is inside it
    const controls = all(f, 'button, input, select, textarea, a[href]')
    expect(controls.length).toBeGreaterThan(5)
    for (const el of controls) expect(box.contains(el)).toBe(true)
    // the label is outside the hidden box, so it is read
    const label = all(f, ':scope > span').map(textOf)
    expect(label).toEqual(['示例'])
    const src = read('components/home/InChatShowcase.tsx').split('\n').filter((l) => !l.trim().startsWith('//')).join('\n')
    // the page is never scrolled for it: the chat's own thread is, and that only
    expect(src).not.toContain('scrollIntoView')
    expect(src).not.toMatch(/window\.scroll(To|By)?\(/)
    expect(src).toContain("querySelector<HTMLElement>('[data-chat-thread]')")
    // the chat's 「回到最新消息」 button is the element after its thread; the pan would raise it over the card
    expect(src).toContain('[&_[data-chat-thread]~button]:hidden')
    expect(read('components/agent/AgentChat.tsx')).toMatch(/data-chat-thread[\s\S]{0,40000}\n      <\/div>\n      \{showJump && \(/)
  })
  it('it plays: the sentence, then the card reading, then the card filled in — and tells the page when it has rested', async () => {
    reduce = false
    vi.useFakeTimers()
    const played = vi.fn()
    const { container: c } = mount('lease', true, played)
    await act(async () => { await Promise.resolve() })
    expect(frame(c).dataset.phase).toBe('said')
    expect(cardsIn(c)).toEqual([])
    expect(textOf(frame(c))).toContain(IN_CHAT_SCENES[0].say.zh)
    await act(async () => { vi.advanceTimersByTime(1100) })
    expect(frame(c).dataset.phase).toBe('reading')
    expect(cardsIn(c).map((x) => x.dataset.step)).toEqual(['reading'])
    await act(async () => { vi.advanceTimersByTime(1500) })
    expect(frame(c).dataset.phase).toBe('shown')
    expect(cardsIn(c).map((x) => x.dataset.step)).toEqual(['form'])
    expect(played).not.toHaveBeenCalled()
    await act(async () => { vi.advanceTimersByTime(60 + 1700 + 2600 + 50) })
    expect(played).toHaveBeenCalledTimes(1)
    expect(cardCalls()).toEqual([])
    expect(fetched).toEqual([])
  })
  it('another sentence starts from its beginning in the same render — never a frame of the new card in the old scene’s end state', async () => {
    reduce = false
    vi.useFakeTimers()
    const { container: c, rerender } = mount('lease')
    await act(async () => { vi.advanceTimersByTime(1100 + 1500 + 10) })
    expect(frame(c).dataset.phase).toBe('shown')
    const seen: string[] = []
    const Probe = () => { React.useLayoutEffect(() => { seen.push(`${frame(c).dataset.scene}:${frame(c).dataset.phase}:${cardsIn(c).map((x) => x.dataset.testid).join(',')}`) }); return null }
    rerender(<I18nProvider><InChatShowcase sceneKey="pack" zh /><Probe /></I18nProvider>)
    expect(seen[0]).toBe('pack:said:')
    await act(async () => { vi.advanceTimersByTime(1100 + 1500 + 10) })
    expect(cardsIn(c).map((x) => [x.dataset.testid, x.dataset.step])).toEqual([['pack-fill-card', 'form']])
  })
  it('the chat is mounted when the block is about to come on screen, not with the hero — by then what its composer asks is cached', async () => {
    const seen: { cb: IntersectionObserverCallback; margin: string }[] = []
    vi.stubGlobal('IntersectionObserver', class { constructor(cb: IntersectionObserverCallback, o?: IntersectionObserverInit) { seen.push({ cb, margin: o?.rootMargin ?? '' }) } observe() {} disconnect() {} unobserve() {} })
    db.user = { id: 'u-far', email: 'landlord@example.org' }
    const { container: c } = mount('lease')
    await flush()
    // far down the page: the box is there (so nothing shifts later), the chat and its card are not
    expect(frame(c).querySelector('[inert]')).not.toBeNull()
    expect(c.querySelector('[data-chat-thread]')).toBeNull()
    expect(cardsIn(c)).toEqual([])
    expect(db.calls).toEqual([])
    expect(fetched).toEqual([])
    const soon = seen.find((x) => x.margin.startsWith('700px'))!
    await act(async () => { soon.cb([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver) })
    await flush()
    expect(c.querySelector('[data-chat-thread]')).not.toBeNull()
    expect(cardsIn(c).map((x) => x.dataset.step)).toEqual(['form'])
    expect(cardCalls()).toEqual([])
  })
  it('under reduced motion nothing moves and the page is not told to go on to the next scene', async () => {
    vi.useFakeTimers()
    const played = vi.fn()
    const { container: c } = mount('screening', true, played)
    await act(async () => { await Promise.resolve() })
    expect(frame(c).dataset.phase).toBe('shown')
    await act(async () => { vi.advanceTimersByTime(20000) })
    expect(played).not.toHaveBeenCalled()
  })
})

describe('a sample is the homepage’s alone', () => {
  const files = (dir: string): string[] => readdirSync(dir).flatMap((n) => { const p = join(dir, n); return statSync(p).isDirectory() ? files(p) : /\.tsx?$/.test(n) ? [p] : [] })
  const sources = ['app', 'components', 'lib'].flatMap(files)
  it('one place mounts it, five cards read it, and the chat itself knows nothing of it', () => {
    expect(sources.filter((p) => /<CardSamplesProvider\b/.test(read(p)))).toEqual(['components/home/InChatShowcase.tsx'])
    expect(sources.filter((p) => /useCardSample\(/.test(read(p)) && p !== 'lib/agent/cardSamples.tsx').sort()).toEqual([
      'components/agent/DirectoryChatCard.tsx', 'components/agent/LeaseImportChatCard.tsx', 'components/agent/PackFillChatCard.tsx',
      'components/agent/RentRecordChatCard.tsx', 'components/agent/ScreeningChatCard.tsx',
    ])
    expect(read('components/agent/AgentChat.tsx')).not.toMatch(/cardSamples|useCardSample/)
    // and nothing under the screening module was touched to make the picture
    for (const p of sources.filter((x) => x.startsWith('app/screening') || x.startsWith('app/api/screen-score') || x.startsWith('app/api/deep-check') || x.startsWith('lib/forensics') || x === 'lib/generateReport.ts')) {
      expect(read(p), p).not.toMatch(/cardSamples|useCardSample/)
    }
  })
  it('outside the picture a card gets no sample', () => {
    const got: unknown[] = []
    const Probe = () => { got.push(useCardSample('leaseImport'), useCardSample('screening'), useCardSample('packFill'), useCardSample('rentRecord'), useCardSample('directory')); return null }
    render(<Probe />)
    expect(got).toEqual([null, null, null, null, null])
  })
  it('in each card, every path that reads, sends or stores steps aside for a sample', () => {
    // `if (sample …) return` at the head of a reader, a sender or a writer (not the effect that applies the sample itself)
    const guards = (p: string) => (read(p).match(/if \((?!!sample\))[^\n]*?\bsample\b[^\n]*?\) return|!sample &&/g) || []).length
    // lease: the done-check, reading the files, the files that came with the message, confirm, invite
    expect(guards('components/agent/LeaseImportChatCard.tsx')).toBe(5)
    // screening: reading the files, the start, the client list, begin, again
    expect(guards('components/agent/ScreeningChatCard.tsx')).toBe(5)
    // pack: reading the files, the pack itself, the start, confirm
    expect(guards('components/agent/PackFillChatCard.tsx')).toBe(4)
    // rent: reading the ledger, the done-check, confirm
    expect(guards('components/agent/RentRecordChatCard.tsx')).toBe(3)
    // directory: reading the directory, opening the form to write to someone, the form itself
    expect(guards('components/agent/DirectoryChatCard.tsx')).toBe(3)
    // and it asks for no configuration either
    expect(read('components/agent/DirectoryChatCard.tsx')).toContain('useMarketplaceConfig(!!sample)')
  })
})

describe('the homepage: where the block sits, and what it costs the first load', () => {
  const home = read('components/home/HomeNext.tsx')
  it('between the film and 「它提议，你决定」, with a door to /ai', () => {
    const film = home.indexOf('<ThreeRoleFilm />'), block = home.indexOf('<InChat lang={lang} />'), flow = home.indexOf('data-testid="home-flow"')
    expect(film).toBeGreaterThan(0)
    expect(block).toBeGreaterThan(film)
    expect(flow).toBeGreaterThan(block)
    const fn = home.slice(home.indexOf('function InChat('))
    expect(fn).toContain('id="in-chat"')
    expect(fn).toContain('data-testid="home-inchat"')
    expect(fn).toContain('事情就在对话里办完')
    expect(fn).toContain('<Link href="/ai"')
    // one button a sentence, the picked one marked for assistive technology
    expect(fn).toContain('aria-pressed={')
    expect(fn).toContain('IN_CHAT_SCENES.map(')
    // the header row gains nothing for it
    expect(read('components/Header.tsx')).not.toMatch(/href="\/ai"|in-chat/)
  })
  it('the picture arrives after the first paint, into a box of the same size; the script on the first load is types only', () => {
    expect(home).toMatch(/const InChatShowcase = dynamic\(\(\) => import\('@\/components\/home\/InChatShowcase'\), \{\s*ssr: false/)
    expect(home).not.toMatch(/from '@\/lib\/home\/inChatPlay'|from '@\/lib\/agent\/cardSamples'/)
    const script = read('lib/home/inChat.ts')
    const imports = script.split('\n').filter((l) => /^import /.test(l))
    expect(imports.length).toBeGreaterThan(0)
    for (const l of imports) expect(l, l).toMatch(/^import type /)
    // the placeholder and the phone are one box
    expect(home).toContain('IN_CHAT_FRAME')
    expect(read('components/home/InChatShowcase.tsx')).toContain('${IN_CHAT_FRAME}')
  })
  it('no promise the product does not keep: nothing 「即将」, no 「AI 原生」, and the AI Agent by its name', () => {
    const words = [home.slice(home.indexOf('function InChat(')), read('lib/home/inChat.ts'), read('lib/home/inChatPlay.ts')].join('\n').split('\n').filter((l) => !l.trim().startsWith('//')).join('\n')
    expect(words).not.toMatch(/即将|敬请期待|coming soon|AI 原生|AI[- ]native|助手|管家|AI assistant|背调/i)
  })
})

describe('the script: only what the product does today', () => {
  it('each sentence is one the product answers with that card', () => {
    const check: Record<SceneKey, (s: string) => boolean> = {
      lease: (s) => wantsLeaseImport(s),
      // recording rent comes after the lease import in the route's order: the sentence must not be an import
      rent: (s) => wantsRentRecord(s) && !wantsLeaseImport(s),
      screening: (s) => wantsScreening(s, 'landlord') && wantsScreening(s, 'agent'),
      pack: (s) => wantsPackFill(s),
      // a landlord or an agent gets the maintenance list; a tenant's broken thing is a repair request instead
      directory: (s) => directoryAsk(s, 'landlord')?.kind === 'repairs' && directoryAsk(s, 'landlord')?.trade === 'plumbing' && directoryAsk(s, 'agent')?.kind === 'repairs' && directoryAsk(s, 'tenant') === null && !wantsLeaseImport(s) && !wantsRentRecord(s),
    }
    for (const scene of IN_CHAT_SCENES) for (const said of [scene.say.zh, scene.say.en]) expect(check[scene.key](said), said).toBe(true)
    expect(IN_CHAT_SCENES.map((s) => [s.key, s.role, s.card])).toEqual([['lease', 'landlord', 'leaseImport'], ['rent', 'landlord', 'rentRecord'], ['screening', 'landlord', 'screening'], ['pack', 'tenant', 'packFill'], ['directory', 'landlord', 'directory']])
  })
  it('the screening scene says who it is open to', () => {
    const s = IN_CHAT_SCENES.find((x) => x.key === 'screening')!
    expect(s.note?.zh).toMatch(/已核验房源的房东/)
    expect(s.note?.zh).toMatch(/RECO 注册有效的经纪/)
    expect(s.note?.en).toMatch(/verified listing/)
    expect(s.note?.en).toMatch(/RECO/)
  })
  it('the assistant’s reply says what the card will do — never that a thing was done, and no fact it could not have seen', () => {
    for (const scene of IN_CHAT_SCENES) for (const reply of [scene.reply.zh, scene.reply.en]) {
      expect(replyClaimsExecution(reply), reply).toBe(false)
      // it does not see what is on the card, so it quotes no address, amount or date from it
      expect(reply, reply).not.toMatch(/\d/)
      expect(reply, reply).not.toMatch(/Mia|King St/)
    }
  })
  it('the thread and the sample of a scene are one story', () => {
    const now = new Date('2026-12-11T15:00:00Z')
    for (const scene of IN_CHAT_SCENES) {
      expect(sceneMessages(scene, 'said', true).map((m) => m.role)).toEqual(['user'])
      const [said, reply] = sceneMessages(scene, 'shown', true)
      expect(said.attachments?.map((a) => a.name)).toEqual(scene.files.map((f) => f.name))
      // no file content rides on the page: the attachments are names only
      for (const a of said.attachments ?? []) expect(a.dataUrl).toBe('')
      // the directory card is also told what was asked for: a plumber, nothing else
      expect((reply as unknown as Record<string, unknown>)[scene.card]).toEqual(scene.card === 'directory' ? { id: `home-sample-${scene.key}`, kind: 'repairs', trade: 'plumbing', language: null, city: null } : { id: `home-sample-${scene.key}` })
      expect(Object.keys(sceneSample(scene, 'shown', now))).toEqual([scene.card])
    }
  })
})

describe('the directory’s card in a narrow column', () => {
  // The provider card is the directory's own (one card, two homes); in the homepage's phone — and in any chat
  // column narrower than the viewport suggests — its foot used to put the buttons beside the e-mail and break
  // the address over three lines. The foot now follows the card's own width.
  it('the foot goes by the card’s width, not the viewport’s — and the directory pages keep their layout', () => {
    const card = read('components/directory/ProviderCard.tsx')
    expect(card).toContain('<div className={`${CARD_FOOT} sl-card-foot`}>')
    expect(card).toContain('className="sl-card-foot-row flex flex-col gap-3 border-t border-line-divider pt-4 sm:flex-row sm:items-center sm:justify-between"')
    expect(card).toContain('className="sl-card-foot-actions flex flex-none gap-2"')
    const css = read('app/globals.css')
    expect(css).toContain('.sl-card-foot { container-type: inline-size; }')
    const rule = css.slice(css.indexOf('@container (max-width: 339px)'))
    expect(rule).toContain('.sl-card-foot .sl-card-foot-row { flex-direction: column; align-items: stretch; }')
    expect(rule).toContain('.sl-card-foot .sl-card-foot-row > .sl-card-foot-actions > * { flex: 1 1 0%; }')
    // a directory grid's card is never that narrow at the widths where the two sit side by side (measured: 404px and up)
    expect(Number(/@container \(max-width: (\d+)px\)/.exec(css)![1])).toBeLessThan(400)
  })

  it('a long card is not a long wait: the pan has a ceiling', () => {
    const src = read('components/home/InChatShowcase.tsx')
    expect(src).toMatch(/const PAN_MAX_MS = \d+/)
    expect(src).toContain('Math.min((to - from) / PAN_PX_PER_MS, PAN_MAX_MS)')
    expect(Number(/const PAN_MAX_MS = (\d+)/.exec(src)![1])).toBeLessThanOrEqual(5000)
  })
})
