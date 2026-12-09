// 个人 agent 的连接 · 第二期「问」: a connected agent talks to the account's own Stayloop AI Agent
// (2026-12-03, design/personal-agent-connect-plan-2026-12-03.md 第 8 节).
//
// The tools give facts; the AI Agent gives the rules, how a thing is done on Stayloop, and a draft
// written to those rules. It is the same AI Agent the person talks to — same prompt, same knowledge
// base, same guardrails — run in the restricted mode lib/agentLink/linkedTurn.ts describes.
//
// The five rules, and where each is kept:
//   1 the agent's words are not the person's      → the turn carries no session, so no card that
//                                                   answers "the person's own words" can appear
//   2 it answers and drafts, it does nothing      → the turn route forces no card and no memory
//   3 it can say no more than the connection sees → `facts` below is built ONLY from read.ts outputs
//                                                   (the whitelisted tool answers); nothing else of
//                                                   the account reaches the model
//   4 the person can read all of it               → every exchange is stored (agent_link_turns) and
//                                                   shown under 「已连接的 agent」
//   5 there is a ceiling                          → per connection per day, per message, site-wide
// One direction only: the agent asks, we answer. Stayloop never calls the agent.
import type { SupabaseClient } from '@supabase/supabase-js'
import { splitPaths } from '@/lib/agent/replyPaths'
import { underHourlyLimit } from '@/lib/rateLimit'
import { stripNul } from '@/lib/screening/jsonSafe'
import { LINK_LIMITS } from './config'
import { markLinkedTurn, type LinkedTurn } from './linkedTurn'
import { SCOPE_ACT, SCOPE_ACT2, SCOPE_ACT3, SCOPE_ASK } from './oauth'
import { LinkToolError, listPending, READ_BOUNDARY, rentStatus, resolveRole, whoami, type LinkRole } from './read'
import type { LinkSession } from './server'

type Obj = Record<string, unknown>
const SITE = 'https://www.stayloop.ai'
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** One turn of the AI Agent for a connected agent. The default runs the turn route's own handler in process. */
export type LinkedTurnFn = (body: Obj, ctx: LinkedTurn) => Promise<{ ok: boolean; reply?: string }>

const runTurnInProcess: LinkedTurnFn = async (body, ctx) => {
  const { POST } = await import('@/app/api/agent/turn/route')
  const req = markLinkedTurn(new Request(`${SITE}/api/agent/turn`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }), ctx)
  const res = await POST(req)
  // the route answers with leading whitespace (its heartbeat), then one JSON object
  const text = (await res.text()).trim()
  if (!res.ok) return { ok: false }
  try {
    const j = JSON.parse(text) as { reply?: unknown; error?: unknown }
    const reply = typeof j.reply === 'string' ? j.reply.trim() : ''
    return { ok: !!reply && !j.error, reply }
  } catch {
    return { ok: false }
  }
}

/**
 * What the AI Agent is told about the account for this exchange: built from the tool answers of
 * lib/agentLink/read.ts and from nothing else, so it can never hold a field those answers leave out.
 */
export async function buildLinkedFacts(admin: SupabaseClient, s: LinkSession, role: LinkRole, now = new Date()): Promise<string> {
  const [who, rent, pend] = await Promise.all([whoami(admin, s), rentStatus(admin, s, { role }, now), listPending(admin, s)])
  const tenancies = (Array.isArray(rent.tenancies) ? (rent.tenancies as Obj[]) : []).slice(0, 8).map((t) => ({
    id: t.id, address: t.address, unit: t.unit, city: t.city, status: t.status,
    lease_start: t.start_date, lease_end: t.end_date, monthly_rent: t.monthly_rent, rent_due_day: t.rent_due_day,
    ...(role === 'landlord' ? { tenant_name: t.tenant_name ?? null } : {}),
    renewal_signed: t.renewal_signed,
    rent_due_with_nothing_recorded: t.not_recorded,
    recent_rent_periods: Array.isArray(t.periods) ? (t.periods as Obj[]).slice(0, 4) : [],
    page: t.link,
  }))
  const account = (who.account ?? {}) as Obj
  return JSON.stringify({
    today: now.toISOString().slice(0, 10),
    asked_in_role: role,
    account: { name: account.name ?? null, roles: who.roles },
    tenancies,
    rent_states: rent.states,
    waiting_on_the_account_holder: {
      approvals: Array.isArray(pend.approvals_waiting) ? pend.approvals_waiting.length : 0,
      unread_messages: pend.unread_messages ?? 0,
      invitations: Array.isArray(pend.invitations) ? pend.invitations.length : 0,
    },
    not_available_through_this_connection: ['screening reports', 'applicants’ documents', 'anyone’s email or phone', 'file contents', 'earlier conversations between the account holder and the AI Agent'],
  })
}

/** Site paths the reply mentions, as absolute links an outside agent can hand to the person. */
export function replyLinks(reply: string): string[] {
  const out: string[] = []
  for (const part of splitPaths(reply)) {
    if (typeof part !== 'string' && part.href && !out.includes(SITE + part.href)) out.push(SITE + part.href)
  }
  return out.slice(0, 8)
}

const hatsFrom = (roles: unknown) => {
  const r = Array.isArray(roles) ? (roles as string[]) : []
  return { tenant: r.includes('tenant'), landlord: r.includes('landlord'), agent: r.includes('agent'), provider: r.includes('provider') }
}

