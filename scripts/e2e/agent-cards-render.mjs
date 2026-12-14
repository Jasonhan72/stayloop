// The listing-cards view, drawn in real browsers inside a reference host (2026-12-13).
//
// The view (lib/agentLink/listingCardsView.ts) is an MCP Apps document: it runs in a sandboxed frame
// inside somebody else's product and talks to its host over postMessage. Here the host is the
// OFFICIAL library's own host side — AppBridge from @modelcontextprotocol/ext-apps, which checks
// every message the view sends against the specification's schemas — and the frame gets the content
// security policy the specification tells a host to build from what the resource declared. So this
// shows three things no unit test can: that a real host accepts our handshake, that nothing the view
// loads is refused by the policy, and what the cards look like — in Chrome and in WebKit (every
// iPhone and iPad host is WebKit).
//
// It draws what the endpoint really returned. First save a view and two results:
//   BASE=http://localhost:3000 CARDS_OUT=<dir> node scripts/e2e/agent-link-flow.mjs landlord --no-act --skip-ask --no-cimd
// then:
//   CARDS_OUT=<dir> MCP_APPS=<dir with @modelcontextprotocol/ext-apps installed> PLAYWRIGHT=<path to playwright-core> \
//     node scripts/e2e/agent-cards-render.mjs
//   ENGINES=chrome|webkit|chrome,webkit (default both) · SHOTS=<dir> keeps a screenshot of every case
// Neither library is a dependency of this project: install them in a temporary directory
// (`npm i @modelcontextprotocol/ext-apps playwright-core`; the WebKit build in the Playwright cache
// has to match the playwright-core version — see CLAUDE.md, 「手机 / 平板适配巡检」).
// The photos come from the address the saved results name, so that server has to be up.
// Nothing is written anywhere but SHOTS and a temporary directory; nothing is sent to Stayloop
// except the photo requests a card makes.
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const require = createRequire(import.meta.url)
const need = (name) => { const v = process.env[name]; if (!v) { console.error(`${name} is not set — see the top of this file`); process.exit(2) } return resolve(v) }
const CARDS_OUT = need('CARDS_OUT')
const MCP_APPS = need('MCP_APPS')
const pw = require(need('PLAYWRIGHT'))
const SHOTS = process.env.SHOTS ? resolve(process.env.SHOTS) : null
const ENGINES = (process.env.ENGINES || 'chrome,webkit').split(',')
if (SHOTS) mkdirSync(SHOTS, { recursive: true })

