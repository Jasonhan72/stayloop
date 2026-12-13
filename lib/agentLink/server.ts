// 个人 agent 的连接 · every database write and every decision that needs the database (server only).
//
// The service-role client does the bookkeeping here — clients, codes, tokens, connections, the
// call log. It never reads a person's rental data: that goes through agent_link_run (lib/agentLink/
// read.ts), which runs as the account itself under row-level security.
//
// Rules that live here, each with a test in tests/agentLink20261203.spec.ts:
//   · a code is spent by one atomic UPDATE; a second use burns the connection it produced
//   · the exchange must present the same client and the PKCE verifier — and, when it presents a
//     redirect URI at all (OAuth 2.1 clients do not), the same one
//   · a refresh token is replaced every time it is used; an old one turning up again (after a
//     short grace for a retried request) revokes the whole connection
//   · an account holds at most LINK_LIMITS.linksPerAccount connections; the least recently used
//     gives way; the same client connecting again replaces its earlier connection
import { createClient, type SupabaseClient, type User } from '@supabase/supabase-js'
import { hasAcceptedCurrentTerms } from '@/lib/legal/terms'
import { fetchPublicHttps, readTextCapped } from '@/lib/net/publicUrl'
import { LINK_LIMITS, linkAvailableFor, loadLinkConfig } from './config'
import { isCimdClientId, isOurResource, knownAgent, redirectAllowed, redirectBack, redirectHost, resourceOf, sanitizeClientMeta, GRANT_SCOPES, SCOPE, SCOPE_ACT, SCOPE_ACT2, SCOPE_ACT3, type AuthorizeParams, type ClientMeta } from './oauth'
import { newToken, pkceChallenge, sha256Hex, tokenKindOf, TOKEN_TTL_MS, validVerifier } from './tokens'

export function adminClient(): SupabaseClient | null {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !key) return null
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } })
}

export async function isAdminUser(admin: SupabaseClient, userId: string): Promise<boolean> {
  const { data } = await admin.from('admin_users').select('user_id').eq('user_id', userId).maybeSingle()
  return !!data
}

// ── may this account connect an agent? ───────────────────────────────────────────────────────────

export type GateCode = 'ok' | 'anonymous' | 'email_unconfirmed' | 'terms' | 'not_open'

/** The four things an account needs before an agent may be connected to it, in the order a person can fix them. */
export async function accountGate(admin: SupabaseClient, user: User): Promise<GateCode> {
  if ((user as { is_anonymous?: boolean }).is_anonymous) return 'anonymous'
  if (!user.email || !user.email_confirmed_at) return 'email_unconfirmed'
  if (!hasAcceptedCurrentTerms(user)) return 'terms'
  const cfg = await loadLinkConfig(admin)
  if (!linkAvailableFor(cfg, { email: user.email, isAdmin: cfg.audience === 'all' ? false : await isAdminUser(admin, user.id) })) return 'not_open'
  return 'ok'
}

// ── clients ──────────────────────────────────────────────────────────────────────────────────────

export type ClientRow = { id: string; client_id: string; kind: 'dcr' | 'cimd'; client_name: string; redirect_uris: string[]; client_uri: string | null; fetched_at: string | null }
const CLIENT_COLS = 'id, client_id, kind, client_name, redirect_uris, client_uri, fetched_at'
const CIMD_FRESH_MS = 24 * 3600_000
const CIMD_MAX_BYTES = 64 * 1024

/** Dynamic registration (RFC 7591): a new public client. */
export async function registerClient(admin: SupabaseClient, meta: ClientMeta): Promise<ClientRow | null> {
  const client_id = newToken('code').replace(/^slc_/, 'slk_')
  const { data, error } = await admin.from('oauth_clients')
    .insert({ client_id, kind: 'dcr', client_name: meta.client_name, redirect_uris: meta.redirect_uris, client_uri: meta.client_uri })
    .select(CLIENT_COLS).maybeSingle()
  if (error) return null
  return data as ClientRow | null
}

