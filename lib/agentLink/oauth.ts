// 个人 agent 的连接 · the OAuth rules (pure — no database, no network).
//
// Stayloop is both the resource (`/api/mcp/me`) and the authorization server for it. Everything
// here follows the MCP authorization spec (2026-07-28) and what Claude's and ChatGPT's connector
// docs ask of a server: RFC 9728 protected-resource metadata, RFC 8414 server metadata, the
// authorization-code grant with PKCE S256 only, public clients only (no client secrets), clients
// identified by a Client ID Metadata Document or by dynamic registration, exact redirect-URI
// matching, and tokens bound to this one resource (which answers on www and on the bare domain).
import { validChallenge } from './tokens'

export const PROD_ORIGIN = 'https://www.stayloop.ai'
export const SCOPE = 'stayloop'
/** Talking to the account's own AI Agent (第二期「问」). A connection made before it existed does not have it. */
export const SCOPE_ASK = 'stayloop.ask'
/**
 * Acting for the account (第三期「做」): the action tools and confirm_action. Each action is two calls —
 * a confirmation sheet, then the account holder's yes in the agent's own conversation. A connection
 * made before it existed does not have it.
 */
export const SCOPE_ACT = 'stayloop.act'
/**
 * The second batch of actions (第四期, 2026-12-04): dispatching a repair to a verified provider,
 * approving a quote, accepting finished work, confirming a rent period the other side recorded.
 * The consent page of the first batch told people they would be asked again before anything more
 * was opened, so these are not folded into stayloop.act: a connection approved before today does
 * not have them until its owner connects again. A third batch gets a scope of its own the same way.
 */
export const SCOPE_ACT2 = 'stayloop.act.2'
/**
 * The third batch (第五期, 2026-12-08): a registered agent publishing a landlord client's home
 * (代客发布 — the two statements are made on the confirmation sheet), and taking one of the
 * account's own listings off the market or putting it back. A scope of its own for the same reason:
 * the page people agreed to before today did not list these.
 */
export const SCOPE_ACT3 = 'stayloop.act.3'
/**
 * What agreeing on the consent page grants today — everything the page lists. A connection keeps
 * the scopes it was approved with: a capability added later needs the person to agree again.
 */
export const GRANT_SCOPES = [SCOPE, SCOPE_ASK, SCOPE_ACT, SCOPE_ACT2, SCOPE_ACT3] as const
export const MCP_PATH = '/api/mcp/me'
/** The same endpoint at an address a person can say and an agent would guess: stayloop.ai/mcp. */
export const MCP_SHORT_PATH = '/mcp'
export const MCP_PATHS = [MCP_PATH, MCP_SHORT_PATH] as const
export type McpPath = (typeof MCP_PATHS)[number]

/** Which of the two addresses a request came in on. */
export function mcpPathOf(req: { url: string }): McpPath {
  try { return new URL(req.url).pathname.replace(/\/+$/, '') === MCP_SHORT_PATH ? MCP_SHORT_PATH : MCP_PATH } catch { return MCP_PATH }
}
export const AUTHORIZE_PATH = '/oauth/authorize'

/**
 * The one origin the metadata, the issuer and the token audience are written with. Production
 * answers on three hosts (www, the apex and screening.) — an issuer that followed the request
 * would not match itself across them — so it is always www; a local preview uses its own origin.
 */
export function originFor(req: Request | { url: string }): string {
  try {
    const u = new URL(req.url)
    if (u.hostname === 'localhost' || u.hostname === '127.0.0.1') return u.origin
  } catch { /* fall through */ }
  return PROD_ORIGIN
}

/** The bare domain. The site lives on www, but stayloop.ai/mcp is what a person types into an agent. */
export const APEX_ORIGIN = 'https://stayloop.ai'

/**
 * The origin the *resource* is named with: the host the agent actually connected to. A client
 * compares the `resource` in the protected-resource metadata with the URL it was given (Claude and
 * ChatGPT both do), so an agent that was given stayloop.ai/mcp must be told the resource is exactly
 * that — while the authorization server (issuer, sign-in page, token endpoint) stays on www.
 */
