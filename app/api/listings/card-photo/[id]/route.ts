// GET /api/listings/card-photo/<id> — the one photo of a listing card, served from our own origin
// (2026-12-13 · listing cards inside a connected agent's product, lib/agentLink/listingCardsView.ts).
//
// A card drawn in someone else's product may load pictures only from the origins it declared, and a
// listing's photos live wherever the landlord had them. So a card points here, and this address
// serves the same single photo the card on /listings shows (lib/listingVisibility `cardImages`).
//
// Who gets a photo, decided on every request before anything else:
//   · a listing in the public catalogue right now — anyone. The check is the catalogue's own
//     (lib/agentLink/publicListings `catalogueListing`): off the market, not reviewed, withdrawn
//     from internet display, stale, or a Realtor / MLS row → 404, and the cache is never consulted;
//   · any other listing — only with the address list_listings signed for the account's own agent
//     (lib/agentLink/cardPhoto.ts). The signature names one listing and an expiry.
// It reads no cookie and no Authorization header, and answers with bytes or nothing.
//
// The bytes are fetched and checked in lib/listings/cardPhotoServer.ts and kept at the edge under
// the listing's `updated_at`: an edited listing is a new key. Only a real image is kept.
import { ownerPhotoTokenValid } from '@/lib/agentLink/cardPhoto'
import { catalogueListing } from '@/lib/agentLink/publicListings'
import { loadCardPhoto, tokenedListing } from '@/lib/listings/cardPhotoServer'
import { adminClient, UUID_RE } from '@/lib/listings/serverAuth'
import { cardImages } from '@/lib/listingVisibility'
import { ipBucket, requestIp, underCostLimits } from '@/lib/rateLimit'

/** Photos one address may make us fetch afresh in an hour (a photo already at the edge costs nothing and is not counted). */
const FETCHES_PER_CALLER_PER_HOUR = 300
const FETCHES_SITE_WIDE_PER_HOUR = 6000
const EDGE_SECONDS = 7 * 24 * 3600
/** How long the reader's own browser may reuse a photo without asking again. Short: a listing taken off the market stops being served within the hour. */
const BROWSER_SECONDS = 3600

type EdgeCache = { match(req: Request): Promise<Response | undefined>; put(req: Request, res: Response): Promise<void> }
function edgeCache(): EdgeCache | null {
  return (globalThis as unknown as { caches?: { default?: EdgeCache } }).caches?.default ?? null
}
const cacheKey = (id: string, version: string | null) => new Request(`https://www.stayloop.ai/__card-photo/v1/${id}/${encodeURIComponent(version ?? 'none')}`)

const nothing = (status: number) => new Response(null, { status, headers: { 'Cache-Control': 'no-store' } })

function photo(body: BodyInit, type: string, signed: boolean): Response {
  return new Response(body, {
    status: 200,
    headers: {
      'Content-Type': type,
      // a signed address is one account's: never in a shared cache
      'Cache-Control': `${signed ? 'private' : 'public'}, max-age=${BROWSER_SECONDS}`,
      // drawn inside another product's page: that is the point of this address
      'Cross-Origin-Resource-Policy': 'cross-origin',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'Content-Disposition': 'inline',
    },
  })
}

export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id: raw } = await ctx.params
  if (!UUID_RE.test(raw)) return nothing(404)
  const id = raw.toLowerCase()
  const admin = adminClient()
  const signed = await ownerPhotoTokenValid(id, new URL(req.url).searchParams.get('t'))
  const find = (withImages: boolean) => (signed ? tokenedListing(admin, id, withImages) : catalogueListing(admin, id, withImages))

  // may this request have the photo at all — asked before the cache, every time
  const listing = await find(false)
  if (!listing) return nothing(404)

  const cache = edgeCache()
  const key = cacheKey(listing.id, listing.updated_at)
  try {
    const hit = cache ? await cache.match(key) : undefined
    const type = hit?.headers.get('content-type')
    if (hit?.body && type) return photo(hit.body, type, signed)
  } catch { /* a cache miss by another name */ }

  // from here on we fetch somebody else's server or decode a large row: a cost, limited like one (fail-open)
  if (!(await underCostLimits('listings/card-photo', ipBucket(requestIp(req.headers)), FETCHES_PER_CALLER_PER_HOUR, FETCHES_SITE_WIDE_PER_HOUR))) return nothing(429)
  const source = cardImages((await find(true))?.images)[0]
  if (!source) return nothing(404)
  const loaded = await loadCardPhoto(source)
  // the landlord's server did not give us an image: say so, remember nothing
  if (!loaded) return nothing(502)
  const body = loaded.bytes.buffer.slice(loaded.bytes.byteOffset, loaded.bytes.byteOffset + loaded.bytes.byteLength) as ArrayBuffer
  try {
    if (cache) await cache.put(key, new Response(body.slice(0), { headers: { 'Content-Type': loaded.type, 'Cache-Control': `max-age=${EDGE_SECONDS}` } }))
  } catch { /* caching is a courtesy, not a requirement */ }
  return photo(body, loaded.type, signed)
}