/**
 * Who is this client_id? A registered one is looked up; an https URL is a Client ID Metadata
 * Document, read with the same guarded fetch the rest of the site uses for a person's link
 * (public hosts only, redirects re-checked, size capped) and trusted only when the document
 * names itself by exactly that URL.
 */
export async function resolveClient(admin: SupabaseClient, clientId: string, fetcher: typeof fetch = fetch): Promise<ClientRow | null> {
  if (!clientId || clientId.length > 500) return null
  if (!isCimdClientId(clientId)) {
    const { data } = await admin.from('oauth_clients').select(CLIENT_COLS).eq('client_id', clientId).eq('kind', 'dcr').maybeSingle()
    return (data as ClientRow | null) ?? null
  }
  const { data: known } = await admin.from('oauth_clients').select(CLIENT_COLS).eq('client_id', clientId).eq('kind', 'cimd').maybeSingle()
  const row = (known as ClientRow | null) ?? null
  if (row?.fetched_at && Date.now() - new Date(row.fetched_at).getTime() < CIMD_FRESH_MS) return row
  let meta: ClientMeta | null = null
  try {
    const res = await fetchPublicHttps(clientId, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(5000) }, 2, fetcher)
    if (res.ok) {
      const doc = JSON.parse(await readTextCapped(res, CIMD_MAX_BYTES)) as Record<string, unknown>
      if (doc && doc.client_id === clientId) {
        const s = sanitizeClientMeta(doc, 'cimd')
        if (s.ok) meta = s.meta
      }
    }
  } catch { /* unreadable: fall back to what we had, if anything */ }
  if (!meta) return row
  const { data: saved } = await admin.from('oauth_clients')
    .upsert({ client_id: clientId, kind: 'cimd', client_name: meta.client_name, redirect_uris: meta.redirect_uris, client_uri: meta.client_uri, fetched_at: new Date().toISOString() }, { onConflict: 'client_id' })
    .select(CLIENT_COLS).maybeSingle()
  return (saved as ClientRow | null) ?? row
}

// ── the authorization request, as the consent page sees it ───────────────────────────────────────

export type ConsentView = {
  ok: true
  client: { name: string; host: string; knownAs: string | null }
  gate: GateCode
}
export type ConsentRefusal = { ok: false; error: 'invalid_client' | 'invalid_redirect_uri' | 'server_error' }

async function checkedClient(admin: SupabaseClient, p: AuthorizeParams): Promise<{ ok: true; client: ClientRow } | ConsentRefusal> {
  const client = await resolveClient(admin, p.client_id)
  if (!client) return { ok: false, error: 'invalid_client' }
  if (!redirectAllowed(client.redirect_uris, p.redirect_uri)) return { ok: false, error: 'invalid_redirect_uri' }
  return { ok: true, client }
}

/** What the consent page shows. An unknown client or redirect URI is an error ON OUR PAGE — never a redirect. */
export async function describeAuthorization(admin: SupabaseClient, p: AuthorizeParams, user: User): Promise<ConsentView | ConsentRefusal> {
  const c = await checkedClient(admin, p)
  if (!c.ok) return c
  return { ok: true, client: { name: c.client.client_name, host: redirectHost(p.redirect_uri), knownAs: knownAgent(p.redirect_uri) }, gate: await accountGate(admin, user) }
}

