'use client'


import { isTestListing, TEST_LISTING_LABEL } from '@/lib/listingVisibility'
import Link from 'next/link'
import { listingProvince, listingTitle, parkingStat } from '@/lib/listingDisplay'
import { petBanAllowed, postalCodeIn, rulesFor } from '@/lib/provinces'
import ListingLocationMap from '@/components/ListingLocationMap'
import { benchmarkAttribution, benchmarkLabel, readRentBenchmark, type RentBenchmark } from '@/lib/market/rentBenchmark'
import { daysOnMarket, fmtDistance, groupFeatures, lastPriceChange, pricePerSqft, walkMinutes, type ListingTransit, type PriceEvent } from '@/lib/listingInsights'
import { localizeValue, resolveDescription, resolveList, resolveValue } from '@/lib/listingLang'
import { type SimilarMatch } from '@/lib/listingSimilar'
import { ListingSection as Section } from '@/components/listing/ListingSection'
import { ListingRulesNote } from '@/components/listing/ListingRulesNote'
import { ListingDescription } from '@/components/listing/ListingDescription'
import { MoveInCosts, depositNote } from '@/components/listing/MoveInCosts'
import { RentHistory } from '@/components/listing/RentHistory'
import { TenantInsuranceCard } from '@/components/listing/TenantInsuranceCard'
import { addressWithUnit, bedsText, cityOnly, cleanBrokerName, similarDistanceText, similarLayoutText, similarRentText } from '@/components/listing/labels'
import { useParams } from 'next/navigation'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useSyncRef } from '@/lib/ui/useLatest'
import { useAuth } from '@/lib/useAuth'
import { writeAuditEvent } from '@/lib/agent/audit'
import ListingDataNotice from '@/components/listings/ListingDataNotice'
import Header from '@/components/Header'
import Footer from '@/components/Footer'
import { VerificationBadge } from '@/components/ListingBadges'
import { AgentPicker } from '@/components/AgentPicker'
import MlsHandoff from '@/components/listings/MlsHandoff'
import type { HandoffItem, PublicMlsListing } from '@/lib/listings/syndication'
import { ShowingRequestModal, type ShowingKind } from '@/components/ShowingRequestModal'
import { supabase } from '@/lib/supabase'
import { useT, type Lang } from '@/lib/i18n'
import { stampForTier } from '@/lib/passportStamps'
import { listedByCardLine, listedByName, listerWord, parseListedBy } from '@/lib/listings/listedBy'
import { favKey, useFavorites, type FavListing } from '@/lib/favorites'

/**
 * V5 ART · Listing Detail (L2)
 *
 * Layout (spec):
 *   - Hero photo gallery (1 lead + 4 small thumbs grid)
 *   - Main column: title block + stat strip + 5 sections
 *       1. 关于这套房源
 *       2. 生活配套
 *       3. 建筑信息（building / year / unit count）
 *       4. Walk Score / Transit / Bike
 *       5. Trust Tier 要求
 *   - Right aside (sticky):
 *       1. Submit-intent CTA card
 *       2. Landlord / agent contact card
 *       3. Similar listings (3 mini cards)
 *
 * Data: Supabase `listings` (V5 schema).
 */

interface DBListing {
  id: string
  /** landlords.id or (all current rows) the landlord's auth id — see lib/listingPublish.ts */
  landlord_id: string | null
  /** Seller display directives from a licensed feed (PropTx 8.14 / 8.15.02); defaults true. The route
   *  already blanks address / unit / coordinates when display_address is false. */
  display_address?: boolean | null
  display_avm?: boolean | null
  is_test?: boolean | null
  slug: string
  address: string
  unit: string | null
  city: string
  province: string
  postal_code: string | null
  monthly_rent: number
  bedrooms: number | null
  bathrooms: number | null
  sqft: number | null
  parking: string | null
  pet_policy: string | null
  first_occupied_after_2018?: boolean | null
  amenities: string[] | null
  utilities_included: string[] | null
  description: string | null
  title: string | null
  neighborhood: string | null
  trust_tier: number | null
  has_den: boolean | null
  match_score: number | null
  thumb_a: string | null
  thumb_b: string | null
  luna_note: string | null
  badge: string | null
  photo_count: number | null
  year_built: number | null
  available_date: string | null
  broker_name: string | null
  brokerage: string | null
  /** 代客发布: who lists it when that is a registered agent acting for the landlord (derived by the database) */
  listed_by?: unknown
  is_active: boolean
  created_at: string
  images: string[] | null
  // Realtor.ca / CREA DDF-aligned fields
  property_type: string | null
  ownership_title: string | null
  bedrooms_above_grade: number | null
  bedrooms_below_grade: number | null
  bathrooms_half: number | null
  sqft_max: number | null
  storeys: number | null
  land_size: string | null
  heating_type: string | null
  heating_fuel: string | null
  cooling: string | null
  basement_type: string | null
  exterior_finish: string | null
  appliances: string[] | null
  building_features: string[] | null
  pets_allowed: string | null
  parking_spaces: number | null
  maintenance_fee: number | null
  management_company: string | null
  cross_streets: string | null
  furnished: boolean | null
  deposit: number | null
  lease_term: string | null
  smoking_policy: string | null
  virtual_tour_url: string | null
  mls_number: string | null
  source: string | null
  verification_status: string | null
  source_url: string | null
  published_at: string | null
  // 2026-09-25 (StreetEasy comparison): price record + cached transit / geo
  price_history: PriceEvent[] | null
  transit: ListingTransit | null
  lat: number | null
  lng: number | null
  enriched_at: string | null
  /** 'archived' rows are excluded from similar homes. */
  status?: string | null
}

/** What /api/listings/enrich returns: cached transit + two aggregates the anonymous RLS cannot compute. */
type Insight = {
  lat: number | null
  lng: number | null
  transit: ListingTransit
  profile: { zh: string; en: string; generated_at: string } | null
  building: { other_active: number }
  neighborhood: { scope: 'neighborhood' | 'city'; name: string; all: { n: number; median: number | null }; same_beds: { n: number; median: number | null } }
  /** Source string → translation into the requested UI language (2026-10-02); null while the translation is still running or recently failed. */
  translations?: { lang: Lang; strings: Record<string, string> } | null
}

// Similar homes are found in two steps: the ranking columns of every candidate in
// the 6 km box (small rows, so the pool can be wide — downtown, a newest-first cut
// would drop the unit next door once inventory grows), then the card columns of
// the best few only.
/** Ranked candidates whose photos are checked; the first three with usable photos are shown. */

const tierLabel: Record<number,{ name: { zh: string; en: string }; reqs: { zh: string; en: string }[] }> = {
  1: {
    name: { zh: '需 身份章', en: 'Identity stamp required' },
    reqs: [{ zh: '身份证件验证', en: 'ID verification' }],
  },
  2: {
    name: { zh: '需 收入章', en: 'Income stamp required' },
    reqs: [
      { zh: '身份证件验证', en: 'ID verification' },
    ],
  },
  3: {
    name: { zh: '需 银行章', en: 'Bank stamp required' },
    reqs: [
      { zh: '身份证件验证', en: 'ID verification' },
      { zh: '银行透明度 90 天', en: '90-day bank transparency' },
      { zh: '现住址确认', en: 'Current address confirmed' },
    ],
  },
  4: {
    name: { zh: '需 信用 + 法庭章', en: 'Credit + court stamp required' },
    reqs: [
      { zh: '身份证件验证', en: 'ID verification' },
      { zh: '银行透明度 90 天', en: '90-day bank transparency' },
    ],
  },
}

// Same identity inputs + snapshot shape as the /listings browse cards and the
// agent-chat listing cards (lib/favorites.ts), so a favorite saved here reads
// as favorited on every other surface.
const favSnapshot = (l: DBListing): Omit<FavListing, 'savedAt'> => ({
  key: favKey({ source: l.source, id: l.id, url: `/listings/${l.slug}`, address: l.address }),
  source: l.source === 'realtor' ? 'realtor' : 'stayloop',
  // Same title as the H1, in every language (2026-10-02: " · Unit 515" was English on the Chinese favourites list).
  title: listingTitle(l.address, l.unit),
  address: l.address,
  neighborhood: l.neighborhood || undefined,
  city: l.city,
  price: l.monthly_rent,
  beds: l.bedrooms,
  baths: l.bathrooms,
  sqft: l.sqft,
  image: l.images && l.images.length > 0 ? l.images[0] : null,
  href: `/listings/${l.slug}`,
})

