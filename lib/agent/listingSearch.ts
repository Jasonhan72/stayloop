// Listing search for the agent turn: Stayloop's own listings first, then the
// rent benchmark (CMHC / StatCan, lib/market/rentBenchmark — the TRREB report
// was retired 2026-10-13, no licence), then — when app_config.external_listings
// allows it for this caller — list pages on Realtor.ca / Rentals.ca / Kijiji,
// read plainly and shown as cards that link back (restored 2026-12-08 on the
// owner's decision; policy in lib/listings/externalSources.ts, the fetch rules
// in ./externalRentals.ts). With the switch off the search returns deep links
// the person opens themselves, as it did from 2026-10-13.
import type { ListingCard } from './types'
import { parseListedBy } from '@/lib/listings/listedBy'
import { LISTINGS_PAGE } from '@/lib/agent/listingPaging'
import { hasUsablePhotos, LISTING_VISIBILITY_OR, LISTING_VISIBILITY_OR_GROUP } from '../listingVisibility'
import { readRentBenchmark, type RentBenchmark } from '@/lib/market/rentBenchmark'
import { captureException } from '../observability/sentry'
import { BUDGET_ANON, BUDGET_MEMBER, commercialKind, searchCommercial, summarizeCommercial, resolveRealtorBase, listPageUrls, searchAreas, type CommercialKind } from './commercialSearch'
import { EXTERNAL_SOURCES, rentalsCaCity, rentalsCaUrl, kijijiUrl, sourceNames, type ExternalLink, type ExternalSource } from '@/lib/listings/externalSources'
import { PAGE_BLOCKED, RENTALS_TORONTO_HOODS, kijijiPage, readKijiji, readPlain, readRentalsCa } from './externalRentals'
import { cityNameProvince, provinceFromCity } from '@/lib/provinces/detect'

// Whether the live Realtor.ca source actually answered. 'unavailable' is a
// provider failure (Jina 402 balance exhausted, 401/403 key, 429 quota, or
// every read failing) — NOT thin inventory. The reply must say which, or a
// dead key reads as "该区域房源有限" for weeks (2026-09-12: the Jina prepaid
// balance ran out and every search silently fell back to the DB's 2 rows).
// 'disabled' — Stayloop does not read the external source at all (2026-10-13);
// the result carries `links` for the person to open instead.
// `tried` — the sites a read was attempted on this search; `ok` — the ones that answered with a page.
export type ExternalStatus = { status: 'ok' | 'unavailable' | 'no_key' | 'disabled'; reason?: string; tried?: ExternalSource[]; ok?: ExternalSource[] }

export type SearchCriteria = {
  area?: string | null
  // Model-resolved neighbourhoods for landmark queries ("多大附近" →
  // ["Bay Street Corridor", ...]) — official Realtor.ca names, best first.
  area_candidates?: string[] | null
  max_price?: number | null
  min_beds?: number | null
  pets?: boolean | null
  keywords?: string | null
  property_type?: string | null
  count?: number | null
  // Commercial lease (hidden skill, 2026-09-18): floor-area band in sqft,
  // minimum clear height in feet, and the intended use in the tenant's words
  // ("pickleball courts") — checked against the listing's stated exclusions.
  min_sqft?: number | null
  max_sqft?: number | null
  min_clear_ft?: number | null
  use?: string | null
}

// What DB property_type values satisfy each requested type. 公寓 covers both
// purpose-built apartments and condos; house excludes them entirely.
const TYPE_MATCHES: Record<string, string[]> = {
  apartment: ['apartment', 'condo'],
  condo: ['apartment', 'condo'],
  house: ['house'],
  townhouse: ['townhouse'],
  basement: ['basement'],
  duplex: ['duplex'],
}

function normalizeType(c: SearchCriteria): string | null {
  const t = (c.property_type || '').trim().toLowerCase()
  if (TYPE_MATCHES[t]) return t
  const kw = `${c.keywords || ''} ${c.property_type || ''}`
  if (/公寓|apartment|condo|大厦|suite/i.test(kw)) return 'apartment'
  if (/联排|townhouse|town\s?home/i.test(kw)) return 'townhouse'
  if (/地下室|basement/i.test(kw)) return 'basement'
  if (/house|整栋|独立屋/i.test(kw)) return 'house'
  return null
}

const STOCK = [
  'https://images.unsplash.com/photo-1502672260266-1c1ef2d93688?w=600&q=80&auto=format&fit=crop',
  'https://images.unsplash.com/photo-1493809842364-78817add7ffb?w=600&q=80&auto=format&fit=crop',
  'https://images.unsplash.com/photo-1567496898669-ee935f5f647a?w=600&q=80&auto=format&fit=crop',
]

// The model may emit the area in Chinese ("北约克") or as a building /
// development name; DB values and Realtor.ca queries are English official
// neighbourhoods, so normalize before filtering. Keys are matched
// case-insensitively (lowercase keys suffice for the English entries).
const AREA_ALIASES: Record<string, string> = {
  'sugar wharf': 'Harbourfront',
  cityplace: 'Fort York',
  'city place': 'Fort York',
  北约克: 'North York',
  北約克: 'North York',
  士嘉堡: 'Scarborough',
  世嘉堡: 'Scarborough',
  怡陶碧谷: 'Etobicoke',
  伊桃碧谷: 'Etobicoke',
  市中心: 'Downtown',
  约克维尔: 'Yorkville',
  約克維爾: 'Yorkville',
  湖滨: 'Harbourfront',
  湖濱: 'Harbourfront',
  万锦: 'Markham',
  萬錦: 'Markham',
  密西沙加: 'Mississauga',
  列治文山: 'Richmond Hill',
  旺市: 'Vaughan',
  奥克维尔: 'Oakville',
  // Landmarks students actually search by — mapped to the neighbourhood
  // Realtor.ca and our DB rows actually use.
  多伦多大学: 'University of Toronto',
  多倫多大學: 'University of Toronto',
  多大: 'University of Toronto',
  约克大学: 'York University',
  約克大學: 'York University',
}

export function normalizeArea(area?: string | null): string | null {
  const t = (area || '').trim()
  if (!t) return null
  const lower = t.toLowerCase()
  for (const [alias, en] of Object.entries(AREA_ALIASES))
    if (lower.includes(alias.toLowerCase())) return en
  // Model sometimes emits compound areas ("University of Toronto, Downtown
  // Toronto"). Keep the most specific segment — the compound string matches
  // nothing in the DB ilike pattern and dilutes the Realtor.ca query.
  return t.split(/[,\/、]/)[0].trim() || null
}

// ---------- Street / building-level matching ----------
// Development / building names tenants search by directly. Realtor.ca card
// addresses carry the street, not the marketing name, so an alias hit here
// usually ends in the honest "no direct listing" notice rather than passing
// off same-area inventory as the named building.
const BUILDING_TOKENS = ['sugar wharf', 'cityplace', 'city place']