/** The person agreed: mint a ten-minute, single-use code bound to this client, this redirect URI and this PKCE challenge. */
export async function approveAuthorization(admin: SupabaseClient, p: AuthorizeParams, user: User, origin: string): Promise<{ ok: true; redirect: string } | ConsentRefusal | { ok: false; error: 'gate'; gate: GateCode }> {
  const c = await checkedClient(admin, p)
  if (!c.ok) return c
  const gate = await accountGate(admin, user)
  if (gate !== 'ok') return { ok: false, error: 'gate', gate }
  const code = newToken('code')
  const knownAs = knownAgent(p.redirect_uri)
  const { error } = await admin.from('oauth_tokens').insert({
    token_hash: await sha256Hex(code), kind: 'code', user_id: user.id, client_ref: c.client.id,
    grant_data: { redirect_uri: p.redirect_uri, code_challenge: p.code_challenge, resource: p.resource ?? resourceOf(origin), client_name: knownAs ?? c.client.client_name, client_host: redirectHost(p.redirect_uri), verified: !!knownAs, scopes: [...GRANT_SCOPES] },
    expires_at: new Date(Date.now() + TOKEN_TTL_MS.code).toISOString(),
  })
  if (error) return { ok: false, error: 'server_error' }
  return { ok: true, redirect: redirectBack(p.redirect_uri, origin, { code, state: p.state }) }
}

/** The person said no. Only called after the client and the redirect URI checked out. */
export async function denyAuthorization(admin: SupabaseClient, p: AuthorizeParams, origin: string): Promise<{ ok: true; redirect: string } | ConsentRefusal> {
  const c = await checkedClient(admin, p)
  if (!c.ok) return c
  return { ok: true, redirect: redirectBack(p.redirect_uri, origin, { error: 'access_denied', state: p.state }) }
}

// ── the token endpoint ───────────────────────────────────────────────────────────────────────────

export type TokenResponse = { access_token: string; token_type: 'Bearer'; expires_in: number; refresh_token: string; scope: string }
export type TokenError = { ok: false; error: 'invalid_request' | 'invalid_grant' | 'invalid_client' | 'invalid_target' | 'unsupported_grant_type' | 'server_error'; description: string }
const tokenErr = (error: TokenError['error'], description: string): TokenError => ({ ok: false, error, description })

type TokenRow = { token_hash: string; kind: string; link_id: string | null; user_id: string; client_ref: string; grant_data: Record<string, unknown>; expires_at: string; used_at: string | null }
const TOKEN_COLS = 'token_hash, kind, link_id, user_id, client_ref, grant_data, expires_at, used_at'
const REFRESH_RETRY_GRACE_MS = 30_000

async function revokeLinkById(admin: SupabaseClient, linkId: string, reason: string): Promise<void> {
  await admin.from('agent_links').update({ revoked_at: new Date().toISOString(), revoked_reason: reason }).eq('id', linkId).is('revoked_at', null)
  await admin.from('oauth_tokens').delete().eq('link_id', linkId)
}

/** The scopes a code was approved with, kept to the ones we know; a grant from before scopes were recorded is read-only. */
function grantedScopes(raw: unknown): string[] {
  const known = (Array.isArray(raw) ? raw : []).filter((x): x is string => typeof x === 'string' && (GRANT_SCOPES as readonly string[]).includes(x))
  return known.includes(SCOPE) ? known : [SCOPE]
}

type LinkRow = { id: string; user_id: string; client_ref: string; scopes?: string[] | null }

async function issuePair(admin: SupabaseClient, link: LinkRow): Promise<TokenResponse | null> {
  const access = newToken('access')
  const refresh = newToken('refresh')
  const now = Date.now()
  const { error } = await admin.from('oauth_tokens').insert([
    { token_hash: await sha256Hex(access), kind: 'access', link_id: link.id, user_id: link.user_id, client_ref: link.client_ref, expires_at: new Date(now + TOKEN_TTL_MS.access).toISOString() },
    { token_hash: await sha256Hex(refresh), kind: 'refresh', link_id: link.id, user_id: link.user_id, client_ref: link.client_ref, expires_at: new Date(now + TOKEN_TTL_MS.refresh).toISOString() },
  ])
  if (error) return null
  return { access_token: access, token_type: 'Bearer', expires_in: Math.floor(TOKEN_TTL_MS.access / 1000), refresh_token: refresh, scope: (link.scopes?.length ? link.scopes : [SCOPE]).join(' ') }
}

