// POST /api/oauth/token — the token endpoint. Two grants, both for public clients (no secret):
//   authorization_code — the code from the consent page, the same redirect URI, the PKCE verifier
//   refresh_token      — a new pair; the refresh token presented stops working
// Form-encoded only (RFC 6749 §4.1.3); the rules are in lib/agentLink/server.ts.
import { LINK_LIMITS } from '@/lib/agentLink/config'
import { oauthError, oauthJson, preflight } from '@/lib/agentLink/http'
import { originFor } from '@/lib/agentLink/oauth'
import { adminClient, exchangeCode, refreshTokens } from '@/lib/agentLink/server'
import { ipBucket, requestIp, underCostLimits } from '@/lib/rateLimit'

const MAX_BODY = 16 * 1024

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
  const result = grant === 'authorization_code'
    ? await exchangeCode(admin, { code: form.get('code'), client_id: form.get('client_id'), redirect_uri: form.get('redirect_uri'), code_verifier: form.get('code_verifier'), resource: form.get('resource') }, origin)
    : grant === 'refresh_token'
      ? await refreshTokens(admin, { refresh_token: form.get('refresh_token'), client_id: form.get('client_id'), resource: form.get('resource') }, origin)
      : ({ ok: false, error: 'unsupported_grant_type', description: 'grant_type must be authorization_code or refresh_token.' } as const)
  if (!result.ok) return oauthError(result.error, result.description, result.error === 'server_error' ? 500 : 400)
  return oauthJson(result.tokens)
}