export function resourceOriginFor(req: Request | { url: string; headers?: { get(name: string): string | null } }): string {
  const origin = originFor(req)
  if (origin !== PROD_ORIGIN) return origin
  // whichever of these the runtime kept: any of them naming the bare domain means the agent used it.
  // (A caller that forges the header only changes which of our own two names its own answer uses.)
  const hosts = [req.headers?.get('x-forwarded-host'), req.headers?.get('host')]
  try { hosts.push(new URL(req.url).host) } catch { /* www */ }
  return hosts.some((h) => (h || '').trim().toLowerCase() === 'stayloop.ai') ? APEX_ORIGIN : PROD_ORIGIN
}

/** The origins our endpoint answers on, given the one the authorization server is written with. */
const resourceOrigins = (origin: string): string[] => (origin === PROD_ORIGIN ? [PROD_ORIGIN, APEX_ORIGIN] : [origin])

export const resourceOf = (origin: string, path: McpPath = MCP_PATH) => `${origin}${path}`
export const resourceMetadataUrl = (origin: string, path: McpPath = MCP_PATH) => `${origin}/.well-known/oauth-protected-resource${path}`

const sameResource = (a: string, b: string) => a.replace(/\/+$/, '') === b.replace(/\/+$/, '')
/** Is this `resource` one of the addresses of our endpoint (either path, on www or on the bare domain)? A token is good for this endpoint and nothing else. */
export function isOurResource(resource: string, origin: string): boolean {
  return resourceOrigins(origin).some((o) => MCP_PATHS.some((p) => sameResource(resource, resourceOf(o, p))))
}

/**
 * RFC 9728. `resource` must equal the MCP URL exactly as the agent was given it (Claude and ChatGPT
 * both compare it) — so it is written with `resourceOrigin`, the host the request came in on; the
 * authorization server is always `origin`.
 */
export function protectedResourceMetadata(origin: string, path: McpPath = MCP_PATH, resourceOrigin: string = origin) {
  return {
    resource: resourceOf(resourceOrigin, path),
    authorization_servers: [origin],
    scopes_supported: [...GRANT_SCOPES],
    bearer_methods_supported: ['header'],
    resource_name: 'Stayloop',
    resource_documentation: `${origin}/stayloop-api#connect`,
  }
}

/** RFC 8414. S256 only; `none` = public clients; both ways of naming a client are advertised. */
export function authorizationServerMetadata(origin: string) {
  return {
    issuer: origin,
    authorization_endpoint: `${origin}${AUTHORIZE_PATH}`,
    token_endpoint: `${origin}/api/oauth/token`,
    registration_endpoint: `${origin}/api/oauth/register`,
    response_types_supported: ['code'],
    response_modes_supported: ['query'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
    scopes_supported: [...GRANT_SCOPES, 'offline_access'],
    client_id_metadata_document_supported: true,
    authorization_response_iss_parameter_supported: true,
    service_documentation: `${origin}/stayloop-api#connect`,
  }
}

/** The 401 challenge: where the metadata is (on the host the agent used), and (for a token we did not accept) why. */
export function wwwAuthenticate(origin: string, error?: 'invalid_token', path: McpPath = MCP_PATH, resourceOrigin: string = origin): string {
  const parts = [`resource_metadata="${resourceMetadataUrl(resourceOrigin, path)}"`, `scope="${GRANT_SCOPES.join(' ')}"`]
  if (error) parts.unshift(`error="${error}"`)
  return `Bearer ${parts.join(', ')}`
}

// ── redirect URIs ────────────────────────────────────────────────────────────────────────────────

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]'])

function parsed(raw: string): URL | null {
  try { return new URL(raw) } catch { return null }
}

export function isLoopbackUri(raw: string): boolean {
  const u = parsed(raw)
  return !!u && u.protocol === 'http:' && LOOPBACK.has(u.hostname)
}

/** Why a redirect URI cannot be registered, or null. https anywhere; http on the loopback only (RFC 8252). */
export function redirectUriProblem(raw: unknown): string | null {
  if (typeof raw !== 'string' || !raw || raw.length > 500) return 'must be a string of at most 500 characters'
  // eslint-disable-next-line no-control-regex
  if (/[\u0000- \u007f\\]/.test(raw)) return 'must not contain spaces, control characters or backslashes'
  const u = parsed(raw)
  if (!u) return 'must be an absolute URL'
  if (u.hash) return 'must not carry a fragment'
  if (u.username || u.password) return 'must not carry credentials'
  if (u.protocol === 'https:') return null
  if (u.protocol === 'http:' && LOOPBACK.has(u.hostname)) return null
  return 'must be https, or http on localhost'
}

