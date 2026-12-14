// Everything GET /api/listings/card-photo/<id> does besides HTTP (2026-12-13; who may fetch a
// photo is in lib/agentLink/cardPhoto.ts).
//
// A listing's photos were supplied by the landlord: an address on somebody else's server, or an
// inline data: URL. Before we serve one under our own origin it has to be what it claims:
//   · fetched like every address a user gave us — https only, public hosts only, each redirect
//     re-checked (lib/net/publicUrl.ts), a time limit, a size limit;
//   · an image by its BYTES, not by what the other server or the data: URL says. The type we send
//     is the one the first bytes show, from a short list of raster formats. SVG is not on it: an
//     SVG is a document that can carry script.
// A fetch that failed is never remembered: only real bytes are cached.
import type { SupabaseClient } from '@supabase/supabase-js'
import { fetchPublicHttps } from '@/lib/net/publicUrl'

export const CARD_PHOTO_MAX_BYTES = 8 * 1024 * 1024
export const CARD_PHOTO_TIMEOUT_MS = 8000
export type CardPhoto = { type: string; bytes: Uint8Array }

const ascii = (b: Uint8Array, from: number, to: number) => String.fromCharCode(...b.subarray(from, to))

/** The raster format these bytes are, or null. JPEG, PNG, GIF, WebP, AVIF — what a browser draws in an <img> and nothing that is a document. */
export function sniffImageType(b: Uint8Array): string | null {
  if (b.length < 12) return null
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg'
  if (b[0] === 0x89 && ascii(b, 1, 4) === 'PNG' && b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a) return 'image/png'
  if (ascii(b, 0, 6) === 'GIF87a' || ascii(b, 0, 6) === 'GIF89a') return 'image/gif'
  if (ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 12) === 'WEBP') return 'image/webp'
  if (ascii(b, 4, 8) === 'ftyp' && (ascii(b, 8, 12) === 'avif' || ascii(b, 8, 12) === 'avis')) return 'image/avif'
  return null
}

/** An inline `data:image/…;base64,…` photo → its bytes, when they really are an image and not too large. */
export function decodeDataImage(uri: string): CardPhoto | null {
  const m = /^data:image\/[a-z0-9.+-]+;base64,/i.exec(uri.slice(0, 64))
  if (!m) return null
  const b64 = uri.slice(m[0].length)
  // 4 characters carry 3 bytes: refuse before decoding what could not fit
  if (b64.length > Math.ceil(CARD_PHOTO_MAX_BYTES / 3) * 4 + 4) return null
  let bin: string
  try { bin = atob(b64.replace(/\s+/g, '')) } catch { return null }
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  const type = sniffImageType(bytes)
  return type && bytes.length <= CARD_PHOTO_MAX_BYTES ? { type, bytes } : null
}

/** The photo at a landlord-supplied address, or null — refused address, error status, too large, too slow, or not an image. */
export async function fetchPhoto(url: string, fetcher: typeof fetch = fetch): Promise<CardPhoto | null> {
  // a few old rows hold http:// addresses; the same photo over https or not at all
  const target = url.replace(/^http:\/\//i, 'https://')
  try {
    const res = await fetchPublicHttps(target, { headers: { Accept: 'image/avif,image/webp,image/png,image/jpeg,image/gif' }, signal: AbortSignal.timeout(CARD_PHOTO_TIMEOUT_MS) }, 3, fetcher)
    if (!res.ok || !res.body) return null
    const declared = Number(res.headers.get('content-length'))
    if (Number.isFinite(declared) && declared > CARD_PHOTO_MAX_BYTES) { await res.body.cancel().catch(() => undefined); return null }
    const reader = res.body.getReader()
    const chunks: Uint8Array[] = []
    let size = 0
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        size += value.byteLength
        if (size > CARD_PHOTO_MAX_BYTES) return null
        chunks.push(value)
      }
    } finally {
      await reader.cancel().catch(() => undefined)
    }
    const bytes = new Uint8Array(size)
    let at = 0
    for (const c of chunks) { bytes.set(c, at); at += c.byteLength }
    const type = sniffImageType(bytes)
    return type ? { type, bytes } : null
  } catch {
    return null
  }
}

/** The one photo a card shows, from wherever the listing keeps it. */
export async function loadCardPhoto(source: string, fetcher: typeof fetch = fetch): Promise<CardPhoto | null> {
  return /^data:/i.test(source) ? decodeDataImage(source) : fetchPhoto(source, fetcher)
}

/**
 * The listing a signed address names (lib/agentLink/cardPhoto.ts): the account's own, public or not.
 * The signature already says the account's agent was handed this address; what is still refused is
 * a listing that was deleted since, and a Realtor / MLS row — those are never served to anyone.
 */
export async function tokenedListing(admin: SupabaseClient, id: string, withImages: boolean): Promise<{ id: string; updated_at: string | null; images: unknown } | null> {
  const { data, error } = await admin.from('listings').select(withImages ? 'id,updated_at,source,status,images' : 'id,updated_at,source,status').eq('id', id).maybeSingle()
  if (error || !data) return null
  const row = data as unknown as Record<string, unknown>
  if (row.source === 'realtor' || row.status === 'archived') return null
  return { id: String(row.id), updated_at: typeof row.updated_at === 'string' ? row.updated_at : null, images: withImages ? row.images : undefined }
}