/** authorization_code → tokens, and the connection comes into being. */
export async function exchangeCode(admin: SupabaseClient, form: { code?: string | null; client_id?: string | null; redirect_uri?: string | null; code_verifier?: string | null; resource?: string | null }, origin: string): Promise<{ ok: true; tokens: TokenResponse } | TokenError> {
  if (tokenKindOf(form.code) !== 'code') return tokenErr('invalid_grant', 'The authorization code is not valid.')
  if (!form.client_id) return tokenErr('invalid_request', 'client_id is required.')
  if (!validVerifier(form.code_verifier)) return tokenErr('invalid_request', 'code_verifier is missing or malformed.')
  const hash = await sha256Hex(form.code as string)
  const nowIso = new Date().toISOString()
  // one statement spends the code: of two requests racing with it, only one gets the row back
  const { data: claimed } = await admin.from('oauth_tokens').update({ used_at: nowIso })
    .eq('token_hash', hash).eq('kind', 'code').is('used_at', null).gt('expires_at', nowIso).select(TOKEN_COLS).maybeSingle()
  const row = claimed as TokenRow | null
  if (!row) {
    // a code presented twice: whatever it produced the first time is no longer trusted
    const { data: seen } = await admin.from('oauth_tokens').select('link_id, used_at').eq('token_hash', hash).eq('kind', 'code').maybeSingle()
    const prior = seen as { link_id: string | null; used_at: string | null } | null
    if (prior?.used_at && prior.link_id) await revokeLinkById(admin, prior.link_id, 'code_reuse')
    return tokenErr('invalid_grant', 'The authorization code is not valid.')
  }
  const g = row.grant_data
  const { data: clientRow } = await admin.from('oauth_clients').select(CLIENT_COLS).eq('id', row.client_ref).maybeSingle()
  const client = clientRow as ClientRow | null
  if (!client || client.client_id !== form.client_id) return tokenErr('invalid_grant', 'The code was issued to another client.')
  // OAuth 2.1 took redirect_uri out of the token request (PKCE is what binds the code; §10.2), so a
  // client that follows it sends none. One that does send it (OAuth 2.0 style) must send the same one.
  if (form.redirect_uri != null && form.redirect_uri !== g.redirect_uri) return tokenErr('invalid_grant', 'redirect_uri does not match the authorization request.')
  if ((await pkceChallenge(form.code_verifier as string)) !== g.code_challenge) return tokenErr('invalid_grant', 'The PKCE verifier does not match.')
  if (form.resource && !isOurResource(form.resource, origin)) return tokenErr('invalid_target', 'resource must be this MCP server.')

  // make room: the same client connecting again replaces its earlier connection; past the limit the least recently used goes
  const { data: activeRows } = await admin.from('agent_links').select('id, client_ref, last_used_at, created_at').eq('user_id', row.user_id).is('revoked_at', null)
  const active = ((activeRows as { id: string; client_ref: string; last_used_at: string | null; created_at: string }[] | null) ?? [])
    .sort((a, b) => (a.last_used_at ?? a.created_at).localeCompare(b.last_used_at ?? b.created_at))
  const keep = [] as typeof active
  for (const l of active) {
    if (l.client_ref === row.client_ref) await revokeLinkById(admin, l.id, 'replaced')
    else keep.push(l)
  }
  while (keep.length >= LINK_LIMITS.linksPerAccount) {
    const oldest = keep.shift()
    if (oldest) await revokeLinkById(admin, oldest.id, 'replaced_limit')
  }

  const { data: linkRow, error: linkErr } = await admin.from('agent_links').insert({
    user_id: row.user_id, client_ref: row.client_ref,
    client_name: String(g.client_name || client.client_name).slice(0, 120),
    client_host: String(g.client_host || redirectHost(String(g.redirect_uri))).slice(0, 255),
    verified: g.verified === true, scopes: grantedScopes(g.scopes),
  }).select('id, user_id, client_ref, scopes').maybeSingle()
  const link = linkRow as LinkRow | null
  if (linkErr || !link) return tokenErr('server_error', 'The connection could not be created.')
  await admin.from('oauth_tokens').update({ link_id: link.id }).eq('token_hash', hash)
  await admin.from('oauth_clients').update({ last_used_at: nowIso }).eq('id', row.client_ref)
  const tokens = await issuePair(admin, link)
  if (!tokens) return tokenErr('server_error', 'The tokens could not be issued.')
  return { ok: true, tokens }
}

