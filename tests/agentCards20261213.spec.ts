// 房源卡在连接的 agent 里显示 (2026-12-13 · user: 「stayloop里房源卡都需要可以在mcp连接的agent里显示」).
//
// The two listing tools of the personal endpoint (search_listings, list_listings) also hand their
// result to a view — an MCP Apps HTML resource — that draws Stayloop's listing card inside the
// agent's own product. This file pins what must stay true:
//   · protocol: the view is named on the tool, served by resources/read in both eras, announced in
//     the capabilities; with the switch off none of it exists and the endpoint is what it was;
//   · the model's text never grows: cards ride in `_meta`, beside the answer;
//   · a card says only what the tool's own answer says, plus one photo — withheld addresses stay
//     withheld, a home a registered agent lists names the brokerage, a test listing is labelled,
//     never an outside-site listing;
//   · the photo is an address of ours: public listings to anyone, everything else only signed;
//     the bytes must be an image by their bytes;
//   · the view loads nothing from anywhere, parses nothing a person typed as markup, opens only
//     Stayloop links — and keeps the measurements of the card on the site.
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { parseLinkConfig } from '@/lib/agentLink/config'
import { CARD_PHOTO_PATH, CARD_PHOTO_TTL_MS, cardPhotoUrl, ownerPhotoToken, ownerPhotoTokenValid } from '@/lib/agentLink/cardPhoto'
import { ADDRESS_WITHHELD, CARDS, CARDS_META_KEY, MAX_CARDS, catalogueCard, cataloguePayload, countLine, ownCard, ownPayload, ownWhyNot, type ListingCardsPayload, type OwnListingForCard } from '@/lib/agentLink/listingCards'
import { LISTING_CARDS_URI, LISTING_CARDS_VIEW, listingCardsHtml } from '@/lib/agentLink/listingCardsView'
import { searchPublicListings } from '@/lib/agentLink/publicListings'
import { CARD_TOOL_META, CARD_TOOL_NAMES, callPersonalTool, personalSurface } from '@/lib/agentLink/tools'
import { CARD_PHOTO_MAX_BYTES, decodeDataImage, fetchPhoto, sniffImageType } from '@/lib/listings/cardPhotoServer'
import { TEST_LISTING_LABEL } from '@/lib/listingVisibility'
import { MCP_APP_MIME, MCP_UI_EXTENSION, uiToolMeta } from '@/lib/mcp/apps'
import { clientFacts, clientLine, logClient, onHandshakeFirstList } from '@/lib/mcp/clientSaid'
import { capabilitiesOf, handleMcpBody, JSONRPC, MCP_META, type JsonRpcResponse, type McpHttpMeta, type McpSurface } from '@/lib/mcp/jsonrpc'

// jsdom ships no type declarations; the two things used here are declared by hand
type Win = Window & typeof globalThis
type JsdomOptions = { runScripts?: 'dangerously'; pretendToBeVisual?: boolean; beforeParse?: (w: Win) => void }
const { JSDOM } = createRequire(import.meta.url)('jsdom') as { JSDOM: new (html?: string, options?: JsdomOptions) => { window: Win } }

const src = (p: string) => readFileSync(join(process.cwd(), p), 'utf8')
const ctx = { sb: null }
const SESSION = { linkId: 'l', userId: 'u', clientName: 'x', clientHost: 'h', verified: false, scopes: ['stayloop'] }
const one = (r: { body: unknown }) => r.body as JsonRpcResponse & { result?: Record<string, unknown>; error?: { code: number; message: string } }
const legacy = (method: string, params?: unknown) => JSON.stringify({ jsonrpc: '2.0', id: 1, method, ...(params === undefined ? {} : { params }) })
const meta = () => ({ [MCP_META.protocolVersion]: '2026-07-28', [MCP_META.clientInfo]: { name: 'spec', version: '0' }, [MCP_META.clientCapabilities]: {} })
const modern = (method: string, params: Record<string, unknown> = {}) => JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: { ...params, _meta: meta() } })
const hdr = (method: string, name: string | null = null): McpHttpMeta => ({ protocolVersion: '2026-07-28', method, name })
const withCards = () => personalSurface({} as never, SESSION, ctx, { cards: true })
const without = () => personalSurface({} as never, SESSION, ctx)

/** A database stub: every query on `listings` resolves to these rows, whatever the filters. */
function fakeAdmin(rows: Record<string, unknown>[]) {
  const seen: string[] = []
  const chain = (table: string): unknown => new Proxy(function () { /* callable */ }, {
    get(_t, prop) {
      if (prop === 'then') return (res: (v: unknown) => void) => res(table === 'listings' ? { data: rows, error: null, count: rows.length } : { data: null, error: null })
      return (...args: unknown[]) => { seen.push(`${table}.${String(prop)}(${args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(',')})`); return chain(table) }
    },
  })
  return { client: { from: (t: string) => chain(t), rpc: () => chain('rpc') } as never, seen }
}

const ROW = {
  id: '11111111-1111-4111-8111-111111111111', slug: '12-maple-st-toronto', address: '12 Maple St', unit: '4B', city: 'Toronto', province: 'ON',
  monthly_rent: 2450, bedrooms: 2, bathrooms: 1, sqft: 780, neighborhood: 'Annex', pet_policy: null, pets_allowed: null, property_type: 'condo',
  created_at: '2026-12-01T00:00:00Z', images: ['https://photos.landlord.example/a.jpg', 'https://photos.landlord.example/b.jpg'], available_date: null, has_den: false,
  brokerage: null, display_address: true, is_test: false, listed_by: null,
}
const NOW = new Date('2026-12-13T12:00:00Z')

