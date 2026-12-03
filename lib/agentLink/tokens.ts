// 个人 agent 的连接 · tokens (pure; Web Crypto only, so it runs in the Worker, in Node and in tests).
//
// Three kinds, all opaque random strings that only our own endpoints understand — none of them
// is a database credential: an authorization code (ten minutes, single use), an access token
// (one hour) and a refresh token (ninety days, replaced every time it is used). The database
// stores the SHA-256 of each and never the token itself.

export const TOKEN_TTL_MS = { code: 10 * 60_000, access: 60 * 60_000, refresh: 90 * 24 * 3600_000 } as const
export type TokenKind = keyof typeof TOKEN_TTL_MS

const PREFIX: Record<TokenKind, string> = { code: 'slc_', access: 'sla_', refresh: 'slr_' }
const SHAPE = /^sl([car])_[A-Za-z0-9_-]{43}$/

function b64url(bytes: Uint8Array): string {
  let s = ''
  for (const b of bytes) s += String.fromCharCode(b)
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

/** A new token of the given kind: prefix + 256 random bits. */
export function newToken(kind: TokenKind): string {
  const bytes = new Uint8Array(32)
  crypto.getRandomValues(bytes)
  return PREFIX[kind] + b64url(bytes)
}

/** The kind a string claims to be, or null when it is not one of ours (cheap: no database read for junk). */
export function tokenKindOf(token: string | null | undefined): TokenKind | null {
  const m = SHAPE.exec(token ?? '')
  if (!m) return null
  return m[1] === 'c' ? 'code' : m[1] === 'a' ? 'access' : 'refresh'
}

export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join('')
}

/** PKCE S256: BASE64URL(SHA256(verifier)). */
export async function pkceChallenge(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))
  return b64url(new Uint8Array(digest))
}

/** RFC 7636 §4.1: 43–128 characters from the unreserved set. */
export function validVerifier(v: unknown): v is string {
  return typeof v === 'string' && /^[A-Za-z0-9._~-]{43,128}$/.test(v)
}

/** An S256 challenge is always 43 base64url characters. */
export function validChallenge(c: unknown): c is string {
  return typeof c === 'string' && /^[A-Za-z0-9_-]{43}$/.test(c)
}

/** The bearer token of a request, or null. Only the Authorization header — never the query string. */
export function bearerOf(headers: Headers): string | null {
  const m = /^Bearer\s+(\S+)\s*$/i.exec(headers.get('authorization') || '')
  return m ? m[1] : null
}