// ── the host page ────────────────────────────────────────────────────────────────────────────────
const HOST = `
import { AppBridge, PostMessageTransport, SUPPORTED_PROTOCOL_VERSIONS, getToolUiResourceUri } from '@modelcontextprotocol/ext-apps/app-bridge'
const P = new URLSearchParams(location.search)
const which = P.get('result') || 'search'
const log = (window.__log = [])
const say = (kind, detail) => log.push({ kind, detail })
const { html, data } = window.__VIEW__
const csp = data.csp || {}
const list = (xs) => (xs || []).join(' ')
// the policy the specification tells a host to build from the resource's _meta.ui.csp
const policy = ["default-src 'none'", "script-src 'self' 'unsafe-inline' " + list(csp.resourceDomains), "style-src 'self' 'unsafe-inline' " + list(csp.resourceDomains),
  "img-src 'self' data: " + list(csp.resourceDomains), "font-src 'self' " + list(csp.resourceDomains), "media-src 'self' data: " + list(csp.resourceDomains),
  'connect-src ' + (csp.connectDomains && csp.connectDomains.length ? list(csp.connectDomains) : "'none'"), "frame-src 'none'", "object-src 'none'", "base-uri 'none'"].join('; ')
// the official helper a host uses to find a tool's view
window.__uriFromTool = getToolUiResourceUri({ name: 'search_listings', _meta: data.toolMeta })
const many = (r) => { const p = r._meta['stayloop/cards']; return { ...r, _meta: { 'stayloop/cards': { ...p, cards: Array.from({ length: 10 }, (_, i) => ({ ...p.cards[i % p.cards.length] })), total: 42, count: { zh: '显示 10 套，共 42 套', en: '10 of 42' } } } } }
const frame = document.getElementById('view')
const bridge = new AppBridge(null, { name: 'reference-host', version: '1' }, { openLinks: {} }, {
  hostContext: { theme: P.get('theme') || 'light', locale: P.get('locale') || 'zh-CN', displayMode: 'inline', availableDisplayModes: ['inline'], platform: 'web', containerDimensions: { maxHeight: 6000, width: frame.clientWidth } },
})
bridge.onsizechange = ({ width, height }) => { say('size-changed', { width, height }); if (height) frame.style.height = height + 'px' }
bridge.onopenlink = async ({ url }) => { say('open-link', { url }); return {} }
bridge.onerror = (e) => say('bridge-error', String((e && e.message) || e))
bridge.oninitialized = () => {
  say('initialized', { versions: SUPPORTED_PROTOCOL_VERSIONS })
  const empty = { ...data.search, _meta: { 'stayloop/cards': { ...data.search._meta['stayloop/cards'], cards: [], total: 0, count: { zh: '', en: '' } } } }
  const result = which === 'empty' ? empty : which === 'nometa' ? { content: data.search.content, structuredContent: data.search.structuredContent } : which === 'many' ? many(data.search) : data[which]
  bridge.sendToolInput({ arguments: {} })
  bridge.sendToolResult(result)
  window.__sent = true
}
window.__flip = (next) => bridge.sendHostContextChange(next)
bridge.connect(new PostMessageTransport(frame.contentWindow, frame.contentWindow)).then(() => {
  frame.srcdoc = html.replace('<head>', '<head><meta http-equiv="Content-Security-Policy" content="' + policy + '">')
})
`
const work = mkdtempSync(join(tmpdir(), 'stayloop-cards-'))
await require('esbuild').build({ stdin: { contents: HOST, resolveDir: MCP_APPS, loader: 'js' }, bundle: true, format: 'iife', platform: 'browser', outfile: join(work, 'host.js'), logLevel: 'warning' })
const html = readFileSync(join(CARDS_OUT, 'view.html'), 'utf8')
const data = JSON.parse(readFileSync(join(CARDS_OUT, 'data.json'), 'utf8'))
if (!data.search?._meta?.['stayloop/cards']?.cards?.length) { console.error('the saved search result has no cards — is there a public listing, and is app_config.agent_connect.cards on?'); process.exit(2) }
writeFileSync(join(work, 'index.html'), `<!doctype html><html><head><meta charset="utf-8"><title>reference host</title>
<style>body{margin:0;padding:18px;font:14px -apple-system,system-ui,sans-serif;background:var(--bg,#F7F7F5)}.chat{max-width:760px;margin:0 auto}
.bubble{background:#fff;border-radius:14px;padding:10px 14px;margin:0 0 12px;display:inline-block}iframe{display:block;width:100%;border:0;height:40px}</style></head>
<body><div class="chat"><div class="bubble">Stayloop</div><iframe id="view" sandbox="allow-scripts" referrerpolicy="no-referrer"></iframe></div>
<script>window.__VIEW__=${JSON.stringify({ html, data }).replace(/<\//g, '<\\/')};if(new URLSearchParams(location.search).get('theme')==='dark')document.body.style.setProperty('--bg','#1F1F1E')</script>
<script src="./host.js"></script></body></html>`)
const PAGE = 'file://' + join(work, 'index.html')

