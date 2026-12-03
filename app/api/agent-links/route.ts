// /api/agent-links — the account holder's own view of 「已连接的 agent」 (settings page).
//   GET                           the account's connections, each with its last ten calls
//   POST { action: 'disconnect', id }   cut one off: its next request is refused
// Signed-in person only. A connected agent's access token is not a session and is not accepted here:
// a connection cannot list, extend or remove connections.
import { oauthJson, signedInUser } from '@/lib/agentLink/http'
import { disconnectLink, listLinks } from '@/lib/agentLink/server'

export async function GET(req: Request) {
  const who = await signedInUser(req)
  if (!who) return oauthJson({ error: 'sign_in' }, 401)
  return oauthJson({ links: await listLinks(who.admin, who.user.id) })
}

export async function POST(req: Request) {
  const who = await signedInUser(req)
  if (!who) return oauthJson({ error: 'sign_in' }, 401)
  const body = (await req.json().catch(() => null)) as { action?: unknown; id?: unknown } | null
  if (body?.action !== 'disconnect' || typeof body.id !== 'string' || !/^[0-9a-f-]{36}$/i.test(body.id)) return oauthJson({ error: 'invalid_request' }, 400)
  const done = await disconnectLink(who.admin, who.user.id, body.id)
  return oauthJson(done ? { ok: true } : { error: 'not_found' }, done ? 200 : 404)
}
