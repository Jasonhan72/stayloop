// Rental listings on other sites, read for the AI conversation (2026-12-08).
//
// The owner's decision of 2026-12-08 brought back searching other sites from the
// conversation (lib/listings/externalSources.ts has the policy). This file is the
// one place that fetches a page of another site, and the rules it keeps are the
// reason it is one place:
//
//   1. PLAIN READS ONLY. One GET through the reader with our key and nothing else:
//      no proxy pool, no borrowed cookies, no browser fingerprints, no second try
//      "another way". A page that answers with a bot check, a challenge or a wall
//      is PAGE_BLOCKED → the source is "unavailable" for this search and the reply
//      links to the site instead. The site said no; that is the answer.
//   2. ONLY PAGES robots.txt ALLOWS. Every URL built here is a list page reached
//      by PATH (city, neighbourhood, bedrooms). Price, sort and facet query strings
//      are disallowed by Rentals.ca and Kijiji, so the budget and the rest are
//      filtered here, after the read. No URL built in this file carries a `?`.
//   3. FACTS, NOT COPY. A card carries the address or ad title, rent, layout, one
//      photo URL and the link back. Descriptions, phone numbers and contact names
//      on the page are never parsed out.
//   4. NOT STORED, NOT FOR A MODEL. The text is parsed by this code and handed to
//      the chat as cards. Pages are kept 15 minutes in the edge cache so repeat
//      questions do not hit the source again; nothing reaches the database.
import type { ListingCard } from './types'
import type { SearchCriteria } from './listingSearch'
import { listingCopyExcludesPeople } from './guardrail'
import { rentalsCaCity } from '@/lib/listings/externalSources'

/** Pseudo-status: the site answered with a bot check / challenge instead of the page (outside the HTTP range). */
export const PAGE_BLOCKED = 599

/** A challenge, a bot check or an access wall — what a reader gets when the site declines an automated visit. */
export function looksBlocked(text: string): boolean {
  if (/^Title:\s*(Just a moment|Attention Required|Access Denied|Pardon Our Interruption|Robot Check|Security Check|Are you (a )?human|Verify you are human|Request blocked)/im.test(text.slice(0, 800))) return true
  return text.length < 2500 && /(captcha|verify (that )?you are (a )?human|unusual traffic|checking your browser|enable javascript and cookies)/i.test(text)
}

const CACHE_SECONDS = 900
type EdgeCache = { match(req: Request): Promise<Response | undefined>; put(req: Request, res: Response): Promise<void> }
function edgeCache(): EdgeCache | null {
  return (globalThis as unknown as { caches?: { default?: EdgeCache } }).caches?.default ?? null
}
const cacheKey = (pageUrl: string) => new Request(`https://www.stayloop.ai/__external-page/${encodeURIComponent(pageUrl)}`)

export type PageRead = { status: number; text: string }

/**
 * One plain read of a public page. `status` is the reader's HTTP status, 0 for a
 * network error or timeout, PAGE_BLOCKED when the site answered with a check.
 * Only a real page is cached — a failure must never be remembered as "nothing there".
 */
