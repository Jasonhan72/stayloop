// 个人 agent 的连接 · 「做」第三批：房源 (第五期, 2026-12-08).
//
// 用户：「这个可以加一个muse等个人agent的mcp，需要muse等可以直接连接stayloop」→ where are the two
// statements confirmed? 「可以在muse的确认单上确认，然后自动完成在stayloop上的工作」.
//
// Two executors that exist only for a connected agent's cards, like the three in linkExecutors.ts:
//   · listing_publish — a registered agent publishes a landlord client's home (代客发布). The sheet
//     carries the two statements word for word (lib/agentListings/represent.ts, the publish page's
//     own wording), so the account holder's yes in their agent IS the declaration. On that yes the
//     declaration and the listing are written in one transaction, as the account, by agent_link_act
//     — the same two inserts the page makes, under the same guards: the database decides whether
//     the declaration may stand and derives what the public is told from the RECO registration.
//   · listing_shelf — one of the account's own listings off the market, or back on it: the write
//     the listings page makes. Putting a client's home back is re-checked by its guard.
//
// What does NOT come through a connection: photos. A listing made here has none, and no public
// surface shows a listing without photos (lib/listingVisibility.ts) — the sheet says so, and that
// the photos are added on the listing's edit page in Stayloop. Nothing here approves a listing
// either: it goes to /admin/verify like every other.
//
// The dry run reads everything the sheet is written from — the registration as it stands, the
// client and the agreement dates in the agent's own book, whether this account has a landlord
// record yet, where a listing stands — and hands it back as `facts`; the fingerprint covers them,
// so a sheet lapses when any of them changes before the yes.
import type { SupabaseClient } from '@supabase/supabase-js'
import { NextResponse } from 'next/server'
import { REPRESENTATION_BASIS } from '@/lib/agentListings/represent'
import { detectListingProvince, makeListingSlug, matchExistingListing } from '@/lib/listingPublish'
import { parseListedBy } from '@/lib/listings/listedBy'
import { PROPERTY_TYPES } from '@/lib/listings/quickDraft'
import { cardLink, type ExecKit, type LinkCard } from './linkExecutors'

type Obj = Record<string, unknown>
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/
const refuse = (reason: string, status: number, extra: Obj = {}) => NextResponse.json({ executed: false, reason, ...extra }, { status })

// ── what the account has: its listings, and (a registered agent) its landlord clients ────────────

export type OwnListing = {
  id: string; slug: string | null; address: string | null; unit: string | null; city: string | null; province: string | null
  monthly_rent: number | null; bedrooms: number | null; bathrooms: number | null; available_date: string | null
  is_active: boolean | null; status: string | null; verification_status: string | null; source: string | null; is_test: boolean | null; created_at: string | null
  /** how many photos the listing has (a listing with none is shown nowhere) */
  photos: number
  /** what the public is told about who lists it, when that is not the landlord */
  listed_by: unknown
  representation: { client_id: string; client_name: string; agreement_expires_at: string; problem: string | null } | null
}
export type BookClient = { id: string; name: string; representation_agreement_at: string | null; representation_agreement_expires_at: string | null; problem: string | null }
export type Registration = { legal_name: string | null; category: string | null; brokerage_name: string | null; reco_number: string | null; status: string | null; expires_at: string | null }
export type ListingsRaw = {
  open: boolean; registration: Registration | null; landlord_id: string | null; listings: OwnListing[]; clients: BookClient[]
  /** The account has more listings (or landlord clients) than one read returns. Then "it is not in the list" proves nothing: whoever decides on an absence refuses instead. */
  moreListings: boolean; moreClients: boolean
}

/** Raw: read as the account, under row-level security (agent_link_run 'listings'). For code in this folder, never an answer to the agent as it stands. */
export async function listingsRaw(admin: SupabaseClient, userId: string): Promise<ListingsRaw | null> {
  const { data, error } = await admin.rpc('agent_link_run', { p_user: userId, p_call: 'listings', p_args: {} })
  if (error || !data || typeof data !== 'object') return null
  const r = data as Obj
  const reg = r.registration && typeof r.registration === 'object' ? (r.registration as Registration) : null
  const listings = (Array.isArray(r.listings) ? r.listings : []) as OwnListing[]
  const clients = (Array.isArray(r.clients) ? r.clients : []) as BookClient[]
  const more = (total: unknown, got: number) => typeof total === 'number' && Number.isFinite(total) && total > got
  return {
    open: r.open === true,
    registration: reg,
    landlord_id: typeof r.landlord_id === 'string' ? r.landlord_id : null,
    listings, clients,
    moreListings: more(r.listings_total, listings.length), moreClients: more(r.clients_total, clients.length),
  }
}