export default function ListingDetailPage() {
  const { lang } = useT()
  const zh = lang === 'zh'
  const params = useParams<{ slug: string }>()
  const slug = params?.slug
  const [listing, setListing] = useState<DBListing | null>(null)
  // Transit / building / neighbourhood facts (server-side, cached per listing)
  // and the CMHC / StatCan rent benchmark for this bedroom count (public.rent_benchmarks).
  const [insight, setInsight] = useState<Insight | null | undefined>(undefined)
  const [benchmark, setBenchmark] = useState<RentBenchmark | null>(null)
  // Transit, building and neighbourhood facts: one call per listing, without a
  // language, so they never wait on the translation model (2026-10-02).
  useEffect(() => {
    if (!listing) return
    let cancelled = false
    // 20 s cap: the route may wait on OSM; the section shows its fallback instead of a spinner for a minute (review 2026-09-25).
    fetch('/api/listings/enrich', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: listing.id }), signal: AbortSignal.timeout(20_000) })
      .then((r) => (r.ok ? (r.json() as Promise<Insight>) : null))
      .then((v) => { if (!cancelled) setInsight(v) })
      .catch(() => { if (!cancelled) setInsight(null) })
    return () => { cancelled = true }
  }, [listing?.id]) // eslint-disable-line react-hooks/exhaustive-deps
  // Stored text that exists only in the other language (Realtor.ca remarks,
  // Chinese-only free text) comes back translated from the enrich route, per UI
  // language (2026-10-02 · one language per page), in a call of its own
  // (`only: 'translations'`) that runs alongside the facts call above — the
  // route may wait up to 15 s for the model, and the transit / neighbourhood /
  // similar sections no longer wait with it. A language already translated is
  // not asked again; a translation still running is asked once more ~20 s later
  // (the route finishes it after the response and caches it).
  // Keyed `${listing id}:${lang}`, so another listing never reads this one's strings.
  const [translations, setTranslations] = useState<Record<string, Record<string, string>>>({})
  const translationsRef = useRef(translations)
  useSyncRef(translationsRef, translations)
  const trKey = listing ? `${listing.id}:${lang}` : ''
  const tr = translations[trKey] ?? null
  useEffect(() => {
    if (!listing) return
    const key = `${listing.id}:${lang}`
    if (translationsRef.current[key]) return
    let cancelled = false
    let retry: ReturnType<typeof setTimeout> | undefined
    const ask = (again: boolean) => {
      fetch('/api/listings/enrich', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: listing.id, lang, only: 'translations' }), signal: AbortSignal.timeout(20_000) })
        .then((r) => (r.ok ? (r.json() as Promise<Pick<Insight, 'translations'>>) : null))
        .then((v) => {
          if (cancelled) return
          const t = v?.translations
          if (t && t.lang === lang && t.strings && typeof t.strings === 'object') setTranslations((p) => ({ ...p, [key]: t.strings }))
          else if (v && t === null && !again) retry = setTimeout(() => ask(true), 20_000)
        })
        .catch(() => { /* the page keeps the originals under their language label */ })
    }
    ask(false)
    return () => { cancelled = true; if (retry) clearTimeout(retry) }
  }, [listing?.id, lang]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!listing) return
    let cancelled = false
    // The CMHC survey covers apartments (purpose-built zones / rental condos) by bedroom count: a detached
    // house or an unknown bedroom count has no comparable row (an 8-bed house read "300% above the 3+ bed condo average").
    const benchmarkType = listing.property_type === 'townhouse' ? 'townhouse' : listing.property_type === 'condo' ? 'condo' : listing.property_type === 'apartment' ? 'apartment' : null
    // The benchmark covers the Toronto CMA: no benchmark for a listing outside Ontario (2026-10-02).
    if (benchmarkType && listing.bedrooms != null && listingProvince(listing) === 'ON') {
      readRentBenchmark(listing.bedrooms, [listing.neighborhood, listing.city], benchmarkType)
        .then((b) => { if (!cancelled) setBenchmark(b) })
        .catch(() => { /* benchmark is optional */ })
    }
    return () => { cancelled = true }
  }, [listing?.id]) // eslint-disable-line react-hooks/exhaustive-deps
  // Similar homes nearby (2026-10-02 · user: location first, then layout, then rent):
  // null = no section (still loading, or no location to compare), [] = the "nothing within 6 km" line.
  const [similar, setSimilar] = useState<SimilarMatch<DBListing>[] | null>(null)
  // A posted MLS® hand-off (V0.8 第二项 · 第 3 步): number + link the agent wrote back, from the same route.
  const [mls, setMls] = useState<PublicMlsListing | null>(null)
  // The owner's own hand-off rows for this listing (any status), loaded only for the owner.
  const [ownHandoffs, setOwnHandoffs] = useState<HandoffItem[] | null>(null)
  const [handoffTick, setHandoffTick] = useState(0)
  const [loading, setLoading] = useState(true)
  const [fieldAgentOpen, setFieldAgentOpen] = useState(false)
  // Showing request / question to the landlord → /api/showing-intent →
  // one card on the landlord's agent (2026-09-22). Realtor.ca imports have
  // no Stayloop landlord, so those keep the brokerage contact only.
  const [intentKind, setIntentKind] = useState<ShowingKind | null>(null)
  const [galleryOpen, setGalleryOpen] = useState(false)
  const [galleryIdx, setGalleryIdx] = useState(0)
  const { isFav, toggle } = useFavorites()
  const [copied, setCopied] = useState(false)
  // Cross-hat rules (design/multi-role-accounts-2026-09.md §3): the viewer
  // cannot apply to, request a showing of, or pick an agent for their own
  // listing; a listing whose landlord is a verified RECO registrant is
  // labelled as such (TRESA s.32 — the landlord discloses, we label).
  const auth = useAuth()
  const [ownIds, setOwnIds] = useState<string[]>([])
  const [landlordIsRegistrant, setLandlordIsRegistrant] = useState(false)
  const [landlordAuthId, setLandlordAuthId] = useState<string | null>(null)
  // The registrant landlord's public agent profile, when they published one (2026-10-21).
  const [landlordProfileSlug, setLandlordProfileSlug] = useState<string | null>(null)
  useEffect(() => {
    if (auth.loading || !auth.user) { setOwnIds([]); return }
    const uid = auth.user.id
    supabase.from('landlords').select('id').or(`id.eq.${uid},auth_id.eq.${uid}`)
      .then(({ data }) => setOwnIds([uid, ...((data || []) as { id: string }[]).map(r => r.id)]))
  }, [auth.loading, auth.user])
  // Audit trail of listing views for signed-in accounts (MLS rules want consumer activity on
  // listing pages auditable, PropTx 8.13); one row per listing per page load, never for anonymous visitors.
  const viewedRef = useRef<string | null>(null)
  useEffect(() => {
    if (auth.loading || !auth.user || !listing?.id || viewedRef.current === listing.id) return
    viewedRef.current = listing.id
    void writeAuditEvent(supabase, {
      actorId: auth.user.id,
      action: 'listing_viewed',
      targetType: 'listing',
      targetId: listing.id,
      metadata: { slug: listing.slug, source: listing.source ?? 'stayloop', brokerage: listing.brokerage ?? null },
    }).catch(() => {})
  }, [auth.loading, auth.user, listing?.id, listing?.slug, listing?.source, listing?.brokerage])
  useEffect(() => {
    if (!listing?.landlord_id) { setLandlordIsRegistrant(false); setLandlordAuthId(null); setLandlordProfileSlug(null); return }
    // listings.landlord_id is landlords.id for every row published through
    // claim_landlord (review 2026-09-14) — resolve the auth id through the
    // public directory view, which carries both.
    ;(async () => {
      const { data } = await supabase.from('agent_directory').select('auth_id, profile_slug').or(`auth_id.eq.${listing.landlord_id},landlord_id.eq.${listing.landlord_id}`).maybeSingle()
      setLandlordIsRegistrant(!!data)
      setLandlordAuthId((data as { auth_id?: string } | null)?.auth_id ?? null)
      setLandlordProfileSlug((data as { profile_slug?: string | null } | null)?.profile_slug ?? null)
    })()
  }, [listing?.landlord_id])
  const isOwnListing = !!listing?.landlord_id && ownIds.includes(listing.landlord_id)
  useEffect(() => {
    if (!isOwnListing || !listing?.id || !auth.session?.access_token) { setOwnHandoffs(null); return }
    let on = true
    fetch('/api/listings/mls-handoff', { headers: { Authorization: `Bearer ${auth.session.access_token}` } })
      .then((r) => (r.ok ? r.json() : { items: [] }))
      .then((j: { items?: HandoffItem[] }) => { if (on) setOwnHandoffs((j.items ?? []).filter((i) => i.listing_id === listing.id && i.channel === 'mls')) })
      .catch(() => { if (on) setOwnHandoffs([]) })
    return () => { on = false }
  }, [isOwnListing, listing?.id, auth.session?.access_token, handoffTick])
  // The prospect's own conversation with this listing's landlord (找得到人
  // 2026-09-30). One lookup, only once we know the viewer is signed in and not
  // the owner (ownIds always holds the uid once resolved); re-checked after the
  // ask/showing modal closes, because the first message creates the thread.
  // Realtor.ca imports have no Stayloop landlord — no conversation, no lookup.
  const [inquiryThreadId, setInquiryThreadId] = useState<string | null>(null)
  const [inquiryCheck, setInquiryCheck] = useState(0)
  const viewerId = auth.user?.id ?? null
  const ownResolved = ownIds.length > 0
  useEffect(() => {
    if (!listing?.id || listing.source === 'realtor' || !viewerId || !ownResolved || isOwnListing) { setInquiryThreadId(null); return }
    let on = true
    supabase.rpc('find_listing_thread', { p_listing: listing.id })
      .then(({ data }) => { if (on) setInquiryThreadId(data ? String(data) : null) })
    return () => { on = false }
  }, [listing?.id, listing?.source, viewerId, ownResolved, isOwnListing, inquiryCheck])

  const onShare = useCallback(async () => {
    const url = window.location.href
    const title = listing
      ? `${listingTitle(listing.address, listing.unit)} · $${listing.monthly_rent.toLocaleString()}${zh ? '/月' : '/mo'} · Stayloop`
      : 'Stayloop'
    if (typeof navigator.share === 'function') {
      try {
        await navigator.share({ title, url })
      } catch {
        // User dismissed the native share sheet — nothing else to do.
      }
      return
    }
    try {
      await navigator.clipboard.writeText(url)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch {
      // Clipboard unavailable (permissions / insecure context) — no-op.
    }
  }, [listing, zh])

  // The detail read + similar homes come from /api/listings/[slug] (2026-10-11, PropTx readiness: the
  // browser never queries the listings table; the route applies visibility, the owner's own-listing
  // preview, seller display directives and a per-IP budget, and ranks similar homes server-side).
  useEffect(() => {
    if (!slug || auth.loading) return
    let cancelled = false
    ;(async () => {
      try {
        const token = auth.session?.access_token
        const r = await fetch(`/api/listings/${encodeURIComponent(slug)}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} })
        if (cancelled) return
        if (!r.ok) { setListing(null); setSimilar(null); setLoading(false); return }
        const j = (await r.json()) as { listing: DBListing; similar: SimilarMatch<DBListing>[] | null; mls?: PublicMlsListing | null }
        if (cancelled) return
        setListing(j.listing || null)
        setSimilar(j.similar ?? null)
        setMls(j.mls ?? null)
      } catch {
        if (!cancelled) { setListing(null); setSimilar(null) }
      }
      if (!cancelled) setLoading(false)
    })()
    return () => { cancelled = true }
  }, [slug, auth.loading, auth.session?.access_token])

  if (loading) {
    return (
      <>
        <Header />
        <main className="bg-surface">
          <div className="mx-auto max-w-[1320px] px-6 py-32 text-center font-mono text-[12px] text-body-3">
            {zh ? '加载房源信息中…' : 'Loading listing…'}
          </div>
        </main>
        <Footer />
      </>
    )
  }

  if (!listing) {
    return (
      <>
        {/* Client shell cannot set a 404 status; keep the soft-404 out of the index (C-S3-4). */}
        <meta name="robots" content="noindex" />
        <Header />
        <main className="bg-surface">
          <div className="mx-auto max-w-[1320px] px-6 py-32 text-center">
            <h1 className="text-[28px] font-bold tracking-tight">{zh ? '房源未找到' : 'Listing not found'}</h1>
            <p className="mt-3 text-[14px] text-body-2">{zh ? '这套房源可能已下架。' : 'This listing may have been taken down.'}</p>
            <Link href="/listings" className="sl-btn-primary mt-6 inline-flex !px-6 !py-[12px]">
              {zh ? '返回房源列表 →' : 'Back to listings →'}
            </Link>
          </div>
        </main>
        <Footer />
      </>
    )
  }

  const a = listing.thumb_a || '#D4C4A8'
  const b = listing.thumb_b || '#94815C'
  // Nothing writes listings.trust_tier today, so the stamp badge and the
  // "criteria" section render only when a row actually carries a value.
  const tier = listing.trust_tier != null && tierLabel[listing.trust_tier] ? (listing.trust_tier as 1 | 2 | 3 | 4) : null
  const tierInfo = tier != null ? tierLabel[tier] : null
  const snap = favSnapshot(listing)
  const fav = isFav(snap.key)
  // "整套公寓 · 1 间卧室 + 书房 · 1 间浴室 · 799 ft²" — the first line under the photos (Airbnb).
  // One language per page (2026-10-02): no "(Condo)" / "Duplex" / "Studio" / "+ den" in the Chinese UI.
  const summaryLine = [
    ({ apartment: zh ? '整套公寓' : 'Entire apartment', condo: zh ? '整套公寓' : 'Entire condo', house: zh ? '整套独立屋' : 'Entire house', townhouse: zh ? '整套联排' : 'Entire townhouse', basement: zh ? '地下室套间' : 'Basement suite', duplex: zh ? '整套双拼屋' : 'Entire duplex' } as Record<string, string>)[listing.property_type || ''] || (zh ? '整套住宅' : 'Entire home'),
    bedsText(listing.bedrooms, listing.has_den, lang, 'summary'),
    listing.bathrooms != null ? `${listing.bathrooms} ${zh ? '间浴室' : (Number(listing.bathrooms) === 1 ? 'bathroom' : 'bathrooms')}` : null,
    listing.sqft ? `${listing.sqft} ft²` : null,
  ].filter(Boolean).join(' · ')
  const city = cityOnly(listing.city)
  // Whose rules apply: postal code > address > stored province > city > ON (lib/provinces/detect) —
  // never the raw column. Outside Ontario the page speaks only that province's verified facts.
  const province = listingProvince(listing)
  const brokerName = cleanBrokerName(listing.broker_name)
  // 代客发布 (2026-12-08): a home a registered agent lists for a landlord client. The applicant is told so
  // wherever the page says who they are writing to — it is the listing agent, not the landlord.
  const listedBy = parseListedBy(listing.listed_by)
  const who = listerWord(listedBy, zh)
  const Who = listerWord(listedBy, zh, true)
  // Stored free text in the UI language: split / dictionary / cached translation (lib/listingLang.ts).
  const leaseTerm = resolveValue('lease_term', listing.lease_term, lang, tr)
  const utilities = resolveList('utilities_included', listing.utilities_included, lang, tr)
  const desc = resolveDescription(listing.description, lang, tr)

  return (
    <>
      <Header />
      <main className="bg-surface">
        {/* Breadcrumb + back */}
        <div className="mx-auto max-w-[1320px] px-6 pt-5 sm:px-8 lg:px-12">
          <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-2">
            {/* Airbnb title row (user 2026-09-25): the address is the H1, Share / Save sit on the same
                line, and the photos follow immediately — no crumb, no subtitle in between. */}
            <div className="min-w-0">
              <h1 className="min-w-0 text-[26px] font-bold tracking-tight sm:text-[30px]" data-testid="listing-h1">
                {listing.display_address === false || !listing.address
                  ? [listing.neighborhood, listing.city].filter(Boolean).join(' · ') || (zh ? '房源' : 'Listing')
                  : listingTitle(listing.address, listing.unit)}
              </h1>
              {isTestListing(listing) && (
                <div className="mt-2 inline-block rounded-md border border-amber-300 bg-amber-50 px-2.5 py-1 text-[12px] font-bold text-amber-800" data-testid="test-listing-badge">
                  {zh ? `${TEST_LISTING_LABEL.zh} · 用于演示，不接受真实租赁` : `${TEST_LISTING_LABEL.en} · for demonstration only`}
                </div>
              )}
              {(listing.display_address === false || !listing.address) && (
                <div className="mt-1 text-[13px] text-body-3" data-testid="listing-address-withheld">{zh ? '地址按卖方要求不公开 · 约看房时由经纪告知' : 'Address withheld at the seller’s request · shared by the agent when you book a showing'}</div>
              )}
              {/* Listing brokerage, right under the address and no smaller than the facts below (PropTx Rule 8.26).
                  Inside the title block so that on phones it stays with the address and Share / Save wrap below it. */}
              {listedBy && (
                <div className="mt-1 text-[15px] text-body-2" data-testid="listing-listed-by-line">
                  {zh ? '经纪挂牌 · ' : 'Listed by '}
                  <span className="text-ink">{listedByName(listedBy, zh)}</span>{' · '}
                  <span className="font-semibold text-ink">{listedBy.brokerage}</span>
                </div>
              )}
              {!listedBy && listing.brokerage && (
                <div className="mt-1 text-[15px] text-body-2" data-testid="listing-brokerage-line">
                  {zh ? '挂牌 · ' : 'Listed by '}
                  <span className="font-semibold text-ink">{listing.brokerage}</span>
                  {listing.source === 'realtor' && <span className="text-body-3">{zh ? ' · 来源 Realtor.ca' : ' · via Realtor.ca'}</span>}
                </div>
              )}
            </div>
          {/* Share + Save — Airbnb-style light actions, top-right of the title row */}
          <div className="relative flex shrink-0 items-center gap-1">
            <button
              type="button"
              onClick={onShare}
              className="inline-flex items-center gap-1.5 rounded-[8px] px-2.5 py-1.5 text-[14px] font-semibold text-body underline underline-offset-4 transition hover:bg-surface-2"
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M12 15V3" />
                <path d="M8 7l4-4 4 4" />
                <path d="M4 13v6a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-6" />
              </svg>
              {zh ? '分享' : 'Share'}
            </button>
            <button
              type="button"
              aria-pressed={fav}
              onClick={() => toggle(snap)}
              className="inline-flex items-center gap-1.5 rounded-[8px] px-2.5 py-1.5 text-[14px] font-semibold text-body underline underline-offset-4 transition hover:bg-surface-2"
            >
              <svg
                width="16"
                height="16"
                viewBox="0 0 24 24"
                fill={fav ? '#FB7185' : 'none'}
                stroke={fav ? '#FB7185' : 'currentColor'}
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z" />
              </svg>
              {fav ? (zh ? '取消收藏' : 'Saved') : (zh ? '收藏' : 'Save')}
            </button>
            {copied && (
              <span className="absolute right-0 top-full z-10 mt-1.5 whitespace-nowrap rounded-[8px] bg-ink px-3 py-1.5 text-[12px] font-medium text-white shadow-lg">
                {zh ? '链接已复制' : 'Link copied'}
              </span>
            )}
          </div>
          </div>
        </div>

        {/* Photo gallery — 1 lead + 4 thumbs */}
        <section className="mx-auto mt-4 max-w-[1320px] px-6 sm:px-8 lg:px-12">
          {(() => {
            const imgs = listing.images || []
            const lead = imgs[0]
            const thumbs = [imgs[1], imgs[2], imgs[3], imgs[4]]
            return (
              <div
                className="relative grid grid-cols-2 gap-2 overflow-hidden rounded-[16px] sm:[grid-template-columns:1.5fr_1fr_1fr] sm:[grid-template-rows:232px_232px]"
                style={{ gridAutoRows: '140px' }}
              >
                <div
                  className="relative col-span-2 cursor-pointer sm:col-span-1 sm:row-span-2"
                  style={{
                    background: lead
                      ? `url(${lead}) center/cover no-repeat, linear-gradient(135deg,${a},${b})`
                      : `linear-gradient(135deg,${a},${b})`,
                  }}
                  onClick={() => { if (imgs.length) { setGalleryIdx(0); setGalleryOpen(true) } }}
                >
                  {!lead && <div className="absolute inset-0 bg-black/10" />}
                </div>
                {thumbs.map((url, i) => (
                  <div
                    key={i}
                    className="relative cursor-pointer"
                    style={{
                      background: url
                        ? `url(${url}) center/cover no-repeat, linear-gradient(${135 + i * 22}deg,${a},${b})`
                        : `linear-gradient(${135 + i * 22}deg,${a},${b})`,
                    }}
                    onClick={() => { if (imgs.length) { setGalleryIdx(i + 1); setGalleryOpen(true) } }}
                  />
                ))}
                {imgs.length > 0 && (
                  <button
                    type="button"
                    onClick={() => { setGalleryIdx(0); setGalleryOpen(true) }}
                    className="absolute bottom-4 right-4 inline-flex items-center gap-2 rounded-[8px] border border-ink bg-white px-4 py-2 text-[14px] font-semibold text-ink shadow-sm transition hover:bg-surface"
                  >
                    <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden><circle cx="3" cy="3" r="1.4" /><circle cx="8" cy="3" r="1.4" /><circle cx="13" cy="3" r="1.4" /><circle cx="3" cy="8" r="1.4" /><circle cx="8" cy="8" r="1.4" /><circle cx="13" cy="8" r="1.4" /><circle cx="3" cy="13" r="1.4" /><circle cx="8" cy="13" r="1.4" /><circle cx="13" cy="13" r="1.4" /></svg>
                    {zh ? '查看全部照片' : 'Show all photos'}
                  </button>
                )}
              </div>
            )
          })()}
        </section>

        {/* Two-column body */}
        <section
          className="mx-auto mt-8 grid max-w-[1320px] gap-10 px-6 pb-24 sm:px-8 lg:grid-cols-[1.6fr_1fr] lg:px-12"
        >
          {/* Main column */}
          <div className="min-w-0">
            {/* Title block */}
            <div>
              <div className="flex flex-wrap items-center gap-2 text-[15px] text-body-2">
                <span>{summaryLine}</span>
                <span>·</span>
                <VerificationBadge listing={listing} variant="detail" zh={zh} />
              </div>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                {tier != null && tierInfo && <span className={`tier-badge t${tier}`}>{tierInfo.name[lang]}</span>}
              </div>

              <div className="mt-3">
                <div className="text-[34px] font-extrabold tracking-tight sm:text-[40px]">
                  ${listing.monthly_rent.toLocaleString()}
                  <span className="ml-2 text-[18px] font-medium text-body-3">{zh ? '/ 月' : '/ month'}</span>
                </div>
              </div>
              <div className="mt-2 text-[15px] text-body-2">
                {addressWithUnit(listing.address, listing.unit, lang)}
                {' · '}{listing.neighborhood ? `${listing.neighborhood} · ` : ''}
                {city}{listing.province || province !== 'ON' ? `, ${province}` : ''}
              </div>
              {/* Price facts (StreetEasy: $/ft², lease term, availability, days on market, last change) */}
              {(() => {
                const ppsf = pricePerSqft(listing.monthly_rent, listing.sqft)
                // A Realtor.ca import carries its import date, not the MLS listing date — no days-on-market for it.
                const dom = listing.source === 'realtor' ? null : daysOnMarket(listing.published_at || listing.created_at)
                const change = lastPriceChange(listing.price_history)
                return (
                  <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 font-mono text-[11px] tracking-eyebrow text-body-3">
                    {ppsf != null && <span>${ppsf}/ft²{zh ? ' · 月' : ' · mo'}</span>}
                    {leaseTerm && <span>{leaseTerm}</span>}
                    {listing.first_occupied_after_2018 != null && province === 'ON' && <span data-testid="rent-control-status" title={zh ? '房东的陈述（RTA s.6.1）' : 'The landlord’s statement (RTA s.6.1)'}>{listing.first_occupied_after_2018 ? (zh ? '2018-11-15 后首次入住 · 涨租不受指导比例限制' : 'First occupied after 2018-11-15 · increases not guideline-bound') : (zh ? '受年度涨租指导比例约束' : 'Annual rent guideline applies')}</span>}
                    <span>{listing.available_date ? (zh ? `${listing.available_date.slice(0, 10)} 起` : `from ${listing.available_date.slice(0, 10)}`) : (zh ? '即可入住' : 'Available now')}</span>
                    {dom != null && <span>{dom === 0 ? (zh ? '今天上架' : 'Listed today') : zh ? `上架 ${dom} 天` : `${dom} days on market`}</span>}
                    {change && (
                      <span className={change.delta > 0 ? 'text-red-600' : 'text-emerald-700'}>
                        {zh ? '最近调价 ' : 'Last change '}{change.delta > 0 ? '↑' : '↓'} ${Math.abs(change.delta).toLocaleString()} ({change.pct > 0 ? '+' : ''}{change.pct}%) · {change.date}
                      </span>
                    )}
                  </div>
                )
              })()}

              {/* Stat strip */}
              <div className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-4">
                <Stat
                  label={zh ? '卧室' : 'Bedrooms'}
                  value={
                    listing.bedrooms === 0
                      ? (zh ? '开间' : 'Studio')
                      : listing.bedrooms_below_grade
                        ? `${listing.bedrooms_above_grade ?? listing.bedrooms} + ${listing.bedrooms_below_grade}`
                        : bedsText(listing.bedrooms, listing.has_den, lang, 'stat')
                  }
                />
                <Stat
                  label={zh ? '卫生间' : 'Bathrooms'}
                  value={
                    listing.bathrooms != null
                      ? `${listing.bathrooms}${listing.bathrooms_half ? ` + ${listing.bathrooms_half} ${zh ? '半卫' : 'half'}` : ''}`
                      : '—'
                  }
                />
                <Stat
                  label={zh ? '面积' : 'Area'}
                  value={
                    listing.sqft
                      ? listing.sqft_max
                        ? `${listing.sqft}–${listing.sqft_max} ft²`
                        : `${listing.sqft} ft²`
                      : (zh ? '未提供' : 'Not provided')
                  }
                />
                <Stat
                  label={zh ? '车位' : 'Parking'}
                  value={
                    listing.parking_spaces
                      ? `${listing.parking_spaces}${zh ? ' 个' : ''}`
                      : parkingStat(listing.parking, zh)
                  }
                />
              </div>
            </div>

            {/* Section 1 — 关于这套房源 */}
            <Section zh={zh} title={zh ? '关于这套房源' : 'About this listing'} eyebrow="ABOUT">
              <ListingDescription
                raw={listing.description}
                lang={lang}
                resolved={desc}
                // An unknown bedroom / bathroom count is left out ("null 室" / "-bath" used to print).
                fallback={zh
                  ? `${listing.neighborhood ?? city} 的整套${
                      listing.bedrooms === 0
                        ? '开间'
                        : `${listing.bedrooms != null ? `${listing.bedrooms} 室` : ''}${listing.bathrooms != null ? `${listing.bathrooms} 卫` : ''}`
                    }房源。${listing.year_built ? `${listing.year_built} 年建。` : ''}`
                  : `A full ${
                      listing.bedrooms === 0
                        ? 'studio'
                        : [listing.bedrooms != null ? `${listing.bedrooms}-bed` : null, listing.bathrooms != null ? `${listing.bathrooms}-bath` : null].filter(Boolean).join(' ') || 'rental'
                    } unit in ${listing.neighborhood ?? city}.${
                      listing.year_built ? ` Built ${listing.year_built}.` : ''
                    }`}
              />
              {utilities.length > 0 && (
                <div className="mt-4 inline-flex flex-wrap gap-2">
                  {utilities.map((u) => (
                    <span key={u} className="sl-chip fit">
                      {zh ? `${u} 包在租金内` : `${u} included`}
                    </span>
                  ))}
                </div>
              )}
            </Section>

            {/* Section 2 — 租赁条件 (StreetEasy "Policies"): every term a tenant filters on, in one grid */}
            <Section zh={zh} title={zh ? '租赁条件' : 'Lease terms & policies'} eyebrow="POLICIES">
              <div className="grid grid-cols-2 gap-x-6 gap-y-3 text-[13.5px] sm:grid-cols-4">
                <BuildingFact
                  label={zh ? '宠物' : 'Pets'}
                  value={
                    listing.pets_allowed === 'yes' ? (zh ? '允许' : 'Allowed')
                    : listing.pets_allowed === 'restricted' ? (zh ? '有限制' : 'With restrictions')
                    // Where the province lets a landlord ban pets, "no" is simply the landlord's rule (Ontario keeps its wording).
                    : listing.pets_allowed === 'no' ? (province !== 'ON' && petBanAllowed(province) === true ? (zh ? '不允许' : 'Not allowed') : zh ? '房东写「不允许」' : 'Listed as “no pets”')
                    // Free text in the UI language only; a value not yet translated reads 未说明, never the other language.
                    : resolveValue('pet_policy', listing.pet_policy, lang, tr) || (zh ? '未说明' : 'Not stated')
                  }
                />
                <BuildingFact
                  label={zh ? '吸烟' : 'Smoking'}
                  value={listing.smoking_policy === 'no' ? (zh ? '禁止' : 'No smoking') : listing.smoking_policy === 'outdoor_only' ? (zh ? '仅室外' : 'Outdoors only') : listing.smoking_policy === 'yes' ? (zh ? '允许' : 'Allowed') : (zh ? '未说明' : 'Not stated')}
                />
                <BuildingFact label={zh ? '家具' : 'Furnished'} value={listing.furnished == null ? (zh ? '未说明' : 'Not stated') : listing.furnished ? (zh ? '带家具' : 'Furnished') : (zh ? '不带家具' : 'Unfurnished')} />
                <BuildingFact label={zh ? '租期' : 'Lease term'} value={leaseTerm || (zh ? '未说明' : 'Not stated')} />
                <BuildingFact label={zh ? '押金' : 'Deposit'} value={listing.deposit != null ? `$${listing.deposit.toLocaleString()}` : rulesFor(province)?.deposit.allowed === false ? (zh ? '不得收取' : 'Not permitted') : (zh ? '房东未设置' : 'Not set')} warn={depositNote(province, listing.monthly_rent, listing.deposit, zh)} />
                <BuildingFact label={zh ? '车位' : 'Parking'} value={listing.parking_spaces ? `${listing.parking_spaces}${zh ? ' 个' : ''}` : resolveValue('parking', listing.parking, lang, tr) || (zh ? '未说明' : 'Not stated')} />
                <BuildingFact label={zh ? '租金包含' : 'Included'} value={utilities.length ? utilities.join(' · ') : (zh ? '未说明' : 'Not stated')} />
              </div>
              <ListingRulesNote zh={zh} province={province} />
            </Section>

            {/* Section 3 — 室内配置 / 楼宇设施 (StreetEasy splits home features from building amenities) */}
            {(() => {
              // Labels through lib/listingLang.ts: a value with no label in the UI language yet (translation pending) is left out.
              const g = groupFeatures({ amenities: listing.amenities, building_features: listing.building_features, appliances: listing.appliances }, lang, (raw, field, l) => resolveValue(field, raw, l, l === lang ? tr : null))
              if (!g.unit.length && !g.building.length) return null
              return (
                <Section zh={zh} title={zh ? '配置与设施' : 'Features & amenities'} eyebrow="AMENITIES">
                  <div className="grid gap-6 sm:grid-cols-2">
                    {g.unit.length > 0 && (
                      <div>
                        <div className="mb-2 text-[12px] font-bold text-body-2">{zh ? '室内' : 'In the unit'}</div>
                        <ul className="space-y-2 text-[14px] text-body-2">{g.unit.map((f) => <Li key={f} ok>{f}</Li>)}</ul>
                      </div>
                    )}
                    {g.building.length > 0 && (
                      <div>
                        <div className="mb-2 text-[12px] font-bold text-body-2">{zh ? '楼宇' : 'In the building'}</div>
                        <ul className="space-y-2 text-[14px] text-body-2">{g.building.map((f) => <Li key={f} ok>{f}</Li>)}</ul>
                      </div>
                    )}
                  </div>
                </Section>
              )
            })()}

            {/* 入住前费用一览 — Ontario's card, or the listing province's own facts; both live in components/listing/MoveInCosts.tsx. */}
            <MoveInCosts zh={zh} province={province} rent={listing.monthly_rent} deposit={listing.deposit} />
            <TenantInsuranceCard zh={zh} province={province} />

            {/* Section 3 — 建筑信息 */}
            <Section zh={zh} title={zh ? '建筑信息' : 'Building'} eyebrow="BUILDING">
              {(() => {
                // Enum codes through the shared dictionary (共管公寓 / Condo, 共管产权 / Condominium);
                // Realtor.ca's English vocabulary ("Forced air (Natural gas)") through its rules or the
                // cached translation. A value with no label in the UI language yet is left out.
                const heat = resolveValue('heating_type', listing.heating_type, lang, tr)
                const fuel = resolveValue('heating_fuel', listing.heating_fuel, lang, tr)
                const ownership = resolveValue('ownership_title', listing.ownership_title, lang, tr)
                const facts: [string, string | null][] = [
                  [zh ? '供暖' : 'Heating', heat ? (fuel ? (zh ? `${heat}（${fuel}）` : `${heat} (${fuel})`) : heat) : null],
                  [zh ? '制冷' : 'Cooling', resolveValue('cooling', listing.cooling, lang, tr)],
                  [zh ? '地下室' : 'Basement', resolveValue('basement_type', listing.basement_type, lang, tr)],
                  [zh ? '外墙' : 'Exterior', resolveValue('exterior_finish', listing.exterior_finish, lang, tr)],
                  [zh ? '占地' : 'Land size', resolveValue('land_size', listing.land_size, lang, tr)],
                ]
                return (
                  <div className="grid grid-cols-2 gap-x-6 gap-y-3 text-[13.5px] sm:grid-cols-4">
                    {listing.property_type && (
                      <BuildingFact
                        label={zh ? '物业类型' : 'Building type'}
                        value={resolveValue('property_type', listing.property_type, lang, tr) || (zh ? '其他' : 'Other')}
                      />
                    )}
                    {ownership && <BuildingFact label={zh ? '产权' : 'Title'} value={ownership} />}
                    {listing.year_built && (
                      <BuildingFact label={zh ? '建造年份' : 'Year built'} value={listing.year_built} />
                    )}
                    {listing.storeys && <BuildingFact label={zh ? '层数' : 'Storeys'} value={listing.storeys} />}
                    {facts.map(([label, value]) => (value ? <BuildingFact key={label} label={label} value={value} /> : null))}
                    {listing.maintenance_fee != null && (
                      <BuildingFact label={zh ? '物业费' : 'Maintenance fee'} value={`$${listing.maintenance_fee}/${zh ? '月' : 'mo'}`} />
                    )}
                    {listing.management_company && (
                      <BuildingFact label={zh ? '物业公司' : 'Management'} value={listing.management_company} />
                    )}
                    {listing.cross_streets && (
                      <BuildingFact label={zh ? '十字路口' : 'Cross streets'} value={listing.cross_streets} />
                    )}
                    {listing.mls_number && <BuildingFact label="MLS®" value={listing.mls_number} />}
                    {mls && !listing.mls_number && (
                      <div data-testid="listing-mls-posted">
                        <div className="font-mono text-[10px] uppercase tracking-eyebrowLg text-body-3">MLS®</div>
                        <div className="mt-0.5 text-[14px] font-semibold text-body">
                          {mls.external_id || (zh ? '已挂牌' : 'Listed')}
                          {mls.external_url && <> · <a href={mls.external_url} target="_blank" rel="noopener noreferrer" className="text-brand underline-offset-2 hover:underline">{zh ? '查看挂牌 ↗' : 'View ↗'}</a></>}
                        </div>
                        <div className="mt-0.5 text-[11.5px] leading-snug text-body-3">
                          {zh ? '经纪 ' : 'Listed by '}{mls.agent.slug ? <Link href={`/agents/${mls.agent.slug}`} className="underline-offset-2 hover:underline">{mls.agent.name}</Link> : mls.agent.name} · {mls.agent.brokerage}
                        </div>
                      </div>
                    )}
                    {insight && insight.building.other_active > 0 && (
                      <BuildingFact label={zh ? '同楼在租' : 'Also for rent here'} value={zh ? `${insight.building.other_active} 套` : `${insight.building.other_active} unit${insight.building.other_active === 1 ? '' : 's'}`} />
                    )}
                    {listing.source === 'realtor' && <BuildingFact label={zh ? '来源' : 'Source'} value="Realtor.ca" />}
                    {listing.brokerage && (
                      <BuildingFact label={zh ? '挂牌机构' : 'Brokerage'} value={listing.brokerage} />
                    )}
                    <BuildingFact
                      label={zh ? '邮编' : 'Postal code'}
                      // The column is empty on some rows whose address carries the code ("…, QC, H2L 3Z1").
                      value={listing.postal_code || postalCodeIn(listing.address) || (zh ? '未提供' : 'Not provided')}
                    />
                  </div>
                )
              })()}
              {listing.virtual_tour_url && /^https?:\/\//i.test(listing.virtual_tour_url) && (
                <a
                  href={listing.virtual_tour_url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="mt-4 inline-block text-[13.5px] font-semibold text-purple-700 underline underline-offset-2"
                >
                  {zh ? '虚拟看房 →' : 'Virtual tour →'}
                </a>
              )}
            </Section>

            {/* Section 4 — 租金记录: the trigger-maintained price_history; earlier rows are for signed-in users (components/listing/RentHistory.tsx) */}
            <RentHistory zh={zh} history={listing.price_history} signedIn={!!auth.user} loginHref={`/login?redirect=/listings/${encodeURIComponent(slug)}`} />

            {/* Section 5 — 位置与交通: the transit list beside the listing's own map (user 2026-09-25: "交通这边要带地图，和房源位置在一起") */}
            {insight !== null && (
              <Section zh={zh} title={zh ? '位置与交通' : 'Location & transit'} eyebrow="LOCATION">
                <div className="grid gap-5 xl:grid-cols-[1.15fr_1fr]">
                  <div>
                    {insight === undefined ? (
                      <div className="text-[13.5px] text-body-3">{zh ? '正在查附近站点…' : 'Looking up nearby stations…'}</div>
                    ) : insight.transit.failed ? (
                      <div className="text-[13.5px] text-body-3">{zh ? '站点数据暂时不可用（OpenStreetMap 未响应），稍后会自动重试。' : 'Station data is temporarily unavailable (OpenStreetMap did not respond); it retries later.'}</div>
                    ) : insight.transit.stations.length === 0 ? (
                      <div className="text-[13.5px] text-body-3">{zh ? '1.5 km 内没有地铁 / GO 车站记录（OpenStreetMap 数据）。' : 'No subway or GO station on record within 1.5 km (OpenStreetMap data).'}</div>
                    ) : (
                      <div className="divide-y divide-line-divider rounded-[12px] border border-line-divider bg-white">
                        {insight.transit.stations.map((st) => (
                          <div key={`${st.kind}-${st.name}`} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-0.5 px-4 py-2.5 text-[13.5px]">
                            {/* Names wrap and the distance drops to its own line when the list sits beside the map — "M…" is not a station name (prod check 2026-09-25). */}
                            <span className="flex min-w-0 flex-1 items-center gap-2.5">
                              <span className={`flex-none rounded-md px-1.5 py-[2px] font-mono text-[10px] font-bold text-white ${st.kind === 'subway' ? 'bg-[#1B1B3C]' : st.kind === 'go' ? 'bg-emerald-700' : st.kind === 'streetcar' ? 'bg-red-700' : 'bg-body-3'}`}>
                                {st.kind === 'subway' ? (zh ? '地铁' : 'SUBWAY') : st.kind === 'go' ? 'GO' : st.kind === 'streetcar' ? (zh ? '有轨电车' : 'STREETCAR') : (zh ? '轨道' : 'RAIL')}
                              </span>
                              <span className="min-w-0 break-normal text-body">{st.name}{st.lines && st.lines.length ? <span className="ml-1.5 text-body-3">{st.lines.join(' · ')}</span> : null}</span>
                            </span>
                            <span className="flex-none whitespace-nowrap font-mono text-[12px] text-body-3">{fmtDistance(st.distance_m, lang)} · {zh ? `步行约 ${walkMinutes(st.distance_m)} 分钟` : `~${walkMinutes(st.distance_m)} min walk`}</span>
                          </div>
                        ))}
                      </div>
                    )}
                    <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px] text-body-3">
                      <span>{zh ? '直线距离 · 站点数据 © OpenStreetMap 贡献者' : 'Straight-line distance · station data © OpenStreetMap contributors'}</span>
                      {insight?.lat != null && insight?.lng != null && (
                        <a href={`https://www.google.com/maps/search/?api=1&query=${insight.lat},${insight.lng}`} target="_blank" rel="noopener noreferrer" className="font-semibold text-brand-strong">{zh ? '在 Google 地图打开 ↗' : 'Open in Google Maps ↗'}</a>
                      )}
                    </div>
                    <div className="mt-3 text-[13px] text-body-2">
                      <span className="font-semibold text-body">{listingTitle(listing.address, listing.unit)}</span>
                      {' · '}{listing.neighborhood ? `${listing.neighborhood} · ` : ''}{city}{listing.postal_code ? ` · ${listing.postal_code}` : ''}
                    </div>
                  </div>
                  {insight && insight.lat != null && insight.lng != null && (
                    <ListingLocationMap lat={insight.lat} lng={insight.lng} label={listingTitle(listing.address, listing.unit)} stations={insight.transit.stations} zh={zh} />
                  )}
                </div>
              </Section>
            )}

            {/* Section 6 — 关于社区 (StreetEasy "About Murray Hill", one block): AI primer · asking · leased · this listing */}
            {(insight?.profile || (insight?.neighborhood && insight.neighborhood.all.n > 0) || benchmark) && (() => {
              const bedLabel = listing.bedrooms === 0 ? (zh ? '开间' : 'Studio') : zh ? `${Math.min(listing.bedrooms ?? 1, 3)}${(listing.bedrooms ?? 1) >= 3 ? '+' : ''} 卧` : `${Math.min(listing.bedrooms ?? 1, 3)}${(listing.bedrooms ?? 1) >= 3 ? '+' : ''}-bed`
              const same = insight?.neighborhood?.same_beds
              const all = insight?.neighborhood?.all
              const rel = (v: number, what: string) => {
                const d = Math.round(((listing.monthly_rent - v) / v) * 100)
                // A space before a Latin name ("比 CMHC 均租"), none before Chinese ("比同区中位挂牌价").
                const w = /^[A-Za-z]/.test(what) ? ` ${what}` : what
                if (zh) return d === 0 ? `与${w}持平` : `比${w}${d > 0 ? '高' : '低'} ${Math.abs(d)}%`
                return d === 0 ? `at the ${what}` : `${Math.abs(d)}% ${d > 0 ? 'above' : 'below'} the ${what}`
              }
              const yoy = benchmark && benchmark.prev_avg ? Math.round(((benchmark.avg - benchmark.prev_avg) / benchmark.prev_avg) * 1000) / 10 : null
              // "CMHC · Zone 1 - Toronto (Central) · 2025 年 10 月" / "StatCan · Toronto CMA · 2026 Q2" — area rows stay as published.
              const benchmarkSource = benchmark ? benchmarkLabel(benchmark, lang) : ''
              const benchmarkIsAsking = benchmark?.source === 'statcan'
              const benchmarkWhat = benchmark ? (zh ? (benchmarkIsAsking ? 'StatCan 挂牌均价' : 'CMHC 调查均租') : benchmarkIsAsking ? 'StatCan asking average' : 'CMHC survey average') : ''
              return (
                <Section zh={zh} title={zh ? `关于 ${listing.neighborhood || city}` : `About ${listing.neighborhood || city}`} eyebrow="NEIGHBOURHOOD">
                  {insight?.profile && (
                    <div className="mb-5">
                      <p className="text-[14.5px] leading-relaxed text-body-2">{zh ? insight.profile.zh : insight.profile.en}</p>
                      <div className="mt-1.5 text-[11.5px] text-body-3">{zh ? 'AI 根据公开资料整理的社区简介 · 不含数字与人群描述 · 仅供了解' : 'AI-written primer from public knowledge · no figures or demographics · for orientation only'}</div>
                    </div>
                  )}
                  <div className="grid gap-4 sm:grid-cols-3">
                    {all && all.n > 0 && (
                      <div className="rounded-[12px] border border-line-divider bg-white p-4">
                        <div className="text-[13px] font-bold">{zh ? '出租 · 挂牌价' : 'Rentals · asking'}</div>
                        <div className="mt-0.5 font-mono text-[10px] uppercase tracking-eyebrow text-body-3">{zh ? 'Stayloop 在租样本' : 'Stayloop listings'}</div>
                        <div className="mt-2 text-[12px] text-body-3">{same && same.median != null ? bedLabel : (zh ? '全部户型' : 'All sizes')}</div>
                        <div className="text-[22px] font-extrabold leading-tight">${((same && same.median != null ? same.median : all.median) ?? 0).toLocaleString()}</div>
                        <div className="text-[11.5px] text-body-3">{(() => { const n = same && same.median != null ? same.n : all.n; return n === 1 ? (zh ? '仅 1 套在租（非中位）' : '1 listed (not a median)') : zh ? `中位 · ${n} 套在租` : `median · ${n} listed` })()}</div>
                      </div>
                    )}
                    {benchmark && (
                      <div className="rounded-[12px] border border-line-divider bg-white p-4">
                        <div className="text-[13px] font-bold">{zh ? (benchmarkIsAsking ? '出租 · 挂牌均价' : '出租 · 调查均租') : benchmarkIsAsking ? 'Rentals · asking average' : 'Rentals · survey average'}</div>
                        <div className="mt-0.5 font-mono text-[10px] uppercase tracking-eyebrow text-body-3">{benchmarkSource}</div>
                        <div className="mt-2 text-[12px] text-body-3">{bedLabel} · {benchmark.kind === 'condo' ? (zh ? '出租公寓单元' : 'rental condo') : benchmark.kind === 'purpose_built' ? (zh ? '专门出租公寓楼' : 'purpose-built') : (zh ? '挂牌' : 'asking')}</div>
                        <div className="text-[22px] font-extrabold leading-tight">${benchmark.avg.toLocaleString()}</div>
                        <div className="text-[11.5px] text-body-3">{benchmark.quality ? (zh ? `可靠性 ${benchmark.quality}` : `reliability ${benchmark.quality}`) : (zh ? '多伦多地区' : 'Toronto area')}{yoy != null ? <span className={`ml-1.5 ${yoy >= 0 ? 'text-red-600' : 'text-emerald-700'}`}>{zh ? '同比 ' : 'YoY '}{yoy >= 0 ? '+' : ''}{yoy}%</span> : null}</div>
                      </div>
                    )}
                    {/* 8.15.02: the seller may opt out of any automated value / comparison beside the listing */}
                    {listing.display_avm !== false && (
                    <div className="rounded-[12px] border border-line-divider bg-white p-4" data-testid="listing-avm-tile">
                      <div className="text-[13px] font-bold">{zh ? '这套房源' : 'This listing'}</div>
                      <div className="mt-0.5 font-mono text-[10px] uppercase tracking-eyebrow text-body-3">{insight?.neighborhood?.scope === 'city' ? (zh ? '相对全市' : 'vs the city') : (zh ? '相对同区' : 'vs the area')}</div>
                      <div className="mt-2 text-[22px] font-extrabold leading-tight">${listing.monthly_rent.toLocaleString()}</div>
                      <ul className="mt-1 space-y-0.5 text-[11.5px] text-body-3">
                        {same && same.median != null && <li>{rel(same.median, insight?.neighborhood?.scope === 'city' ? (zh ? '全市中位挂牌价' : 'city median asking') : (zh ? '同区中位挂牌价' : 'area median asking'))}</li>}
                        {benchmark && <li>{rel(benchmark.avg, benchmarkWhat)}</li>}
                        {!(same && same.median != null) && !benchmark && <li>{zh ? '暂无同区对比数据' : 'No area comparison yet'}</li>}
                      </ul>
                    </div>
                    )}
                  </div>
                  <div className="mt-2 text-[11.5px] text-body-3">{zh ? `挂牌价来自 Stayloop 上在租的房东直租房源${benchmark ? (benchmarkIsAsking ? '；挂牌均价来自加拿大统计局季度租金统计' : '；调查均租来自 CMHC 租赁市场调查（调查均租，非挂牌价）') : ''}。` : `Asking rents from landlord-direct listings on Stayloop${benchmark ? (benchmarkIsAsking ? '; asking averages from Statistics Canada quarterly rent statistics' : '; survey averages from the CMHC Rental Market Survey (survey rents, not asking)') : ''}.`}</div>
                  {benchmark && <div className="mt-1 text-[10.5px] text-body-3" data-testid="benchmark-attribution">{benchmarkAttribution(benchmark, lang)}</div>}
                </Section>
              )
            })()}

            {/* Section 5 — 房客信用门槛 · 房东设置 */}
            {tier != null && tierInfo && (
            <Section zh={zh} title={zh ? '房客信用门槛 · 房东设置' : 'Tenant criteria · set by landlord'} eyebrow="LANDLORD CRITERIA">
              <div className="rounded-[12px] border border-line-divider bg-white p-5">
                <div className="text-[14px] font-semibold">
                  {zh
                    ? `${brokerName || '房东'} 接受已盖「${stampForTier(tier).zh}」的申请人`
                    : `${brokerName || 'Landlord'} accepts applicants with the ${stampForTier(tier).en.toLowerCase()}`}
                </div>
                <p className="mt-1 text-[12.5px] text-body-2">
                  {zh ? (
                    <>
                      房东设定:此房源 <b className="text-body">需 {stampForTier(tier).zh}</b>。以下是这枚章对应的核验项，是否录取由房东本人决定：
                    </>
                  ) : (
                    <>
                      Set by landlord: this listing asks for the <b className="text-body">{stampForTier(tier).en.toLowerCase()}</b>. These are the checks behind that stamp; the landlord makes the decision:
                    </>
                  )}
                </p>
                <ul className="mt-3 grid gap-2 sm:grid-cols-2">
                  {tierInfo.reqs.map((req) => (
                    <li
                      key={req.en}
                      className="flex items-center gap-2 text-[13px] text-body-2"
                    >
                      <span
                        className="flex h-5 w-5 items-center justify-center rounded-full text-[10px]"
                        style={{ background: 'rgba(4,120,87,0.12)', color: '#047857' }}
                      >
                        ✓
                      </span>
                      {req[lang]}
                    </li>
                  ))}
                </ul>
                <div className="mt-4 flex flex-wrap items-center gap-3">
                  <Link
                    href="/onboarding/tier1"
                    className="sl-btn-primary !px-5 !py-[10px] !text-[13px]"
                  >
                    {zh ? '去盖章 →' : 'Earn the stamp →'}
                  </Link>
                  <Link
                    href="/pricing"
                    className="text-[13px] font-semibold text-brand transition hover:underline"
                  >
                    {zh ? '了解 盖章体系' : 'Learn about stamps'}
                  </Link>
                </div>
              </div>
            </Section>
            )}
          </div>

          {/* Right aside */}
          <aside className="min-w-0 space-y-4 lg:sticky lg:top-24 lg:self-start">
            {/* Submit intent */}
            <div className="sl-card p-6">
              {/* English eyebrow in the English UI only — the Chinese title stands alone (2026-10-02). */}
              {!zh && <span className="sl-eyebrow">SUBMIT INTENT</span>}
              <h3 className={`${zh ? '' : 'mt-2 '}text-[20px] font-bold tracking-tight`}>{zh ? '想看这套？' : 'Want to see it?'}</h3>
              <p className="mt-2 text-[13px] leading-relaxed text-body-2">
                {listing.source === 'realtor' && province !== 'ON'
                  // RECO registers Ontario agents only: a Realtor.ca import elsewhere points to its listing brokerage.
                  ? (zh
                      ? '这套房源来自 Realtor.ca，不由 Stayloop 上的房东管理，不能在 Stayloop 提交申请。请直接联系房源的挂牌经纪。Stayloop 不参与交易、不收费。'
                      : 'This listing comes from Realtor.ca and is not managed by a landlord on Stayloop, so you cannot apply through Stayloop. Contact the listing brokerage directly. Stayloop takes no part in the trade and charges nothing.')
                  : listing.source === 'realtor'
                  ? (zh
                      ? '这套房源来自 Realtor.ca，不由 Stayloop 上的房东管理，不能在 Stayloop 提交申请。请从 Stayloop 认证（RECO 注册已核）的经纪中自选一位帮你约看和申请。Stayloop 不派单、不参与交易、不收费。'
                      : 'This listing comes from Realtor.ca and is not managed by a landlord on Stayloop, so you cannot apply through Stayloop. Pick a Stayloop-verified (RECO-checked) agent to arrange a viewing and apply. Stayloop does not dispatch agents, takes no part in the trade and charges nothing.')
                  // RECO registers Ontario agents only: outside Ontario the card does not offer them (2026-10-02).
                  : province !== 'ON'
                  ? (zh
                      ? '向房东预约看房或提问，或直接提交完整申请。Stayloop 不参与交易、不收费。'
                      : 'Request a viewing or ask the landlord, or submit a full application directly. Stayloop takes no part in the trade and charges nothing.')
                  : (zh
                      ? '从 Stayloop 认证（RECO 注册已核）的经纪中自选一位帮你约看，或直接提交完整申请。Stayloop 不派单、不参与交易、不收费。'
                      : 'Pick a Stayloop-verified (RECO-checked) agent to arrange a viewing, or submit a full application directly. Stayloop does not dispatch agents, takes no part in the trade and charges nothing.')}
              </p>
              {isOwnListing ? (
                <div className="mt-4 rounded-[10px] border border-line-divider bg-surface-chip px-4 py-3 text-[12.5px] leading-relaxed text-body-2">
                  {zh ? '这是你自己发布的房源：不能向自己的房源提交看房意向或申请。' : 'This is your own listing: you cannot request a showing of or apply to your own unit.'}{' '}
                  <Link href="/dashboard" className="font-semibold underline">{zh ? '去房东工作台' : 'Open the landlord workspace'}</Link>
                  {listing.source !== 'realtor' && (
                    <div className="mt-3 border-t border-line-divider pt-3">
                      <MlsHandoff zh={zh} listing={{ id: listing.id, address: listing.address, unit: listing.unit }} item={ownHandoffs?.[0] ?? null} onChanged={() => setHandoffTick((n) => n + 1)} excludeAuthIds={[auth.user?.id]} />
                    </div>
                  )}
                </div>
              ) : (<>
              {/* The tenant chooses a RECO-verified agent from Stayloop's
                  directory and contacts them directly. Stayloop does not
                  dispatch, is not a brokerage and charges nothing (decision
                  2026-09-13; design/roles-and-agent-verification-2026-09.md). */}
              {listing.source !== 'realtor' && inquiryThreadId && (
                <Link
                  href={`/messages?t=${inquiryThreadId}&compose=1`}
                  data-testid="listing-continue-thread"
                  className="mt-4 block rounded-[10px] border border-brand/30 bg-brand/5 px-4 py-[10px] text-center text-[13.5px] font-semibold text-brand transition hover:bg-brand/10"
                >
                  {zh ? `继续和${who}的对话 →` : `Continue your conversation with ${who} →`}
                </Link>
              )}
              {listing.source !== 'realtor' ? (
                <button
                  onClick={() => setIntentKind('showing')}
                  className="sl-btn-primary mt-4 w-full !py-[12px]"
                >
                  {zh ? '预约看房' : 'Request a viewing'}
                </button>
              ) : province !== 'ON' ? null : (
                <button
                  onClick={() => setFieldAgentOpen(true)}
                  data-testid="listing-realtor-viewing"
                  className="sl-btn-primary mt-4 w-full !py-[12px] [text-wrap:balance]"
                >
                  {zh ? '找认证经纪约看房' : 'Find a verified agent for a viewing'}
                </button>
              )}
              {/* Realtor.ca imports have no Stayloop landlord — their landlord_id is
                  the admin who imported them, so an application would land with
                  the importer, not the listing broker (site test 2026-10-02 · D-01).
                  /apply/<slug> refuses them too. */}
              {listing.source !== 'realtor' && (
                <Link
                  href={`/apply/${listing.slug}`}
                  data-testid="listing-apply"
                  className="mt-3 block rounded-[10px] border border-line-strong bg-white px-4 py-[10px] text-center text-[13.5px] font-semibold text-body transition hover:border-brand hover:text-brand"
                >
                  {zh ? '直接提交完整申请 →' : 'Submit a full application →'}
                </Link>
              )}
              {listing.source !== 'realtor' ? (
                <button
                  onClick={() => setIntentKind('question')}
                  className="mt-2 block w-full rounded-[10px] border border-tenant/30 bg-tenant/5 px-4 py-[10px] text-center text-[13.5px] font-semibold text-tenant transition hover:bg-tenant/10"
                >
                  {zh ? `向${who}提问` : `Ask ${who}`}
                </button>
              ) : province !== 'ON' ? null : (
                <button
                  onClick={() => setFieldAgentOpen(true)}
                  className="mt-2 block w-full rounded-[10px] border border-tenant/30 bg-tenant/5 px-4 py-[10px] text-center text-[13.5px] font-semibold text-tenant transition hover:bg-tenant/10"
                >
                  {zh ? '找认证经纪帮我问' : 'Ask through a verified agent'}
                </button>
              )}
              <div className="mt-2 text-center text-[11px] leading-relaxed text-body-3">
                {listing.source !== 'realtor' && province !== 'ON'
                  ? (zh
                      ? '房东会在「消息」里的这段对话回复你；双方都看不到对方的私人邮箱。Stayloop 不参与交易、不收费。'
                      : 'The landlord replies in this conversation under Messages; neither side sees the other’s personal email. Stayloop takes no part in the trade and charges nothing.')
                  : listing.source !== 'realtor'
                  ? (zh
                      ? <>{who}会在「消息」里的这段对话回复你；双方都看不到对方的私人邮箱。也可以<button type="button" onClick={() => setFieldAgentOpen(true)} className="underline">找认证经纪</button>陪同看房。Stayloop 不参与交易、不收费。</>
                      : <>{Who} replies in this conversation under Messages; neither side sees the other&apos;s personal email. You can also <button type="button" onClick={() => setFieldAgentOpen(true)} className="underline">bring a verified agent</button>. Stayloop takes no part in the trade and charges nothing.</>)
                  : province !== 'ON'
                  ? (zh ? '请直接联系房源的挂牌经纪；Stayloop 不参与交易、不收费。' : 'Contact the listing brokerage directly; Stayloop takes no part in the trade and charges nothing.')
                  : (zh
                      ? '从 Stayloop 认证（RECO 注册已核）的经纪中自选并直接联系；Stayloop 不参与交易、不收费。'
                      : 'Pick a Stayloop-verified (RECO-checked) agent and contact them directly; Stayloop takes no part in the trade and charges nothing.')}
              </div>
              </>)}
            </div>

            {/* Landlord / agent card */}
            <div className="sl-card p-5">
              <span className="sl-eyebrow">{zh ? '联系人' : 'Contact'}</span>
              {listedBy ? (
                // 代客发布: the registered name with its descriptor, and the employing brokerage on its own line in a
                // weight no lighter than the name (O. Reg. 567/05 s.12.1) — never 「房东直租」.
                <div className="mt-3" data-testid="listing-contact-agent">
                  <div className="text-[15px] font-bold text-ink">{listedByName(listedBy, zh)}</div>
                  <div className="text-[15px] font-bold text-ink">{listedBy.brokerage}</div>
                  <div className="mt-1 text-[12.5px] leading-relaxed text-body-2">
                    {zh ? '挂牌经纪 · 代表房东出租' : 'Listing agent · acting for the landlord'}
                    {listedBy.reco_number && <span className="text-body-3">{zh ? ` · RECO 注册号 ${listedBy.reco_number}` : ` · RECO registration ${listedBy.reco_number}`}</span>}
                  </div>
                  {listedBy.slug && (
                    <Link href={`/agents/${listedBy.slug}`} className="text-[12px] font-semibold text-brand underline" data-testid="listing-agent-profile-link">{zh ? '查看经纪主页' : 'View agent profile'}</Link>
                  )}
                </div>
              ) : listing.brokerage ? (
                // Brokerage listing (PropTx 8.26 / 8.23): the brokerage name is the heading, as it appears in the
                // feed; the agent name only when we actually have it; no placeholder avatar and no made-up person.
                <div className="mt-3" data-testid="listing-contact-brokerage">
                  <div className="text-[15px] font-bold text-ink">{listing.brokerage}</div>
                  <div className="text-[13px] text-body-2">
                    {zh ? '挂牌经纪公司' : 'Listing brokerage'}
                    {brokerName && <span>{zh ? ` · 经纪 ${brokerName}` : ` · ${brokerName}`}</span>}
                    {listing.source === 'realtor' && <span className="text-body-3">{zh ? ' · 来源 Realtor.ca' : ' · via Realtor.ca'}</span>}
                  </div>
                </div>
              ) : (
                <div className="mt-3 flex items-center gap-3">
                  <span
                    className="orb"
                    style={{
                      width: 48,
                      height: 48,
                      borderRadius: '50%',
                      background:
                        'linear-gradient(135deg,rgba(0,172,228,0.20),rgba(37,99,235,0.25))',
                      border: '1px solid rgba(0,172,228,0.30)',
                    }}
                  />
                  <div>
                    <div className="text-[14px] font-bold">{zh ? '房东' : 'Landlord'}</div>
                    <div className="font-mono text-[10.5px] uppercase tracking-eyebrow text-body-3">
                      {/* A RECO registration speaks to Ontario only: outside Ontario the card stays neutral (2026-10-02). */}
                      {landlordIsRegistrant && province === 'ON'
                        ? (zh ? '房东直租 · 房东为持牌经纪' : 'Direct from landlord · landlord is a registered agent')
                        : (zh ? '房东直租' : 'Direct from landlord')}
                    </div>
                    {landlordIsRegistrant && province === 'ON' && landlordProfileSlug && (
                      <Link href={`/agents/${landlordProfileSlug}`} className="text-[12px] font-semibold text-brand underline" data-testid="listing-agent-profile-link">{zh ? '查看经纪主页' : 'View agent profile'}</Link>
                    )}
                  </div>
                </div>
              )}
              {/* 找得到人 2026-09-30: the old「让我的 AI 助理替我联系」sent a prompt
                  whose send_message resolved to the tenant's CURRENT landlord —
                  the wrong person. A Stayloop landlord listing now opens the
                  listing conversation (first contact goes through the ask
                  modal / /api/showing-intent, which creates the thread); a
                  Realtor.ca import has no Stayloop landlord (its landlord row is
                  the admin who imported it), so it keeps the verified-agent path. */}
              {isOwnListing ? null : listing.source !== 'realtor' ? (
                <>
                  {inquiryThreadId ? (
                    <Link
                      href={`/messages?t=${inquiryThreadId}&compose=1`}
                      data-testid="listing-message-landlord"
                      className="mt-4 flex w-full items-center justify-center gap-1.5 rounded-[10px] border border-line-strong bg-white py-[10px] text-center text-[13px] font-semibold text-body transition hover:border-brand hover:text-brand"
                    >
                      <span aria-hidden="true">✉</span>{zh ? `发消息给${who}` : `Message ${who}`}
                    </Link>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setIntentKind('question')}
                      data-testid="listing-message-landlord"
                      className="mt-4 flex w-full items-center justify-center gap-1.5 rounded-[10px] border border-line-strong bg-white py-[10px] text-center text-[13px] font-semibold text-body transition hover:border-brand hover:text-brand"
                    >
                      <span aria-hidden="true">✉</span>{zh ? `发消息给${who}` : `Message ${who}`}
                    </button>
                  )}
                  <p className="mt-2 text-center text-[11px] leading-relaxed text-body-3">
                    {zh ? `${who}会在「消息」里的这段对话回复你；双方都看不到对方的私人邮箱。` : `${Who} replies in this conversation under Messages; neither side sees the other’s personal email.`}
                  </p>
                </>
              ) : (
                <button
                  type="button"
                  onClick={() => setFieldAgentOpen(true)}
                  className="mt-4 block w-full rounded-[10px] border border-line-strong bg-white py-[10px] text-center text-[13px] font-semibold text-body transition hover:border-brand hover:text-brand"
                >
                  {zh ? '找认证经纪帮我联系' : 'Contact through a verified agent'}
                </button>
              )}
            </div>

          </aside>
        </section>

        {/* Similar homes nearby — full cards (StreetEasy layout, user 2026-09-25): photo · type + area · address ·
            rent · beds/baths/ft² · lister · heart. Ranked location → layout → rent (lib/listingSimilar.ts,
            user 2026-10-02), and each card says why it is similar: distance, neighbourhood, layout, rent difference. */}
        {similar && (
          <section className="mx-auto max-w-[1320px] px-6 pb-20 sm:px-8 lg:px-12">
            <h2 className="text-[24px] font-extrabold tracking-tight">{zh ? '附近的相似房源' : 'Similar homes nearby'}</h2>
            <p className="mt-1 text-[12.5px] text-body-3">{zh ? '先比位置，再比户型，最后比租金 · 距离为直线距离' : 'Ranked by location, then layout, then rent · straight-line distance'}</p>
            {similar.length === 0 ? (
              <p className="mt-4 text-[14px] text-body-2" data-testid="similar-empty">
                {zh ? '附近 6 km 内暂无户型、租金相近的在租房源。' : 'No similar homes for rent within 6 km.'}{' '}
                <Link href="/listings" className="whitespace-nowrap font-semibold text-brand-strong hover:underline">{zh ? '查看全部房源 →' : 'See all listings →'}</Link>
              </p>
            ) : (
            <div className="mt-4 flex snap-x gap-4 overflow-x-auto pb-2 lg:grid lg:grid-cols-3 lg:overflow-visible">
              {similar.map((m) => {
                const sl = m.listing
                const snapS = favSnapshot(sl)
                const on = isFav(snapS.key)
                const type = localizeValue('property_type', sl.property_type, lang) || (zh ? '出租单元' : 'Rental unit')
                const dist = similarDistanceText(m, lang, (meters) => fmtDistance(meters, lang))
                const layout = similarLayoutText(m, sl, listing, lang)
                return (
                  <div key={sl.id} className="w-[280px] flex-none snap-start overflow-hidden rounded-[14px] border border-line-divider bg-white lg:w-auto">
                    <Link
                      href={`/listings/${sl.slug}`}
                      className="relative block aspect-[16/10] bg-surface-muted"
                      style={{ background: sl.images && sl.images[0] ? `url(${sl.images[0]}) center/cover no-repeat` : `linear-gradient(135deg,${sl.thumb_a || '#D4C4A8'},${sl.thumb_b || '#94815C'})` }}
                    >
                      {(dist || (m.same_neighbourhood && !m.same_building)) && (
                        <span className="absolute left-2 top-2 flex flex-wrap gap-1">
                          {dist && <span className="rounded-md bg-white/95 px-2 py-0.5 text-[11px] font-bold text-ink shadow-sm">{dist}</span>}
                          {m.same_neighbourhood && !m.same_building && <span className="rounded-md bg-white/95 px-2 py-0.5 text-[11px] font-semibold text-body-2 shadow-sm">{zh ? '同社区' : 'Same neighbourhood'}</span>}
                        </span>
                      )}
                      {(sl.images?.length ?? 0) > 0 && <span className="absolute bottom-2 left-2 rounded-md bg-black/55 px-2 py-0.5 font-mono text-[10.5px] text-white">📷 {sl.images!.length}</span>}
                      {sl.source === 'realtor' && <span className="absolute right-2 top-2 rounded-md bg-white/90 px-2 py-0.5 font-mono text-[10px] font-bold text-body-2">REALTOR.CA</span>}
                      {isTestListing(sl) && <span className="absolute right-2 top-2 rounded-md bg-amber-50 px-2 py-0.5 text-[10px] font-bold text-amber-800" data-testid="test-listing-badge">{zh ? '测试房源' : 'TEST'}</span>}
                    </Link>
                    <div className="p-4">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="font-mono text-[10px] tracking-eyebrow text-body-3">{type} · {sl.neighborhood || cityOnly(sl.city)}</div>
                          <Link href={`/listings/${sl.slug}`} className="mt-0.5 block truncate text-[15px] font-bold text-brand-strong hover:underline">{listingTitle(sl.address, sl.unit)}</Link>
                        </div>
                        <button
                          type="button"
                          aria-pressed={on}
                          aria-label={zh ? (on ? '取消收藏' : '收藏') : (on ? 'Unsave' : 'Save')}
                          onClick={() => toggle(snapS)}
                          className="flex h-9 w-9 flex-none items-center justify-center rounded-full border border-line-divider bg-white text-body-3 transition hover:border-line-strong"
                        >
                          <svg width="16" height="16" viewBox="0 0 24 24" fill={on ? '#FB7185' : 'none'} stroke={on ? '#FB7185' : 'currentColor'} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z" /></svg>
                        </button>
                      </div>
                      <div className="mt-2 flex flex-wrap items-baseline gap-x-2">
                        <span className="text-[22px] font-extrabold leading-tight">${sl.monthly_rent.toLocaleString()}<span className="ml-1 text-[12px] font-medium text-body-3">{zh ? '/ 月' : '/ month'}</span></span>
                        <span className={`text-[12px] font-semibold ${m.rent_delta < 0 ? 'text-emerald-700' : m.rent_delta > 0 ? 'text-body-2' : 'text-body-3'}`}>{similarRentText(m.rent_delta, lang)}</span>
                      </div>
                      {layout && (
                        <div className="mt-2">
                          <span className={`inline-block rounded-md px-2 py-0.5 text-[11.5px] font-semibold ${m.unit_tier === 0 ? 'bg-emerald-50 text-emerald-800' : 'bg-surface-chip text-body-2'}`}>{layout}</span>
                        </div>
                      )}
                      <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-[12.5px] text-body-2">
                        <span>🛏 {bedsText(sl.bedrooms, sl.has_den, lang, 'short')}</span>
                        <span>🛁 {sl.bathrooms ?? '—'} {zh ? '卫' : 'bath'}</span>
                        <span>📐 {sl.sqft ? `${sl.sqft} ft²` : '— ft²'}</span>
                      </div>
                      <div className="mt-2 text-[11.5px] text-body-3">{parseListedBy(sl.listed_by) ? listedByCardLine(parseListedBy(sl.listed_by)!, zh) : sl.brokerage ? (zh ? `挂牌：${sl.brokerage}` : `Listing by ${sl.brokerage}`) : (zh ? '房东直租' : 'Direct from landlord')}</div>
                    </div>
                  </div>
                )
              })}
            </div>
            )}
          </section>
        )}

        {intentKind && (
          <ShowingRequestModal
            zh={zh}
            kind={intentKind}
            listingId={listing.id}
            listingAddress={listingTitle(listing.address, listing.unit)}
            signedIn={!auth.loading && !!auth.user}
            province={province}
            listedBy={listedBy}
            onClose={() => { setIntentKind(null); if (!inquiryThreadId) setInquiryCheck((n) => n + 1) }}
          />
        )}
        {fieldAgentOpen && (
          <AgentPicker zh={zh} listingAddress={listingTitle(listing.address, listing.unit)} onClose={() => setFieldAgentOpen(false)} excludeAuthIds={[auth.user?.id, listing.landlord_id, landlordAuthId]} />
        )}
        <div className="mx-auto max-w-[1320px] px-6 pb-10 sm:px-8 lg:px-12">
          <ListingDataNotice zh={zh} />
        </div>
      </main>
      <Footer />
      {galleryOpen && listing?.images && listing.images.length > 0 && (
        <PhotoGallery
          images={listing.images}
          startIdx={galleryIdx}
          zh={zh}
          onClose={() => setGalleryOpen(false)}
        />
      )}
    </>
  )
}