// ── the cases ────────────────────────────────────────────────────────────────────────────────────
const CASES = [
  ['search', 'zh-CN', 'light', 800], ['search', 'en-US', 'dark', 800],
  ['many', 'zh-CN', 'light', 800], ['many', 'zh-CN', 'light', 390],
  ...(data.own ? [['own', 'zh-CN', 'light', 390], ['own', 'en-US', 'light', 800]] : []),
  ['empty', 'zh-CN', 'light', 800], ['nometa', 'en-US', 'light', 800],
]
let failed = 0
const check = (name, ok, detail = '') => { if (!ok) failed++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`) }
const within = (p, ms, what) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout: ' + what)), ms))])
const CJK = /[一-鿿]/

for (const engine of ENGINES) {
  const browser = engine === 'webkit' ? await pw.webkit.launch() : await pw.chromium.launch({ channel: 'chrome' })
  for (const [result, locale, theme, width] of CASES) {
    const tag = `${engine} · ${result} ${locale} ${theme} ${width}px`
    // system Chrome puts a sandboxed frame in its own process and the 2x emulation does not reach it: 1x there
    const ctx = await browser.newContext({ viewport: { width, height: 900 }, deviceScaleFactor: engine === 'webkit' ? 2 : 1 })
    const page = await ctx.newPage()
    const noise = []
    page.on('console', (m) => { if (m.type() === 'error' || /Content Security Policy|Refused to/i.test(m.text())) noise.push(m.text().slice(0, 200)) })
    page.on('pageerror', (e) => noise.push('pageerror ' + String(e.message).slice(0, 200)))
    try {
      await within(page.goto(`${PAGE}?result=${result}&locale=${locale}&theme=${theme}`), 15000, 'goto')
      await within(page.waitForFunction(() => window.__sent === true), 10000, 'the view never finished ui/initialize')
      const frame = page.frames().find((f) => f !== page.mainFrame())
      await within(frame.waitForFunction(() => document.getElementById('root').childNodes.length > 0), 8000, 'nothing drawn')
      const eager = await frame.evaluate(() => Array.from(document.images).slice(0, 3).every((i) => i.loading === 'eager') && Array.from(document.images).slice(3).every((i) => i.loading === 'lazy'))
      // photos further along the row load when the row gets there: walk the row once, then come back
      await frame.evaluate(async () => {
        const grid = document.querySelector('.grid')
        if (!grid) return
        for (const c of grid.children) { grid.scrollLeft = c.offsetLeft; await new Promise((r) => setTimeout(r, 120)) }
        const until = Date.now() + 15000
        while (Date.now() < until && !Array.from(document.images).every((i) => i.complete && i.naturalWidth > 0)) await new Promise((r) => setTimeout(r, 150))
        grid.scrollLeft = 0
      })
      await page.waitForTimeout(500)
      const seen = await frame.evaluate(() => ({
        lang: document.documentElement.lang,
        cards: document.querySelectorAll('.card').length,
        photos: Array.from(document.images).filter((i) => i.naturalWidth > 0).length,
        text: document.getElementById('root').innerText.replace(/\s+/g, ' ').slice(0, 260),
        height: Math.ceil(document.documentElement.getBoundingClientRect().height),
        spills: document.documentElement.scrollWidth > window.innerWidth + 1,
        slides: !!document.querySelector('.head.slides'),
        firstHref: document.querySelector('a.card')?.href ?? null,
      }))
      const log = await page.evaluate(() => window.__log)
      const frameHeight = await page.evaluate(() => document.getElementById('view').getBoundingClientRect().height)
      const said = log.filter((l) => l.kind === 'size-changed').pop()?.detail
      check(`${tag} · the official host accepts the handshake, the view draws, the policy refuses nothing`, log.some((l) => l.kind === 'initialized') && !log.some((l) => l.kind === 'bridge-error') && noise.length === 0 && (await page.evaluate(() => window.__uriFromTool)) === data.uri, noise.join(' | ') || `${seen.cards} cards, ${seen.photos} photos`)
      check(`${tag} · the frame is as tall as the view said; nothing spills sideways`, !!said && Math.abs(frameHeight - seen.height) <= 2 && !seen.spills, `said ${said?.height}, frame ${frameHeight}, content ${seen.height}`)
      if (['search', 'many', 'own'].includes(result)) check(`${tag} · every card has its photo; the first three load at once, the rest when the row gets there`, seen.cards > 0 && seen.photos === seen.cards && eager, `${seen.photos}/${seen.cards}`)
      // a person's own text (a [TEST] address) may be in either language; the words around it follow the host
      check(`${tag} · the words follow the host’s language`, seen.lang === (locale.startsWith('zh') ? 'zh-CN' : 'en') && (locale.startsWith('zh') ? CJK.test(seen.text) : !CJK.test(seen.text)), seen.text.slice(0, 100))
      if (SHOTS) await page.screenshot({ path: join(SHOTS, `${engine}-${result}-${locale.slice(0, 2)}-${theme}-${width}.png`), fullPage: true })

      if (result === 'many' && width === 800) {
        const before = await frame.evaluate(() => document.querySelector('.grid').scrollLeft)
        await frame.click('.head .nav button:last-child')
        await page.waitForTimeout(700)
        const after = await frame.evaluate(() => document.querySelector('.grid').scrollLeft)
        check(`${tag} · more cards than fit: the row slides, and “next” moves it`, seen.slides && after > before + 100, `${before} → ${after}`)
      }
      if (result === 'search' && locale === 'zh-CN') {
        await frame.click('a.card')
        await page.waitForTimeout(300)
        const opened = (await page.evaluate(() => window.__log)).filter((l) => l.kind === 'open-link').pop()?.detail?.url
        check(`${tag} · a click asks the host to open the listing’s page on Stayloop; the frame itself goes nowhere`, opened === seen.firstHref && /^https:\/\/www\.stayloop\.ai\/listings/.test(opened ?? '') && page.frames().length === 2, opened)
        await page.evaluate(() => window.__flip({ locale: 'en-US', theme: 'dark' }))
        await page.waitForTimeout(400)
        const now = await frame.evaluate(() => ({ lang: document.documentElement.lang, theme: document.documentElement.getAttribute('data-theme'), head: document.querySelector('.head').innerText }))
        check(`${tag} · the host changes language and theme mid-way: the view follows`, now.lang === 'en' && now.theme === 'dark' && /Homes on Stayloop/.test(now.head), JSON.stringify(now))
      }
      if (result === 'nometa') check(`${tag} · a result with no cards: one link to Stayloop and nothing else`, seen.cards === 0 && /Open on Stayloop/.test(seen.text) && seen.height < 60, seen.text)
      if (result === 'empty') check(`${tag} · no homes: says so`, seen.cards === 0 && /没有符合这些条件的房源/.test(seen.text), seen.text)
    } catch (e) {
      check(tag, false, String(e.message).slice(0, 200) + (noise.length ? ' | ' + noise.join(' | ') : ''))
    }
    await ctx.close()
  }
  await browser.close()
}
console.log(failed ? `\n${failed} FAILED` : `\nall passed${SHOTS ? ` — screenshots in ${SHOTS}` : ''}`)
process.exit(failed ? 1 : 0)