/**
 * Is the presented redirect URI one the client registered? Exact string match — no prefixes, no
 * wildcards. One allowance, from RFC 8252 §7.3: a loopback URI may differ in its port (a native
 * client listens on whatever port is free).
 */
export function redirectAllowed(registered: readonly string[], presented: string): boolean {
  if (registered.includes(presented)) return true
  if (!isLoopbackUri(presented)) return false
  const p = parsed(presented)
  if (!p) return false
  return registered.some((r) => {
    if (!isLoopbackUri(r)) return false
    const u = parsed(r)
    return !!u && u.hostname === p.hostname && u.pathname === p.pathname && u.search === p.search
  })
}

/** Agents whose callback host we recognise: the consent page says so. Everything else is shown as unverified. */
export const KNOWN_AGENT_HOSTS: Readonly<Record<string, string>> = {
  'claude.ai': 'Claude',
  'chatgpt.com': 'ChatGPT',
  // Meta's Muse — the callback a real Muse connected from on 2026-12-03 (dynamic registration, client_uri https://agent.meta.ai/)
  'agent.meta.ai': 'Muse',
}

export function redirectHost(redirectUri: string): string {
  return parsed(redirectUri)?.host ?? ''
}

export function knownAgent(redirectUri: string): string | null {
  const u = parsed(redirectUri)
  if (!u || u.protocol !== 'https:') return null
  return KNOWN_AGENT_HOSTS[u.hostname] ?? null
}

// ── a client's description of itself (dynamic registration body, or its identity document) ───────

export type ClientMeta = { client_name: string; redirect_uris: string[]; client_uri: string | null }

const clean = (s: string) => s.replace(/[\u0000-\u001f\u007f<>]/g, ' ').replace(/\s+/g, ' ').trim()

/**
 * Validate what a client says about itself. Every client here is a public client — no secret is
 * ever issued, PKCE and the exact redirect URI are what protect a code — so what a client asks for
 * as its token-endpoint method decides nothing; it is only checked for sense:
 *   · dynamic registration (`dcr`): whatever it asks for, it is registered as a public client and
 *     the answer says so (`token_endpoint_auth_method: "none"`, no `client_secret`) — RFC 7591 §3.2.1
 *     lets a server replace a requested value, and a refusal would stop a client that merely sent
 *     its library's default;
 *   · a Client ID Metadata Document (`cimd`): a document cannot hold a shared secret, so one that
 *     names a `client_secret_*` method is malformed and refused. A key-based method is fine — ChatGPT's
 *     document says `private_key_jwt` and falls back to `none` because that is all our metadata offers.
 */
export function sanitizeClientMeta(raw: unknown, source: 'dcr' | 'cimd' = 'dcr'): { ok: true; meta: ClientMeta } | { ok: false; error: string } {
  const v = (raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : null) as Record<string, unknown> | null
  if (!v) return { ok: false, error: 'the body must be a JSON object' }
  const uris = v.redirect_uris
  if (!Array.isArray(uris) || uris.length < 1 || uris.length > 10) return { ok: false, error: 'redirect_uris must list 1 to 10 URIs' }
  for (const u of uris) {
    const why = redirectUriProblem(u)
    if (why) return { ok: false, error: `redirect_uris: ${why}` }
  }
  const method = v.token_endpoint_auth_method
  if (method != null && typeof method !== 'string') return { ok: false, error: 'token_endpoint_auth_method must be a string' }
  if (source === 'cimd' && typeof method === 'string' && /^client_secret_/i.test(method)) return { ok: false, error: 'token_endpoint_auth_method must not be a shared-secret method in a metadata document' }
  if (Array.isArray(v.grant_types) && !v.grant_types.includes('authorization_code')) return { ok: false, error: 'grant_types must include authorization_code' }
  if (Array.isArray(v.response_types) && !v.response_types.includes('code')) return { ok: false, error: 'response_types must include code' }
  let name = typeof v.client_name === 'string' ? clean(v.client_name).slice(0, 120) : ''
  if (!name) name = redirectHost(uris[0] as string) || 'MCP client'
  let clientUri: string | null = null
  if (typeof v.client_uri === 'string' && v.client_uri.length <= 500) {
    const u = parsed(v.client_uri)
    if (u && u.protocol === 'https:') clientUri = u.toString()
  }
  return { ok: true, meta: { client_name: name, redirect_uris: uris as string[], client_uri: clientUri } }
}