// "55 Cooper St" / "queens quay" style street references inside keywords.
const STREET_RE =
  /(?:\d+\s+)?([a-z][a-z.'-]*(?:\s+[a-z][a-z.'-]*)?)\s+(?:st|street|ave|avenue|rd|road|blvd|dr|drive|quay|lane|way|court|crt)\b/i

export type StreetRef = { token: string; label: string }

// Extract a street/building token from the model's keywords. Pure —
// unit-tested directly. "找 55 Cooper St 的房子" → { token: 'cooper',
// label: '55 Cooper St' }; "sugar wharf 一居" → alias hit; plain type
// keywords ("house", "北约克两房") → null.
export function extractStreetRef(keywords?: string | null): StreetRef | null {
  const kw = (keywords || '').trim()
  if (!kw) return null
  const lower = kw.toLowerCase()
  for (const b of BUILDING_TOKENS) {
    const i = lower.indexOf(b)
    if (i >= 0) return { token: b, label: kw.slice(i, i + b.length) }
  }
  const m = kw.match(STREET_RE)
  if (!m) return null
  // The last word of the street name is the distinctive match token
  // ("55 Cooper St" → cooper).
  const words = m[1].trim().split(/\s+/)
  const token = (words[words.length - 1] || '').toLowerCase()
  return token.length >= 3 ? { token, label: m[0].trim() } : null
}

export function extractStreetToken(keywords?: string | null): string | null {
  return extractStreetRef(keywords)?.token ?? null
}

// Street-level relevance pass over the assembled cards: token hits float to
// the front; when NOTHING matches, keep the cards but attach an honest zh
// notice — never silently present same-area listings as the named
// building/street. Pure — unit-tested directly.
export function filterByStreetToken(
  listings: ListingCard[],
  ref: StreetRef | null,
  areaLabel: string,
): { listings: ListingCard[]; notice?: string } {
  if (!ref || !listings.length) return { listings }
  const hit = (l: ListingCard) => l.address.toLowerCase().includes(ref.token)
  const hits = listings.filter(hit)
  if (hits.length) return { listings: [...hits, ...listings.filter((l) => !hit(l))] }
  return {
    listings,
    notice: `「${ref.label}」在 Realtor.ca 上暂无直接挂牌，以下是同片区（${areaLabel}）当前在租的房源`,
  }
}

export type MarketStats = {
  area: string
  beds?: number | null
  sample: number
  min: number
  median: number
  max: number
  budget?: number | null
  benchmark?: RentBenchmark
}

// One市场样本行：address 用于跨页去重（同一套房出现在通用页和卧室专属页时只计一次）。
export type StatRow = { address: string; price: number }

function buildMarket(c: SearchCriteria, rows: StatRow[]): MarketStats | undefined {
  const byAddr = new Map<string, number>()
  for (const r of rows) {
    const k = r.address.toLowerCase()
    if (!byAddr.has(k)) byAddr.set(k, r.price)
  }
  const clean = Array.from(byAddr.values())
    .filter((p) => p > 300 && p < 60000)
    .sort((a, b) => a - b)
  if (clean.length < 3) return undefined
  return {
    // Landmark turns may carry candidates without a plain area — label the
    // card with the resolved neighbourhood, not a misleading "Toronto".
    area: c.area || c.area_candidates?.[0] || 'Toronto',
    beds: c.min_beds ?? null,
    sample: clean.length,
    min: clean[0],
    median: clean[Math.floor(clean.length / 2)],
    max: clean[clean.length - 1],
    budget: c.max_price ?? null,
  }
}

