// 2026-12-08 — the AI conversation searches other sites again (Realtor.ca, Rentals.ca, Kijiji).
// The owner's words:「要抓取其他网站的房源的功能恢复使用，我们可以在ai对话里使用，所有人的agent都可以使用」,
// and on which sites:「两类都要」. What came back is narrower than what was turned off on
// 2026-10-13, and this file pins the difference:
//   - a switch in the database, off unless it says on, one flag per site;
//   - plain reads only — a bot check is the site's answer, never something to get past;
//   - only list pages robots.txt allows, filters applied after the read;
//   - cards made by code, linking back; the page never reaches a model or the database;
//   - the public catalogue and the personal-agent connection never carry these cards.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { EXTERNAL_LISTINGS_DEFAULTS, externalSourcesFor, parseExternalListingsConfig } from '@/lib/listings/externalConfig'
import { EXTERNAL_LINKS_NOTE, isExternalSource, isMlsHost, rentalsCaCity, sourceNames } from '@/lib/listings/externalSources'
import { PAGE_BLOCKED, inSearchedCity, kijijiPage, looksBlocked, parseKijiji, parseRentalsCa, readPlain, rentalsCaPage, typeOf } from '@/lib/agent/externalRentals'
import { NO_EXTERNAL_PAGE, buildExternalLinks, cityOfItsOwn, externalNotice, interleave, searchPlace } from '@/lib/agent/listingSearch'
import { listingDataBoundary } from '@/lib/agent/prompts'
import type { ListingCard } from '@/lib/agent/types'

const read = (p: string) => readFileSync(p, 'utf8')
const none = { area: null, max_price: null, min_beds: null, pets: null, keywords: null, property_type: null, count: null }
afterEach(() => vi.unstubAllGlobals())

describe('the switch (app_config.external_listings)', () => {
  it('no row, an empty row or a dirty row is OFF', () => {
    for (const raw of [undefined, null, {}, 'on', { enabled: 'true' }, { enabled: true }, { enabled: true, audience: 'all' }, { enabled: true, audience: 'all', sources: { realtor: 1, rentals: 'yes', kijiji: null } }]) {
      expect(externalSourcesFor(parseExternalListingsConfig(raw), { userId: 'u', anonymous: false }), JSON.stringify(raw)).toEqual([])
    }
    expect(EXTERNAL_LISTINGS_DEFAULTS.enabled).toBe(false)
    expect(Object.values(EXTERNAL_LISTINGS_DEFAULTS.sources)).toEqual([false, false, false])
  })
  it('each site has its own flag, and only a literal true turns it on', () => {
    const cfg = parseExternalListingsConfig({ enabled: true, audience: 'all', sources: { realtor: false, rentals: true, kijiji: true } })
    expect(externalSourcesFor(cfg, { userId: null, anonymous: true })).toEqual(['rentals', 'kijiji'])
    const all = parseExternalListingsConfig({ enabled: true, audience: 'all', sources: { realtor: true, rentals: true, kijiji: true } })
    expect(externalSourcesFor(all, { userId: 'u', anonymous: false })).toEqual(['realtor', 'rentals', 'kijiji'])
    expect(externalSourcesFor({ ...all, enabled: false }, { userId: 'u', anonymous: false })).toEqual([])
  })
  it('audience test = listed accounts only; all = everyone, the preview included', () => {
    const id = '11111111-2222-3333-4444-555555555555'
    const cfg = parseExternalListingsConfig({ enabled: true, audience: 'test', allow_user_ids: [id, 'not-an-id'], sources: { rentals: true } })
    expect(cfg.allowUserIds).toEqual([id])
    expect(externalSourcesFor(cfg, { userId: id, anonymous: false })).toEqual(['rentals'])
    expect(externalSourcesFor(cfg, { userId: 'someone-else', anonymous: false })).toEqual([])
    expect(externalSourcesFor(cfg, { userId: null, anonymous: true })).toEqual([])
  })
  it('limits are clamped, photos can be turned off, and an unreadable switch is an off switch', () => {
    const cfg = parseExternalListingsConfig({ per_caller_per_hour: 99999, site_wide_per_hour: -3, photos: false })
    expect(cfg.perCallerPerHour).toBe(200)
    expect(cfg.siteWidePerHour).toBe(1)
    expect(cfg.photos).toBe(false)
    expect(parseExternalListingsConfig({}).photos).toBe(true)
    const src = read('lib/listings/externalConfig.ts')
    expect(src).toContain("cache = { value: EXTERNAL_LISTINGS_DEFAULTS, at: Date.now() }")
    expect(src).not.toMatch(/process\.env\.(?!NEXT_PUBLIC_SUPABASE_URL|SUPABASE_SERVICE_ROLE_KEY)/)
  })
})

