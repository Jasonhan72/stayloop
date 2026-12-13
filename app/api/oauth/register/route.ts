// POST /api/oauth/register — dynamic client registration (RFC 7591), for agents that do not name
// themselves with a Client ID Metadata Document (Gemini's custom apps; older MCP clients).
//
// Public by necessity: a client registers before any person is involved. What it buys is only a
// name and a list of redirect URIs — no secret is issued (public clients only), and nothing can be
// done with a registration until a signed-in person approves a request on the consent page, which
// shows the host the answer will be sent to. Limited per address and site-wide, fail-closed.
//
// A client that asks for a secret-based token-endpoint method (some libraries send
// `client_secret_basic` or `client_secret_post` as their default) is not turned away: it is
// registered as the public client every client here is, and the answer says so —
// `token_endpoint_auth_method: "none"`, no `client_secret` (RFC 7591 §3.2.1: the server may replace
// a requested value; the client reads what it was given).
import { LINK_LIMITS } from '@/lib/agentLink/config'
import { oauthError, oauthJson, preflight } from '@/lib/agentLink/http'
import { sanitizeClientMeta } from '@/lib/agentLink/oauth'
import { adminClient, registerClient } from '@/lib/agentLink/server'
import { ipBucket, requestIp, underMailLimits } from '@/lib/rateLimit'

const MAX_BODY = 16 * 1024

export const OPTIONS = preflight

export async function POST(req: Request) {
  if (!(await underMailLimits('oauth-register', ipBucket(requestIp(req.headers)), LINK_LIMITS.registerPerIpPerHour, LINK_LIMITS.registerSiteWidePerHour))) {
    return oauthError('temporarily_unavailable', 'Too many registrations. Try again later.', 429, { 'Retry-After': '3600' })
  }
  const text = await req.text()
  if (text.length > MAX_BODY) return oauthError('invalid_client_metadata', 'The registration is too large.', 413)
  let raw: unknown
  try { raw = JSON.parse(text) } catch { return oauthError('invalid_client_metadata', 'The body must be JSON.') }
  const s = sanitizeClientMeta(raw)
  if (!s.ok) return oauthError(/redirect_uris/.test(s.error) ? 'invalid_redirect_uri' : 'invalid_client_metadata', s.error)
  const admin = adminClient()
  const row = admin ? await registerClient(admin, s.meta) : null
  if (!row) return oauthError('server_error', 'The client could not be registered.', 500)
  return oauthJson({
    client_id: row.client_id,
    client_id_issued_at: Math.floor(Date.now() / 1000),
    client_name: row.client_name,
    redirect_uris: row.redirect_uris,
    ...(row.client_uri ? { client_uri: row.client_uri } : {}),
    token_endpoint_auth_method: 'none',
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
  }, 201)
}