function PhotoGallery({ images, startIdx, zh, onClose }: { images: string[]; startIdx: number; zh: boolean; onClose: () => void }) {
  const [idx, setIdx] = useState(startIdx)
  const prev = useCallback(() => setIdx((i) => (i - 1 + images.length) % images.length), [images.length])
  const next = useCallback(() => setIdx((i) => (i + 1) % images.length), [images.length])

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
      if (e.key === 'ArrowLeft') prev()
      if (e.key === 'ArrowRight') next()
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [onClose, prev, next])

  return (
    <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/90" onClick={onClose}>
      <div className="relative flex h-full w-full items-center justify-center" onClick={(e) => e.stopPropagation()}>
        {/* Close */}
        <button onClick={onClose} aria-label={zh ? '关闭' : 'Close'} className="absolute right-4 top-4 z-10 flex h-10 w-10 items-center justify-center rounded-full bg-white/10 text-white backdrop-blur transition hover:bg-white/20">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M18 6 6 18M6 6l12 12" /></svg>
        </button>
        {/* Counter */}
        <div className="absolute left-4 top-4 z-10 rounded-md bg-white/10 px-3 py-1.5 font-mono text-[13px] font-semibold text-white backdrop-blur">
          {idx + 1} / {images.length}
        </div>
        {/* Prev */}
        {images.length > 1 && (
          <button onClick={prev} aria-label={zh ? '上一张' : 'Previous photo'} className="absolute left-4 top-1/2 z-10 flex h-12 w-12 -translate-y-1/2 items-center justify-center rounded-full bg-white/10 text-white backdrop-blur transition hover:bg-white/20">
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M15 18l-6-6 6-6" /></svg>
          </button>
        )}
        {/* Next */}
        {images.length > 1 && (
          <button onClick={next} aria-label={zh ? '下一张' : 'Next photo'} className="absolute right-4 top-1/2 z-10 flex h-12 w-12 -translate-y-1/2 items-center justify-center rounded-full bg-white/10 text-white backdrop-blur transition hover:bg-white/20">
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M9 18l6-6-6-6" /></svg>
          </button>
        )}
        {/* Image */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={images[idx]}
          alt={zh ? `照片 ${idx + 1}` : `Photo ${idx + 1}`}
          className="max-h-[85vh] max-w-[90vw] rounded-lg object-contain"
        />
      </div>
    </div>
  )
}