describe('plain reads only — a bot check is the answer, not an obstacle', () => {
  const walk = (dir: string, out: string[] = []): string[] => {
    for (const name of readdirSync(dir)) {
      if (name === 'node_modules' || name.startsWith('.')) continue
      const p = join(dir, name)
      if (statSync(p).isDirectory()) walk(p, out)
      else if (/\.(ts|tsx|mjs)$/.test(name)) out.push(p)
    }
    return out
  }
  it('no file in app/, lib/ or workers/ sends a proxy header to the reader', () => {
    const hits = [...walk('app'), ...walk('lib'), ...walk('workers')].filter((p) => /X-Proxy|x-proxy-url|X-Set-Cookie|X-With-Generated/i.test(read(p)))
    expect(hits).toEqual([])
  })
  it('readPlain sends our key and nothing else, once', async () => {
    const calls: { url: string; headers: Record<string, string> }[] = []
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: { headers: Record<string, string> }) => {
      calls.push({ url, headers: init.headers })
      return { ok: true, status: 200, text: async () => 'Title: Toronto Apartments\n\n' + 'x'.repeat(3000) }
    }))
    const r = await readPlain('k', 'https://rentals.ca/toronto')
    expect(r.status).toBe(200)
    expect(calls).toHaveLength(1)
    expect(calls[0].url).toBe('https://r.jina.ai/https://rentals.ca/toronto')
    expect(calls[0].headers).toEqual({ Authorization: 'Bearer k' })
  })
  it('a challenge page is PAGE_BLOCKED after exactly one request — no retry of any kind', async () => {
    const fetchMock = vi.fn(async () => ({ ok: true, status: 200, text: async () => 'Title: Just a moment...\n\nURL Source: https://rentals.ca/toronto/x\n\nMarkdown Content:\n' }))
    vi.stubGlobal('fetch', fetchMock)
    const r = await readPlain('k', 'https://rentals.ca/toronto/x')
    expect(r).toEqual({ status: PAGE_BLOCKED, text: '' })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
  it('a reader failure keeps its status and a network error is 0 — neither is an empty page', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 402, text: async () => '' })))
    expect((await readPlain('k', 'https://rentals.ca/toronto')).status).toBe(402)
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('timeout') }))
    expect((await readPlain('k', 'https://rentals.ca/toronto')).status).toBe(0)
  })
  it('looksBlocked knows the usual walls and leaves a real page alone', () => {
    for (const t of ['Title: Just a moment...\n', 'Title: Attention Required! | Cloudflare\n', 'Title: Access Denied\n', 'Title: Pardon Our Interruption\n', 'Please verify you are a human to continue']) expect(looksBlocked(t), t).toBe(true)
    expect(looksBlocked('Title: Toronto Apartments, Condos and Houses for Rent\n\n' + '## 1 Example Street, Toronto, ON\n'.repeat(120))).toBe(false)
  })
  it('the only module that fetches a page of another site never touches the database', () => {
    const src = read('lib/agent/externalRentals.ts')
    expect(src).not.toMatch(/supabase|createClient|\.insert\(|\.upsert\(/)
    expect(src.match(/fetch\(/g)).toHaveLength(1)
    // the Realtor.ca reader goes through the same one function
    const search = read('lib/agent/listingSearch.ts')
    expect(search).toContain("const r = await readPlain(key, pageUrl, { timeoutMs: 22000, blocked: (text) => classifyRealtorPage(text) === 'blocked' })")
    expect(search).toContain('if (r.status === PAGE_BLOCKED) return { cards: [], rows: [], status: REALTOR_BLOCKED }')
  })
})

describe('only list pages robots.txt allows — every filter that is disallowed is applied after the read', () => {
  const wheres = [
    { city: 'toronto', hoodSlugs: ['church-yonge-corridor'] },
    { city: 'toronto', hoodSlugs: ['willowdale-east'] },
    { city: 'north york', hoodSlugs: [] },
    { city: 'markham', hoodSlugs: [] },
    { city: 'mississauga', hoodSlugs: [] },
    { city: 'greater toronto area', hoodSlugs: [] },
  ]
  it('no built URL carries a query string, a fragment or anything but the site and a path', () => {
    for (const w of wheres) for (const c of [none, { ...none, min_beds: 1 }, { ...none, min_beds: 2, max_price: 2500, pets: true }, { ...none, min_beds: 5 }]) {
      for (const u of [rentalsCaPage(c, w), kijijiPage(c, w)]) {
        if (!u) continue
        expect(u).toMatch(/^https:\/\/(rentals\.ca|www\.kijiji\.ca)\/[a-z0-9+\/-]+$/)
        expect(u).not.toMatch(/[?#&=]/)
        // the budget never reaches a URL: both sites disallow price filters to crawlers
        expect(u).not.toMatch(/2500|price|sort|under-/)
      }
    }
  })
  it('Rentals.ca: city, a neighbourhood page it is known to have, the bedroom count — all by path', () => {
    expect(rentalsCaPage(none, wheres[0])).toBe('https://rentals.ca/toronto/church-yonge-corridor')
    expect(rentalsCaPage({ ...none, min_beds: 2 }, wheres[0])).toBe('https://rentals.ca/toronto/church-yonge-corridor/2-bedrooms')
    // a neighbourhood it is not known to have reads the city page: guessing a slug gets a challenge page
    expect(rentalsCaPage({ ...none, min_beds: 2 }, wheres[1])).toBe('https://rentals.ca/toronto/2-bedrooms')
    expect(rentalsCaPage(none, wheres[3])).toBe('https://rentals.ca/markham')
  })
  it('Kijiji: the apartments & condos category of the region, a keyword and the bedroom count — all by path', () => {
    expect(kijijiPage(none, { city: 'toronto', hoodSlugs: [] })).toBe('https://www.kijiji.ca/b-apartments-condos/city-of-toronto/c37l1700273')
    expect(kijijiPage({ ...none, min_beds: 2 }, { city: 'toronto', hoodSlugs: [] })).toBe('https://www.kijiji.ca/b-apartments-condos/city-of-toronto/2+bedrooms/c37l1700273a27949001')
    expect(kijijiPage({ ...none, min_beds: 1 }, wheres[2])).toBe('https://www.kijiji.ca/b-apartments-condos/city-of-toronto/north-york/1+bedroom/k0c37l1700273a27949001')
    expect(kijijiPage(none, wheres[3])).toBe('https://www.kijiji.ca/b-apartments-condos/markham-york-region/markham/k0c37l1700274')
    expect(kijijiPage(none, wheres[4])).toBe('https://www.kijiji.ca/b-apartments-condos/gta-greater-toronto-area/mississauga/k0c37l1700272')
  })
  it('a city neither site is known for is not read at all — never another city in its place', () => {
    for (const city of ['sudbury', 'vancouver', 'thunder bay']) {
      expect(rentalsCaPage(none, { city, hoodSlugs: [] })).toBeNull()
      expect(kijijiPage(none, { city, hoodSlugs: [] })).toBeNull()
    }
    expect(rentalsCaCity('nowhere')).toBeNull()
    expect(rentalsCaCity('Richmond Hill')).toBe('richmond-hill')
  })
  it('searchPlace: a Toronto neighbourhood keeps Toronto as the city; a named city is that city', () => {
    expect(searchPlace({ ...none, area: 'Bay Street Corridor' })).toEqual({ city: 'toronto', hoodSlugs: ['bay-street-corridor'] })
    // the name as given comes first (Rentals.ca has that page); Realtor.ca's own split of it follows
    expect(searchPlace({ ...none, area: 'Church-Yonge Corridor' }).hoodSlugs[0]).toBe('church-yonge-corridor')
    expect(rentalsCaPage({ ...none, min_beds: 2 }, searchPlace({ ...none, area: 'Church-Yonge Corridor' }))).toBe('https://rentals.ca/toronto/church-yonge-corridor/2-bedrooms')
    // a building the city page features from the next town over is not this search's result
    expect(inSearchedCity('Mississauga', 'toronto')).toBe(false)
    expect(inSearchedCity('North York', 'toronto')).toBe(true)
    expect(inSearchedCity('Toronto', 'markham')).toBe(false)
    expect(inSearchedCity(undefined, 'markham')).toBe(true)
    expect(inSearchedCity('Mississauga', 'greater toronto area')).toBe(true)
    expect(searchPlace({ ...none, area: 'Markham' }).city).toBe('markham')
    expect(searchPlace({ ...none, area: 'Toronto' }).hoodSlugs).toEqual([])
  })
  // Code review 2026-12-28: a city no page is known for came out as { city: 'toronto', hoodSlugs: ['vancouver'] } —
  // Rentals.ca read Toronto's page, Kijiji searched Toronto for the word, Realtor.ca looked under /on/toronto/.
  it('a city of its own that we have no page for is that city — never Toronto with the city as a neighbourhood', () => {
    for (const area of ['Vancouver', 'Vancouver, BC', 'downtown Vancouver', 'Calgary', 'Sudbury', 'Peterborough', 'Thunder Bay', '温哥华']) {
      const where = searchPlace({ ...none, area })
      expect(where.city, area).not.toBe('toronto')
      expect(where.city, area).not.toMatch(/greater toronto|gta/)
      expect(where.hoodSlugs, area).toEqual([])
      expect(kijijiPage(none, where), area).toBeNull()
      expect(cityOfItsOwn({ area }), area).toBe(where.city)
    }
    // nothing these sites show for another province becomes a card, so nothing is read there
    for (const area of ['Vancouver', 'Sudbury', 'Calgary', '温哥华']) expect(rentalsCaPage(none, searchPlace({ ...none, area })), area).toBeNull()
    // the candidates do not turn it back into Toronto
    expect(searchPlace({ ...none, area: 'Vancouver', area_candidates: ['Kitsilano', 'Yaletown'] })).toEqual({ city: 'vancouver', hoodSlugs: [] })
  })
  it('an Ontario city written in Chinese is that city — not the GTA-wide page a name with no Latin letters used to fall through to', () => {
    for (const [zh, city] of [['渥太华', 'ottawa'], ['伦敦', 'london'], ['滑铁卢', 'waterloo'], ['金斯顿', 'kingston'], ['汉密尔顿', 'hamilton']] as const) {
      expect(searchPlace({ area: zh } as Parameters<typeof searchPlace>[0]), zh).toEqual({ city, hoodSlugs: [] })
    }
    // and one from another province, in Chinese, is still a city of its own that no site is read for
    expect(cityOfItsOwn({ area: '温哥华' })).toBe('温哥华')
  })
  it('a Toronto neighbourhood, a district of Toronto and a city with its own page are still read as before', () => {
    // the last four are also the name of a city in another province: here they are the Toronto place
    for (const area of ['Bay Street Corridor', 'Liberty Village', 'Leslieville', 'Scarborough', 'North York', 'York', 'Downtown', 'Victoria Park', 'Yonge and Eglinton', 'University of Toronto', 'Annex', 'Sherwood Park', 'Westmount', 'Bathurst', 'Bedford']) {
      expect(cityOfItsOwn({ area }), area).toBeNull()
      expect(searchPlace({ ...none, area }).city, area).toBe('toronto')
    }
    for (const [area, city] of [['Markham', 'markham'], ['Ottawa', 'ottawa'], ['Hamilton', 'hamilton'], ['London', 'london'], ['Kingston', 'kingston'], ['Thornhill', 'vaughan'], ['密西沙加', 'mississauga']] as const) {
      expect(cityOfItsOwn({ area }), area).toBeNull()
      expect(searchPlace({ ...none, area }).city, area).toBe(city)
    }
    expect(cityOfItsOwn({ area: null })).toBeNull()
    expect(cityOfItsOwn({ area: 'GTA' })).toBeNull()
    expect(cityOfItsOwn({ area: '大多伦多' })).toBeNull()
  })
  it('the links follow: no link to Toronto’s pages for a city we have no page for', () => {
    expect(buildExternalLinks({ ...none, area: 'Vancouver' }, null)).toEqual([])
    expect(buildExternalLinks({ ...none, area: 'Sudbury' }, null)).toEqual([])
    for (const l of buildExternalLinks({ ...none, area: 'Montreal' }, null)) expect(l.url).not.toMatch(/toronto/)
  })
  it('no site is read for such a city, and the reply says there is no page — not that the sites failed', () => {
    const s = read('lib/agent/listingSearch.ts')
    // before the reader key is even looked at, and before any source is asked
    expect(s).toMatch(/if \(cityOfItsOwn\(c\)\) return \{ cards: \[\], statRows: \[\], external: \{ status: 'unavailable', reason: NO_EXTERNAL_PAGE, tried: \[\], ok: \[\] \} \}\s*\n\s*const key = process\.env\.JINA_API_KEY/)
    expect(NO_EXTERNAL_PAGE).toBe('no page for this area')
    const route = read('app/api/agent/turn/route.ts')
    expect(route).toMatch(/const noPage = result\.external\.status === 'unavailable' && result\.external\.reason === NO_EXTERNAL_PAGE/)
    expect(route).toMatch(/这个地区在外站也没有我们能读的页面/)
  })
  // Code review 2026-12-28: one site answered, another hit a bot check, nothing matched — the reply said the
  // pages of ALL of them had nothing.
  it('「页面上也没有符合条件的」 is said of the sites that were read; a site that was not read is named as not read', () => {
    const route = read('app/api/agent/turn/route.ts')
    expect(route).toMatch(/const readNow = result\.external\.ok \?\? \[\]/)
    expect(route).toMatch(/const missedNow = \(result\.external\.tried \?\? \[\]\)\.filter\(\(s\) => !readNow\.includes\(s\)\)/)
    expect(route).toMatch(/\$\{readNames\.zh\} 的页面上也没有符合条件的\$\{missedNote \? `；\$\{missedNote\.zh\}` : ''\}/)
    expect(route).not.toMatch(/\$\{extNames\.zh\} 的页面上也没有符合条件的/)
    expect(route).toMatch(/\} else if \(missedNote\) \{/)
  })
})

// Shapes copied from the reader's output on 2026-12-08; the homes themselves are made up.
const RENTALS_PAGE = `
# Toronto Apartments, Condos and Houses for Rent

![Image 1](https://images.rentals.ca/property-pictures/medium/toronto-on/1/apartment-1.jpg)

![Image 2](https://images.rentals.ca/property-pictures/medium/toronto-on/1/apartment-2.jpg)

1 / 14

[Details](https://rentals.ca/toronto/1-example-street)[Contact](https://rentals.ca/toronto#)[Call](tel:(555) 010-0001)

$1395 - $2475

![Image 3: Verified property](https://rentals.ca/static/fe/img/badge-verified.jpg)Verified

apartment

*   0 - 2 Bed
*   1 - 1.5 Bath
*   346 - 986 FT²

## 1 Example Street, Toronto, ON

[](https://rentals.ca/toronto/1-example-street)

![Image 4](https://assets.rentsync.com/x/images/gallery/1.jpg)

1 / 3

[Details](https://rentals.ca/toronto/2-sample-avenue-id100)[Contact](https://rentals.ca/toronto#)[Call](tel:(555) 010-0002)

$3050

condo

*   2 Bed
*   1 Bath
*   650 FT²

## 2 Sample Avenue, Toronto, ON

[](https://rentals.ca/toronto/2-sample-avenue-id100)

[Details](https://rentals.ca/gatineau/3-rue-exemple)[Contact](https://rentals.ca/toronto#)

$1500

apartment

*   2 Bed
*   1 Bath

## 3 Rue Exemple, Gatineau, QC

[](https://rentals.ca/gatineau/3-rue-exemple)

[Details](https://rentals.ca/toronto/4-placeholder-road)[Contact](https://rentals.ca/toronto#)

$900

room

*   1 Bed
*   1 Bath

## 4 Placeholder Road, Toronto, ON

[](https://rentals.ca/toronto/4-placeholder-road)
`

describe('Rentals.ca cards', () => {
  it('a building listing keeps its ranges; a single unit is a single price', () => {
    const cards = parseRentalsCa(RENTALS_PAGE, none)
    expect(cards.map((c) => c.address)).toEqual(['1 Example Street', '2 Sample Avenue'])
    const [b, u] = cards
    expect(b).toMatchObject({ source: 'rentals', id: 'rentals:1-example-street', city: 'Toronto', price: 1395, price_max: 2475, beds: 0, beds_max: 2, baths: 1, baths_max: 1.5, sqft_min: 346, sqft_max: 986, property_type: 'apartment', url: 'https://rentals.ca/toronto/1-example-street' })
    expect(b.image).toBe('https://images.rentals.ca/property-pictures/medium/toronto-on/1/apartment-1.jpg')
    expect(b.note).toContain('未经 Stayloop 核验')
    expect(b.note).toContain('租金和户型是范围')
    expect(u).toMatchObject({ price: 3050, beds: 2, baths: 1, sqft: 650, property_type: 'condo' })
    expect(u.price_max).toBeUndefined()
    expect(u.note).toBe('外部房源 · Rentals.ca · 未经 Stayloop 核验')
    expect(u.note_en).toBe('External listing · Rentals.ca · not verified by Stayloop')
  })
  it('Ontario only, no rooms unless asked, and no phone number ever comes out of the page', () => {
    const all = JSON.stringify(parseRentalsCa(RENTALS_PAGE, none))
    expect(all).not.toMatch(/Gatineau|Rue Exemple/)
    expect(all).not.toMatch(/Placeholder Road/)
    expect(all).not.toMatch(/555|tel:/)
    expect(parseRentalsCa(RENTALS_PAGE, { ...none, keywords: '合租 单间' }).map((c) => c.address)).toContain('4 Placeholder Road')
  })
  it('the budget, the bedroom count and the type are applied here, after the read', () => {
    expect(parseRentalsCa(RENTALS_PAGE, { ...none, max_price: 2000 }).map((c) => c.address)).toEqual(['1 Example Street'])
    expect(parseRentalsCa(RENTALS_PAGE, { ...none, min_beds: 3 })).toEqual([])
    expect(parseRentalsCa(RENTALS_PAGE, { ...none, min_beds: 2 }).map((c) => c.address)).toEqual(['1 Example Street', '2 Sample Avenue'])
    expect(parseRentalsCa(RENTALS_PAGE, none, 'house')).toEqual([])
    expect(typeOf('town house community')).toBe('townhouse')
  })
})

const KIJIJI_PAGE = `
*
![Image 1: A bright suite with a long description that must not be copied anywhere...](https://media.kijiji.ca/api/v1/ca-prod-fsbo-ads/images/aa/aa-1?rule=kijijica-400-webp)

$2,200.00

### [Top Floor 1 Bedroom+Den near the **Station**](https://www.kijiji.ca/v-apartments-condos/city-of-toronto/top-floor-1-bedroom-den/1700000001)

Weston, Toronto

•

4 min  5.0
A bright suite with a long description that must not be copied anywhere. Call 555-010-0003 ...

    *   1.5

    *   1

    *   Condo

    *   1

    *   800 sqft

    *   1.5

    *   1

    *   Condo

    *   1

    *   800 sqft

*
![Image 2: Private room...](https://media.kijiji.ca/api/v1/ca-prod-fsbo-ads/images/bb/bb-1?rule=kijijica-400-webp)

$650.00

### [Private Room for Rent](https://www.kijiji.ca/v-apartments-condos/city-of-toronto/private-room-for-rent/1700000002)

Dorset Park, City of Toronto

    *   3

    *   1

    *   Basement

    *   0

*
Please Contact

### [Brand new 2 bedroom](https://www.kijiji.ca/v-apartments-condos/city-of-toronto/brand-new-2-bedroom/1700000003)

City of Toronto

    *   2

    *   1

    *   Apartment

*
![Image 4: ...](https://media.kijiji.ca/api/v1/ca-prod-dealer-ads/images/dd/dd-1?rule=kijijica-400-webp)

$2,575.00

### [2 Bedroom Apartment - Example Drive](https://www.kijiji.ca/v-apartments-condos/city-of-toronto/2-bedroom-apartment-example-drive/1700000004)

City of Toronto

    *   2

    *   2

    *   Apartment

    *   1

*
$1,900.00

### [2 bedroom, no children, adults only](https://www.kijiji.ca/v-apartments-condos/city-of-toronto/2-bedroom-adults-only/1700000005)

City of Toronto

    *   2

    *   1

    *   Apartment
`

describe('Kijiji cards', () => {
  it('an ad becomes its title, rent, layout, one photo and the link — the description stays on Kijiji', () => {
    const cards = parseKijiji(KIJIJI_PAGE, none)
    const first = cards[0]
    expect(first).toMatchObject({ source: 'kijiji', id: 'kijiji:1700000001', title: 'Top Floor 1 Bedroom+Den near the Station', neighborhood: 'Weston', city: 'Toronto', price: 2200, beds: 1, has_den: true, baths: 1, sqft: 800, property_type: 'condo' })
    expect(first.url).toBe('https://www.kijiji.ca/v-apartments-condos/city-of-toronto/top-floor-1-bedroom-den/1700000001')
    expect(first.image).toBe('https://media.kijiji.ca/api/v1/ca-prod-fsbo-ads/images/aa/aa-1?rule=kijijica-400-webp')
    expect(first.note).toBe('外部房源 · Kijiji · 未经 Stayloop 核验')
    const all = JSON.stringify(cards)
    expect(all).not.toMatch(/long description|555-010/)
  })
  it('no price, a room, or a headline that turns people away → not repeated here', () => {
    const titles = parseKijiji(KIJIJI_PAGE, none).map((c) => c.title)
    expect(titles).toEqual(['Top Floor 1 Bedroom+Den near the Station', '2 Bedroom Apartment - Example Drive'])
    expect(parseKijiji(KIJIJI_PAGE, { ...none, keywords: 'room' }).map((c) => c.title)).toContain('Private Room for Rent')
    const roomAd = KIJIJI_PAGE.replace('2 Bedroom Apartment - Example Drive', 'Private Master Bedroom with Ensuite Washroom')
    expect(parseKijiji(roomAd, none).map((c) => c.title)).toEqual(['Top Floor 1 Bedroom+Den near the Station'])
  })
  it('the budget and the bedroom count are applied here, after the read', () => {
    expect(parseKijiji(KIJIJI_PAGE, { ...none, min_beds: 2 }).map((c) => c.id)).toEqual(['kijiji:1700000004'])
    expect(parseKijiji(KIJIJI_PAGE, { ...none, max_price: 2300 }).map((c) => c.id)).toEqual(['kijiji:1700000001'])
    expect(parseKijiji(KIJIJI_PAGE, none, 'house')).toEqual([])
  })
})

describe('what the person sees and what the model is told', () => {
  const card = (source: ListingCard['source'], address: string): ListingCard => ({ id: address, source, title: address, address, price: 2000, beds: 1 })
  it('interleave takes one from each site in turn; the notice names the sites the cards came from', () => {
    expect(interleave([[1, 2, 3], [10], [20, 21]])).toEqual([1, 10, 20, 2, 21, 3])
    expect(externalNotice([card('stayloop', 'a')])).toEqual({})
    const n = externalNotice([card('stayloop', 'a'), card('kijiji', 'b'), card('rentals', 'c')])
    expect(n.notice).toContain('Rentals.ca、Kijiji')
    expect(n.notice).toContain('未经 Stayloop 核验')
    expect(n.notice).toContain('不要付定金')
    expect(n.noticeEn).toContain('Rentals.ca, Kijiji')
    expect(n.noticeEn).not.toMatch(/[一-鿿]/)
    // a site that was tried and did not answer is named next to the cards from the others
    const gap = externalNotice([card('kijiji', 'b')], ['rentals'])
    expect(gap.notice).toContain('Rentals.ca 这次没读到')
    expect(gap.noticeEn).toContain('Rentals.ca could not be read this time')
    expect(externalNotice([card('kijiji', 'b')]).notice).not.toContain('没读到')
  })
  it('names and helpers', () => {
    expect(sourceNames(['kijiji', 'realtor'], true)).toBe('Realtor.ca、Kijiji')
    expect(isExternalSource('rentals')).toBe(true)
    expect(isExternalSource('stayloop')).toBe(false)
    expect(isMlsHost('https://www.realtor.ca/real-estate/1/x')).toBe(true)
    expect(EXTERNAL_LINKS_NOTE.zh).not.toMatch(/MLS|不再/)
  })
  it('the model never sees a card: with sites on it is told not to count, repeat or vouch; with none it is told nothing is read', () => {
    const off = listingDataBoundary([])
    expect(off).toContain('这一轮系统不读取')
    expect(off).toContain('也不要编造任何外部房源')
    const on = listingDataBoundary(['rentals', 'kijiji'])
    expect(on).toContain('Rentals.ca、Kijiji')
    expect(on).not.toContain('Realtor.ca 的公开房源页')
    for (const s of ['你看不到上面的内容', '不要说找到了几套', '这个词只能用在 Stayloop 自己的房源上', '不要替外部房源或发布人担保', '不要付定金', '商业、工业、办公场地这一轮系统不读取任何站点']) expect(on, s).toContain(s)
    expect(listingDataBoundary(['realtor', 'rentals', 'kijiji'])).not.toContain('商业、工业、办公场地这一轮系统不读取任何站点')
    expect(read('lib/agent/prompts.ts')).toContain('${listingDataBoundary(context?.externalSources ?? [])}')
  })
  it('the turn route: the switch decides, a connected personal agent never gets it, a cost limit applies, the history is text only', () => {
    const t = read('app/api/agent/turn/route.ts')
    expect(t).toContain("const extCfg = (role === 'tenant' || role === 'agent') && !linked ? await loadExternalListingsConfig() : null")
    expect(t).toContain('externalSourcesFor(extCfg, { userId: anonymous ? null : turnUserId, anonymous })')
    expect(t).toContain("underCostLimits('external-listings',")
    expect(t).toContain('{ anonymous, sources: extSources, photos: extCfg?.photos !== false, limited: extLimited }')
    // text, and since 对话里做租客筛查 one mark: that earlier reply rested on an applicant's material (it is then blanked on unrelated turns)
    expect(t).toContain("history?: { role: 'user' | 'agent'; text: string; applicant?: boolean }[]")
  })
  it('the market card takes nothing from another site', () => {
    expect(read('lib/agent/listingSearch.ts')).toContain('let market = buildMarket(c, [])')
  })
  it('the chat card and the header name the site; a range is shown as a range', () => {
    const c = read('components/agent/ListingChatCard.tsx')
    expect(c).toContain('const external = isExternalSource(l.source)')
    expect(c).toContain('{external ? siteName.toUpperCase() : \'VERIFIED\'}')
    expect(c).toContain('${l.price.toLocaleString()}–${l.price_max.toLocaleString()}')
    expect(read('components/agent/AgentChat.tsx')).toContain('for (const s of EXTERNAL_SOURCES) {')
  })
})

describe('links and cities', () => {
  it('a link goes out only for a site that has a page about the searched city', () => {
    const ottawa = buildExternalLinks({ ...none, area: 'Ottawa', min_beds: 1 }, null)
    expect(ottawa.map((l) => l.site)).toEqual(['realtor', 'rentals'])
    expect(ottawa[1].url).toBe('https://rentals.ca/ottawa')
    expect(buildExternalLinks({ ...none, area: 'Markham' }, null).map((l) => l.site)).toEqual(['realtor', 'rentals', 'kijiji'])
    // no area at all is a GTA-wide search: Rentals.ca's Toronto page and Kijiji's GTA page
    expect(buildExternalLinks(none, null).map((l) => l.site)).toEqual(['realtor', 'rentals', 'kijiji'])
    expect(rentalsCaPage(none, searchPlace(none))).toBe('https://rentals.ca/toronto')
  })
  it('a Realtor.ca card carries the city whose pages were read, not a fixed "Toronto"', () => {
    const s = read('lib/agent/listingSearch.ts')
    expect(s).toContain("cards: r.cards.map((l) => ({ ...l, city }))")
  })
})

describe('where these cards never go', () => {
  it('the public catalogue and the personal-agent connection do not import the readers', () => {
    for (const p of ['lib/agentLink/publicListings.ts', 'lib/agentLink/tools.ts', 'lib/agentLink/read.ts', 'app/api/listings/search/route.ts', 'app/api/mcp/route.ts']) {
      expect(read(p), p).not.toMatch(/externalRentals|externalConfig|readExternal/)
    }
  })
  it('importing a listing from an MLS page stays refused, and the freshness cron stays off', () => {
    expect(read('app/api/agent/turn/route.ts')).toContain('if (isMlsHost(url)) return { content: null, images: [], reason: MLS_READ_REFUSED_REASON }')
    expect(read('lib/listings/externalSources.ts')).toContain('export const REALTOR_LIVE_READS = false as const')
    expect(read('app/api/cron/realtor-freshness/route.ts')).toContain('if (!REALTOR_LIVE_READS) return NextResponse.json({ ok: true, disabled: true')
  })
})
