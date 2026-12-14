// 个人 agent 的连接 · what a listing card says when it is drawn inside the agent's own product
// (2026-12-13 · user: 「stayloop里房源卡都需要可以在mcp连接的agent里显示」).
//
// The card on Stayloop is one React component (components/listings/ListingCardView). It cannot run
// inside another product's sandbox, so the view there (listingCardsView.ts) lays the same card out
// again in plain HTML — and so that the two can only differ in layout, never in what they say,
// every word of a card is computed HERE, on the server, with the same helpers the site uses
// (lib/listings/cardFacts, lib/listings/listedBy, lib/listingVisibility). The view places strings;
// it composes none.
//
// A card carries both languages: the server cannot know which one the reader's product is in, the
// view can (the host tells it). Each half holds one language only.
//
// What a card may show is what the tool's own answer already says, plus one photo:
//   · search_listings — the public card: withheld addresses stay withheld, a test listing is
//     labelled, a home a registered agent lists names the agent AND the brokerage (the brokerage
//     in the stronger weight, O. Reg. 567/05 s.12.1). Never an outside-site listing: those do not
//     leave the Stayloop conversation.
//   · list_listings — the account's own listings, with where each stands.
// The photo is an address of ours (lib/agentLink/cardPhoto.ts), never the landlord's own URL.
import { cardAddress, cardFacts, cardKicker, sizeFacts, type SizeFact } from '@/lib/listings/cardFacts'
import { parseListedBy, listedByName } from '@/lib/listings/listedBy'
import { isTestListing, TEST_LISTING_LABEL } from '@/lib/listingVisibility'
import { cardPhotoUrl } from './cardPhoto'

type Obj = Record<string, unknown>
type Lang = 'zh' | 'en'

/** The words of one card in one language. Every field is finished text; `strong` parts are the ones the layout sets in the heavier weight. */
export type CardWords = {
  kicker: string
  title: string
  size: SizeFact[]
  facts: string[]
  /** "Listed by …" line: `lead` in the regular weight, `strong` after it in the heavier one. */
  source: { lead: string; strong: string } | null
  /** A label over the photo (own listings: where it stands). */
  badge: { text: string; tone: 'ok' | 'wait' } | null
  /** The bar under the card (own listings: why it is not public). */
  note: string | null
  /** The test-listing label, when it is one. */
  test: string | null
  /** "/mo" */
  per: string
  /** What the card's link is called for a screen reader. */
  open: string
}

export type ListingCard = {
  id: string
  href: string
  /** Our own address for the card's one photo, or null when the listing has none. */
  image: string | null
  photos: number
  price: number | null
  zh: CardWords
  en: CardWords
}

/** What a tool hands its view: which kind of list, the cards, and the words around them. */
export type ListingCardsPayload = {
  v: 1
  kind: 'catalogue' | 'own'
  cards: ListingCard[]
  total: number
  more: { href: string; zh: string; en: string }
  heading: { zh: string; en: string }
  /** "3 套" / "显示 10 套，共 42 套" — next to the heading. */
  count: { zh: string; en: string }
  empty: { zh: string; en: string }
}

/** How many are drawn, and of how many: the line next to the heading. */
export function countLine(shown: number, total: number): { zh: string; en: string } {
  if (shown <= 0) return { zh: '', en: '' }
  return total > shown
    ? { zh: `显示 ${shown} 套，共 ${total} 套`, en: `${shown} of ${total}` }
    : { zh: `${shown} 套`, en: shown === 1 ? '1 home' : `${shown} homes` }
}

/**
 * How many cards one result carries. The tool's answer may list more (search: up to 20, the account's
 * own: all of them); the view shows the first ten and says of how many. Every host asks a row of
 * cards to stay short, and a result that grows without bound stops being drawn at all.
 */
export const MAX_CARDS = 10

/** The key under a tool result's `_meta` that carries the payload — the view reads this and nothing else. */
export const CARDS_META_KEY = 'stayloop/cards'

/**
 * How a read hands its cards to the tool layer without putting them in the answer the model reads:
 * a symbol-keyed property, which JSON.stringify leaves out. lib/agentLink/tools.ts moves it to
 * `_meta` — when the cards are switched on.
 */
export const CARDS: unique symbol = Symbol.for('stayloop.agentLink.cards')

export const ADDRESS_WITHHELD = { zh: '地址按卖方要求不公开', en: 'Address withheld by the seller' } as const
const SITE = 'https://www.stayloop.ai'

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v : null)
const both = <T>(f: (lang: Lang) => T): { zh: T; en: T } => ({ zh: f('zh'), en: f('en') })

