// /api/agent-links — the account holder's own view of 「已连接的 agent」 (settings page).
//   GET                           the account's connections, each with its last ten calls
//   POST { action: 'disconnect', id }   cut one off: its next request is refused
//   POST { action: 'transcript', id }   what that agent asked the AI Agent and what it was answered
//   POST { action: 'actions', id }      what that agent did after a confirmation, with the sheet that was confirmed
// Signed-in person only. A connected agent's access token is not a session and is not accepted here:
// a connection cannot list, extend or remove connections.
import { oauthJson, signedInUser } from '@/lib/agentLink/http'
import { listActions } from '@/lib/agentLink/act'
import { listTurns } from '@/lib/agentLink/ask'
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
  if (typeof body?.id !== 'string' || !/^[0-9a-f-]{36}$/i.test(body.id)) return oauthJson({ error: 'invalid_request' }, 400)
  // listTurns filters by the caller's own id as well as the connection's: another account's connection returns nothing
  if (body.action === 'transcript') return oauthJson({ turns: await listTurns(who.admin, who.user.id, body.id) })
  if (body.action === 'actions') return oauthJson({ actions: await listActions(who.admin, who.user.id, body.id) })
  if (body.action !== 'disconnect') return oauthJson({ error: 'invalid_request' }, 400)
  const done = await disconnectLink(who.admin, who.user.id, body.id)
  return oauthJson(done ? { ok: true } : { error: 'not_found' }, done ? 200 : 404)
}
