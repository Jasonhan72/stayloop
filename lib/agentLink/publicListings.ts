// 个人 agent 的连接 · searching the homes that are publicly listed on Stayloop (2026-12-03).
//
// Why this exists: the first person to connect a real agent asked it for 「Stayloop 在北约克的房源」
// and it could only list the listings of the account itself — there was no tool for what anyone
// can browse on /listings.
//
// This is the one read in lib/agentLink that does not go through agent_link_run, because it is not
// the account's data: it is the public catalogue, the same rows GET /api/listings/search serves to
// a visitor who is not signed in. So it applies that endpoint's rules, all of them:
//   · active, verified, the seller allows internet display, the feed is not stale
//   · never a Realtor / MLS row
//   · no usable photo, no listing
//   · an address the seller withheld never leaves the server
//   · card fields only — no description, no photos, no coordinates, nobody's phone number
//   · a test listing is labelled as one
// tests/agentLink20261203 keeps the two in step. Limited like every other tool call (per connection
// and site-wide), and to a page of at most 20.
import type { SupabaseClient } from '@supabase/supabase-js'
import { hasUsablePhotos, isTestListing, LISTING_VISIBILITY_OR, TEST_LISTING_LABEL } from '@/lib/listingVisibility'
import { parseListedBy } from '@/lib/listings/listedBy'
import { LinkToolError, READ_BOUNDARY } from './read'

export const PUBLIC_LISTING_PAGE = { default: 10, max: 20 } as const
const COLUMNS = 'id,slug,address,unit,city,province,monthly_rent,bedrooms,bathrooms,sqft,neighborhood,pets_allowed,property_type,created_at,images,available_date,has_den,brokerage,display_address,is_test,listed_by'
const STALE_FEED_MS = 24 * 3600_000

type Obj = Record<string, unknown>

/** PostgREST filter values: strip the characters that have meaning in its grammar (same as the public search). */
const safeLike = (t: string) => t.replace(/[%,()*."'\\]/g, '').slice(0, 40)

/**
 * The words to look for, from what the agent passed as `area`: a neighbourhood, a street, a postal
 * prefix. Same rule as the search box on /listings — two characters at least, six words at most,
 * and 「多伦多 / Toronto」 alone is not a filter (nearly every listing matches it).
 */
export function searchTokens(area: unknown): string[] {
  if (typeof area !== 'string') return []
  return area.split(/[\s,，·]+/).map((t) => safeLike(t.trim().toLowerCase())).filter((t) => t.length >= 2 && !['多伦多', 'toronto'].includes(t)).slice(0, 6)
}

/** One listing as the public card shows it — and nothing the card does not show. */
export function listingOut(l: Obj): Obj {
  const shown = l.display_address !== false
  const test = isTestListing({ is_test: l.is_test as boolean | null, address: l.address as string | null })
  // 代客发布 (2026-12-08): a home a registered agent lists for a landlord client names the agent
  // and the employing brokerage together — never one without the other — and is not "by its landlord".
  const lb = parseListedBy(l.listed_by)
  return {
    id: l.id,
    address: shown ? (l.address ?? null) : null,
    unit: shown ? (l.unit ?? null) : null,
    address_withheld: !shown,
    neighbourhood: l.neighborhood ?? null, city: l.city ?? null, province: l.province ?? null,
    monthly_rent: l.monthly_rent ?? null,
    bedrooms: l.bedrooms ?? null, has_den: l.has_den === true, bathrooms: l.bathrooms ?? null, sqft: l.sqft ?? null,
    property_type: l.property_type ?? null,
    available_from: l.available_date ?? null,
    pets: l.pets_allowed ?? null,
    brokerage: lb ? lb.brokerage : (l.brokerage ?? null),
    listed_by: lb ? { kind: 'listing_agent', registered_name: lb.name, category: lb.category, brokerage: lb.brokerage } : { kind: 'landlord' },
    listed_at: l.created_at ?? null,
    ...(test ? { test_listing: true, test_listing_label: TEST_LISTING_LABEL } : {}),
    link: l.slug ? `https://www.stayloop.ai/listings/${l.slug}` : 'https://www.stayloop.ai/listings',
  }
}

const int = (v: unknown, min: number, max: number): number | null => {
  if (v == null || v === '') return null
  const n = Number(v)
  return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.floor(n))) : null
}

export async function searchPublicListings(admin: SupabaseClient, args: Obj, now = new Date()): Promise<Obj> {
  const limit = int(args.limit, 1, PUBLIC_LISTING_PAGE.max) ?? PUBLIC_LISTING_PAGE.default
  const offset = int(args.offset, 0, 2000) ?? 0
  const tokens = searchTokens(args.area)
  const minRent = int(args.min_rent, 0, 1_000_000)
  const maxRent = int(args.max_rent, 0, 1_000_000)
  const minBeds = int(args.min_bedrooms, 0, 20)
  const moveIn = typeof args.move_in === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(args.move_in) ? args.move_in : null

  let q = admin.from('listings').select(COLUMNS, { count: 'exact' })
    .eq('is_active', true)
    .eq('display_internet', true)
    .or(LISTING_VISIBILITY_OR)
    .or('feed_updated_at.is.null,feed_updated_at.gt.' + new Date(now.getTime() - STALE_FEED_MS).toISOString())
    .neq('source', 'realtor')
  if (minRent != null) q = q.gte('monthly_rent', minRent)
  if (maxRent != null) q = q.lte('monthly_rent', maxRent)
  if (minBeds != null) q = q.gte('bedrooms', minBeds)
  if (moveIn) q = q.or(`available_date.is.null,available_date.lte.${moveIn}`)
  if (tokens.length) q = q.or(tokens.map((t) => `address.ilike.*${t}*,unit.ilike.*${t}*,city.ilike.*${t}*,neighborhood.ilike.*${t}*`).join(','))
  q = args.sort === 'rent_low' ? q.order('monthly_rent', { ascending: true }) : args.sort === 'rent_high' ? q.order('monthly_rent', { ascending: false }) : q.order('created_at', { ascending: false })
  // over-fetch a little so rows without a usable photo can be dropped without a short page
  const { data, error, count } = await q.order('id', { ascending: true }).range(offset, offset + limit + 9)
  // a page past the end is an empty page, not a failure
  if (error && error.code !== 'PGRST103') throw new LinkToolError('not_available', 'Stayloop could not search listings just now.')
  const rows = ((error ? [] : data) as Obj[] | null ?? []).filter((l) => hasUsablePhotos(l.images)).slice(0, limit)
  return {
    searched: { area_words: tokens, min_rent: minRent, max_rent: maxRent, min_bedrooms: minBeds, move_in: moveIn },
    total: error ? 0 : (count ?? rows.length),
    listings: rows.map(listingOut),
    browse: 'https://www.stayloop.ai/listings',
    note: 'Homes listed on Stayloop itself — by their landlords, or (where `listed_by.kind` is `listing_agent`) by a registered agent acting for the landlord: when you mention such a home, name the agent together with the brokerage. Not an MLS feed and not the whole rental market. A listing marked `test_listing` is not a real rental: say so if you mention it. To apply or to ask a question, the person opens the `link`.',
    boundary: READ_BOUNDARY,
  }
}