/** refresh_token → a new pair; the one presented stops working. */
export async function refreshTokens(admin: SupabaseClient, form: { refresh_token?: string | null; client_id?: string | null; resource?: string | null }, origin: string): Promise<{ ok: true; tokens: TokenResponse } | TokenError> {
  if (tokenKindOf(form.refresh_token) !== 'refresh') return tokenErr('invalid_grant', 'The refresh token is not valid.')
  if (form.resource && !isOurResource(form.resource, origin)) return tokenErr('invalid_target', 'resource must be this MCP server.')
  const hash = await sha256Hex(form.refresh_token as string)
  const now = Date.now()
  const nowIso = new Date(now).toISOString()
  const { data: claimed } = await admin.from('oauth_tokens').update({ used_at: nowIso })
    .eq('token_hash', hash).eq('kind', 'refresh').is('used_at', null).gt('expires_at', nowIso).select(TOKEN_COLS).maybeSingle()
  const row = claimed as TokenRow | null
  if (!row) {
    const { data: seen } = await admin.from('oauth_tokens').select('link_id, used_at').eq('token_hash', hash).eq('kind', 'refresh').maybeSingle()
    const prior = seen as { link_id: string | null; used_at: string | null } | null
    // an already-replaced token turning up again means someone else holds a copy — unless it is the
    // same client retrying a request whose answer it never received
    if (prior?.used_at && prior.link_id && now - new Date(prior.used_at).getTime() > REFRESH_RETRY_GRACE_MS) await revokeLinkById(admin, prior.link_id, 'refresh_reuse')
    return tokenErr('invalid_grant', 'The refresh token is not valid.')
  }
  if (form.client_id) {
    const { data: clientRow } = await admin.from('oauth_clients').select('client_id').eq('id', row.client_ref).maybeSingle()
    if ((clientRow as { client_id: string } | null)?.client_id !== form.client_id) return tokenErr('invalid_grant', 'The refresh token was issued to another client.')
  }
  const { data: linkRow } = await admin.from('agent_links').select('id, user_id, client_ref, scopes').eq('id', row.link_id as string).is('revoked_at', null).maybeSingle()
  const link = linkRow as LinkRow | null
  if (!link) return tokenErr('invalid_grant', 'This connection has been disconnected.')
  const tokens = await issuePair(admin, link)
  if (!tokens) return tokenErr('server_error', 'The tokens could not be issued.')
  return { ok: true, tokens }
}

// ── a request arriving with an access token ──────────────────────────────────────────────────────

export type LinkSession = { linkId: string; userId: string; clientName: string; clientHost: string; verified: boolean; scopes: string[] }

/** The connection behind an access token, or null: unknown, expired, or disconnected. */
export async function verifyAccess(admin: SupabaseClient, token: string | null): Promise<LinkSession | null> {
  if (tokenKindOf(token) !== 'access') return null
  const { data: t } = await admin.from('oauth_tokens').select('link_id, user_id, expires_at')
    .eq('token_hash', await sha256Hex(token as string)).eq('kind', 'access').gt('expires_at', new Date().toISOString()).maybeSingle()
  const tok = t as { link_id: string | null; user_id: string } | null
  if (!tok?.link_id) return null
  const { data: l } = await admin.from('agent_links').select('id, user_id, client_name, client_host, verified, scopes').eq('id', tok.link_id).is('revoked_at', null).maybeSingle()
  const link = l as { id: string; user_id: string; client_name: string; client_host: string; verified: boolean; scopes: string[] | null } | null
  if (!link || link.user_id !== tok.user_id) return null
  return { linkId: link.id, userId: link.user_id, clientName: link.client_name, clientHost: link.client_host, verified: link.verified, scopes: link.scopes?.length ? link.scopes : [SCOPE] }
}