export async function readPlain(key: string, pageUrl: string, opts: { timeoutMs?: number; blocked?: (text: string) => boolean } = {}): Promise<PageRead> {
  const cache = edgeCache()
  try {
    const hit = cache ? await cache.match(cacheKey(pageUrl)) : undefined
    if (hit) return { status: 200, text: await hit.text() }
  } catch { /* a cache miss by another name */ }
  try {
    const res = await fetch(`https://r.jina.ai/${encodeURI(pageUrl)}`, {
      headers: { Authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(opts.timeoutMs ?? 16000),
    })
    if (!res.ok) return { status: res.status, text: '' }
    const text = await res.text()
    if (looksBlocked(text) || opts.blocked?.(text)) return { status: PAGE_BLOCKED, text: '' }
    try {
      if (cache) await cache.put(cacheKey(pageUrl), new Response(text, { headers: { 'Cache-Control': `max-age=${CACHE_SECONDS}` } }))
    } catch { /* caching is a courtesy, not a requirement */ }
    return { status: 200, text }
  } catch {
    return { status: 0, text: '' }
  }
}

// ---------- what the person asked for, applied after the read ----------

type Want = { maxPrice: number | null; minBeds: number | null; type: string | null; rooms: boolean }

function wantOf(c: SearchCriteria, type: string | null): Want {
  const kw = `${c.keywords || ''} ${c.property_type || ''}`
  return {
    maxPrice: typeof c.max_price === 'number' && c.max_price > 0 ? c.max_price : null,
    minBeds: typeof c.min_beds === 'number' && c.min_beds > 0 ? c.min_beds : null,
    type,
    rooms: /\broom(s|mate)?\b|shared|合租|单间|分租|房间出租/i.test(kw),
  }
}

/** 'apartment' | 'condo' | 'house' | 'townhouse' | 'basement' | 'room' from a site's own word for it. */
export function typeOf(word: string | null | undefined): string | undefined {
  const w = (word || '').toLowerCase()
  if (!w) return undefined
  if (/room/.test(w)) return 'room'
  if (/basement/.test(w)) return 'basement'
  if (/town/.test(w)) return 'townhouse'
  if (/condo/.test(w)) return 'condo'
  if (/house|duplex|triplex|detached|bungalow/.test(w)) return 'house'
  if (/apartment|studio|bachelor|loft/.test(w)) return 'apartment'
  return undefined
}

function typeFits(want: string | null, got: string | undefined): boolean {
  if (!want || !got) return true
  if (want === 'apartment' || want === 'condo') return got === 'apartment' || got === 'condo'
  if (want === 'house') return got === 'house' || got === 'townhouse'
  return want === got
}

// A room in someone's home is not the apartment the person asked for: "Private Room", "Private Master Bedroom with
// Ensuite", "Bedroom in a shared house".
const ROOM_WORDS = /\b(room|rooms|roommate|roommates|shared|sublet|bed ?space)\b|\bprivate\s+(master\s+)?bedroom\b|\bmaster\s+bedroom\b|\bbedroom\s+in\s+(a\s+|an\s+)?(house|condo|apartment|basement|townhouse)\b|合租|单间|床位/i
const NOTE = (site: string, range: boolean) => ({
  note: `外部房源 · ${site} · 未经 Stayloop 核验${range ? '；这是整栋楼的挂牌，租金和户型是范围，以原页面为准' : ''}`,
  note_en: `External listing · ${site} · not verified by Stayloop${range ? '; a building listing — rent and layout are ranges, see the source page' : ''}`,
})
const num = (s: string) => parseFloat(s.replace(/,/g, ''))

// ---------- Rentals.ca ----------

// Toronto neighbourhood pages Rentals.ca links from its own Toronto page (read 2026-12-08).
// A neighbourhood outside this list reads the city page: guessing a slug gets a challenge page.
export const RENTALS_TORONTO_HOODS = new Set([
  'bay-street-corridor', 'church-yonge-corridor', 'corktown', 'danforth', 'financial-district', 'forest-hill-south', 'garden-district',
  'high-park-north', 'kensington-chinatown', 'leslieville', 'liberty-village', 'midtown-toronto', 'moss-park', 'mount-pleasant-east',
  'mount-pleasant-west', 'roncesvalles', 'south-riverdale', 'st-james-town', 'the-annex', 'the-beaches', 'waterfront-communities-the-island',
  'yonge-and-eglinton', 'yonge-stclair', 'yorkville',
])

/** The one Rentals.ca list page for this search, or null when the city is not one we know there. */
export function rentalsCaPage(c: SearchCriteria, where: { city: string; hoodSlugs: readonly string[] }): string | null {
  const city = rentalsCaCity(where.city)
  if (!city) return null
  const hood = city === 'toronto' ? where.hoodSlugs.find((s) => RENTALS_TORONTO_HOODS.has(s)) : undefined
  const beds = typeof c.min_beds === 'number' && c.min_beds >= 1 && c.min_beds <= 4 ? Math.round(c.min_beds) : null
  return `https://rentals.ca/${city}${hood ? `/${hood}` : ''}${beds ? `/${beds}-bedrooms` : ''}`
}

/** Rentals.ca list page (reader markdown) → cards that fit the search. Exported for tests. */
export function parseRentalsCa(md: string, c: SearchCriteria, type: string | null = null): ListingCard[] {
  const want = wantOf(c, type)
  const lines = md.split('\n').map((l) => l.trim())
  const out: ListingCard[] = []
  const seen = new Set<string>()
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^\[Details\]\((https:\/\/rentals\.ca\/[a-z0-9-]+\/[a-z0-9-]+)\)/)
    if (!m) continue
    const url = m[1]
    // The photos sit just above the Details line; the previous card ends at its `[](…)` line.
    let image: string | undefined
    for (let j = i - 1, n = 0; j >= 0 && n < 10; j--) {
      const l = lines[j]
      if (!l) continue
      n++
      if (/^\[\]\(|^## |^\[Details\]\(/.test(l)) break
      const im = l.match(/^!\[[^\]]*\]\((https:\/\/(?:images\.rentals\.ca|assets\.rentsync\.com)\/[^)\s]+)\)$/)
      if (im) image = im[1]
    }
    let price = 0, priceMax = 0, beds = -1, bedsMax = -1, baths = 0, bathsMax = 0, sqft = 0, sqftMax = 0
    let kind: string | undefined
    let addr = ''
    for (let j = i + 1, n = 0; j < lines.length && n < 14; j++) {
      const l = lines[j]
      if (!l) continue
      n++
      if (/^\[Details\]\(|^\[\]\(/.test(l)) break
      let x: RegExpMatchArray | null
      if ((x = l.match(/^\$([\d,]+)(?:\s*-\s*\$([\d,]+))?$/))) { price = num(x[1]); priceMax = x[2] ? num(x[2]) : 0 }
      else if ((x = l.match(/^\*\s+([\d.]+)(?:\s*-\s*([\d.]+))?\s+Bed/i))) { beds = num(x[1]); bedsMax = x[2] ? num(x[2]) : -1 }
      else if ((x = l.match(/^\*\s+([\d.]+)(?:\s*-\s*([\d.]+))?\s+Bath/i))) { baths = num(x[1]); bathsMax = x[2] ? num(x[2]) : 0 }
      else if ((x = l.match(/^\*\s+([\d,]+)(?:\s*-\s*([\d,]+))?\s+FT/i))) { sqft = num(x[1]); sqftMax = x[2] ? num(x[2]) : 0 }
      else if ((x = l.match(/^## (.+)$/))) addr = x[1].trim()
      else if (!kind && /^[a-z][a-z ]{2,28}$/i.test(l) && !/^verified$/i.test(l)) kind = typeOf(l)
    }
    if (!price || !addr || price < 300 || price > 60000) continue
    // "2650 St Clair Avenue West, Toronto, ON" → street · city · province. Ontario only.
    const parts = addr.split(',').map((s) => s.trim()).filter(Boolean)
    if (parts.length < 3 || parts[parts.length - 1].toUpperCase() !== 'ON') continue
    const street = parts.slice(0, -2).join(', ')
    const city = parts[parts.length - 2]
    const key = street.toLowerCase()
    if (!street || seen.has(key)) continue
    const topBeds = bedsMax >= 0 ? bedsMax : beds
    if (kind === 'room' && !want.rooms) continue
    if (want.maxPrice && price > want.maxPrice) continue
    if (want.minBeds && (topBeds < 0 || Math.floor(topBeds) < want.minBeds)) continue
    if (!typeFits(want.type, kind)) continue
    seen.add(key)
    const range = priceMax > price || (bedsMax >= 0 && Math.floor(bedsMax) !== Math.floor(Math.max(beds, 0)))
    const lowBeds = Math.max(0, Math.floor(beds))
    out.push({
      id: `rentals:${url.split('/').pop()}`,
      source: 'rentals',
      title: street,
      address: street,
      city,
      price,
      ...(priceMax > price ? { price_max: priceMax } : {}),
      beds: lowBeds,
      ...(bedsMax >= 0 && Math.floor(bedsMax) !== lowBeds ? { beds_max: Math.floor(bedsMax) } : {}),
      ...(baths ? { baths } : {}),
      ...(bathsMax > baths ? { baths_max: bathsMax } : {}),
      ...(sqft && !sqftMax ? { sqft } : {}),
      ...(sqft && sqftMax > sqft ? { sqft_min: sqft, sqft_max: sqftMax } : {}),
      ...(bedsMax < 0 && beds % 1 !== 0 ? { has_den: true } : {}),
      ...(kind && kind !== 'room' ? { property_type: kind } : {}),
      image,
      url,
      ...NOTE('Rentals.ca', range),
    })
    if (out.length >= 40) break
  }
  return out
}

// ---------- Kijiji ----------

const KIJIJI_TORONTO = new Set(['toronto', 'scarborough', 'north york', 'etobicoke', 'east york', 'york'])
const KIJIJI_YORK_REGION = new Set(['markham', 'richmond hill', 'vaughan', 'newmarket', 'aurora', 'stouffville', 'king'])
const KIJIJI_GTA = new Set(['mississauga', 'brampton', 'oakville', 'burlington', 'pickering', 'ajax', 'whitby', 'oshawa', 'milton', 'caledon'])
const kijijiWord = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')

/**
 * The one Kijiji list page for this search: the apartments & condos category for
 * the City of Toronto, York Region or the GTA, narrowed by a keyword (the
 * neighbourhood or city) and the bedroom count — both are path segments
 * (forms read 2026-12-08). Null outside the GTA: we do not know those pages.
 */
export function kijijiPage(c: SearchCriteria, where: { city: string; hoodSlugs: readonly string[] }): string | null {
  const city = where.city.trim().toLowerCase()
  let region: string, loc: string, word = ''
  if (!city || KIJIJI_TORONTO.has(city)) { region = 'city-of-toronto'; loc = 'l1700273'; word = where.hoodSlugs[0] || (city && city !== 'toronto' ? kijijiWord(city) : '') }
  else if (KIJIJI_YORK_REGION.has(city)) { region = 'markham-york-region'; loc = 'l1700274'; word = kijijiWord(city) }
  else if (KIJIJI_GTA.has(city)) { region = 'gta-greater-toronto-area'; loc = 'l1700272'; word = kijijiWord(city) }
  else if (city === 'greater toronto area' || city === 'gta') { region = 'gta-greater-toronto-area'; loc = 'l1700272' }
  else return null
  const n = typeof c.min_beds === 'number' ? Math.round(c.min_beds) : 0
  const beds = n === 1 ? '1+bedroom' : n === 2 || n === 3 ? `${n}+bedrooms` : ''
  const segs = [word, beds].filter(Boolean).join('/')
  return `https://www.kijiji.ca/b-apartments-condos/${region}/${segs ? `${segs}/` : ''}${word ? 'k0' : ''}c37${loc}${beds ? 'a27949001' : ''}`
}

/** Kijiji list page (reader markdown) → cards that fit the search. Exported for tests. */
export function parseKijiji(md: string, c: SearchCriteria, type: string | null = null): ListingCard[] {
  const want = wantOf(c, type)
  const lines = md.split('\n').map((l) => l.trim())
  const out: ListingCard[] = []
  const seen = new Set<string>()
  const isPrice = (l: string) => /^\$[\d,]+(\.\d\d)?$/.test(l) || /^Please Contact$/i.test(l)
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^### \[(.+)\]\((https:\/\/www\.kijiji\.ca\/v-[a-z0-9-]+\/[a-z0-9-]+\/[^/)\s]+\/(\d+))\)$/)
    if (!m) continue
    const title = m[1].replace(/\*\*/g, '').replace(/\s+/g, ' ').trim().slice(0, 90)
    const url = m[2]
    const id = m[3]
    if (!title || seen.has(id)) continue
    // Above the title: the price, and above that the ad's photo.
    let price = 0
    let image: string | undefined
    for (let j = i - 1, n = 0; j >= 0 && n < 4; j--) {
      const l = lines[j]
      if (!l || l === '*') continue
      n++
      if (/^### \[/.test(l)) break
      const p = l.match(/^\$([\d,]+)(?:\.\d\d)?$/)
      if (p && !price) { price = num(p[1]); continue }
      const im = l.match(/\]\((https:\/\/media\.kijiji\.ca\/api\/v1\/[a-z-]+-ads\/images\/[^)\s]+)\)$/)
      if (im) { image = im[1]; break }
    }
    // Below it: where it is, then the attribute list (beds · baths · type · parking · size), printed twice.
    let place = ''
    const attrs: string[] = []
    for (let j = i + 1, n = 0; j < lines.length && n < 26; j++) {
      const l = lines[j]
      if (!l || l === '•') continue
      n++
      if (/^### \[/.test(l) || isPrice(l)) break
      if (!place && !/^[*!\[]/.test(l)) { place = l; continue }
      const a = l.match(/^\*\s+(.+)$/)
      if (a) attrs.push(a[1].trim())
    }
    if (!price || price < 300 || price > 60000) continue
    const first = attrs.slice(0, 5)
    const bedWord = first[0] || ''
    const beds = /^\d+(\.5)?$/.test(bedWord) ? parseFloat(bedWord) : /bachelor|studio/i.test(bedWord) ? 0 : -1
    const baths = first[1] && /^\d+(\.5)?$/.test(first[1]) ? parseFloat(first[1]) : 0
    const kind = typeOf(first.find((a) => /^[a-z][a-z /]+$/i.test(a)))
    const sq = first.map((a) => a.match(/^([\d,]+)\s*sqft$/i)).find(Boolean)
    const room = kind === 'room' || ROOM_WORDS.test(title)
    if (room && !want.rooms) continue
    if (want.maxPrice && price > want.maxPrice) continue
    if (want.minBeds && (beds < 0 || Math.floor(beds) < want.minBeds)) continue
    if (!typeFits(want.type, kind)) continue
    // An ad whose title turns people away (a protected ground in the headline) is not repeated here.
    if (listingCopyExcludesPeople(title)) continue
    seen.add(id)
    const where = place.split(',').map((s) => s.trim()).filter(Boolean)
    const city = (where[where.length - 1] || '').replace(/^City of /i, '')
    out.push({
      id: `kijiji:${id}`,
      source: 'kijiji',
      title,
      address: title,
      ...(where.length > 1 ? { neighborhood: where[0] } : {}),
      ...(city ? { city } : {}),
      price,
      beds: Math.max(0, Math.floor(beds)),
      ...(beds > 0 && beds % 1 !== 0 ? { has_den: true } : {}),
      ...(baths ? { baths } : {}),
      ...(sq ? { sqft: num(sq[1]) } : {}),
      ...(kind && kind !== 'room' ? { property_type: kind } : {}),
      image,
      url,
      ...NOTE('Kijiji', false),
    })
    if (out.length >= 40) break
  }
  return out
}

// ---------- one read per site per search ----------

export type SiteRead = { cards: ListingCard[]; status: number; url: string | null }

// Rentals.ca's city pages carry featured buildings from the towns around it (a Mississauga tower on
// the Toronto page). A card stays only when its own city is the one searched — Toronto's former
// boroughs count as Toronto.
const TORONTO_PARTS = new Set(['toronto', 'north york', 'scarborough', 'etobicoke', 'east york', 'york'])
export function inSearchedCity(cardCity: string | undefined, city: string): boolean {
  const got = (cardCity || '').trim().toLowerCase()
  const want = city.trim().toLowerCase()
  if (!got || !want || want === 'greater toronto area' || want === 'gta') return true
  if (TORONTO_PARTS.has(want)) return TORONTO_PARTS.has(got)
  return got === want
}

export async function readRentalsCa(key: string, c: SearchCriteria, where: { city: string; hoodSlugs: readonly string[] }, type: string | null): Promise<SiteRead> {
  const url = rentalsCaPage(c, where)
  if (!url) return { cards: [], status: -1, url: null }
  const r = await readPlain(key, url)
  return { cards: r.status === 200 ? parseRentalsCa(r.text, c, type).filter((l) => inSearchedCity(l.city, where.city)) : [], status: r.status, url }
}

export async function readKijiji(key: string, c: SearchCriteria, where: { city: string; hoodSlugs: readonly string[] }, type: string | null): Promise<SiteRead> {
  const url = kijijiPage(c, where)
  if (!url) return { cards: [], status: -1, url: null }
  const r = await readPlain(key, url)
  return { cards: r.status === 200 ? parseKijiji(r.text, c, type) : [], status: r.status, url }
}