export async function searchListings(
  c: SearchCriteria,
  exclude: string[] = [],
  // `sources`: the sites this caller's search may read (lib/listings/externalConfig.ts) — none = links only.
  // `limited`: the caller is over the hourly limit for searches that read other sites.
  opts: { anonymous?: boolean; sources?: readonly ExternalSource[]; photos?: boolean; limited?: boolean } = {},
): Promise<{ listings: ListingCard[]; market?: MarketStats; notice?: string; noticeEn?: string; external: ExternalStatus; summary?: string; checked?: number; overBudget?: number; links?: ExternalLink[] }> {
  // The commercial path reads the RAW area: normalizeArea keeps only the
  // first city of "Markham/ Richmond Hill /Vaughan", which silently turned a
  // three-city ask into a Markham-only search whose Vaughan hits were then
  // dropped by the city gate (review 2026-09-19).
  const rawArea = c.area
  c = { ...c, area: normalizeArea(c.area) }
  const sources: readonly ExternalSource[] = opts.limited ? [] : opts.sources ?? []
  const notRead: ExternalStatus = opts.limited ? { status: 'unavailable', reason: 'limit' } : { status: 'disabled' }
  // Street/building reference in the keywords ("55 Cooper St", "Sugar
  // Wharf") — used AFTER assembly to rank exact-street cards first, or to
  // attach the honest same-area notice when none match.
  const streetRef = extractStreetRef(c.keywords)
  const areaLabel = () => c.area || c.area_candidates?.[0] || 'Toronto'
  // Commercial / industrial / office / retail / land for lease — Realtor.ca
  // only (Stayloop inventory is residential), no market card (asking rates
  // are $/sqft/year net and not comparable to the residential sample), no
  // street ranking. See lib/agent/commercialSearch.ts.
  const ckind = commercialKind(c)
  if (ckind) {
    const ex0 = new Set(exclude.map((s) => s.toLowerCase()))
    const target0 = Math.min(Math.max(c.count ?? LISTINGS_PAGE, 1), LISTINGS_PAGE)
    const cc = { ...c, area: rawArea }
    // Commercial space is on Realtor.ca only: without that source there is nothing to read.
    if (!sources.includes('realtor')) return { listings: [], external: notRead, links: buildExternalLinks(cc, ckind), checked: 0 }
    const res = await searchCommercial(cc, ckind, externalFromStatuses, { exclude, budget: opts.anonymous ? BUDGET_ANON : BUDGET_MEMBER }).catch((e: unknown) => ({
      cards: [] as ListingCard[],
      external: { status: 'unavailable', reason: String((e as Error)?.message || e).slice(0, 120) } as ExternalStatus,
      checked: 0,
    }))
    // Three pages' worth: a commercial shortlist is compared as a set (the
    // table under the cards), not browsed six at a time.
    const listings = res.cards.filter((l) => !ex0.has(l.address.toLowerCase())).slice(0, target0 + 2 * LISTINGS_PAGE)
    return {
      listings: opts.photos === false ? listings.map((l) => ({ ...l, image: undefined })) : listings,
      external: { ...res.external, tried: ['realtor'], ok: res.external.status === 'ok' ? ['realtor'] : [] },
      links: buildExternalLinks(cc, ckind),
      notice: listings.length
        ? '商业房源来自 Realtor.ca 实时抓取：$/sqft 报价是按年净租金，TMI 取挂牌自报值，年成本与月租均为估算；净高、装卸门、交付等规格引自房源文字，请以详情页与实地为准。'
        : undefined,
      noticeEn: listings.length
        ? 'Commercial listings are scraped live from Realtor.ca: $/sqft asks are NET rent per year, TMI is the listing\'s own figure, annual and monthly costs are estimates; clear height, doors and possession are quoted from the listing text — verify on the detail page and on site.'
        : undefined,
      summary: summarizeCommercial(listings, cc, true, res.checked),
      checked: res.checked,
    }
  }
  // One page is 6 cards (two rows of three on the desktop chat). The reply
  // carries a second page on top of that so the 「换一批」 button under the
  // grid can reveal the next 6 without another model turn (2026-09-16).
  const target = Math.min(Math.max(c.count ?? LISTINGS_PAGE, 1), LISTINGS_PAGE)
  const pool = target + LISTINGS_PAGE
  // Already-shown addresses (this conversation) are skipped so "再找几个 /
  // 换一批" returns NEW results. Over-fetch a bit to leave room after filtering.
  const ex = new Set(exclude.map((s) => s.toLowerCase()))
  const fresh = (l: ListingCard) => !ex.has(l.address.toLowerCase())
  const fetchCount = Math.min(pool + exclude.length, 60)

  // The other sites are read in parallel with the Stayloop query — one list
  // page per site (Realtor.ca: a few page variants of the area). What they
  // return only tops up the cards; the market card is CMHC / StatCan alone.
  const extPromise = readExternal({ ...c, count: fetchCount }, sources, notRead).catch(
    (e: unknown) => ({ cards: [] as ListingCard[], statRows: [] as StatRow[], external: { status: 'unavailable', reason: String((e as Error)?.message || e).slice(0, 120), tried: [...sources] } as ExternalStatus }),
  )
  // Official benchmark (CMHC survey zone / condo sub-area + StatCan asking
  // series, fast DB read) — resolved to the user's area when the zone map
  // covers it, City of Toronto / CMA otherwise. Condo searches read the condo
  // sub-area table first; townhouses fall back to the purpose-built zone.
  const nt = normalizeType(c)
  const benchmarkType = nt === 'condo' ? 'condo' : nt === 'townhouse' ? 'townhouse' : 'apartment'
  const benchmarkPromise = readRentBenchmark(
    c.min_beds,
    [c.area, ...(c.area_candidates ?? [])],
    benchmarkType,
  ).catch(() => null)

  // Stayloop's own listings come first (verified). If there aren't enough new
  // ones to meet what the user asked for, top up with the other sites' cards.
  const stay = (await searchStayloop({ ...c, count: fetchCount })).filter(fresh)
  const extRes = await extPromise
  const external = extRes.external
  // No asking-price sample from another site on the market card: the benchmark is CMHC + Statistics Canada only.
  let market = buildMarket(c, [])
  // Distinct listings in the area sample that the budget cap removed — the
  // reply states the number instead of silently showing fewer cards (节点 1).
  const overBudget = c.max_price ? new Set(extRes.statRows.filter((r) => r.price > (c.max_price as number)).map((r) => r.address.toLowerCase())).size : 0
  const benchmark = await benchmarkPromise
  if (market && benchmark) market.benchmark = benchmark
  // The official benchmark resolved — show it: emit a minimal benchmark-only
  // market object. sample=0 tells the chat card to hide the live-sample rows
  // (range / median / budget bar) and render only the benchmark section.
  if (!market && benchmark) {
    market = {
      area: c.area || c.area_candidates?.[0] || 'Toronto',
      beds: c.min_beds ?? null,
      sample: 0,
      min: 0,
      median: 0,
      max: 0,
      budget: c.max_price ?? null,
      benchmark,
    }
  }
  // The links go out whether or not the sites were read: they are where the rest of each site's results are.
  const links = buildExternalLinks(c, null)
  if (stay.length >= pool) {
    const f = filterByStreetToken(stay, streetRef, areaLabel())
    return { listings: f.listings.slice(0, pool), market, notice: f.notice, external, overBudget, links }
  }

  // No synthetic fallback: when neither Stayloop nor Realtor.ca has a real
  // match, return empty and let the reply say so honestly. Fabricated cards
  // (budget-derived prices on a fixed street pool) are exactly what the
  // guardrail exists to prevent.
  const ext = (opts.photos === false ? extRes.cards.map((l) => ({ ...l, image: undefined })) : extRes.cards).filter(fresh)
  const seen = new Set(stay.map((l) => l.address.toLowerCase()))
  const filled = [...stay, ...ext.filter((l) => !seen.has(l.address.toLowerCase()))]
  const f = filterByStreetToken(filled, streetRef, areaLabel())
  const shown = f.listings.slice(0, pool)
  // A site that was tried and did not answer is named, whether or not the others filled the page.
  const missed = (external.tried ?? []).filter((s) => !(external.ok ?? []).includes(s))
  const said = f.notice ? { notice: f.notice } : externalNotice(shown, missed)
  return { listings: shown, market, ...said, external, overBudget, links }
}

/** The line that goes out with cards from another site: where they came from, that nobody verified them, and what to do before paying anyone. */
export function externalNotice(listings: readonly ListingCard[], missed: readonly ExternalSource[] = []): { notice?: string; noticeEn?: string } {
  const from = EXTERNAL_SOURCES.filter((s) => listings.some((l) => l.source === s))
  if (!from.length) return {}
  const gap = missed.length ? { zh: `${sourceNames(missed, true)} 这次没读到，可以点下方链接直接去看。`, en: ` ${sourceNames(missed, false)} could not be read this time — open the link below instead.` } : { zh: '', en: '' }
  return {
    notice: `带「外部房源」标记的卡片来自 ${sourceNames(from, true)}，由系统按你的条件读取，未经 Stayloop 核验；点开是原网站。联系前请自己核实房源和发布人，看房、签约之前不要付定金。${gap.zh}`,
    noticeEn: `Cards marked "External listing" come from ${sourceNames(from, false)}, read by the system for your criteria and not verified by Stayloop; each opens the source site. Check the home and whoever posted it yourself, and pay no deposit before a viewing and a signed lease.${gap.en}`,
  }
}

// ---------- the other sites (2026-12-08) ----------
/**
 * Where a search points: the city, and for Toronto the neighbourhood. `hoodSlugs` are the
 * names as the person or the model gave them, slugified ("church-yonge-corridor") — what
 * Rentals.ca's own neighbourhood pages and a Kijiji keyword use. Realtor.ca splits some of
 * them differently; its reader resolves its own aliases (resolveRealtorSlugs).
 */