/** The refusals the database can give for a represented listing (20261208_represented_listings.sql). */
const REP_CODE = /registration_not_live|client_not_found|client_not_landlord|agreement_dates_missing|agreement_not_started|agreement_expired|represented_ontario_only|agent_listings_closed|representation_not_found|representation_not_owner|renewal_due|no_landlord_record/

async function actAs(admin: SupabaseClient, userId: string, linkId: string, call: string, args: Obj): Promise<{ data: Obj | null; error: string | null }> {
  const { data, error } = await admin.rpc('agent_link_act', { p_user: userId, p_call: call, p_link: linkId, p_args: args })
  if (error) return { data: null, error: error.message || 'failed' }
  return { data: (data && typeof data === 'object' ? data : null) as Obj | null, error: null }
}

// ── listing_publish ──────────────────────────────────────────────────────────────────────────────
// metadata: { client_id, address, unit, city, postal_code, monthly_rent, bedrooms, bathrooms,
//             property_type, sqft, available_date, title, description, basis_version }

export type PublishFields = {
  client_id: string; address: string; unit: string | null; city: string; postal_code: string | null
  monthly_rent: number; bedrooms: number; bathrooms: number; property_type: string; sqft: number | null
  available_date: string | null; title: string | null; description: string | null; basis_version: string
}

/** A day that exists on the calendar: "2027-02-31" has the right shape, parses in V8 (as 3 March) and is refused by Postgres — after the yes. */
export function isCalendarDay(v: unknown): v is string {
  if (typeof v !== 'string' || !DAY_RE.test(v)) return false
  const t = Date.parse(`${v}T00:00:00Z`)
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === v
}

const text = (v: unknown, max: number): string | null => (typeof v === 'string' && v.trim() && v.length <= max ? v : null)
const whole = (v: unknown, min: number, max: number): number | null => (typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max ? v : null)

/** The card's listing, or null when anything on it is not what act.ts would have written. */
export function publishFieldsOf(metadata: Obj | null | undefined): PublishFields | null {
  const m = metadata || {}
  const clientId = typeof m.client_id === 'string' && UUID_RE.test(m.client_id) ? m.client_id.toLowerCase() : null
  const address = text(m.address, 300)
  const city = text(m.city, 80)
  const rent = whole(m.monthly_rent, 100, 100_000)
  const beds = whole(m.bedrooms, 0, 20)
  const baths = typeof m.bathrooms === 'number' && Number.isFinite(m.bathrooms) && m.bathrooms >= 0 && m.bathrooms <= 20 && Number.isInteger(m.bathrooms * 2) ? m.bathrooms : null
  const type = typeof m.property_type === 'string' && (PROPERTY_TYPES as readonly string[]).includes(m.property_type) ? m.property_type : null
  if (!clientId || !address || address.trim().length < 3 || !city || rent == null || beds == null || baths == null || !type) return null
  if (m.unit != null && !text(m.unit, 40)) return null
  if (m.postal_code != null && !text(m.postal_code, 12)) return null
  if (m.sqft != null && whole(m.sqft, 50, 50_000) == null) return null
  if (m.available_date != null && !isCalendarDay(m.available_date)) return null
  if (m.title != null && !text(m.title, 120)) return null
  if (m.description != null && !text(m.description, 4000)) return null
  if (typeof m.basis_version !== 'string' || !m.basis_version) return null
  return {
    client_id: clientId, address, unit: text(m.unit, 40), city, postal_code: text(m.postal_code, 12),
    monthly_rent: rent, bedrooms: beds, bathrooms: baths, property_type: type, sqft: m.sqft == null ? null : whole(m.sqft, 50, 50_000),
    available_date: typeof m.available_date === 'string' ? m.available_date : null,
    title: text(m.title, 120), description: text(m.description, 4000), basis_version: m.basis_version,
  }
}

/** Exactly what would be published, as one text — the sheet's fingerprint covers it. */
export function publishLine(f: PublishFields): string {
  return [
    `client=${f.client_id}`, `address=${f.address}`, `unit=${f.unit ?? ''}`, `city=${f.city}`, `postal=${f.postal_code ?? ''}`,
    `rent=${f.monthly_rent}`, `bedrooms=${f.bedrooms}`, `bathrooms=${f.bathrooms}`, `type=${f.property_type}`, `sqft=${f.sqft ?? ''}`,
    `available=${f.available_date ?? ''}`, `basis=${f.basis_version}`, `title=${f.title ?? ''}`, 'description:', f.description ?? '',
  ].join('\n')
}

