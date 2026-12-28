// POST /api/oauth/token — the token endpoint. Two grants, both for public clients (no secret):
//   authorization_code — the code from the consent page and the PKCE verifier (and the same redirect
//                        URI, when the client sends one — OAuth 2.1 clients do not)
//   refresh_token      — a new pair; the refresh token presented stops working
// Form-encoded only (RFC 6749 §4.1.3); the rules are in lib/agentLink/server.ts.
import { LINK_LIMITS } from '@/lib/agentLink/config'
import { oauthError, oauthJson, preflight } from '@/lib/agentLink/http'
import { basicUser, originFor } from '@/lib/agentLink/oauth'
import { adminClient, exchangeCode, refreshTokens } from '@/lib/agentLink/server'
import { ipBucket, requestIp, underCostLimits } from '@/lib/rateLimit'

const MAX_BODY = 16 * 1024

/**
 * The client's id: in the form (a public client's place for it, RFC 6749 §4.1.3) or, for a client
 * library that always authenticates the HTTP way, the user part of a Basic header (cut out by
 * lib/agentLink/oauth.ts `basicUser`, which keeps a URL-shaped id whole). Whatever stands in the
 * password part is ignored — no client here has a secret.
 */
function clientIdOf(req: Request, form: URLSearchParams): string | null {
  const inForm = form.get('client_id')
  if (inForm) return inForm
  const m = /^Basic\s+([A-Za-z0-9+/=]{1,2000})\s*$/i.exec(req.headers.get('authorization') || '')
  if (!m) return null
  try {
    return basicUser(atob(m[1]))
  } catch {
    return null
  }
}

export const OPTIONS = preflight

export async function POST(req: Request) {
  if (!/^application\/x-www-form-urlencoded\b/i.test(req.headers.get('content-type') || '')) {
    return oauthError('invalid_request', 'The token endpoint takes application/x-www-form-urlencoded.', 415)
  }
  if (!(await underCostLimits('oauth-token', ipBucket(requestIp(req.headers)), LINK_LIMITS.tokenPerIpPerHour, LINK_LIMITS.tokenSiteWidePerHour))) {
    return oauthError('temporarily_unavailable', 'Too many requests. Try again later.', 429, { 'Retry-After': '3600' })
  }
  const text = await req.text()
  if (text.length > MAX_BODY) return oauthError('invalid_request', 'The request is too large.', 413)
  const form = new URLSearchParams(text)
  const admin = adminClient()
  if (!admin) return oauthError('server_error', 'The service is not available.', 500)
  const origin = originFor(req)
  const grant = form.get('grant_type')
  const clientId = clientIdOf(req, form)
  const result = grant === 'authorization_code'
    ? await exchangeCode(admin, { code: form.get('code'), client_id: clientId, redirect_uri: form.get('redirect_uri'), code_verifier: form.get('code_verifier'), resource: form.get('resource') }, origin)
    : grant === 'refresh_token'
      ? await refreshTokens(admin, { refresh_token: form.get('refresh_token'), client_id: clientId, resource: form.get('resource') }, origin)
      : ({ ok: false, error: 'unsupported_grant_type', description: 'grant_type must be authorization_code or refresh_token.' } as const)
  if (!result.ok) return oauthError(result.error, result.description, result.error === 'server_error' ? 500 : 400)
  return oauthJson(result.tokens)
}