export function searchPlace(c: SearchCriteria): { city: string; hoodSlugs: string[] } {
  const away = cityOfItsOwn(c)
  if (away) return { city: away, hoodSlugs: [] }
  const rest = resolveRealtorBase(c.area, c.area_candidates).replace('https://www.realtor.ca/on/', '')
  const city = rest.split('/')[0].replace(/-/g, ' ')
  const names = [c.area, ...(c.area_candidates ?? [])].filter((n) => !!n && !/^(toronto|gta|greater toronto area)$/i.test(n.trim()))
  const own = names.map((n) => slugifyArea(n as string)).filter((s): s is string => !!s)
  return { city, hoodSlugs: city === 'toronto' ? Array.from(new Set([...own, ...resolveRealtorSlugs(names, 3)])).slice(0, 5) : [] }
}

/** Every site was skipped: none has a page we know for the place this search names. */
export const NO_EXTERNAL_PAGE = 'no page for this area'

// What the City of Toronto goes by — a district of it is never "a city of its own".
const TORONTO_ITSELF = new Set(['toronto', 'scarborough', 'north-york', 'etobicoke', 'east-york', 'york', 'downtown', 'old-toronto'])
// Names the province dictionary knows as a city elsewhere that are also a Toronto neighbourhood or street
// (Sherwood Park AB / the one off Mount Pleasant; Westmount QC / Humber Heights-Westmount; Bathurst NB / the
// street…). In a search here they stay what they were: a place in Toronto. A short hand list, added to as
// such names turn up.
const TORONTO_NAMESAKES = new Set(['sherwood-park', 'westmount', 'bathurst', 'bedford', 'victoria', 'richmond', 'thompson'])

/**
 * The search names a city of its own that we have no page for — not a Toronto neighbourhood. Returns the
 * city as it was named (lower case), else null.
 *
 * resolveRealtorBase files every name it does not know under Toronto ("/on/toronto/vancouver"). That is right
 * for a neighbourhood and wrong for a city: a search for Vancouver, Montreal or Sudbury read Toronto's pages
 * on all three sites, with the city's name as a neighbourhood or a keyword, and Toronto homes came back as
 * that search's results. A city is one the province dictionary knows by its whole name (any province), or a
 * text that names another province's city ("downtown Vancouver", "温哥华"). A name either site lists as a
 * Toronto neighbourhood stays one, and so does anything the dictionary does not know.
 */
export function cityOfItsOwn(c: Pick<SearchCriteria, 'area' | 'area_candidates'>): string | null {
  const named = [c.area, ...(c.area_candidates ?? [])].map((s) => (s || '').trim()).find(Boolean)
  if (!named) return null
  const base = resolveRealtorBase(c.area, c.area_candidates)
  const underToronto = base.startsWith('https://www.realtor.ca/on/toronto/')
  // a city resolveRealtorBase has a page for, the City of Toronto itself, or a district filed under its parent
  if (!underToronto && base !== 'https://www.realtor.ca/on/greater-toronto-area') return null
  const head = named.split(',')[0].trim()
  const as = head.toLowerCase()
  if (underToronto) {
    const slug = slugifyArea(head)
    if (slug && (TORONTO_ITSELF.has(slug) || TORONTO_NAMESAKES.has(slug) || REALTOR_SLUG_ALIASES[slug] || RENTALS_TORONTO_HOODS.has(slug))) return null
    const whole = cityNameProvince(head)
    if (whole) return as
  }
  // a GTA-wide answer for a name with no slug at all ("温哥华"), or a longer text that names another province's city
  const province = provinceFromCity(named)
  return province && province !== 'ON' ? as : null
}

/** Round-robin across the sites so one site's page does not fill the reply. */
export function interleave<T>(lists: T[][]): T[] {
  const out: T[] = []
  for (let i = 0; lists.some((l) => i < l.length); i++) for (const l of lists) if (i < l.length) out.push(l[i])
  return out
}

/**
 * Read every source this search is allowed, in parallel. A source that fails,
 * is blocked or has no page for this area contributes nothing and is named in
 * the status; the search itself never fails because another site did.
 */
async function readExternal(
  c: SearchCriteria,
  sources: readonly ExternalSource[],
  notRead: ExternalStatus,
): Promise<{ cards: ListingCard[]; statRows: StatRow[]; external: ExternalStatus }> {
  if (!sources.length) return { cards: [], statRows: [], external: notRead }
  // A city of its own that no site has a page we know for: nothing is read — not Toronto's pages in its place
  // (the Realtor.ca reader looks under /on/toronto/, and Rentals.ca's parser keeps Ontario addresses only).
  if (cityOfItsOwn(c)) return { cards: [], statRows: [], external: { status: 'unavailable', reason: NO_EXTERNAL_PAGE, tried: [], ok: [] } }
  const key = process.env.JINA_API_KEY
  if (!key) return { cards: [], statRows: [], external: { status: 'no_key', tried: [...sources] } }
  const where = searchPlace(c)
  const type = normalizeType(c)
  type One = { source: ExternalSource; cards: ListingCard[]; rows: StatRow[]; ok: boolean; skipped: boolean; reason?: string }
  const one = async (source: ExternalSource): Promise<One> => {
    try {
      if (source === 'realtor') {
        const r = await jinaRealtor(c)
        // parseRealtor stamps every row "Toronto"; the city is the one whose pages were read (none for a GTA-wide search).
        const city = /^(greater toronto area|gta)$/.test(where.city) ? undefined : where.city.replace(/\b[a-z]/g, (ch) => ch.toUpperCase())
        return { source, cards: r.cards.map((l) => ({ ...l, city })), rows: r.statRows, ok: r.external.status === 'ok', skipped: false, reason: r.external.reason }
      }
      const r = source === 'rentals' ? await readRentalsCa(key, c, where, type) : await readKijiji(key, c, where, type)
      // -1: the site has no page we know for this city — not a failure, just not asked.
      return { source, cards: r.cards, rows: [], ok: r.status === 200, skipped: r.status === -1, reason: r.status === PAGE_BLOCKED ? `${source} bot check` : `${source} ${r.status}` }
    } catch (e) {
      return { source, cards: [], rows: [], ok: false, skipped: false, reason: String((e as Error)?.message || e).slice(0, 80) }
    }
  }
  const res = await Promise.all(sources.map(one))
  const tried = res.filter((r) => !r.skipped).map((r) => r.source)
  const ok = res.filter((r) => r.ok).map((r) => r.source)
  const seen = new Set<string>()
  const cards = interleave(res.map((r) => r.cards)).filter((l) => {
    const k = l.address.toLowerCase()
    if (seen.has(k)) return false
    seen.add(k)
    return true
  })
  const blocked = res.filter((r) => !r.ok && !r.skipped)
  for (const b of blocked) if (b.source !== 'realtor' && /bot check/.test(b.reason || '')) captureException(new Error(`external listings: ${b.reason}`), { route: 'listingSearch', level: 'warning' })
  const external: ExternalStatus = ok.length
    ? { status: 'ok', tried, ok }
    : { status: 'unavailable', reason: blocked.map((b) => b.reason).filter(Boolean).join(' · ').slice(0, 160) || NO_EXTERNAL_PAGE, tried, ok }
  return { cards, statRows: res.flatMap((r) => r.rows), external }
}