type PublishPlan =
  | { ok: true; fields: PublishFields; facts: Obj }
  | { ok: false; reason: string; status: number; extra?: Obj }

/** Every check the real run makes, without writing anything. */
async function planPublish(admin: SupabaseClient, userId: string, metadata: Obj | null): Promise<PublishPlan> {
  const f = publishFieldsOf(metadata)
  if (!f) return { ok: false, reason: 'invalid_listing', status: 422 }
  // The wording the person agreed to must be the wording in force (a deploy in between changes it).
  if (f.basis_version !== REPRESENTATION_BASIS) return { ok: false, reason: 'statements_changed', status: 409 }
  // A registered agent's registration covers Ontario, and the row is written as Ontario: whatever the address says —
  // a postal code, a province, or only the city ("Montréal" with nothing else) — is read first, and anything else is refused.
  if (detectListingProvince(f.address, f.city, f.postal_code) !== 'ON') return { ok: false, reason: 'represented_ontario_only', status: 422 }

  const raw = await listingsRaw(admin, userId)
  if (!raw) return { ok: false, reason: 'listings unavailable', status: 500 }
  if (!raw.open) return { ok: false, reason: 'agent_listings_closed', status: 403 }
  const reg = raw.registration
  const by = reg ? parseListedBy({ kind: 'agent', name: reg.legal_name, category: reg.category, brokerage: reg.brokerage_name, reco_number: reg.reco_number, slug: null }) : null
  if (!reg || !by) return { ok: false, reason: 'registration_not_live', status: 403 }
  const client = raw.clients.find((c) => c.id === f.client_id) ?? null
  if (!client) return raw.moreClients ? { ok: false, reason: 'too_many_clients', status: 422 } : { ok: false, reason: 'client_not_found', status: 404 }
  // representation_problem_for(): the registration first, then this client's agreement
  if (client.problem) return { ok: false, reason: client.problem, status: 422 }
  if (!client.representation_agreement_at || !client.representation_agreement_expires_at) return { ok: false, reason: 'agreement_dates_missing', status: 422 }

  // One listing per home: the same address and unit already under this account is not published twice.
  const existing = matchExistingListing(
    raw.listings.map((l) => ({ id: l.id, slug: l.slug, address: l.address, unit: l.unit, status: l.status, is_active: l.is_active, verification_status: l.verification_status, source: l.source })),
    f.address, f.unit,
  )
  if (existing) return { ok: false, reason: 'listing_exists', status: 409, extra: { listing_id: existing.id, archived: existing.archived } }
  // not every listing of this account was read: that none matched does not show the home is new
  if (raw.moreListings) return { ok: false, reason: 'too_many_listings', status: 422 }

  return {
    ok: true, fields: f,
    facts: {
      listed_by: { name: by.name, category: by.category, brokerage: by.brokerage, reco_number: by.reco_number },
      client: { name: client.name, agreement_at: String(client.representation_agreement_at).slice(0, 10), agreement_expires_at: String(client.representation_agreement_expires_at).slice(0, 10) },
      // confirming makes this account a landlord record to hold the listing, when it has none
      opens_landlord_record: !raw.landlord_id,
    },
  }
}

export async function executeListingPublish(admin: SupabaseClient, userId: string, action: LinkCard, preview: boolean, kit: ExecKit): Promise<NextResponse> {
  const m = action.metadata || {}
  const link = cardLink(m)
  if (!link) return preview ? NextResponse.json({ preview: null, reason: 'no_executor_for_type' }) : kit.expire({ reason: 'no_executor_for_type' })
  const plan = await planPublish(admin, userId, m)
  if (!plan.ok) return refuse(plan.reason, plan.status, plan.extra)
  const f = plan.fields
  if (preview) return kit.preview({ subject: '', body: publishLine(f), to: null, facts: plan.facts })

  if (!(await kit.claim())) return kit.lostClaim()
  const made = await actAs(admin, userId, link.link_id, 'listing_publish', {
    client_id: f.client_id, address: f.address.trim(), unit: f.unit?.trim() ?? '', city: f.city.trim(), province: 'ON', postal_code: f.postal_code?.trim() ?? '',
    monthly_rent: f.monthly_rent, bedrooms: f.bedrooms, bathrooms: f.bathrooms, property_type: f.property_type, sqft: f.sqft ?? '',
    available_date: f.available_date ?? '', title: f.title ?? '', description: f.description ?? '',
    slug: makeListingSlug(f.address), basis_version: f.basis_version,
  })
  const listingId = typeof made.data?.listing_id === 'string' ? made.data.listing_id : null
  if (made.error || !listingId) {
    const code = (made.error || '').match(REP_CODE)?.[0] ?? (/insufficient scope/.test(made.error || '') ? 'insufficient_scope' : 'publish failed')
    await kit.release(code)
    return refuse(code, code === 'publish failed' ? 500 : 422)
  }
  const client = (plan.facts.client ?? {}) as Obj
  const out = {
    listing_id: listingId, slug: typeof made.data?.slug === 'string' ? made.data.slug : null,
    status: made.data?.verification_status === 'verified' ? 'verified' : 'awaiting_review',
    opened_landlord_record: made.data?.claimed_landlord === true,
  }
  return kit.finalize('executed_listing_publish',
    { ok: true, kind: 'listing_publish', ...out, sent_to: f.address },
    { ...out, address: f.address, unit: f.unit, client_name: client.name ?? null, represented: true })
}

