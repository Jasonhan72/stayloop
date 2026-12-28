// POST /api/mcp/me — the personal MCP endpoint: one person's Stayloop account, for that person's
// own agent (design/personal-agent-connect-plan-2026-12-03.md, 第一期).
//
// The public endpoint next door (/api/mcp) is unchanged and needs no account. This one always does:
//   no token, or one we do not accept → 401 with a WWW-Authenticate challenge that points at the
//   protected-resource metadata — which is how an agent learns to send its owner to sign in.
// A token is an opaque string from our own token endpoint; it identifies a connection (an account
// + the agent that was approved for it). Everything a tool reads, it reads as that account under
// row-level security (lib/agentLink/read.ts).
//
// Same protocol handling as the public endpoint (lib/mcp/jsonrpc.ts): stateless Streamable HTTP,
// one JSON answer per POST, no sessions, no SSE; both protocol eras (the `initialize` handshake of
// the revisions up to 2025-11-25, and 2026-07-28's per-request version).
//
// The endpoint answers on www and on the bare domain (stayloop.ai/mcp is what a person types):
// the 401 challenge and the protected-resource metadata name the host the agent actually used —
// a client compares the metadata's `resource` with the URL it was given, and a redirect to another
// host makes it drop its Authorization header. The authorization server is always www.
import { createClient } from '@supabase/supabase-js'
import type { BenchmarkClient } from '@/lib/api/v1Core'
import { jsonResponse, v1Headers } from '@/lib/api/v1Http'
import { LINK_LIMITS, loadLinkConfig } from '@/lib/agentLink/config'
import { mcpPathOf, originFor, resourceOriginFor, wwwAuthenticate } from '@/lib/agentLink/oauth'
import { adminClient, verifyAccess } from '@/lib/agentLink/server'
import { bearerOf } from '@/lib/agentLink/tokens'
import { personalSurface } from '@/lib/agentLink/tools'
import { clientFacts, logClient, onHandshakeFirstList } from '@/lib/mcp/clientSaid'
import { echoedProtocolVersion, httpMetaOf, MCP_CORS_REQUEST_HEADERS } from '@/lib/mcp/httpMeta'
import { handleMcpBody } from '@/lib/mcp/jsonrpc'
import { underHourlyLimit } from '@/lib/rateLimit'

const ALLOW_HEADERS = [...MCP_CORS_REQUEST_HEADERS, 'authorization'].join(',')

function headers(req: Request, extra: Record<string, string> = {}): Record<string, string> {
  const h: Record<string, string> = { 'Access-Control-Allow-Headers': ALLOW_HEADERS, 'Access-Control-Allow-Methods': 'POST,OPTIONS', 'Access-Control-Expose-Headers': 'WWW-Authenticate, MCP-Protocol-Version', ...extra }
  const pv = echoedProtocolVersion(req.headers)
  if (pv) h['MCP-Protocol-Version'] = pv
  return v1Headers(LINK_LIMITS.callsPerLinkPerHour, h)
}

function unauthorized(req: Request, presented: boolean): Response {
  // the challenge names the metadata of the address the agent actually used: /api/mcp/me or the short /mcp, on www or on the bare domain
  const challenge = wwwAuthenticate(originFor(req), presented ? 'invalid_token' : undefined, mcpPathOf(req), resourceOriginFor(req))
  return jsonResponse({ error: 'unauthorized', message: 'Connect with a Stayloop account: this endpoint needs an access token. See the resource_metadata in WWW-Authenticate.' }, 401, headers(req, { 'WWW-Authenticate': challenge }))
}

export async function OPTIONS(req: Request) {
  return new Response(null, { status: 204, headers: { ...headers(req), Allow: 'POST, OPTIONS' } })
}

function notAllowed(req: Request): Response {
  return jsonResponse({ error: 'method_not_allowed', message: `${req.method} is not allowed on the MCP endpoint; send JSON-RPC by POST.` }, 405, headers(req, { Allow: 'POST, OPTIONS' }))
}

export const GET = notAllowed
export const DELETE = notAllowed
export const PUT = notAllowed
export const PATCH = notAllowed

/** How many listing cards rode beside this answer (`-` = none): the log says whether a result had something to draw. */
function cardsIn(body: unknown): string {
  const meta = (body as { result?: { _meta?: Record<string, { cards?: unknown }> } } | null)?.result?._meta
  const cards = meta?.['stayloop/cards']?.cards
  return Array.isArray(cards) ? String(cards.length) : '-'
}

export async function POST(req: Request) {
  // a non-https Origin is a local page reaching us through the person's network position (DNS rebinding)
  const origin = req.headers.get('origin')
  if (origin != null && !/^https:\/\//i.test(origin.trim()) && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin.trim())) {
    return jsonResponse({ error: 'forbidden', message: 'Origin must be https.' }, 403, headers(req))
  }
  const token = bearerOf(req.headers)
  const admin = adminClient()
  if (!admin) return jsonResponse({ error: 'not_available', message: 'The service is not available.' }, 503, headers(req))
  const session = token ? await verifyAccess(admin, token) : null
  if (!session) return unauthorized(req, !!token)

  const [mine, all] = await Promise.all([
    underHourlyLimit(`agent-link:${session.linkId}`, LINK_LIMITS.callsPerLinkPerHour, true),
    underHourlyLimit('agent-link:site-wide', LINK_LIMITS.callsSiteWidePerHour, true),
  ])
  if (!mine || !all) {
    return jsonResponse({ error: 'rate_limited', message: 'Too many requests for this connection this hour.', retry_after: 3600 }, 429, headers(req, { 'Retry-After': '3600' }))
  }

  const text = await req.text()
  if (text.length > LINK_LIMITS.maxBodyBytes) {
    return jsonResponse({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request: body too large' } }, 413, headers(req))
  }
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
  const sb: BenchmarkClient | null = url && key ? createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } }) : null
  // listing cards (MCP Apps views) are a switch of their own: app_config.agent_connect.cards, read with the 60 s cache
  const { cards, handshakeFirst } = await loadLinkConfig(admin)
  // who is asking, in its own words (software facts only) — for the shim below and for one line in the log
  const said = clientFacts(text)
  // a caller on the handshake-first list is told at the probe to come in by `initialize` (lib/mcp/jsonrpc.ts)
  const shim = onHandshakeFirstList(handshakeFirst, said?.client ?? '', req.headers.get('user-agent'))
  // the sentence about listing cards in the instructions goes only to a caller that declared the views extension in this request
  const surface = { ...personalSurface(admin, session, { sb }, { cards, drawsViews: said?.ui != null }), handshakeFirst: shim }
  const { status, body } = await handleMcpBody(text, { sb }, surface, httpMetaOf(req.headers))
  logClient(said, { status, shim: shim ? 'handshake-first' : 'off', views: cards ? 'on' : 'off', cards: cardsIn(body) })
  if (body === null) return new Response(null, { status, headers: headers(req) })
  return jsonResponse(body, status, headers(req))
}