/** One line in the 30-day call log, and the connection's "last used". Never the question, never the answer. */
export async function logCall(admin: SupabaseClient, s: LinkSession, tool: string, role: string | null, ok: boolean): Promise<void> {
  const at = new Date().toISOString()
  await Promise.all([
    admin.from('agent_link_calls').insert({ link_id: s.linkId, user_id: s.userId, tool: tool.slice(0, 80), role, ok, at }),
    admin.from('agent_links').update({ last_used_at: at }).eq('id', s.linkId),
  ])
}

// ── what the account's owner sees and can do (「已连接的 agent」) ───────────────────────────────────

export type LinkView = { id: string; name: string; host: string; verified: boolean; /** approved with the action tools (第三期) */ canAct: boolean; /** …and with the second batch of them (第四期) */ canAct2: boolean; /** …and with the listing actions (第五期) */ canAct3: boolean; createdAt: string; lastUsedAt: string | null; recent: { tool: string; role: string | null; ok: boolean; at: string }[] }

export async function listLinks(admin: SupabaseClient, userId: string): Promise<LinkView[]> {
  const { data: rows } = await admin.from('agent_links').select('id, client_name, client_host, verified, scopes, created_at, last_used_at')
    .eq('user_id', userId).is('revoked_at', null).order('created_at', { ascending: false })
  const links = (rows as { id: string; client_name: string; client_host: string; verified: boolean; scopes: string[] | null; created_at: string; last_used_at: string | null }[] | null) ?? []
  if (!links.length) return []
  const { data: calls } = await admin.from('agent_link_calls').select('link_id, tool, role, ok, at')
    .in('link_id', links.map((l) => l.id)).order('at', { ascending: false }).limit(200)
  const byLink = new Map<string, LinkView['recent']>()
  for (const c of (calls as { link_id: string; tool: string; role: string | null; ok: boolean; at: string }[] | null) ?? []) {
    const list = byLink.get(c.link_id) ?? []
    if (list.length < 10) list.push({ tool: c.tool, role: c.role, ok: c.ok, at: c.at })
    byLink.set(c.link_id, list)
  }
  return links.map((l) => ({ id: l.id, name: l.client_name, host: l.client_host, verified: l.verified, canAct: (l.scopes ?? []).includes(SCOPE_ACT), canAct2: (l.scopes ?? []).includes(SCOPE_ACT2), canAct3: (l.scopes ?? []).includes(SCOPE_ACT3), createdAt: l.created_at, lastUsedAt: l.last_used_at, recent: byLink.get(l.id) ?? [] }))
}

/** Disconnect one of the account's own connections: it stops working with the next request. */
export async function disconnectLink(admin: SupabaseClient, userId: string, linkId: string): Promise<boolean> {
  const { data } = await admin.from('agent_links').select('id').eq('id', linkId).eq('user_id', userId).is('revoked_at', null).maybeSingle()
  if (!data) return false
  await revokeLinkById(admin, linkId, 'by_owner')
  return true
}

/** Every connection of an account (password change, account closure). */
export async function disconnectAll(admin: SupabaseClient, userId: string, reason: string): Promise<number> {
  const { data } = await admin.from('agent_links').select('id').eq('user_id', userId).is('revoked_at', null)
  const ids = ((data as { id: string }[] | null) ?? []).map((r) => r.id)
  for (const id of ids) await revokeLinkById(admin, id, reason)
  return ids.length
}