function Stat({ label, value }: { label: string; value: string | number }) {
  return (
    <div className="sl-card p-4">
      <div className="sl-eyebrow">{label}</div>
      <div className="mt-1 text-[20px] font-bold tracking-tight">{value}</div>
    </div>
  )
}

function Li({ ok, children }: { ok?: boolean; children: React.ReactNode }) {
  return (
    <li className="flex items-center gap-2">
      <span
        className={
          'flex h-5 w-5 flex-shrink-0 items-center justify-center rounded-full text-[10px] ' +
          (ok ? 'bg-brand/15 text-brand' : 'bg-line-divider text-body-3')
        }
      >
        {ok ? '✓' : '–'}
      </span>
      {children}
    </li>
  )
}

function BuildingFact({ label, value, warn }: { label: string; value: string | number; warn?: string | null }) {
  return (
    <div>
      <div className="font-mono text-[10px] uppercase tracking-eyebrowLg text-body-3">
        {label}
      </div>
      <div className={`mt-0.5 text-[14px] font-semibold ${warn ? 'text-red-700' : 'text-body'}`}>{value}</div>
      {warn && <div className="mt-0.5 text-[11.5px] leading-snug text-red-700" data-testid="listing-deposit-warn">{warn}</div>}
    </div>
  )
}
