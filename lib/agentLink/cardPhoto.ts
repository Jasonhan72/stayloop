// 个人 agent 的连接 · where a listing card gets its photo (2026-12-13).
//
// A card drawn inside someone else's product (lib/agentLink/listingCardsView.ts) runs in a sandbox
// that loads pictures from the origins it was told about and no others — and a listing's photos
// are wherever the landlord had them: another site's CDN, or inline in the row. So a card never
// points at the photo itself. It points at one address of ours, GET /api/listings/card-photo/<id>,
// which serves the same single photo the public card shows.
//
// Who may fetch it:
//   · a listing that is in the public catalogue right now — anyone, exactly like the card on
//     /listings (the endpoint asks the catalogue's own rules, every request);
//   · any other listing (the account's own, off the market or not reviewed yet) — only with the
//     token below, which list_listings puts in every address it hands to the account's own agent.
//     The token names one listing and an expiry and is signed by the server; it is not a login
//     and opens nothing else.
import { siteUrl } from '@/lib/listings/serverAuth'

/** How long an address handed out for a listing that is not public keeps working. */
export const CARD_PHOTO_TTL_MS = 7 * 24 * 3600_000
const LABEL = 'stayloop-card-photo-v1'
const enc = new TextEncoder()

const b64url = (bytes: Uint8Array): string => {
  let bin = ''
  for (const b of bytes) bin += String.fromCharCode(b)
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

/** HMAC-SHA256 under a key derived from a server secret (never the secret itself as the key), 192 bits of it. */
async function mac(message: string, secret: string | undefined): Promise<string | null> {
  if (!secret) return null
  const key = await crypto.subtle.importKey('raw', enc.encode(`${LABEL}:${secret}`), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  return b64url(new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(message)))).slice(0, 32)
}

const secretOf = () => process.env.SUPABASE_SERVICE_ROLE_KEY

const DAY_MS = 24 * 3600_000

/**
 * `<expiry in seconds>.<signature>` for one listing, or null when the server has no secret to sign with.
 * The expiry is cut to the day, so every address handed out the same day is the same address — a
 * browser that already has the photo does not fetch it again each time the agent lists the listings.
 */
export async function ownerPhotoToken(listingId: string, now = Date.now(), secret = secretOf()): Promise<string | null> {
  const exp = Math.floor((now + CARD_PHOTO_TTL_MS) / DAY_MS) * (DAY_MS / 1000)
  const sig = await mac(`${listingId.toLowerCase()}.${exp}`, secret)
  return sig ? `${exp}.${sig}` : null
}

/** Is this the token we signed for this listing, and still within its week? Compared without an early exit. */
export async function ownerPhotoTokenValid(listingId: string, token: unknown, now = Date.now(), secret = secretOf()): Promise<boolean> {
  if (typeof token !== 'string') return false
  const m = /^(\d{9,11})\.([A-Za-z0-9_-]{32})$/.exec(token)
  if (!m) return false
  const exp = Number(m[1])
  if (!Number.isFinite(exp) || exp * 1000 < now || exp * 1000 > now + CARD_PHOTO_TTL_MS + 60_000) return false
  const want = await mac(`${listingId.toLowerCase()}.${exp}`, secret)
  if (!want || want.length !== m[2].length) return false
  let diff = 0
  for (let i = 0; i < want.length; i++) diff |= want.charCodeAt(i) ^ m[2].charCodeAt(i)
  return diff === 0
}

export const CARD_PHOTO_PATH = '/api/listings/card-photo'

/** The address a card uses for its photo. With a token for a listing that is not public; bare for one that is. */
export function cardPhotoUrl(listingId: string, token?: string | null): string {
  return `${siteUrl()}${CARD_PHOTO_PATH}/${listingId}${token ? `?t=${token}` : ''}`
}

/** The one origin a card loads pictures from — what the view declares to its host. */
export const cardPhotoOrigin = (): string => new URL(siteUrl()).origin