// ── listing_shelf ────────────────────────────────────────────────────────────────────────────────
// metadata: { listing_id, on_shelf }

type ShelfPlan =
  | { ok: true; listing: OwnListing; onShelf: boolean; facts: Obj }
  | { ok: false; reason: string; status: number }

async function planShelf(admin: SupabaseClient, userId: string, metadata: Obj | null): Promise<ShelfPlan> {
  const m = metadata || {}
  const id = typeof m.listing_id === 'string' && UUID_RE.test(m.listing_id) ? m.listing_id.toLowerCase() : null
  if (!id || typeof m.on_shelf !== 'boolean') return { ok: false, reason: 'invalid_listing', status: 422 }
  const raw = await listingsRaw(admin, userId)
  if (!raw) return { ok: false, reason: 'listings unavailable', status: 500 }
  const l = raw.listings.find((x) => x.id === id) ?? null
  if (!l) return raw.moreListings ? { ok: false, reason: 'too_many_listings', status: 422 } : { ok: false, reason: 'listing_not_found', status: 404 }
  if (l.status === 'archived') return { ok: false, reason: 'listing_archived', status: 422 }
  const active = l.is_active === true
  if (active === m.on_shelf) return { ok: false, reason: m.on_shelf ? 'already_on_shelf' : 'already_off_shelf', status: 422 }
  // Putting a client's home back needs the switch to be open to this account, and the registration and the agreement
  // to stand today — everything guard_listing_representation checks again at the write, so the sheet is not made for
  // something the database will refuse.
  if (m.on_shelf && l.representation && !raw.open) return { ok: false, reason: 'agent_listings_closed', status: 403 }
  if (m.on_shelf && l.representation?.problem) return { ok: false, reason: l.representation.problem, status: 422 }
  return {
    ok: true, listing: l, onShelf: m.on_shelf,
    facts: {
      address: l.address, unit: l.unit, is_active: active, verification_status: l.verification_status, photos: Number(l.photos) || 0,
      client_name: l.representation?.client_name ?? null,
    },
  }
}

export async function executeListingShelf(admin: SupabaseClient, userId: string, action: LinkCard, preview: boolean, kit: ExecKit): Promise<NextResponse> {
  const m = action.metadata || {}
  const link = cardLink(m)
  if (!link) return preview ? NextResponse.json({ preview: null, reason: 'no_executor_for_type' }) : kit.expire({ reason: 'no_executor_for_type' })
  const plan = await planShelf(admin, userId, m)
  if (!plan.ok) return refuse(plan.reason, plan.status)
  const l = plan.listing
  if (preview) return kit.preview({ subject: '', body: `listing=${l.id}; on_shelf=${plan.onShelf}`, to: null, facts: plan.facts })

  if (!(await kit.claim())) return kit.lostClaim()
  const done = await actAs(admin, userId, link.link_id, 'listing_shelf', { listing_id: l.id, on_shelf: plan.onShelf })
  if (done.error || !done.data || typeof done.data.listing_id !== 'string') {
    // no row came back: the listing is no longer this account's, or it was deleted in between
    const code = done.error ? ((done.error.match(REP_CODE)?.[0]) ?? (/insufficient scope/.test(done.error) ? 'insufficient_scope' : 'shelf failed')) : 'listing_not_found'
    await kit.release(code)
    return refuse(code, code === 'shelf failed' ? 500 : 422)
  }
  const out = { listing_id: l.id, status: done.data.is_active === true ? 'on_the_market' : 'off_the_market' }
  return kit.finalize('executed_listing_shelf',
    { ok: true, kind: 'listing_shelf', ...out, sent_to: l.address },
    { ...out, address: l.address, unit: l.unit, on_shelf: plan.onShelf, represented: !!l.representation })
}