// ---------- deep links (2026-10-13) ----------
// The person opens Realtor.ca / Rentals.ca / Kijiji with their criteria. They go
// out with every search — in place of the cards when the sites are not read. Residential: the neighbourhood page when the area
// is a known Toronto neighbourhood slug, else the city page. Commercial: the
// commercial-space page for each city named (≤4).
export function buildExternalLinks(c: SearchCriteria, kind: CommercialKind | null): ExternalLink[] {
  const links: ExternalLink[] = []
  if (kind) {
    for (const city of searchAreas(c).slice(0, 4)) {
      links.push({ site: 'realtor', label: `Realtor.ca · ${city}`, url: listPageUrls(resolveRealtorBase(city), kind)[0] })
    }
    if (!links.length) links.push({ site: 'realtor', label: 'Realtor.ca', url: listPageUrls(resolveRealtorBase(c.area, c.area_candidates), kind)[0] })
    return links
  }
  // A city we have no page for is not linked to Toronto's pages either: only a site that has this city's own page.
  const away = cityOfItsOwn(c)
  if (away) {
    if (rentalsCaCity(away)) links.push({ site: 'rentals', label: 'Rentals.ca', url: rentalsCaUrl(away) })
    if (kijijiPage({}, { city: away, hoodSlugs: [] })) links.push({ site: 'kijiji', label: 'Kijiji', url: kijijiUrl(away) })
    return links
  }
  // A named GTA city (Markham, Mississauga…) gets its city page; a Toronto
  // neighbourhood gets its verified neighbourhood slug when one exists.
  const cityBase = resolveRealtorBase(c.area, c.area_candidates)
  const slugs = cityBase.startsWith('https://www.realtor.ca/on/toronto/') ? resolveRealtorSlugs([c.area, ...(c.area_candidates ?? [])], 1) : []
  const base = slugs.length ? `https://www.realtor.ca/on/toronto/${slugs[0]}` : cityBase
  const beds = typeof c.min_beds === 'number' && c.min_beds >= 1 && c.min_beds <= 4 ? Math.round(c.min_beds) : null
  const house = isHouseQuery(c.keywords, normalizeType(c))
  const path = house ? 'houses-for-rent' : beds ? `${beds}-bedroom-apartments-for-rent` : 'rentals'
  links.push({ site: 'realtor', label: 'Realtor.ca', url: `${base}/${path}` })
  const city = base.replace('https://www.realtor.ca/on/', '').split('/')[0].replace(/-/g, ' ')
  // Only a page that is about the searched city: an Ottawa search does not get the GTA's Kijiji (2026-12-08).
  if (rentalsCaCity(city)) links.push({ site: 'rentals', label: 'Rentals.ca', url: rentalsCaUrl(city) })
  if (kijijiPage({}, { city, hoodSlugs: [] })) links.push({ site: 'kijiji', label: 'Kijiji', url: kijijiUrl(city) })
  return links
}

// ---------- Stayloop's own listings ----------
async function searchStayloop(c: SearchCriteria): Promise<ListingCard[]> {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  // Server-side read (the turn route). anon lost SELECT on listings on 2026-10-11
  // (PropTx readiness: the public pages read through /api/listings/*), and this
  // query kept using the anon key — PostgREST answered 42501, the catch-all
  // returned [], and every home search said「库里没有符合条件的房源」for two
  // weeks (user report 2026-10-27). The service role reads exactly what the
  // public listings page shows: active, shown, verified-or-Realtor, with photos.
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
  if (!url || !key) return []
  const p = new URLSearchParams()
  p.set(
    'select',
    'id,title,address,unit,city,neighborhood,monthly_rent,bedrooms,bathrooms,sqft,trust_tier,images,amenities,has_den,slug,source,verification_status,is_test,available_date,pet_policy,pets_allowed,property_type,photo_count,listed_by'
  )
  p.set('is_active', 'eq.true')
  p.set('display_internet', 'eq.true')
  const wantType = normalizeType(c)
  if (wantType) {
    // Strict: rows without a property_type are excluded from typed searches —
    // an unclassified house showing up in a 公寓 search is exactly the bug.
    p.set('property_type', `in.(${TYPE_MATCHES[wantType].join(',')})`)
  }
  // Same visibility rule as the public listings page: verified, or
  // Realtor.ca-sourced (which display without verification). Combined with
  // the area OR-group via and=() — PostgREST allows only one bare `or` param.
  const visibility = LISTING_VISIBILITY_OR_GROUP
  // Location filter honours BOTH the plain area and the model-resolved
  // landmark neighbourhoods — a landmark turn may carry candidates with no
  // area at all, and skipping the filter then leaks other cities' rows.
  const areas = [c.area, ...(c.area_candidates ?? [])]
    .map((a) => (a || '').trim())
    .filter(Boolean)
  if (areas.length) {
    // Match city OR neighborhood OR address, for any area term. Spaces
    // become `*` wildcards so "North York" matches without value quoting.
    const ors = areas
      .map((a) => {
        const pat = `*${a.replace(/[,()"']/g, ' ').trim().replace(/\s+/g, '*')}*`
        return `city.ilike.${pat},neighborhood.ilike.${pat},address.ilike.${pat}`
      })
      .join(',')
    p.set('and', `(${visibility},or(${ors}))`)
  } else {
    p.set('or', `(${LISTING_VISIBILITY_OR})`)
  }
  if (c.max_price) p.set('monthly_rent', `lte.${Math.round(c.max_price)}`)
  if (c.min_beds) p.set('bedrooms', `gte.${Math.round(c.min_beds)}`)
  p.set('order', 'monthly_rent.asc')
  p.set('limit', String(Math.min(c.count ?? LISTINGS_PAGE, 60)))
  try {
    const res = await fetch(`${url}/rest/v1/listings?${p.toString()}`, {
      headers: { apikey: key, Authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(6000),
    })
    if (!res.ok) {
      // A permission or shape error is not "no listings": say so in the server log instead of hiding it.
      console.warn('[listingSearch] stayloop query failed', res.status, (await res.text().catch(() => '')).slice(0, 160))
      return []
    }
    const rows = ((await res.json()) as Record<string, unknown>[]).filter((r) => hasUsablePhotos(r.images))
    return rows.map((r) => {
      const imgs = r.images as unknown[] | null
      const amen = r.amenities as unknown[] | null
      return {
        // Realtor-imported rows are admitted by the visibility filter; label
        // them by their real source so the chat card shows the external /
        // unverified banner instead of counting them as Stayloop inventory.
        id: String(r.id),
        source: (r.source === 'realtor' ? 'realtor' : 'stayloop') as 'stayloop' | 'realtor',
        // 代客发布: the registered agent and brokerage a home is listed by, as the database derived it
        listed_by: parseListedBy(r.listed_by),
        is_test: r.is_test === true || /^\s*\[TEST\]/i.test(String(r.title || r.address || '')),
        title: (r.title as string) || (r.address as string) || '房源',
        address: (() => {
          const a = ((r.address as string) || '').trim()
          const u = r.unit ? String(r.unit).trim() : ''
          // Some rows already embed the unit in the address ("605 - 28 Avondale…").
          return u && !a.toLowerCase().startsWith(u.toLowerCase()) ? `${u} - ${a}` : a
        })(),
        unit: r.unit ? String(r.unit) : undefined,
        has_den: r.has_den === true,
        available_date: (r.available_date as string) || undefined,
        pet_policy: ((r.pet_policy as string) || (r.pets_allowed as string)) || undefined,
        property_type: (r.property_type as string) || undefined,
        photo_count: Array.isArray(r.images) ? r.images.length : typeof r.photo_count === 'number' ? r.photo_count : undefined,
        neighborhood: (r.neighborhood as string) || undefined,
        city: (r.city as string) || undefined,
        price: Number(r.monthly_rent) || 0,
        beds: Number(r.bedrooms) || 0,
        baths: r.bathrooms != null ? Number(r.bathrooms) : undefined,
        sqft: (r.sqft as number) || undefined,
        tier: (r.trust_tier as number) || undefined,
        image: Array.isArray(imgs) && imgs[0] ? String(imgs[0]) : STOCK[0],
        tags: [
          ...(r.has_den ? ['den'] : []),
          ...(Array.isArray(amen) ? amen.slice(0, 3).map(String) : []),
        ],
        url: r.slug ? `/listings/${r.slug}` : '/listings',
      }
    })
  } catch {
    return []
  }
}

// ---------- Live Realtor.ca via Jina (search → reader → parse) ----------
function isHouseQuery(kw?: string | null, propertyType?: string | null): boolean {
  if (propertyType === 'house' || propertyType === 'townhouse') return true
  if (propertyType === 'apartment' || propertyType === 'condo') return false
  return /house|整栋|独立屋|townhouse|联排|town\s?home/i.test(kw || '')
}

// Neighbourhood name → Realtor.ca URL slug ("Bay Street Corridor" →
// "bay-street-corridor"). Strictly [a-z0-9-] and the host is hardcoded at the
// call site, so model-provided names can never steer the fetch off-site.
function slugifyArea(name: string): string | null {
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '')
  return /^[a-z0-9-]{3,60}$/.test(slug) ? slug : null
}

