// 个人 agent 的连接 · the HTTP envelope the OAuth endpoints share (server only).
// Plain `Response`, no Next import: the routes and the tests use the same helpers.
import { createClient, type SupabaseClient, type User } from '@supabase/supabase-js'

/** Every answer of the endpoints an agent calls (registration, the token endpoint): never cached, readable by a browser-based client from any origin (they carry no cookies). */
export const OAUTH_HEADERS: Readonly<Record<string, string>> = {
  'Cache-Control': 'no-store',
  Pragma: 'no-cache',
  'X-Content-Type-Options': 'nosniff',
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'content-type,authorization,mcp-protocol-version',
  'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
  'Access-Control-Max-Age': '86400',
}

export function oauthJson(body: unknown, status = 200, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8', ...OAUTH_HEADERS, ...extra } })
}

/**
 * An answer for our own pages only (the consent endpoint): never cached, and nothing that invites
 * another origin to read it — no Access-Control-* at all, so the site's own pin (proxy.ts) is the
 * only cross-origin answer there is. The consent endpoint approves a connection with the person's
 * own sign-in; the one caller is /oauth/authorize, from this origin (code review 2026-12-27).
 */
export function ownPageJson(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', Pragma: 'no-cache', 'X-Content-Type-Options': 'nosniff' } })
}

/** RFC 6749 §5.2 error body. */
export function oauthError(error: string, description: string, status = 400, extra: Record<string, string> = {}): Response {
  return oauthJson({ error, error_description: description }, status, extra)
}

export function preflight(): Response {
  return new Response(null, { status: 204, headers: { ...OAUTH_HEADERS } })
}

/**
 * The signed-in person behind a request from our own pages (their Supabase session as a bearer
 * token), or null. An anonymous preview session is a real JWT with no account behind it: null.
 */
export async function signedInUser(req: Request): Promise<{ user: User; admin: SupabaseClient } | null> {
  const authHeader = req.headers.get('authorization') || ''
  if (!/^Bearer\s+\S+/i.test(authHeader)) return null
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
  const service = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !anon || !service) return null
  const asCaller = createClient(url, anon, { global: { headers: { Authorization: authHeader } }, auth: { persistSession: false, autoRefreshToken: false } })
  const { data: { user } } = await asCaller.auth.getUser()
  if (!user || (user as { is_anonymous?: boolean }).is_anonymous) return null
  return { user, admin: createClient(url, service, { auth: { persistSession: false, autoRefreshToken: false } }) }
}