/** A row of the public catalogue → the public card. `l` is the row as publicListings.ts read it. */
export function catalogueCard(l: Obj, today = new Date()): ListingCard {
  const shown = l.display_address !== false && !!str(l.address)
  const test = isTestListing({ is_test: l.is_test as boolean | null, address: l.address as string | null })
  const lb = parseListedBy(l.listed_by)
  const photos = Array.isArray(l.images) ? l.images.length : 0
  const row = {
    bedrooms: num(l.bedrooms), bathrooms: num(l.bathrooms), sqft: num(l.sqft), has_den: l.has_den === true,
    property_type: str(l.property_type), neighborhood: str(l.neighborhood), city: str(l.city),
    available_date: str(l.available_date),
    // the site's card reads the newer column first and falls back to the older one
    pet_policy: str(l.pet_policy) ?? str(l.pets_allowed),
  }
  const words = (lang: Lang): CardWords => {
    const zh = lang === 'zh'
    return {
      kicker: cardKicker(row, lang),
      title: shown ? cardAddress(String(l.address), str(l.unit)) : ADDRESS_WITHHELD[lang],
      size: sizeFacts(row, lang),
      facts: cardFacts(row, lang, today),
      // the same three wordings as the card on /listings (app/listings/page.tsx)
      source: lb
        ? { lead: `${zh ? '经纪挂牌 · ' : 'Listed by '}${listedByName(lb, zh)} · `, strong: lb.brokerage }
        : { lead: zh ? '房东直租 · ' : 'Direct from landlord · ', strong: 'Stayloop' },
      badge: null,
      note: null,
      test: test ? TEST_LISTING_LABEL[lang] : null,
      per: zh ? '/月' : '/mo',
      open: zh ? '在 Stayloop 上打开这套房源' : 'Open this home on Stayloop',
    }
  }
  const id = String(l.id)
  return {
    id,
    href: str(l.slug) ? `${SITE}/listings/${l.slug}` : `${SITE}/listings`,
    image: photos > 0 ? cardPhotoUrl(id) : null,
    photos,
    price: num(l.monthly_rent),
    ...both(words),
  }
}

export function cataloguePayload(rows: Obj[], total: number, today = new Date()): ListingCardsPayload {
  return {
    v: 1,
    kind: 'catalogue',
    cards: rows.slice(0, MAX_CARDS).map((l) => catalogueCard(l, today)),
    total,
    more: { href: `${SITE}/listings`, zh: '在 Stayloop 上看全部房源', en: 'See every home on Stayloop' },
    heading: { zh: 'Stayloop 上的房源', en: 'Homes on Stayloop' },
    count: countLine(Math.min(rows.length, MAX_CARDS), total),
    empty: { zh: '没有符合这些条件的房源。', en: 'No homes match these filters.' },
  }
}

/** One of the account's own listings, as list_listings describes it (lib/agentLink/read.ts `listingOut`). */
export type OwnListingForCard = {
  id: string; address: string | null; unit: string | null; city: string | null
  monthly_rent: number | null; bedrooms: number | null; bathrooms: number | null; available_date: string | null
  public: boolean; active: boolean; verification: string | null; photos: number
  client_name: string | null; is_test: boolean; link: string
}

const OWN_WHY = {
  off: { zh: '已下架', en: 'Off the market' },
  noPhotos: { zh: '没有照片', en: 'No photos' },
  pending: { zh: '等 Stayloop 核验', en: 'Awaiting Stayloop’s review' },
  rejected: { zh: '核验未通过', en: 'Review not passed' },
  unreviewed: { zh: '未核验', en: 'Not reviewed' },
} as const

/** Why one of the account's listings is not public, in the order the account holder would fix it — the same three checks as list_listings. */
export function ownWhyNot(l: Pick<OwnListingForCard, 'active' | 'photos' | 'verification'>, lang: Lang): string[] {
  return [
    ...(l.active ? [] : [OWN_WHY.off[lang]]),
    ...(l.photos > 0 ? [] : [OWN_WHY.noPhotos[lang]]),
    ...(l.verification === 'verified' ? [] : [(l.verification === 'pending' ? OWN_WHY.pending : l.verification === 'rejected' ? OWN_WHY.rejected : OWN_WHY.unreviewed)[lang]]),
  ]
}

/**
 * One of the account's own listings → its card. Its photo address is always the signed one
 * (cardPhoto.ts): "public" here is list_listings' three checks, the catalogue has more (internet
 * display, a stale feed), and the account's own agent is who receives the address either way.
 */
export function ownCard(l: OwnListingForCard, photoToken: string | null, today = new Date()): ListingCard {
  const row = { bedrooms: l.bedrooms, bathrooms: l.bathrooms, sqft: null, has_den: false, property_type: null, neighborhood: null, city: l.city, available_date: l.available_date, pet_policy: null }
  const words = (lang: Lang): CardWords => {
    const zh = lang === 'zh'
    const why = ownWhyNot(l, lang)
    return {
      kicker: cardKicker(row, lang),
      title: l.address ? cardAddress(l.address, l.unit) : (zh ? '（没有填地址）' : '(no address yet)'),
      size: sizeFacts(row, lang),
      facts: cardFacts(row, lang, today),
      source: l.client_name ? { lead: zh ? '替房东客户挂牌 · ' : 'Listed for a landlord client · ', strong: l.client_name } : null,
      badge: l.public ? { text: zh ? '公开展示中' : 'Public', tone: 'ok' } : { text: zh ? '未公开' : 'Not public', tone: 'wait' },
      note: why.length ? why.join(' · ') : null,
      test: l.is_test ? TEST_LISTING_LABEL[lang] : null,
      per: zh ? '/月' : '/mo',
      open: zh ? '在 Stayloop 上打开这套房源的编辑页' : 'Open this listing’s page on Stayloop',
    }
  }
  return {
    id: l.id,
    href: l.link,
    image: l.photos > 0 ? cardPhotoUrl(l.id, photoToken) : null,
    photos: l.photos,
    price: l.monthly_rent,
    ...both(words),
  }
}

export function ownPayload(cards: ListingCard[], total: number): ListingCardsPayload {
  return {
    v: 1,
    kind: 'own',
    cards,
    total,
    more: { href: `${SITE}/dashboard`, zh: '在 Stayloop 上管理房源', en: 'Manage listings on Stayloop' },
    heading: { zh: '你的房源', en: 'Your listings' },
    count: countLine(cards.length, total),
    empty: { zh: '这个账号还没有房源。', en: 'This account has no listings yet.' },
  }
}