// Realtor.ca's neighbourhood slugs are NOT the TREB community names the model
// knows: "Church-Yonge Corridor" is split into Church & Wellesley / Downtown
// Yonge East / Yonge-Bay Corridor on Realtor.ca, TMU's area is "ryerson", and
// there is no "university" page. An unknown slug returns the generic map page
// (HTTP 200, zero rows) — probed 2026-09-25 after a TMU 2-bed search found
// nothing. Only slugs verified to serve listings go in here.
const REALTOR_SLUG_ALIASES: Record<string, string[]> = {
  'church-yonge-corridor': ['church-wellesley', 'downtown-yonge-east', 'yonge-bay-corridor'],
  'church-yonge': ['church-wellesley', 'downtown-yonge-east', 'yonge-bay-corridor'],
  'church-and-wellesley': ['church-wellesley'],
  'downtown-yonge': ['downtown-yonge-east', 'yonge-bay-corridor'],
  ryerson: ['ryerson', 'downtown-yonge-east', 'church-wellesley'],
  'ryerson-university': ['ryerson', 'downtown-yonge-east', 'church-wellesley'],
  'toronto-metropolitan-university': ['ryerson', 'downtown-yonge-east', 'church-wellesley'],
  tmu: ['ryerson', 'downtown-yonge-east', 'church-wellesley'],
  university: ['kensington-chinatown', 'bay-street-corridor'],
  'university-of-toronto': ['kensington-chinatown', 'bay-street-corridor'],
}

/** Model-provided neighbourhood names → Realtor.ca slugs to read, best first, deduped. */
export function resolveRealtorSlugs(candidates: readonly (string | null | undefined)[], max = 4): string[] {
  const out: string[] = []
  for (const name of candidates) {
    const slug = name ? slugifyArea(name) : null
    if (!slug) continue
    for (const s of REALTOR_SLUG_ALIASES[slug] ?? [slug]) if (!out.includes(s)) out.push(s)
  }
  return out.slice(0, max)
}

import { classifyRealtorPage } from './realtorPage'
export { classifyRealtorPage }

/** Pseudo-status for "Realtor.ca's bot check answered instead of the page" (kept out of the HTTP range). */
export const REALTOR_BLOCKED = 599