/** A client_id that is an https URL with a path names a Client ID Metadata Document. */
export function isCimdClientId(clientId: string): boolean {
  const u = parsed(clientId)
  return !!u && u.protocol === 'https:' && u.pathname.length > 1 && !u.hash && !u.username && !u.password && clientId.length <= 500
}

/**
 * The client id out of the decoded credentials of a Basic header (`user:password`). No client here
 * has a secret, so the password half is never read — but the id has to come out whole:
 *   · a client that follows RFC 6749 §2.3.1 form-encodes the id before joining the two, so its id
 *     holds no colon: everything before the first one, decoded;
 *   · a client that names itself by a URL (an identity document) and put the URL in as it is has
 *     colons inside the id — the scheme's, perhaps a port's. Cut at the first one it came out as
 *     `https`, and the code was spent on "issued to another client" (code review 2026-12-27).
 *     There the separator is the last colon — unless what follows it still has a `/` in it, which
 *     is a port and a path, not a password — and nothing is decoded: a `%` or a `+` in that URL is
 *     part of the id.
 * Throws on a malformed escape, like decodeURIComponent; the caller treats that as "no id".
 */
export function basicUser(pair: string): string | null {
  if (/^https:\/\//i.test(pair)) {
    const cut = pair.lastIndexOf(':')
    const separated = cut > 'https'.length && !pair.slice(cut + 1).includes('/')
    return (separated ? pair.slice(0, cut) : pair) || null
  }
  const user = pair.split(':')[0]
  return user ? decodeURIComponent(user.replace(/\+/g, ' ')) : null
}

// ── the authorization request ────────────────────────────────────────────────────────────────────

export type AuthorizeParams = {
  client_id: string
  redirect_uri: string
  code_challenge: string
  state: string | null
  scope: string | null
  resource: string | null
}

export type AuthorizeProblem = { ok: false; error: string; description: string }

/**
 * Read and check an authorization request. Nothing here may be reported by redirecting — an
 * unknown client or redirect URI is shown on our page, never sent back to the URI in question.
 */
export function parseAuthorizeParams(q: { get(name: string): string | null }, origin: string): { ok: true; params: AuthorizeParams } | AuthorizeProblem {
  const bad = (error: string, description: string): AuthorizeProblem => ({ ok: false, error, description })
  if (q.get('response_type') !== 'code') return bad('unsupported_response_type', 'response_type must be "code".')
  const client_id = q.get('client_id') ?? ''
  if (!client_id || client_id.length > 500) return bad('invalid_request', 'client_id is required.')
  const redirect_uri = q.get('redirect_uri') ?? ''
  if (redirectUriProblem(redirect_uri)) return bad('invalid_request', 'redirect_uri is missing or not acceptable.')
  if ((q.get('code_challenge_method') ?? '') !== 'S256') return bad('invalid_request', 'code_challenge_method must be "S256".')
  const code_challenge = q.get('code_challenge') ?? ''
  if (!validChallenge(code_challenge)) return bad('invalid_request', 'code_challenge is missing or malformed.')
  const state = q.get('state')
  if (state != null && state.length > 2000) return bad('invalid_request', 'state is too long.')
  const scope = q.get('scope')
  if (scope != null && scope.length > 300) return bad('invalid_request', 'scope is too long.')
  const resource = q.get('resource')
  if (resource != null && !isOurResource(resource, origin)) return bad('invalid_target', 'resource must be this MCP server.')
  return { ok: true, params: { client_id, redirect_uri, code_challenge, state, scope, resource } }
}

/** The redirect back to the client. `iss` goes on every response (RFC 9207). */
export function redirectBack(redirectUri: string, origin: string, fields: Record<string, string | null>): string {
  const u = new URL(redirectUri)
  for (const [k, v] of Object.entries(fields)) if (v != null) u.searchParams.set(k, v)
  u.searchParams.set('iss', origin)
  return u.toString()
}