export async function askAssistant(admin: SupabaseClient, s: LinkSession, args: Obj, deps: { turn?: LinkedTurnFn; now?: Date; siteWide?: () => Promise<boolean> } = {}): Promise<Obj> {
  if (!s.scopes.includes(SCOPE_ASK)) {
    throw new LinkToolError('insufficient_scope', 'This connection was approved before talking to the Stayloop AI Agent was offered, so it does not include it. Ask the account holder to connect Stayloop again (remove the connection and add it back) and agree on the consent page; nothing else changes.')
  }
  const now = deps.now ?? new Date()
  // eslint-disable-next-line no-control-regex
  const message = stripNul(typeof args.message === 'string' ? args.message : '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ').trim().slice(0, LINK_LIMITS.askMaxChars)
  if (!message) throw new LinkToolError('invalid_input', 'message is required: the question to put to the AI Agent.')

  // the ceilings, before any model spend: this connection's day, then the whole site's hour
  const since = new Date(now.getTime() - 24 * 3600_000).toISOString()
  const { data: recent } = await admin.from('agent_link_turns').select('id').eq('link_id', s.linkId).gt('at', since).limit(LINK_LIMITS.askPerLinkPerDay + 1)
  const used = ((recent as unknown[] | null) ?? []).length
  if (used >= LINK_LIMITS.askPerLinkPerDay) {
    throw new LinkToolError('rate_limited', `This connection has had its ${LINK_LIMITS.askPerLinkPerDay} exchanges with the AI Agent for the last 24 hours. The read tools still work; try again later.`)
  }
  const siteOk = deps.siteWide ? await deps.siteWide() : await underHourlyLimit('agent-link-ask:site-wide', LINK_LIMITS.askSiteWidePerHour, true)
  if (!siteOk) throw new LinkToolError('rate_limited', 'The AI Agent is busy right now. Try again in a while.')

  const who = await whoami(admin, s)
  const role = resolveRole(args.role, hatsFrom(who.roles))

  // continue a conversation only if it is this connection's own
  let conversationId = typeof args.conversation_id === 'string' && UUID.test(args.conversation_id) ? args.conversation_id.toLowerCase() : null
  let history: { role: 'user' | 'agent'; text: string }[] = []
  if (conversationId) {
    const { data: prior } = await admin.from('agent_link_turns').select('id, question, reply').eq('link_id', s.linkId).eq('conversation_id', conversationId).order('id', { ascending: false }).limit(LINK_LIMITS.askHistoryTurns)
    const rows = ((prior as { id: number; question: string; reply: string }[] | null) ?? []).slice().reverse()
    if (!rows.length) conversationId = null
    else history = rows.flatMap((r) => [{ role: 'user' as const, text: r.question.slice(0, 2000) }, { role: 'agent' as const, text: r.reply.slice(0, 3000) }])
  }
  if (!conversationId) conversationId = crypto.randomUUID()

  const facts = await buildLinkedFacts(admin, s, role, now)
  const lang = /[㐀-鿿]/.test(message) ? 'zh' : 'en'
  const out = await (deps.turn ?? runTurnInProcess)(
    { role, agentName: '', message, memories: [], workflow: {}, history, lang },
    { userId: s.userId, linkId: s.linkId, agentName: s.clientName, facts, canAct: s.scopes.includes(SCOPE_ACT), canAct2: s.scopes.includes(SCOPE_ACT) && s.scopes.includes(SCOPE_ACT2), canAct3: s.scopes.includes(SCOPE_ACT) && s.scopes.includes(SCOPE_ACT3) },
  )
  if (!out.ok || !out.reply) throw new LinkToolError('not_available', 'The AI Agent could not answer just now. Nothing was recorded; try again.')
  const reply = stripNul(out.reply).slice(0, 20000)

  await admin.from('agent_link_turns').insert({ link_id: s.linkId, user_id: s.userId, conversation_id: conversationId, role, question: message, reply, at: now.toISOString() })

  return {
    conversation_id: conversationId,
    asked_in_role: role,
    answer: { from: 'stayloop_ai_agent', text: reply },
    links: replyLinks(reply),
    exchanges_left_today: Math.max(0, LINK_LIMITS.askPerLinkPerDay - used - 1),
    note: 'Answered by the account holder’s own Stayloop AI Agent. It answered and drafted; nothing was done on Stayloop and nothing was sent to anyone. Keep its limits when you relay it (rules and date arithmetic, not legal advice; a draft is a draft). The account holder can read this exchange on Stayloop under Settings. Pass conversation_id to continue.',
    boundary: READ_BOUNDARY,
  }
}

/** The exchanges of one connection, newest first, for its owner (「已连接的 agent」). */
export async function listTurns(admin: SupabaseClient, userId: string, linkId: string, limit = 60): Promise<{ id: number; conversationId: string; role: string; question: string; reply: string; at: string }[]> {
  const { data } = await admin.from('agent_link_turns').select('id, conversation_id, role, question, reply, at').eq('link_id', linkId).eq('user_id', userId).order('id', { ascending: false }).limit(limit)
  return ((data as { id: number; conversation_id: string; role: string; question: string; reply: string; at: string }[] | null) ?? []).map((r) => ({ id: r.id, conversationId: r.conversation_id, role: r.role, question: r.question, reply: r.reply, at: r.at }))
}