// `status` is the reader's HTTP status (0 = network/timeout; 404 = no such area
// page; REALTOR_BLOCKED = bot check) so the caller can tell a provider outage
// from an empty page. A bot-check answer is FINAL: until 2026-10-13 it was
// retried through the reader's proxy pool to get past the check — that retry
// is gone and must not come back (./externalRentals.ts, rule 1). Blocked means
// this source is unavailable for this search and the reply links to the site.
export async function readRealtorPage(
  key: string,
  pageUrl: string,
  c: SearchCriteria,
): Promise<{ cards: ListingCard[]; rows: StatRow[]; status: number }> {
  // Only ever a genuine realtor.ca list page — never a host that slipped in from a search result.
  if (!/^https:\/\/(www\.)?realtor\.ca\/on\//i.test(pageUrl)) return { cards: [], rows: [], status: 0 }
  const r = await readPlain(key, pageUrl, { timeoutMs: 22000, blocked: (text) => classifyRealtorPage(text) === 'blocked' })
  if (r.status === PAGE_BLOCKED) return { cards: [], rows: [], status: REALTOR_BLOCKED }
  if (r.status !== 200) return { cards: [], rows: [], status: r.status }
  if (classifyRealtorPage(r.text) === 'nopage') return { cards: [], rows: [], status: 404 }
  return { ...parseRealtor(r.text, c), status: 200 }
}

// Provider-level failure codes: key rejected, prepaid balance exhausted,
// quota. Anything else (404 slug, 5xx) is a page problem, not the account.
const PROVIDER_DOWN = new Set([401, 402, 403, 429])
export function externalFromStatuses(statuses: number[]): ExternalStatus {
  if (statuses.some((st) => st === 200)) return { status: 'ok' }
  const down = statuses.find((st) => PROVIDER_DOWN.has(st))
  if (down) {
    const reason = down === 402 ? 'jina 402 · balance exhausted' : `jina ${down}`
    captureException(new Error(`Realtor.ca live source unavailable: ${reason}`), { route: 'listingSearch', level: 'warning', extra: { statuses } })
    return { status: 'unavailable', reason }
  }
  if (statuses.some((st) => st === REALTOR_BLOCKED)) {
    const reason = 'realtor.ca bot check'
    captureException(new Error(`Realtor.ca live source unavailable: ${reason}`), { route: 'listingSearch', level: 'warning', extra: { statuses } })
    return { status: 'unavailable', reason }
  }
  return statuses.length ? { status: 'unavailable', reason: `jina ${statuses.join('/')}` } : { status: 'unavailable', reason: 'no reads' }
}

// Jina renders only the first ~11 rows of any Realtor.ca list page (JS
// pagination is invisible to the reader, and the raw HTML carries the same
// 11 listings). The way to approach "该区域所有同户型挂牌价" is the UNION of
// the area's page VARIANTS — each surfaces a different subset: the
// bed-filtered SEO page, apartments, condos, and the generic rentals page.
// Measured on North York 2-bed: 7 → 22 unique units. All fetched in
// parallel, so wall-clock stays ≈ one page read.
// 2026-12-08: at most REALTOR_PAGES variants per area — the cards only top up
// the reply now (no market sample to fill), and fewer visits is the point.
const REALTOR_PAGES = 2
function statPageUrls(areaBase: string, beds: number | null | undefined, house: boolean): string[] {
  if (house) return [`${areaBase}/houses-for-rent`, `${areaBase}/rentals`]
  const urls = [`${areaBase}/apartments-for-rent`, `${areaBase}/condos-for-rent`, `${areaBase}/rentals`]
  if (beds && beds >= 1 && beds <= 4) urls.unshift(`${areaBase}/${beds}-bedroom-apartments-for-rent`)
  return urls.slice(0, REALTOR_PAGES)
}

async function jinaRealtor(c: SearchCriteria): Promise<{ cards: ListingCard[]; statRows: StatRow[]; external: ExternalStatus }> {
  const key = process.env.JINA_API_KEY
  if (!key) return { cards: [], statRows: [], external: { status: 'no_key' } }
  const EMPTY = (reason: string) => ({ cards: [] as ListingCard[], statRows: [] as StatRow[], external: { status: 'unavailable', reason } as ExternalStatus })
  const statuses: number[] = []
  const area = c.area || 'Toronto'
  const house = isHouseQuery(c.keywords, normalizeType(c))
  // A house search implies ≥3 beds unless the user said otherwise.
  const crit = { ...c, min_beds: c.min_beds ?? (house ? 3 : undefined) }

  const cards: ListingCard[] = []
  // Market sample: the PRIMARY area's pages only — mixing adjacent
  // neighbourhoods would misstate "该片区" on the card.
  const statRows: StatRow[] = []
  const seen = new Set<string>()
  const merge = (r: { cards: ListingCard[]; rows: StatRow[]; status: number } | null, primary: boolean) => {
    if (!r) return
    statuses.push(r.status)
    if (primary) statRows.push(...r.rows)
    for (const card of r.cards) {
      const k = card.address.toLowerCase()
      if (!seen.has(k)) {
        seen.add(k)
        cards.push(card)
      }
    }
  }

  // 0. Landmark path: the model already resolved a vague location ("多大附近")
  //    into official neighbourhoods, so read those pages DIRECTLY — no search
  //    hop needed.
  const typePath = house ? 'houses-for-rent' : (crit.min_beds && crit.min_beds >= 1 && crit.min_beds <= 4 ? `${crit.min_beds}-bedroom-apartments-for-rent` : 'apartments-for-rent')
  // TREB community names → the slugs Realtor.ca actually serves (aliases), up to four.
  const slugs = resolveRealtorSlugs(c.area_candidates ?? [])
  if (slugs.length) {
    // Primary area: ALL page variants IN PARALLEL — every one feeds the
    // market sample (deduped by address in buildMarket) and the card pool.
    const primaryBase = `https://www.realtor.ca/on/toronto/${slugs[0]}`
    const primaryReads = await Promise.all(
      statPageUrls(primaryBase, crit.min_beds, house).map((u) => readRealtorPage(key, u, crit)),
    )
    for (const r of primaryReads) merge(r, true)
    // Adjacent candidate pages top up CARDS only (consecutive searches
    // exclude already-shown addresses and drain thin pages fast).
    for (const slug of slugs.slice(1, 2)) {
      if (cards.length >= (c.count ?? LISTINGS_PAGE)) break
      merge(await readRealtorPage(key, `https://www.realtor.ca/on/toronto/${slug}/${typePath}`, crit), false)
    }
  }
  // Direct pages produced real rows (even if over budget) → that IS the
  // area's inventory; don't dilute it with the generic search fallback.
  if (statRows.length || cards.length) {
    cards.sort((a, b) => (house ? b.price - a.price : a.price - b.price))
    return { cards: cards.slice(0, Math.min(c.count ?? LISTINGS_PAGE, 60)), statRows, external: externalFromStatuses(statuses) }
  }
  // Direct pages answered but were empty for these criteria — the provider
  // is fine; the generic search hop below is a second chance, not a retry.
  const directOk = statuses.some((st) => st === 200)
  if (statuses.length && !directOk && statuses.some((st) => PROVIDER_DOWN.has(st))) return EMPTY(externalFromStatuses(statuses).reason || 'provider')

  // 1. Find the Realtor.ca rentals page for this area.
  let pageUrl: string | null = null
  // Distinct area bases among the type-matching results, best area match first.
  let searchBases: string[] = []
  try {
    const q = `${area} Toronto ${house ? 'houses homes for rent' : 'apartments for rent'} site:realtor.ca`
    const sres = await fetch(`https://s.jina.ai/?q=${encodeURIComponent(q)}`, {
      headers: { Authorization: `Bearer ${key}`, Accept: 'application/json', 'X-Respond-With': 'no-content' },
      signal: AbortSignal.timeout(18000),
    })
    if (!sres.ok) statuses.push(sres.status)
    if (sres.ok) {
      const d = (await sres.json()) as { data?: { url?: string }[] }
      const arr = Array.isArray(d?.data) ? d.data : []
      // Prefer a property-type-specific Realtor.ca page so a "house" search
      // doesn't land on the generic (mostly-condo) rentals page.
      const houseRe = /realtor\.ca\/on\/.+\/(houses?-for-rent|homes-for-rent|townhomes?-for-rent|detached)/i
      const aptRe = /realtor\.ca\/on\/.+\/(apartments-for-rent|condos?-for-rent|rentals)/i
      const anyRe = /realtor\.ca\/on\/.+\/(rentals|for-rent)/i
      // Among type-matching candidates, prefer the AREA-specific page: for
      // "University of Toronto" the results contain both the generic
      // /on/toronto/apartments-for-rent and the campus-specific slug —
      // taking the first regex hit used to always pick the generic one.
      const tokens = area.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2 && w !== 'toronto')
      const areaScore = (u: string) => tokens.reduce((n, t) => n + (u.toLowerCase().includes(t) ? 1 : 0), 0)
      const candidates = arr.map((r) => r.url || '').filter((u) => /realtor\.ca/i.test(u))
      const best = (re: RegExp | null): string | null => {
        let bestU: string | null = null
        let bestS = -1
        for (const u of candidates) {
          if (re && !re.test(u)) continue
          const s = areaScore(u)
          if (s > bestS) {
            bestS = s
            bestU = u
          }
        }
        return bestU
      }
      pageUrl = best(house ? houseRe : aptRe) || best(anyRe) || candidates[0] || null
      const typeRe = house ? houseRe : aptRe
      searchBases = Array.from(new Set(
        candidates
          .filter((u) => typeRe.test(u))
          .sort((a, b) => areaScore(b) - areaScore(a))
          .map((u) => u.match(/^(https:\/\/www\.realtor\.ca\/on\/[a-z0-9-]+(?:\/[a-z0-9-]+)?)\/[a-z0-9-]+$/i)?.[1] || '')
          .filter(Boolean),
      ))
    }
  } catch {
    /* fall through */
  }
  // Only ever hand the reader a genuine realtor.ca URL — never an arbitrary
  // host that slipped through the search results (SSRF hardening).
  if (!pageUrl || !/^https:\/\/(www\.)?realtor\.ca\//i.test(pageUrl)) {
    return directOk ? { cards: [], statRows: [], external: { status: 'ok' } } : EMPTY(externalFromStatuses(statuses).reason || 'no page')
  }

  // 2. Read the page — plus every sibling variant of the same area base, in
  //    parallel — parse all rows, then filter + rank for relevance. The
  //    search results usually name TWO or three real area pages for a TREB
  //    community that Realtor.ca splits (Church-Yonge Corridor → Church &
  //    Wellesley + Downtown Yonge East), so the runner-up base is read too.
  const baseRe = /^(https:\/\/www\.realtor\.ca\/on\/[a-z0-9-]+(?:\/[a-z0-9-]+)?)\/[a-z0-9-]+$/i
  const baseM = pageUrl.match(baseRe)
  const readSlugs = new Set(slugs)
  const runnerUp = searchBases
    .filter((b) => b !== baseM?.[1] && !readSlugs.has(b.split('/').pop() || ''))
    .slice(0, 1)
  const urls = baseM
    ? Array.from(new Set([pageUrl, ...statPageUrls(baseM[1], crit.min_beds, house), ...runnerUp.flatMap((b) => statPageUrls(b, crit.min_beds, house))])).slice(0, REALTOR_PAGES + 1)
    : [pageUrl]
  const reads = await Promise.all(urls.map((u) => readRealtorPage(key, u, crit)))
  for (const r of reads) merge(r, true)
  // Rank by budget relevance: houses → priciest-within-budget first
  // (closest to a high target like $6000); apartments → cheapest first.
  cards.sort((a, b) => (house ? b.price - a.price : a.price - b.price))
  return { cards: cards.slice(0, Math.min(c.count ?? LISTINGS_PAGE, 60)), statRows, external: externalFromStatuses(statuses) }
}

