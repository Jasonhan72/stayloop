// POST /api/oauth/consent — what the consent page (/oauth/authorize) calls, as the signed-in person.
//   { action: 'describe', query }  who is asking, where the answer goes, may this account connect
//   { action: 'approve',  query }  mint the code; returns the URL to send the browser back to
//   { action: 'deny',     query }  returns the URL carrying access_denied
// `query` is the authorization request exactly as it arrived (the page's own query string), parsed
// and checked here every time — the page is never trusted with what it validated earlier.
// A request with an unknown client or redirect URI is answered with an error for OUR page to show;
// it is never turned into a redirect.
// Same-origin only: no preflight handler and no Access-Control-* on any answer (proxy.ts pins the
// cross-origin answer to the site, as for every route that is not an agent's).
import { ownPageJson as oauthJson, signedInUser } from '@/lib/agentLink/http'
import { originFor, parseAuthorizeParams } from '@/lib/agentLink/oauth'
import { approveAuthorization, denyAuthorization, describeAuthorization } from '@/lib/agentLink/server'
import { underCostLimits } from '@/lib/rateLimit'

export async function POST(req: Request) {
  const who = await signedInUser(req)
  if (!who) return oauthJson({ ok: false, error: 'sign_in' }, 401)
  if (!(await underCostLimits('oauth-consent', who.user.id, 60, 3000))) return oauthJson({ ok: false, error: 'rate_limited' }, 429)
  const body = (await req.json().catch(() => null)) as { action?: unknown; query?: unknown } | null
  const query = typeof body?.query === 'string' && body.query.length <= 6000 ? body.query : ''
  const origin = originFor(req)
  const parsed = parseAuthorizeParams(new URLSearchParams(query), origin)
  if (!parsed.ok) return oauthJson({ ok: false, error: parsed.error, description: parsed.description }, 400)
  if (body?.action === 'describe') {
    const view = await describeAuthorization(who.admin, parsed.params, who.user)
    return oauthJson(view.ok ? { ...view, account: { email: who.user.email ?? null } } : view, view.ok ? 200 : 400)
  }
  if (body?.action === 'approve') {
    const r = await approveAuthorization(who.admin, parsed.params, who.user, origin)
    return oauthJson(r, r.ok ? 200 : r.error === 'gate' ? 403 : 400)
  }
  if (body?.action === 'deny') {
    const r = await denyAuthorization(who.admin, parsed.params, origin)
    return oauthJson(r, r.ok ? 200 : 400)
  }
  return oauthJson({ ok: false, error: 'invalid_request', description: 'Unknown action.' }, 400)
}