describe('protocol: a tool names its view, the endpoint serves it — only when the switch is on', () => {
  it('the switch is one key, and only an explicit true opens it', () => {
    expect(parseLinkConfig({ enabled: true, audience: 'test', cards: true }).cards).toBe(true)
    for (const v of [undefined, null, 'true', 1, {}, false]) expect(parseLinkConfig({ enabled: true, audience: 'all', cards: v }).cards).toBe(false)
    expect(src('app/api/mcp/me/route.ts')).toContain('const { cards, handshakeFirst } = await loadLinkConfig(admin)')
  })

  it('off: the endpoint is exactly what it was — no view, no resources, nothing on a tool, the same instructions', async () => {
    const s = without()
    expect(s.resources).toBeUndefined()
    expect(s.tools.every((t) => !('_meta' in t))).toBe(true)
    expect(capabilitiesOf(s)).toEqual({ tools: {} })
    expect(s.instructions).not.toMatch(/MCP Apps|listing card/)
    expect(one(await handleMcpBody(legacy('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'c', version: '0' } }), ctx, s)).result?.capabilities).toEqual({ tools: {} })
    for (const m of ['resources/list', 'resources/read', 'resources/templates/list']) {
      expect(one(await handleMcpBody(legacy(m, { uri: LISTING_CARDS_URI }), ctx, s)).error?.code, m).toBe(JSONRPC.METHOD_NOT_FOUND)
      const r = await handleMcpBody(modern(m, { uri: LISTING_CARDS_URI }), ctx, s, hdr(m, LISTING_CARDS_URI))
      expect([r.status, one(r).error?.code], m).toEqual([404, JSONRPC.METHOD_NOT_FOUND])
    }
  })

  it('the public endpoint has no views at all', async () => {
    expect(one(await handleMcpBody(legacy('resources/list'), ctx)).error?.code).toBe(JSONRPC.METHOD_NOT_FOUND)
    expect(one(await handleMcpBody(legacy('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'c', version: '0' } }), ctx)).result?.capabilities).toEqual({ tools: {} })
    expect(src('app/api/mcp/route.ts')).not.toMatch(/resources|listingCards/)
  })

  it('on: exactly the two listing tools name the view — in the standard spelling, the one it replaced, and the one ChatGPT and Grok still read', () => {
    const s = withCards()
    const named = s.tools.filter((t) => t._meta)
    expect(named.map((t) => t.name).sort()).toEqual([...CARD_TOOL_NAMES].sort())
    expect([...CARD_TOOL_NAMES]).toEqual(['search_listings', 'list_listings'])
    for (const t of named) {
      expect(t._meta).toEqual({ ui: { resourceUri: LISTING_CARDS_URI }, 'ui/resourceUri': LISTING_CARDS_URI, 'openai/outputTemplate': LISTING_CARDS_URI })
      // reads only: a view never does anything for the account
      expect(t.annotations.readOnlyHint, t.name).toBe(true)
    }
    expect(CARD_TOOL_META).toMatchObject(uiToolMeta(LISTING_CARDS_URI))
    expect(LISTING_CARDS_URI).toMatch(/^ui:\/\/stayloop\/listing-cards-v\d+\.html$/)
    // nothing about the tools themselves changed
    const plain = without().tools
    expect(s.tools.map(({ _meta, ...t }) => { void _meta; return t })).toEqual(plain)
    // the sentence about cards goes only to a caller that said it draws views (codeReview20261227): to any other, the instructions are the plain ones
    expect(s.instructions).toBe(without().instructions)
    const drawing = personalSurface({} as never, SESSION, ctx, { cards: true, drawsViews: true }).instructions
    expect(drawing.startsWith(without().instructions)).toBe(true)
    expect(drawing).toMatch(/list the homes in text as before/)
  })

  it('on: both eras announce resources and the views extension', async () => {
    const s = withCards()
    const want = { tools: {}, resources: {}, extensions: { [MCP_UI_EXTENSION]: {} } }
    expect(MCP_UI_EXTENSION).toBe('io.modelcontextprotocol/ui')
    expect(one(await handleMcpBody(legacy('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'c', version: '0' } }), ctx, s)).result?.capabilities).toEqual(want)
    expect(one(await handleMcpBody(modern('server/discover'), ctx, s, hdr('server/discover'))).result?.capabilities).toEqual(want)
  })

  it('on: the handshake revisions — list, read, templates; a view we do not have is -32002', async () => {
    const s = withCards()
    const list = one(await handleMcpBody(legacy('resources/list'), ctx, s)).result as { resources: Record<string, unknown>[] }
    expect(list.resources).toEqual([{ uri: LISTING_CARDS_URI, name: 'stayloop-listing-cards', title: expect.any(String), description: expect.any(String), mimeType: MCP_APP_MIME }])
    expect(one(await handleMcpBody(legacy('resources/templates/list'), ctx, s)).result).toEqual({ resourceTemplates: [] })
    const read = one(await handleMcpBody(legacy('resources/read', { uri: LISTING_CARDS_URI }), ctx, s)).result as { contents: Record<string, unknown>[] }
    expect(read.contents).toHaveLength(1)
    expect(read.contents[0]).toMatchObject({ uri: LISTING_CARDS_URI, mimeType: 'text/html;profile=mcp-app' })
    expect(String(read.contents[0].text)).toBe(listingCardsHtml())
    for (const uri of ['ui://stayloop/other.html', 'https://www.stayloop.ai/', '', 7, null]) {
      expect(one(await handleMcpBody(legacy('resources/read', { uri }), ctx, s)).error?.code, String(uri)).toBe(JSONRPC.RESOURCE_NOT_FOUND)
    }
    expect(JSONRPC.RESOURCE_NOT_FOUND).toBe(-32002)
  })

  it('on: 2026-07-28 — complete, private, cacheable; the read needs its Mcp-Name header; a view we do not have is Invalid Params', async () => {
    const s = withCards()
    const read = await handleMcpBody(modern('resources/read', { uri: LISTING_CARDS_URI }), ctx, s, hdr('resources/read', LISTING_CARDS_URI))
    expect(read.status).toBe(200)
    expect(one(read).result).toMatchObject({ resultType: 'complete', cacheScope: 'private', ttlMs: expect.any(Number) })
    expect((one(read).result as { contents: { text: string }[] }).contents[0].text).toBe(listingCardsHtml())
    const list = one(await handleMcpBody(modern('resources/list'), ctx, s, hdr('resources/list'))).result as Record<string, unknown>
    expect(list).toMatchObject({ resultType: 'complete', cacheScope: 'private' })
    expect((list.resources as unknown[]).length).toBe(1)
    const noName = await handleMcpBody(modern('resources/read', { uri: LISTING_CARDS_URI }), ctx, s, hdr('resources/read'))
    expect([noName.status, one(noName).error?.code]).toEqual([400, JSONRPC.HEADER_MISMATCH])
    const wrongName = await handleMcpBody(modern('resources/read', { uri: LISTING_CARDS_URI }), ctx, s, hdr('resources/read', 'ui://stayloop/other.html'))
    expect([wrongName.status, one(wrongName).error?.code]).toEqual([400, JSONRPC.HEADER_MISMATCH])
    const missing = await handleMcpBody(modern('resources/read', { uri: 'ui://stayloop/other.html' }), ctx, s, hdr('resources/read', 'ui://stayloop/other.html'))
    expect([missing.status, one(missing).error?.code]).toEqual([200, JSONRPC.INVALID_PARAMS])
  })

  it('the resource asks its host for one thing: pictures from our own origin', () => {
    const read = LISTING_CARDS_VIEW
    expect(read.csp?.()).toEqual({ resourceDomains: ['https://www.stayloop.ai'] })
    // no fixed sandbox origin: Claude and ChatGPT each want their own there, and show an error for another's
    expect(src('lib/mcp/apps.ts')).not.toMatch(/domain:/)
    expect(src('lib/agentLink/listingCardsView.ts')).not.toMatch(/connectDomains|frameDomains|permissions/)
  })
})

describe('the model’s text never grows: cards ride beside the answer', () => {
  it('a read hands its cards over under a symbol, which JSON leaves out', async () => {
    const f = fakeAdmin([ROW, { ...ROW, id: '22222222-2222-4222-8222-222222222222', slug: 'b' }])
    const out = await searchPublicListings(f.client, {}, NOW)
    expect((out as Record<symbol, unknown>)[CARDS]).toMatchObject({ v: 1, kind: 'catalogue' })
    expect(JSON.stringify(out)).not.toMatch(/card-photo|stayloop\/cards|"cards"/)
    expect(Object.keys(out)).not.toContain('cards')
  })

  it('with cards on, the result carries them in _meta — and content and structuredContent are byte for byte what they are with cards off', async () => {
    const f = fakeAdmin([ROW])
    const on = await callPersonalTool('search_listings', {}, f.client, SESSION, { cards: true })
    const off = await callPersonalTool('search_listings', {}, f.client, SESSION)
    expect(off._meta).toBeUndefined()
    expect(JSON.stringify({ ...on, _meta: undefined })).toBe(JSON.stringify(off))
    const p = on._meta?.[CARDS_META_KEY] as ListingCardsPayload
    expect(CARDS_META_KEY).toBe('stayloop/cards')
    expect(p.cards).toHaveLength(1)
    expect(on.content[0].text).not.toContain('card-photo')
    // what goes over the wire
    const wire = JSON.parse(JSON.stringify(on))
    expect(Object.keys(wire).sort()).toEqual(['_meta', 'content', 'structuredContent'])
    expect(JSON.stringify(wire.structuredContent)).not.toContain('card-photo')
  })

  it('a tool that is not a listing tool never gets a _meta, cards on or not; a refused call carries none', async () => {
    const f = fakeAdmin([ROW])
    const refused = await callPersonalTool('search_listings', { limit: 'ten' }, f.client, SESSION, { cards: true })
    expect(refused.isError).toBe(true)
    expect(refused._meta).toBeUndefined()
    expect(src('lib/agentLink/tools.ts')).toContain('opts.cards === true && hasCards(name)')
  })
})

describe('what a card says', () => {
  it('a public card: the site’s own words, one photo address of ours, never the landlord’s', () => {
    const c = catalogueCard(ROW, NOW)
    expect(c.href).toBe('https://www.stayloop.ai/listings/12-maple-st-toronto')
    expect(c.image).toBe(`https://www.stayloop.ai${CARD_PHOTO_PATH}/${ROW.id}`)
    expect(c.photos).toBe(2)
    expect(c.price).toBe(2450)
    expect(c.zh.title).toBe(c.en.title)
    expect(c.zh.title).toContain('12 Maple St')
    expect(c.zh.source).toEqual({ lead: '房东直租 · ', strong: 'Stayloop' })
    expect(c.en.source).toEqual({ lead: 'Direct from landlord · ', strong: 'Stayloop' })
    expect(c.zh.size.map((s) => s.key)).toEqual(['bed', 'bath', 'sqft'])
    expect(JSON.stringify(c)).not.toContain('landlord.example')
    // each half holds one language
    expect(JSON.stringify(c.en)).not.toMatch(/[一-鿿]/)
    expect(c.zh.per).toBe('/月')
    expect(c.en.per).toBe('/mo')
  })

  it('a withheld address stays withheld — the street is nowhere in the card', () => {
    const c = catalogueCard({ ...ROW, display_address: false, address: '99 Secret Rd', unit: 'PH1' }, NOW)
    expect(c.zh.title).toBe(ADDRESS_WITHHELD.zh)
    expect(c.en.title).toBe(ADDRESS_WITHHELD.en)
    expect(JSON.stringify(c)).not.toMatch(/Secret|PH1/)
    // the same sentence as the card on /listings
    expect(src('app/listings/page.tsx')).toContain(ADDRESS_WITHHELD.zh)
    expect(src('app/listings/page.tsx')).toContain(ADDRESS_WITHHELD.en)
  })

  it('a home a registered agent lists: the registered name, then the brokerage in the stronger weight (O. Reg. 567/05 s.12.1) — never “direct from landlord”', () => {
    const listed_by = { kind: 'agent', name: 'Jordan Lee', category: 'salesperson', brokerage: 'Maple Realty Inc., Brokerage', reco_number: '1234567', slug: null }
    const c = catalogueCard({ ...ROW, listed_by }, NOW)
    if (c.zh.source?.strong === 'Stayloop') {
      // parseListedBy accepts only the complete credit the database writes; if this shape is not it, the pin below would be vacuous
      throw new Error('fixture is not a complete listed_by credit — update it to what guard_listing_representation writes')
    }
    expect(c.zh.source?.strong).toBe('Maple Realty Inc., Brokerage')
    expect(c.zh.source?.lead).toContain('Jordan Lee')
    expect(c.zh.source?.lead).toMatch(/^经纪挂牌 · /)
    expect(c.en.source?.lead).toMatch(/^Listed by /)
    expect(JSON.stringify(c)).not.toMatch(/房东直租|Direct from landlord|representation_id/)
    // the same three wordings as the card on /listings
    for (const w of ['经纪挂牌 · ', 'Listed by ', '房东直租 · ', 'Direct from landlord · ']) expect(src('app/listings/page.tsx'), w).toContain(w)
  })

  it('a test listing is labelled, with the site’s label', () => {
    const c = catalogueCard({ ...ROW, is_test: true }, NOW)
    expect(c.zh.test).toBe(TEST_LISTING_LABEL.zh)
    expect(c.en.test).toBe(TEST_LISTING_LABEL.en)
    expect(catalogueCard(ROW, NOW).zh.test).toBeNull()
  })

  it('a result carries ten cards at most and says of how many', () => {
    const rows = Array.from({ length: 14 }, (_, i) => ({ ...ROW, id: `00000000-0000-4000-8000-0000000000${String(i).padStart(2, '0')}` }))
    const p = cataloguePayload(rows, 42, NOW)
    expect(MAX_CARDS).toBe(10)
    expect(p.cards).toHaveLength(10)
    expect(p.total).toBe(42)
    expect(p.count).toEqual({ zh: '显示 10 套，共 42 套', en: '10 of 42' })
    expect(countLine(3, 3)).toEqual({ zh: '3 套', en: '3 homes' })
    expect(countLine(1, 1).en).toBe('1 home')
    expect(countLine(0, 0)).toEqual({ zh: '', en: '' })
    expect(p.more.href).toBe('https://www.stayloop.ai/listings')
    // well under the size at which a host stops drawing a result
    expect(JSON.stringify(p).length).toBeLessThan(40_000)
  })

  it('the account’s own listing: where it stands, in the same three checks as list_listings; its photo always at the signed address', () => {
    const own: OwnListingForCard = { id: ROW.id, address: '12 Maple St', unit: '4B', city: 'Toronto', monthly_rent: 2450, bedrooms: 2, bathrooms: 1, available_date: null, public: false, active: false, verification: 'pending', photos: 0, client_name: null, is_test: false, link: 'https://www.stayloop.ai/dashboard/listings/x/edit' }
    expect(ownWhyNot(own, 'zh')).toEqual(['已下架', '没有照片', '等 Stayloop 核验'])
    expect(ownWhyNot({ active: true, photos: 3, verification: 'rejected' }, 'en')).toEqual(['Review not passed'])
    expect(ownWhyNot({ active: true, photos: 3, verification: 'verified' }, 'zh')).toEqual([])
    const none = ownCard(own, 'tok')
    expect(none.image).toBeNull()
    expect(none.zh.badge).toEqual({ text: '未公开', tone: 'wait' })
    expect(none.zh.note).toBe('已下架 · 没有照片 · 等 Stayloop 核验')
    const hidden = ownCard({ ...own, photos: 4 }, '1799999999.' + 'a'.repeat(32))
    expect(hidden.image).toBe(`https://www.stayloop.ai${CARD_PHOTO_PATH}/${ROW.id}?t=1799999999.${'a'.repeat(32)}`)
    const pub = ownCard({ ...own, public: true, active: true, verification: 'verified', photos: 4 }, 'tok')
    expect(pub.image).toBe(`https://www.stayloop.ai${CARD_PHOTO_PATH}/${ROW.id}?t=tok`)
    expect(pub.zh.badge).toEqual({ text: '公开展示中', tone: 'ok' })
    expect(pub.zh.note).toBeNull()
    const forClient = ownCard({ ...own, client_name: 'Pat Client' }, null)
    expect(forClient.zh.source).toEqual({ lead: '替房东客户挂牌 · ', strong: 'Pat Client' })
    expect(ownPayload([pub], 1).more.href).toBe('https://www.stayloop.ai/dashboard')
    // only the first ten get a card, and so a signed address
    expect(src('lib/agentLink/read.ts')).toContain('rows.slice(0, MAX_CARDS).map(async')
    expect(src('lib/agentLink/read.ts')).toContain('}, await ownerPhotoToken(String(l.id)))')
  })

  it('never an outside-site listing, and never a tool that acts', () => {
    for (const f of ['lib/agentLink/listingCards.ts', 'lib/agentLink/listingCardsView.ts', 'lib/agentLink/cardPhoto.ts', 'lib/listings/cardPhotoServer.ts', 'app/api/listings/card-photo/[id]/route.ts']) {
      expect(src(f), f).not.toMatch(/externalRentals|externalConfig|readExternal|realtor\.ca|kijiji|rentals\.ca/i)
    }
  })
})

describe('the catalogue’s rules are written once, and the photo address asks them', () => {
  const mine = src('lib/agentLink/publicListings.ts')
  it('one query builder: the search and the photo check both start from it', () => {
    expect(mine.match(/\.from\('listings'\)/g)).toHaveLength(1)
    expect(mine).toContain('let q = catalogue(admin, COLUMNS, now, true)')
    expect(mine).toMatch(/await catalogue\(admin, withImages \? 'id,updated_at,images' : 'id,updated_at', now\)\.eq\('id', id\)\.maybeSingle\(\)/)
    const body = mine.slice(mine.indexOf('function catalogue('), mine.indexOf('export async function catalogueListing'))
    for (const rule of [".eq('is_active', true)", ".eq('display_internet', true)", '.or(LISTING_VISIBILITY_OR)', "feed_updated_at.is.null,feed_updated_at.gt.", ".neq('source', 'realtor')"]) expect(body, rule).toContain(rule)
  })

  it('the endpoint: allowed or not is decided before the cache, on every request; signed or public, nothing else', () => {
    const r = src('app/api/listings/card-photo/[id]/route.ts')
    expect(r).toContain('signed ? tokenedListing(admin, id, withImages) : catalogueListing(admin, id, withImages)')
    expect(r.indexOf('const listing = await find(false)')).toBeGreaterThan(0)
    expect(r.indexOf('const listing = await find(false)')).toBeLessThan(r.indexOf('cache.match(key)'))
    expect(r.indexOf('if (!listing) return nothing(404)')).toBeLessThan(r.indexOf('cache.match(key)'))
    // the cost is limited where the cost is — after a cache miss — and fails open
    expect(r.indexOf('cache.match(key)')).toBeLessThan(r.indexOf('underCostLimits('))
    // a failure is never remembered; only real bytes go to the edge
    expect(r.indexOf('if (!loaded) return nothing(502)')).toBeLessThan(r.indexOf('cache.put('))
    // it reads no session: no cookie, no Authorization header (the code, not the comments that say so)
    const code = r.split('\n').filter((line) => !line.trim().startsWith('//')).join('\n')
    expect(code).not.toMatch(/cookie|authorization|callerOf|getUser/i)
    expect(r).toContain("'Cross-Origin-Resource-Policy': 'cross-origin'")
    expect(r).toContain("`${signed ? 'private' : 'public'}, max-age=${BROWSER_SECONDS}`")
    expect(r).toContain("\"default-src 'none'; sandbox\"")
    expect(r).not.toContain("runtime = 'edge'")
    // a signed address still never serves a deleted listing or a Realtor row
    expect(src('lib/listings/cardPhotoServer.ts')).toContain("if (row.source === 'realtor' || row.status === 'archived') return null")
  })
})

describe('the signed address of a listing that is not public', () => {
  const ID = '11111111-1111-4111-8111-111111111111'
  const OTHER = '22222222-2222-4222-8222-222222222222'
  const T0 = Date.parse('2026-12-13T15:00:00Z')

  it('names one listing and an expiry; anything else about it is refused', async () => {
    const t = (await ownerPhotoToken(ID, T0, 'secret'))!
    expect(t).toMatch(/^\d{10}\.[A-Za-z0-9_-]{32}$/)
    expect(await ownerPhotoTokenValid(ID, t, T0, 'secret')).toBe(true)
    expect(await ownerPhotoTokenValid(ID.toUpperCase(), t, T0, 'secret')).toBe(true)
    expect(await ownerPhotoTokenValid(OTHER, t, T0, 'secret')).toBe(false)
    expect(await ownerPhotoTokenValid(ID, t, T0, 'another secret')).toBe(false)
    expect(await ownerPhotoTokenValid(ID, t, T0 + CARD_PHOTO_TTL_MS + 1000, 'secret')).toBe(false)
    const [exp, sig] = t.split('.')
    expect(await ownerPhotoTokenValid(ID, `${Number(exp) + 86400}.${sig}`, T0, 'secret')).toBe(false)
    expect(await ownerPhotoTokenValid(ID, `${exp}.${sig.slice(0, 31)}${sig[31] === 'A' ? 'B' : 'A'}`, T0, 'secret')).toBe(false)
    for (const junk of [null, undefined, '', 'x', `${exp}.`, `${exp}.${sig}x`, `9999999999999.${sig}`, 12, {}]) expect(await ownerPhotoTokenValid(ID, junk, T0, 'secret'), String(junk)).toBe(false)
  })

  it('no secret, no address; and the same address all day, so a browser that has the photo keeps it', async () => {
    expect(await ownerPhotoToken(ID, T0, undefined)).toBeNull()
    expect(await ownerPhotoTokenValid(ID, 'anything', T0, undefined)).toBe(false)
    expect(await ownerPhotoToken(ID, T0, 'secret')).toBe(await ownerPhotoToken(ID, T0 + 3 * 3600_000, 'secret'))
    expect(await ownerPhotoToken(ID, T0, 'secret')).not.toBe(await ownerPhotoToken(ID, T0 + 24 * 3600_000, 'secret'))
    expect(CARD_PHOTO_TTL_MS).toBe(7 * 24 * 3600_000)
    expect(cardPhotoUrl(ID)).toBe(`https://www.stayloop.ai/api/listings/card-photo/${ID}`)
    // the signing key is derived from the server secret, never the secret itself, and never leaves the server
    expect(src('lib/agentLink/cardPhoto.ts')).toContain('enc.encode(`${LABEL}:${secret}`)')
    expect(src('lib/agentLink/cardPhoto.ts')).not.toMatch(/NEXT_PUBLIC_/)
  })
})

describe('a photo is an image by its bytes', () => {
  const bytes = (...xs: (number | string)[]) => new Uint8Array(xs.flatMap((x) => (typeof x === 'number' ? [x] : Array.from(x, (ch) => ch.charCodeAt(0)))))
  const pad = (b: Uint8Array, n = 64) => { const out = new Uint8Array(Math.max(n, b.length)); out.set(b); return out }
  const JPEG = pad(bytes(0xff, 0xd8, 0xff, 0xe0))
  const PNG = pad(bytes(0x89, 'PNG', 0x0d, 0x0a, 0x1a, 0x0a))
  const b64 = (b: Uint8Array) => Buffer.from(b).toString('base64')
  const reply = (body: Uint8Array | string, headers: Record<string, string> = {}, status = 200) => new Response(body as BodyInit, { status, headers })

  it('five raster formats, and nothing that is a document', () => {
    expect(sniffImageType(JPEG)).toBe('image/jpeg')
    expect(sniffImageType(PNG)).toBe('image/png')
    expect(sniffImageType(pad(bytes('GIF89a')))).toBe('image/gif')
    expect(sniffImageType(pad(bytes('RIFF', 0, 0, 0, 0, 'WEBP')))).toBe('image/webp')
    expect(sniffImageType(pad(bytes(0, 0, 0, 0x1c, 'ftypavif')))).toBe('image/avif')
    for (const doc of ['<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>', '<!doctype html><script>alert(1)</script>', '<?xml version="1.0"?><svg/>', 'GIF8', '']) {
      expect(sniffImageType(pad(bytes(doc), doc.length)), doc).toBeNull()
    }
  })

  it('an inline photo is decoded and checked the same way: the label on a data: URL proves nothing', () => {
    expect(decodeDataImage(`data:image/png;base64,${b64(PNG)}`)).toMatchObject({ type: 'image/png' })
    // labelled jpeg, really a png: served as what it is
    expect(decodeDataImage(`data:image/jpeg;base64,${b64(PNG)}`)?.type).toBe('image/png')
    expect(decodeDataImage(`data:image/png;base64,${b64(bytes('<!doctype html><script>alert(1)</script>'.padEnd(64)))}`)).toBeNull()
    expect(decodeDataImage(`data:image/svg+xml;base64,${b64(bytes('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>'.padEnd(64)))}`)).toBeNull()
    expect(decodeDataImage('data:image/svg+xml,<svg/>')).toBeNull()
    expect(decodeDataImage('data:text/html;base64,PGI+')).toBeNull()
    expect(decodeDataImage('data:image/png;base64,@@@not base64@@@')).toBeNull()
    expect(decodeDataImage(`data:image/png;base64,${'A'.repeat(Math.ceil(CARD_PHOTO_MAX_BYTES / 3) * 4 + 100)}`)).toBeNull()
  })

  it('a landlord’s address is fetched like any address a user gave us: public https only, every redirect re-checked', async () => {
    const calls: string[] = []
    const fetcher = (async (url: string) => { calls.push(String(url)); return reply(JPEG, { 'content-type': 'text/plain' }) }) as unknown as typeof fetch
    // what the other server calls it does not matter; the bytes do
    expect((await fetchPhoto('https://photos.landlord.example/a.jpg', fetcher))?.type).toBe('image/jpeg')
    // an old http:// address is asked over https, or not at all
    await fetchPhoto('http://photos.landlord.example/b.jpg', fetcher)
    expect(calls).toEqual(['https://photos.landlord.example/a.jpg', 'https://photos.landlord.example/b.jpg'])
    calls.length = 0
    for (const inside of ['https://127.0.0.1/x.jpg', 'https://169.254.169.254/latest/meta-data', 'https://localhost/x.jpg', 'https://10.0.0.8/x.jpg', 'ftp://photos.landlord.example/a.jpg', 'file:///etc/passwd', 'javascript:alert(1)']) {
      expect(await fetchPhoto(inside, fetcher), inside).toBeNull()
    }
    expect(calls).toEqual([])
    const hop = (async (url: string) => (String(url).includes('landlord') ? new Response(null, { status: 302, headers: { location: 'https://169.254.169.254/x' } }) : reply(JPEG))) as unknown as typeof fetch
    expect(await fetchPhoto('https://photos.landlord.example/a.jpg', hop)).toBeNull()
  })

  it('not an image, an error, too large, or a server that throws → no photo', async () => {
    const f = (r: () => Response | Promise<Response>) => (async () => r()) as unknown as typeof fetch
    expect(await fetchPhoto('https://photos.landlord.example/a', f(() => reply('<!doctype html><title>Sign in</title>'.padEnd(80), { 'content-type': 'image/jpeg' })))).toBeNull()
    expect(await fetchPhoto('https://photos.landlord.example/a', f(() => reply('<svg xmlns="http://www.w3.org/2000/svg"/>'.padEnd(80), { 'content-type': 'image/svg+xml' })))).toBeNull()
    expect(await fetchPhoto('https://photos.landlord.example/a', f(() => reply(JPEG, {}, 404)))).toBeNull()
    expect(await fetchPhoto('https://photos.landlord.example/a', f(() => reply(JPEG, { 'content-length': String(CARD_PHOTO_MAX_BYTES + 1) })))).toBeNull()
    const big = new Uint8Array(CARD_PHOTO_MAX_BYTES + 10); big.set(JPEG)
    expect(await fetchPhoto('https://photos.landlord.example/a', f(() => reply(big)))).toBeNull()
    expect(await fetchPhoto('https://photos.landlord.example/a', f(() => { throw new Error('boom') }))).toBeNull()
  })
})

describe('the view: one self-contained document', () => {
  const html = listingCardsHtml()

  it('loads nothing from anywhere and has no way to run a string as code or markup', () => {
    expect(html).toMatch(/^<!doctype html>/i)
    expect(html).not.toMatch(/<script[^>]+src=|<link\b|<iframe|<object|<embed|@import|url\(\s*['"]?https?:|\bfetch\(|XMLHttpRequest|WebSocket|\beval\(|new Function|innerHTML|outerHTML|insertAdjacentHTML|document\.write|localStorage|sessionStorage|document\.cookie/i)
    expect(html.match(/<script>/g)).toHaveLength(1)
    // every placeholder was filled
    expect(html).not.toMatch(/__[A-Z_]+__/)
    expect(html).toContain("var KEY = 'stayloop/cards'")
    expect(html).toContain("var PHOTO_PREFIX = 'https://www.stayloop.ai/api/listings/card-photo/'")
    expect(html).toContain("var LINK_PREFIX = 'https://www.stayloop.ai/'")
    expect(html).toContain("var UI_VERSION = '2026-01-26'")
    expect(listingCardsHtml('http://localhost:3000')).toContain("var PHOTO_PREFIX = 'http://localhost:3000/api/listings/card-photo/'")
    // small enough for every host's limit on a view
    expect(html.length).toBeLessThan(40_000)
  })

  it('speaks the view side of MCP Apps: asks first, says it is ready, then listens — and only to its host', () => {
    for (const m of ['ui/initialize', 'ui/notifications/initialized', 'ui/notifications/tool-result', 'ui/notifications/host-context-changed', 'ui/notifications/size-changed', 'ui/open-link', 'ui/resource-teardown']) expect(html, m).toContain(`'${m}'`)
    expect(html).toContain('if (ev.source !== host) return;')
    expect(html.indexOf("request('ui/initialize'")).toBeLessThan(html.indexOf("notify('ui/notifications/initialized')"))
  })

  it('keeps the measurements of the card on the site (components/listings/ListingCardView.tsx): change one, change the other', () => {
    const card = src('components/listings/ListingCardView.tsx')
    const pairs: [string, string | RegExp][] = [
      ["aspectRatio: '16 / 9'", 'aspect-ratio: 16 / 9'],
      ["border: '1px solid #E8E2D2', borderRadius: 12", /\.card \{[^}]*border: 1px solid #E8E2D2; border-radius: 12px/],
      ["padding: 12, flex: '1 1 auto'", /\.body \{ padding: 12px; flex: 1 1 auto; \}/],
      ["fontSize: 12, color: '#71717A' }} data-testid=\"card-kicker\"", /\.kicker \{ font-size: 12px; color: #71717A; \}/],
      ["fontSize: 15, fontWeight: 700, color: '#1B1B3C', marginTop: 2, lineHeight: 1.3", /\.title \{ font-size: 15px; font-weight: 700; color: #1B1B3C; margin-top: 2px; line-height: 1\.3;/],
      ["columnGap: 8, rowGap: 3, marginTop: 5", /\.row \{[^}]*column-gap: 8px; row-gap: 3px; margin-top: 5px; \}/],
      ["fontSize: 20, fontWeight: 700, letterSpacing: '-0.01em', lineHeight: 1.25", /\.price \{ font-size: 20px; font-weight: 700; letter-spacing: -0\.01em; line-height: 1\.25; \}/],
      ["fontSize: 12, fontWeight: 500, color: '#71717A'", /\.price small \{ font-size: 12px; font-weight: 500; color: #71717A; \}/],
      ["fontSize: 13, color: '#171717', display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', paddingBottom: 3", /\.size \{ font-size: 13px; color: #171717; display: flex; gap: 8px; align-items: center; flex-wrap: wrap; padding-bottom: 3px; \}/],
      ["fontSize: 12.5, color: '#3F3F46', marginTop: 4", /\.facts \{ font-size: 12\.5px; color: #3F3F46; margin-top: 4px; \}/],
      ["borderTop: '1px solid #E8E2D2', padding: '7px 12px', fontSize: 11.5", /\.note \{[^}]*border-top: 1px solid #E8E2D2; padding: 7px 12px; font-size: 11\.5px;/],
      ["background: 'rgba(0,0,0,0.65)', color: '#fff', padding: '3px 8px', borderRadius: 4", /\.count \{[^}]*background: rgba\(0,0,0,0\.65\); color: #fff; padding: 3px 8px; border-radius: 4px;/],
      ["width: 14, height: 14, viewBox: '0 0 24 24'", /\.size svg \{ width: 14px; height: 14px; color: #6B7280; flex: none; \}/],
    ]
    for (const [onSite, inView] of pairs) {
      expect(card, `the site card no longer has: ${onSite}`).toContain(onSite)
      if (typeof inView === 'string') expect(html, inView).toContain(inView)
      else expect(html, String(inView)).toMatch(inView)
    }
    // the three line icons are the same paths
    const paths = (kind: string) => (new RegExp(`kind === '${kind}'\\) return <svg \\{\\.\\.\\.common\\}>(.*?)</svg>`).exec(card)?.[1].match(/d="([^"]+)"/g) ?? []).map((d) => d.slice(3, -1))
    const area = (/return <svg \{\.\.\.common\}><path d="M4 4h16v16H4z" \/>(.*?)<\/svg>/.exec(card) ? ['M4 4h16v16H4z', 'M4 9h5V4M15 20v-5h5'] : [])
    for (const [kind, want] of [['bed', paths('bed')], ['bath', paths('bath')], ['sqft', area]] as const) {
      expect(want.length, kind).toBeGreaterThan(0)
      expect(html, kind).toContain(`${kind}: [${want.map((d) => `'${d}'`).join(', ')}]`)
    }
    // dots up to eight photos, a counter beyond — as on the site
    expect(card).toContain('p.photoCount <= 8')
    expect(html).toContain('if (n > 1 && n <= 8)')
  })
})

// The document, run: a jsdom window stands in for the sandboxed frame, another for its host.
describe('the view, run', () => {
  type Msg = { jsonrpc: string; id?: number; method?: string; params?: Record<string, unknown>; result?: unknown }
  const settle = () => new Promise((r) => setTimeout(r, 15))

  async function mount(hostContext: Record<string, unknown> = { locale: 'zh-CN', theme: 'light' }, capabilities: Record<string, unknown> = { openLinks: {} }) {
    const host = new JSDOM('<!doctype html><body></body>').window
    const got: Msg[] = []
    host.addEventListener('message', (e: MessageEvent) => got.push(e.data as Msg))
    // jsdom has no frame tree to place the document in: the one line that finds the host is pointed at ours
    const page = listingCardsHtml().replace('var host = window.parent;', 'var host = window.__host;')
    expect(page).not.toBe(listingCardsHtml())
    const view = new JSDOM(page, { runScripts: 'dangerously', pretendToBeVisual: true, beforeParse(w) { (w as unknown as { __host: unknown }).__host = host } }).window
    const tell = (data: unknown, source: unknown = host) => view.dispatchEvent(new view.MessageEvent('message', { data, source: source as never }))
    await settle()
    const init = got.find((m) => m.method === 'ui/initialize')!
    return { host, view, got, tell, init, settle, ready: async () => { tell({ jsonrpc: '2.0', id: init.id, result: { protocolVersion: '2026-01-26', hostInfo: { name: 'h', version: '1' }, hostCapabilities: capabilities, hostContext } }); await settle() } }
  }
  const result = (p: ListingCardsPayload | null, extra: Record<string, unknown> = {}) => ({ jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: { content: [{ type: 'text', text: '{}' }], ...(p ? { _meta: { [CARDS_META_KEY]: p } } : {}), ...extra } })
  const payload = (over: Record<string, unknown>[] = [{}]) => cataloguePayload(over.map((o, i) => ({ ...ROW, id: `00000000-0000-4000-8000-00000000000${i}`, ...o })), over.length, NOW)

  it('asks first, announces itself once answered, and draws nothing before a result', async () => {
    const v = await mount()
    expect(v.init.params).toMatchObject({ protocolVersion: '2026-01-26', appInfo: { name: 'stayloop-listing-cards', version: '1' }, appCapabilities: { availableDisplayModes: ['inline'] } })
    expect(v.got.filter((m) => m.method).map((m) => m.method)).toEqual(['ui/initialize'])
    await v.ready()
    expect(v.got.map((m) => m.method)).toEqual(['ui/initialize', 'ui/notifications/initialized'])
    expect(v.view.document.getElementById('root')!.childNodes.length).toBe(0)
  })

  it('draws the cards of a result: words in the host’s language, the photo from our address, the link to the listing’s page', async () => {
    const v = await mount()
    await v.ready()
    v.tell(result(payload([{}, { is_test: true, display_address: false }])))
    await v.settle()
    const d = v.view.document
    expect(d.documentElement.lang).toBe('zh-CN')
    const cards = Array.from(d.querySelectorAll('a.card')) as HTMLAnchorElement[]
    expect(cards).toHaveLength(2)
    expect(cards[0].href).toBe('https://www.stayloop.ai/listings/12-maple-st-toronto')
    expect(cards[0].rel).toBe('noopener noreferrer')
    expect(cards[0].querySelector('.title')!.textContent).toContain('12 Maple St')
    expect(cards[0].querySelector('.price')!.textContent).toBe('$2,450/月')
    expect(cards[0].querySelector('.source')!.textContent).toBe('房东直租 · Stayloop')
    expect(cards[0].querySelector('.source b')!.textContent).toBe('Stayloop')
    expect((cards[0].querySelector('img') as HTMLImageElement).src).toBe('https://www.stayloop.ai/api/listings/card-photo/00000000-0000-4000-8000-000000000000')
    expect(cards[0].querySelectorAll('.dots i')).toHaveLength(2)
    expect(cards[0].querySelectorAll('.size svg')).toHaveLength(3)
    expect(cards[1].querySelector('.title')!.textContent).toBe(ADDRESS_WITHHELD.zh)
    expect(cards[1].querySelector('.test')!.textContent).toBe(TEST_LISTING_LABEL.zh)
    expect(d.querySelector('.head')!.textContent).toContain('Stayloop 上的房源')
    expect((d.querySelector('a.more') as HTMLAnchorElement).href).toBe('https://www.stayloop.ai/listings')
  })

  it('follows the host: English when the host is in English, and again when it changes mid-way', async () => {
    const v = await mount({ locale: 'en-CA', theme: 'dark' })
    await v.ready()
    v.tell(result(payload()))
    await v.settle()
    const d = v.view.document
    expect(d.documentElement.lang).toBe('en')
    expect(d.documentElement.getAttribute('data-theme')).toBe('dark')
    expect(d.querySelector('.price')!.textContent).toBe('$2,450/mo')
    expect(d.getElementById('root')!.textContent).not.toMatch(/[一-鿿]/)
    v.tell({ jsonrpc: '2.0', method: 'ui/notifications/host-context-changed', params: { locale: 'zh-TW', theme: 'light' } })
    await v.settle()
    expect(d.querySelector('.price')!.textContent).toBe('$2,450/月')
    expect(d.documentElement.getAttribute('data-theme')).toBe('light')
  })

  it('what a person typed is text: an address or a client’s name written as markup is shown, never parsed', async () => {
    const v = await mount()
    await v.ready()
    const evil = '<img src=x onerror="window.__pwned=1"><script>window.__pwned=1</script>'
    const p = ownPayload([ownCard({ id: ROW.id, address: evil, unit: null, city: evil, monthly_rent: 1, bedrooms: 1, bathrooms: 1, available_date: null, public: false, active: true, verification: 'pending', photos: 0, client_name: evil, is_test: false, link: 'https://www.stayloop.ai/dashboard/listings/x/edit' }, null)], 1)
    v.tell(result(p))
    await v.settle()
    const d = v.view.document
    expect(d.querySelector('.title')!.textContent).toContain('<img src=x')
    expect(d.querySelector('.source b')!.textContent).toBe(evil)
    expect(d.querySelectorAll('.card img, .card script')).toHaveLength(0)
    expect((v.view as unknown as { __pwned?: number }).__pwned).toBeUndefined()
  })

  it('whatever a payload says: only Stayloop links are links, only our photo address is loaded', async () => {
    const v = await mount()
    await v.ready()
    const p = payload([{}, {}, {}, {}])
    p.cards[0].href = 'https://evil.example/phish'
    p.cards[1].href = 'javascript:alert(1)'
    p.cards[2].href = 'https://www.stayloop.ai.evil.example/x'
    p.cards[0].image = 'https://tracker.example/pixel.gif'
    p.cards[1].image = 'data:image/svg+xml,<svg onload=alert(1)>'
    p.cards[2].image = 'https://www.stayloop.ai.evil.example/api/listings/card-photo/x'
    p.more.href = 'https://evil.example/'
    v.tell(result(p))
    await v.settle()
    const cards = Array.from(v.view.document.querySelectorAll('a.card')) as HTMLAnchorElement[]
    expect(cards.map((c) => c.getAttribute('href'))).toEqual([null, null, null, 'https://www.stayloop.ai/listings/12-maple-st-toronto'])
    expect(cards.map((c) => c.querySelectorAll('img').length)).toEqual([0, 0, 0, 1])
    expect(v.view.document.querySelector('a.more')).toBeNull()
  })

  it('a click asks the host to open the link when the host says it can; otherwise it is an ordinary new-tab link', async () => {
    const v = await mount()
    await v.ready()
    v.tell(result(payload()))
    await v.settle()
    const a = v.view.document.querySelector('a.card') as HTMLAnchorElement
    const click = new v.view.MouseEvent('click', { bubbles: true, cancelable: true })
    a.dispatchEvent(click)
    await v.settle()
    expect(click.defaultPrevented).toBe(true)
    expect(v.got.filter((m) => m.method === 'ui/open-link').map((m) => m.params)).toEqual([{ url: 'https://www.stayloop.ai/listings/12-maple-st-toronto' }])

    const plain = await mount({ locale: 'zh-CN' }, {})
    await plain.ready()
    plain.tell(result(payload()))
    await plain.settle()
    const b = plain.view.document.querySelector('a.card') as HTMLAnchorElement
    const click2 = new plain.view.MouseEvent('click', { bubbles: true, cancelable: true })
    b.dispatchEvent(click2)
    expect(click2.defaultPrevented).toBe(false)
    expect(b.target).toBe('_blank')
    expect(plain.got.some((m) => m.method === 'ui/open-link')).toBe(false)
  })

  it('a result without cards — switched off, or refused — leaves one link to Stayloop; no homes says so', async () => {
    const v = await mount({ locale: 'en-US' })
    await v.ready()
    v.tell(result(null))
    await v.settle()
    const d = v.view.document
    expect(d.querySelectorAll('.card')).toHaveLength(0)
    expect(d.getElementById('root')!.textContent).toBe('Open on Stayloop')
    expect((d.querySelector('a.more') as HTMLAnchorElement).href).toBe('https://www.stayloop.ai/')
    v.tell(result(payload(), { isError: true }))
    await v.settle()
    expect(d.querySelectorAll('.card')).toHaveLength(0)
    v.tell(result(cataloguePayload([], 0, NOW)))
    await v.settle()
    expect(d.getElementById('root')!.textContent).toContain('No homes match these filters.')
  })

  it('a message that is not from its host is not heard; a request it does not know is refused; a teardown is acknowledged', async () => {
    const v = await mount()
    await v.ready()
    const stranger = new JSDOM('').window
    v.tell(result(payload()), stranger)
    await v.settle()
    expect(v.view.document.querySelectorAll('.card')).toHaveLength(0)
    v.tell({ jsonrpc: '2.0', id: 900, method: 'ui/resource-teardown', params: {} })
    v.tell({ jsonrpc: '2.0', id: 901, method: 'tools/call', params: { name: 'send_message' } })
    await v.settle()
    expect(v.got.find((m) => m.id === 900)).toMatchObject({ result: {} })
    expect(v.got.find((m) => m.id === 901)).toMatchObject({ error: { code: -32601 } })
    // and it never asks the host to call a tool, send a message or change what the model sees
    expect(listingCardsHtml()).not.toMatch(/'tools\/call'|'ui\/message'|'ui\/update-model-context'|'sampling\//)
  })
})

describe('the photo address is on the list of things checked after a deploy', () => {
  it('the end-to-end script walks the cards path', () => {
    const e2e = src('scripts/e2e/agent-link-flow.mjs')
    for (const s of ["'resources/read'", 'stayloop/cards', 'card-photo', 'CARDS_OUT', "headers !== 'no-name'"]) expect(e2e, s).toContain(s)
  })
})

// 2026-12-14: Claude took the new tool list and still never asked for the view (user: 「还是没有」).
// Its 2026-07-28 client lists tools and resources, calls the tool, and stops there — the same
// sequence others report on Anthropic's tracker. Two things were added: a line in the Worker's log
// saying what each client says about itself, and a shim that tells a listed caller, at the probe,
// to come in by the handshake — the era its view-drawing client was first shipped for.
describe('a product that has the tool list and still never asks for the view', () => {
  const modernBody = (method: string, params: Record<string, unknown> = {}, about: Record<string, unknown> = {}) =>
    JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: { ...params, _meta: { [MCP_META.protocolVersion]: '2026-07-28', ...about } } })
  const UI = { 'io.modelcontextprotocol/ui': { mimeTypes: ['text/html;profile=mcp-app'] } }

  it('what a client says about itself: its name, the era, whether it draws views — and nothing it was asked to look up', () => {
    const f = clientFacts(modernBody('tools/call', { name: 'search_listings', arguments: { q: 'secret search words', max_rent: 2400 } }, {
      [MCP_META.clientInfo]: { name: 'Anthropic/ClaudeAI', version: '1.0.0' },
      [MCP_META.clientCapabilities]: { roots: {}, extensions: UI },
    }))!
    expect(f).toEqual({ era: 'modern', method: 'tools/call', name: 'search_listings', client: 'Anthropic/ClaudeAI', clientVersion: '1.0.0', protocol: '2026-07-28', caps: ['extensions', 'roots'], extensions: ['io.modelcontextprotocol/ui'], ui: ['text/html;profile=mcp-app'] })
    const line = clientLine(f, { status: 200, shim: 'off', views: 'on', cards: '4' })
    expect(line).toBe('mcp-client era=modern method=tools/call name=search_listings client=Anthropic/ClaudeAI/1.0.0 protocol=2026-07-28 caps=extensions,roots ext=io.modelcontextprotocol/ui ui=text/html;profile=mcp-app status=200 shim=off views=on cards=4')
    expect(line).not.toMatch(/secret|2400/)
    // the tool executor that declares nothing: said, and empty
    const toolbox = clientFacts(modernBody('tools/list', {}, { [MCP_META.clientInfo]: { name: 'Anthropic/Toolbox', version: '1.0.0' }, [MCP_META.clientCapabilities]: {} }))!
    expect(clientLine(toolbox)).toContain('client=Anthropic/Toolbox/1.0.0 protocol=2026-07-28 caps=- ext=- ui=no')
    // a view being read is named
    expect(clientFacts(modernBody('resources/read', { uri: LISTING_CARDS_URI }))!.name).toBe(LISTING_CARDS_URI)
  })

  it('the handshake era: a client introduces itself once, in initialize; later requests say nothing and the line says so', () => {
    const init = clientFacts(JSON.stringify({ jsonrpc: '2.0', id: 0, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: { extensions: UI }, clientInfo: { name: 'claude-ai', version: '0.1.0' } } }))!
    expect(init).toMatchObject({ era: 'handshake', method: 'initialize', client: 'claude-ai', protocol: '2025-11-25', ui: ['text/html;profile=mcp-app'] })
    const later = clientFacts(JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'resources/read', params: { uri: LISTING_CARDS_URI } }))!
    expect(clientLine(later)).toBe(`mcp-client era=handshake method=resources/read name=${LISTING_CARDS_URI} client=? protocol=? caps=? ext=? ui=?`)
    expect(clientFacts('[{"jsonrpc":"2.0","id":1,"method":"ping"},{"jsonrpc":"2.0","id":2,"method":"ping"}]')).toMatchObject({ era: 'batch', method: '2_messages' })
    for (const junk of ['', 'not json', '7', 'null', '"x"']) expect(clientFacts(junk), junk).toBeNull()
  })

  it('a client writes these strings: each is cut to a short run of plain characters, and the line stays one line', () => {
    const f = clientFacts(modernBody('tools/call', { name: 'x'.repeat(500) }, {
      [MCP_META.clientInfo]: { name: 'Evil\r\nmcp-client era=modern client=Anthropic/ClaudeAI "quoted" <b>', version: { toString: 'x' } },
      [MCP_META.clientCapabilities]: { ['a b\nc']: {}, extensions: { 'io.modelcontextprotocol/ui': { mimeTypes: ['text/html\n;x', 7, 'y'.repeat(200)] } } },
    }))!
    expect(f.client).toBe('Evil__mcp-client_era=modern_client=Anthropic/Cla')
    expect(f.clientVersion).toBe('')
    expect(f.name).toBe('x'.repeat(64))
    expect(f.caps).toEqual(['a_b_c', 'extensions'])
    expect(f.ui).toEqual(['text/html_;x', 'y'.repeat(40)])
    const line = clientLine(f, { status: 200, 'odd key\n': 'v\nalue "x"' })
    expect(line).not.toMatch(/[\r\n"<>]/)
    expect(line.split(' ').filter((p) => p.startsWith('era=')).length).toBe(1)
    expect(line.length).toBeLessThan(500)
    // a method that is not a method is cut the same way, and then names nothing
    const odd = clientFacts(modernBody('tools/call\nINJECTED level=error', { name: 'whoami' }))!
    expect([odd.method, odd.name]).toEqual(['tools/call_INJECTED_level=error', ''])
  })

  it('the line is written in one place, from those facts only; the endpoint that holds the token has no logging call of its own', () => {
    const said = src('lib/mcp/clientSaid.ts')
    expect(said.match(/console\.\w+\(/g)).toEqual(['console.log('])
    expect(said).toContain('if (f) console.log(clientLine(f, extra))')
    // it reads the body it is handed and nothing else: no tool arguments, no headers, no token
    expect(said.replace(/^\s*(\/\/|\*|\/\*).*$/gm, '')).not.toMatch(/\.arguments\b|headers|authorization|bearer/i)
    const route = src('app/api/mcp/me/route.ts')
    expect(route).not.toMatch(/console\./)
    expect(route).toContain("logClient(said, { status, shim: shim ? 'handshake-first' : 'off', views: cards ? 'on' : 'off', cards: cardsIn(body) })")
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {})
    try {
      logClient(null, { status: 400 })
      expect(spy).not.toHaveBeenCalled()
      logClient(clientFacts(modernBody('server/discover'))!, { status: 200 })
      expect(spy.mock.calls).toEqual([['mcp-client era=modern method=server/discover name=- client=? protocol=2026-07-28 caps=? ext=? ui=? status=200']])
    } finally { spy.mockRestore() }
  })

  it('the handshake-first list: beginnings of a client name or a User-Agent; empty = nobody; only strings count', () => {
    expect(onHandshakeFirstList([], 'Anthropic/ClaudeAI', 'Claude-User')).toBe(false)
    expect(onHandshakeFirstList(['Anthropic/'], 'Anthropic/ClaudeAI', null)).toBe(true)
    expect(onHandshakeFirstList(['anthropic/'], 'ANTHROPIC/Toolbox', null)).toBe(true)
    expect(onHandshakeFirstList(['Claude-User'], '', 'Claude-User')).toBe(true)
    expect(onHandshakeFirstList(['Claude-User'], '', 'claude-user/1.0 (+https://example.test)')).toBe(true)
    expect(onHandshakeFirstList(['Anthropic/', 'Claude-User'], 'reference-v2', 'node')).toBe(false)
    expect(onHandshakeFirstList(['Anthropic/'], 'NotAnthropic/x', 'Mozilla/5.0 Claude-User')).toBe(false)
    expect(onHandshakeFirstList(['*'], 'anything', null)).toBe(true)
    expect(onHandshakeFirstList(['', '   '], 'anything', 'anything')).toBe(false)
    expect(parseLinkConfig({ enabled: true, handshake_first: ['Anthropic/', 7, '', null, 'Claude-User', 'x'.repeat(49)] }).handshakeFirst).toEqual(['Anthropic/', 'Claude-User'])
    expect(parseLinkConfig({ enabled: true, handshake_first: Array.from({ length: 20 }, (_, i) => `c${i}`) }).handshakeFirst).toHaveLength(8)
    for (const v of [undefined, null, 'Anthropic/', true, { 0: 'x' }]) expect(parseLinkConfig({ enabled: true, handshake_first: v }).handshakeFirst).toEqual([])
    expect(src('app/api/mcp/me/route.ts')).toContain("onHandshakeFirstList(handshakeFirst, said?.client ?? '', req.headers.get('user-agent'))")
  })

  it('off (the default): the probe is answered as before', async () => {
    const s = withCards()
    expect(s.handshakeFirst).toBeUndefined()
    for (const surface of [s, { ...s, handshakeFirst: false }]) {
      const r = await handleMcpBody(modern('server/discover'), ctx, surface, hdr('server/discover'))
      expect([r.status, one(r).result?.resultType]).toEqual([200, 'complete'])
    }
  })

  it('on: the probe hears 400 and an error that is not one of the modern three — the signal for “an earlier server, start with initialize”', async () => {
    const s: McpSurface = { ...withCards(), handshakeFirst: true }
    const probe = await handleMcpBody(modern('server/discover'), ctx, s, hdr('server/discover'))
    expect(probe.status).toBe(400)
    const err = one(probe).error!
    expect(err.code).toBe(JSONRPC.INVALID_REQUEST)
    expect([-32020, -32021, -32022]).not.toContain(err.code)
    expect(err.message).toContain('initialize')
    expect(one(probe).result).toBeUndefined()
    expect(one(probe).id).toBe(1)
    // a probe sent as a notification is just accepted
    const note = await handleMcpBody(JSON.stringify({ jsonrpc: '2.0', method: 'server/discover', params: { _meta: meta() } }), ctx, s)
    expect([note.status, note.body]).toEqual([202, null])
  })

  it('on: only the probe changes — a request already sent the modern way is served as always, so nothing in flight is cut off', async () => {
    const s: McpSurface = { ...withCards(), handshakeFirst: true }
    const list = await handleMcpBody(modern('tools/list'), ctx, s, hdr('tools/list'))
    expect([list.status, one(list).result?.resultType]).toEqual([200, 'complete'])
    const call = await handleMcpBody(modern('tools/call', { name: 'search_listings', arguments: {} }), ctx, s, hdr('tools/call', 'search_listings'))
    expect([call.status, one(call).result?.resultType]).toEqual([200, 'complete'])
    const read = await handleMcpBody(modern('resources/read', { uri: LISTING_CARDS_URI }), ctx, s, hdr('resources/read', LISTING_CARDS_URI))
    expect(read.status).toBe(200)
  })

  it('on: the handshake itself is whole — the revision asked for, views announced, ping answered, the tools name the view, the view is served', async () => {
    const s: McpSurface = { ...withCards(), handshakeFirst: true }
    const init = one(await handleMcpBody(legacy('initialize', { protocolVersion: '2025-11-25', capabilities: { extensions: UI }, clientInfo: { name: 'claude-ai', version: '1' } }), ctx, s, { protocolVersion: '2026-07-28', method: null, name: null })).result!
    expect(init.protocolVersion).toBe('2025-11-25')
    expect(init.capabilities).toEqual({ tools: {}, resources: {}, extensions: { [MCP_UI_EXTENSION]: {} } })
    expect((await handleMcpBody(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }), ctx, s)).status).toBe(202)
    expect(one(await handleMcpBody(legacy('ping'), ctx, s)).result).toEqual({})
    const tools = (one(await handleMcpBody(legacy('tools/list'), ctx, s)).result as { tools: { name: string; _meta?: { ui?: { resourceUri?: string } } }[] }).tools
    expect(tools.filter((t) => t._meta?.ui?.resourceUri === LISTING_CARDS_URI).map((t) => t.name).sort()).toEqual([...CARD_TOOL_NAMES].sort())
    const read = one(await handleMcpBody(legacy('resources/read', { uri: LISTING_CARDS_URI }), ctx, s)).result as { contents: { mimeType: string; text: string }[] }
    expect(read.contents[0].mimeType).toBe(MCP_APP_MIME)
    expect(read.contents[0].text).toBe(listingCardsHtml())
  })
})

// keeps the surface type honest for anyone adding a second view
const _surfaceShape: McpSurface['resources'] = [LISTING_CARDS_VIEW]
void _surfaceShape