export function parseRealtor(md: string, c: SearchCriteria): { cards: ListingCard[]; rows: StatRow[] } {
  const out: ListingCard[] = []
  // Every bed-matching row (address + price), BEFORE the budget cap — the
  // honest market sample for the area, not just what fits the user's budget.
  // Address keys let the caller dedupe the same unit across page variants.
  const rows: StatRow[] = []
  for (const line of md.split('\n')) {
    if (!/\$[\d,]+\s*\/\s*Month/i.test(line)) continue
    const priceM = line.match(/\$([\d,]+)\s*\/\s*Month/i)
    if (!priceM) continue
    const price = parseInt(priceM[1].replace(/,/g, ''), 10)
    if (!price) continue
    const url = line.match(/\]\((https:\/\/www\.realtor\.ca\/real-estate\/[^)]+)\)/)?.[1]
    const image = line.match(/(https:\/\/cdn\.realtor\.ca\/listings\/[^)\s]+\.jpg)/)?.[1]
    const addrRaw = (line.match(/\/Month(?:ly)?\s+(.+?)\s+!\[/)?.[1] || '').trim()
    const bedsM = line.match(/(\d+)(?:\s*\+\s*(\d+))?\s+Bedrooms?/i)
    const bathsM = line.match(/(\d+)\s+Bathrooms?/i)
    const sqftM = line.match(/(\d+)[\d\-+]*\s+Square\s*Feet/i)
    const beds = bedsM ? parseInt(bedsM[1], 10) : 0
    const hasDen = !!(bedsM && bedsM[2])
    if (c.min_beds && beds < c.min_beds) continue
    const neighborhood = addrRaw.match(/\(([^)]+)\)/)?.[1]
    const street = addrRaw.split(',')[0].trim()
    rows.push({ address: street || addrRaw || `row-${rows.length}`, price })
    if (c.max_price && price > c.max_price) continue
    const sqft = sqftM ? parseInt(sqftM[1], 10) : 0
    out.push({
      id: url ? url.split('/').slice(-2, -1)[0] || `r-${out.length}` : `r-${out.length}`,
      source: 'realtor',
      // Language-neutral: the search runs server-side without the viewer's UI
      // language (site test 2026-10-02 · D-04 — the title was Chinese-only).
      title: hasDen ? `${beds}B + den` : beds ? `${beds}B` : 'Studio',
      address: street || addrRaw,
      neighborhood,
      city: 'Toronto',
      price,
      beds,
      baths: bathsM ? parseInt(bathsM[1], 10) : undefined,
      sqft: sqft > 0 ? sqft : undefined,
      image: image || STOCK[out.length % STOCK.length],
      url,
      tags: hasDen ? ['den'] : undefined,
      note: '外部房源 · Realtor.ca 实时 · 未经 Stayloop 验证',
      note_en: 'External listing · Realtor.ca live · not verified by Stayloop',
    })
    if (out.length >= 40) break // safety cap; caller ranks + slices to 4
  }
  return { cards: out, rows }
}

