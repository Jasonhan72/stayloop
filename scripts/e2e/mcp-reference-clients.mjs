// The live MCP endpoints, connected to by the reference client libraries — both generations — with
// THEIR code doing the work: version negotiation, OAuth discovery (401 → protected-resource metadata →
// authorization-server metadata), registration or an identity document, PKCE, the `resource`
// comparison, the issuer check, the token exchange. agent-link-flow.mjs plays a client by hand; this
// is what an independent implementation makes of the same server, which is the question that matters
// when a new agent tries to connect (2026-12-13).
//
//   @modelcontextprotocol/sdk     the handshake era (2025-11-25 and earlier) — what most shipping clients are built on
//   @modelcontextprotocol/client  2026-07-28 — no handshake, negotiates with server/discover
//
// Neither is a dependency of this project. Install them somewhere temporary and point MCP_SDK at it:
//
//   mkdir -p /tmp/mcp-sdk && cd /tmp/mcp-sdk && npm init -y && npm install --ignore-scripts @modelcontextprotocol/sdk @modelcontextprotocol/client
//   MCP_SDK=/tmp/mcp-sdk node scripts/e2e/mcp-reference-clients.mjs
//   BASE=http://localhost:3000 MCP_SDK=/tmp/mcp-sdk node scripts/e2e/mcp-reference-clients.mjs
//   HANDSHAKE_FIRST=1 …   while `reference-v2` is on app_config.agent_connect.handshake_first: the 2026-07-28 library is
//                        expected to fall back to the handshake by itself (and still read the listing-card view)
//
// The one thing the script supplies is what a person does in the browser: the consent step is answered
// through Stayloop's own consent API as the signed-in TEST landlord (one-time link, no password).
// Read-only: it lists tools and calls `whoami` and one public rule tool. Tokens are never printed.
// Every connection it makes is disconnected at the end; the registrations it makes are remembered in
// MCP_SDK/registrations.json (so a re-run does not register again) and left for the daily sweep.
// The last case names the client with the identity document Claude Code publishes (loopback redirect
// URIs, any port): the request Claude Code makes, from the library Claude Code is built on.
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const SDK = process.env.MCP_SDK
if (!SDK || !existsSync(join(SDK, 'node_modules/@modelcontextprotocol/client/package.json')) || !existsSync(join(SDK, 'node_modules/@modelcontextprotocol/sdk/package.json'))) {
  console.error('MCP_SDK must point at a directory where @modelcontextprotocol/sdk and @modelcontextprotocol/client are installed (see the top of this file).')
  process.exit(2)
}
const pkg = (name) => join(SDK, 'node_modules/@modelcontextprotocol', name)
const versionOf = (name) => JSON.parse(readFileSync(join(pkg(name), 'package.json'), 'utf8')).version
const load = (name, file) => import(pathToFileURL(join(pkg(name), file)).href)
const V2_ENTRY = JSON.parse(readFileSync(join(pkg('client'), 'package.json'), 'utf8')).exports['.'].import.default

const env = Object.fromEntries(readFileSync('.env.local', 'utf8').split('\n').filter((l) => /^[A-Z_]+=/.test(l)).map((l) => { const i = l.indexOf('='); return [l.slice(0, i), l.slice(i + 1).replace(/^"|"$/g, '')] }))
const SITE = (process.env.BASE || 'https://www.stayloop.ai').replace(/\/$/, '')
// the bare domain is production's second address of the same endpoint; a preview has one
const HOSTS = SITE === 'https://www.stayloop.ai' ? ['https://stayloop.ai', SITE] : [SITE]
const HANDSHAKE_FIRST = process.env.HANDSHAKE_FIRST === '1'
const SB = env.NEXT_PUBLIC_SUPABASE_URL
const ANON = env.NEXT_PUBLIC_SUPABASE_ANON_KEY
const SVC = { apikey: env.SUPABASE_SERVICE_ROLE_KEY, Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`, 'Content-Type': 'application/json' }
const ACCOUNT = 'landlord-test@stayloop.ai'
const REDIRECT = 'http://localhost:8976/callback'
const REG_FILE = join(SDK, 'registrations.json')
const REG_KEY = (k) => `${new URL(SITE).host} ${k}`
const registrations = existsSync(REG_FILE) ? JSON.parse(readFileSync(REG_FILE, 'utf8')) : {}

let failed = 0
const check = (name, ok, detail = '') => { if (!ok) failed++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`) }
const json = async (res) => { try { return await res.json() } catch { return null } }
const short = (e) => String(e?.message ?? e).replace(/sl[ar]_[A-Za-z0-9_-]+/g, '<token>').slice(0, 300)

// 房源卡 (2026-12-13): when the endpoint announces views, the library's own resources/list and
// resources/read — parsed by its own schemas — return the listing-cards document, and its own
// tools/call hands the cards through in `_meta`. Skipped (and said so) when the switch is off.
async function cardsThrough(client, tools, label) {
  const named = tools.filter((t) => t._meta?.ui?.resourceUri)
  if (!client.getServerCapabilities()?.resources || named.length === 0) { console.log(`SKIP  ${label}: listing cards — the endpoint names no view (app_config.agent_connect.cards is off)`); return }
  const uri = named[0]._meta.ui.resourceUri
  const listed = (await client.listResources()).resources
  const doc = (await client.readResource({ uri })).contents?.[0]
  const found = await client.callTool({ name: 'search_listings', arguments: { limit: 3 } })
  const cards = found._meta?.['stayloop/cards']?.cards
  check(`${label}: listing cards — the library lists and reads the view, and its tools/call carries the cards beside the answer`,
    listed.length === 1 && listed[0].uri === uri && doc?.mimeType === 'text/html;profile=mcp-app' && /^<!doctype html>/i.test(doc.text ?? '') && Array.isArray(cards) && cards.length === (found.structuredContent?.listings ?? []).length && !found.isError,
    `${named.map((t) => t.name).join(', ')} → ${uri}, ${(doc?.text ?? '').length} chars, ${cards?.length} cards`)
}

async function session(email) {
  const g = await json(await fetch(`${SB}/auth/v1/admin/generate_link`, { method: 'POST', headers: SVC, body: JSON.stringify({ type: 'magiclink', email }) }))
  const hashed = g?.hashed_token ?? g?.properties?.hashed_token
  if (!hashed) return null
  const v = await json(await fetch(`${SB}/auth/v1/verify`, { method: 'POST', headers: { apikey: ANON, 'Content-Type': 'application/json' }, body: JSON.stringify({ type: 'magiclink', token_hash: hashed }) }))
  return v?.access_token ?? null
}

/** What the library is given to hold its state — and the one human step, answered as the test account. */
function provider(key, jwt, cimd) {
  const seen = { asked: null, callback: null }
  let tokens, verifier, discovery
  return {
    seen,
    // a client that names itself with a hosted document instead of registering (what Claude Code does)
    ...(cimd ? { clientMetadataUrl: cimd } : {}),
    // lets the library bind the callback to the authorization server it discovered (SEP-2352)
    saveDiscoveryState: (d) => { discovery = d },
    discoveryState: () => discovery,
    get redirectUrl() { return REDIRECT },
    get clientMetadata() { return { client_name: `[TEST] reference client ${key}`, redirect_uris: [REDIRECT], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none' } },
    clientInformation: () => registrations[REG_KEY(key)],
    saveClientInformation: (info) => { registrations[REG_KEY(key)] = info; writeFileSync(REG_FILE, JSON.stringify(registrations), { mode: 0o600 }) },
    tokens: () => tokens,
    saveTokens: (t) => { tokens = t },
    saveCodeVerifier: (v) => { verifier = v },
    codeVerifier: () => verifier,
    // a person would be looking at Stayloop's consent page here
    async redirectToAuthorization(url) {
      seen.asked = { at: url.origin + url.pathname, resource: url.searchParams.get('resource'), scope: url.searchParams.get('scope'), method: url.searchParams.get('code_challenge_method'), client: /^https:/.test(url.searchParams.get('client_id') ?? '') ? url.searchParams.get('client_id') : 'registered' }
      const res = await fetch(`${SITE}/api/oauth/consent`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${jwt}` }, body: JSON.stringify({ action: 'approve', query: url.search.slice(1) }) })
      const body = await json(res)
      if (!body?.redirect) throw new Error(`consent refused: ${res.status} ${JSON.stringify(body?.error ?? body)}`)
      seen.callback = new URL(body.redirect).searchParams
    },
    hasTokens: () => !!tokens?.access_token,
    grantedScope: () => tokens?.scope,
  }
}

const links = async (jwt) => (await json(await fetch(`${SITE}/api/agent-links`, { headers: { Authorization: `Bearer ${jwt}` } })))?.links ?? []
const disconnect = async (jwt, id) => (await fetch(`${SITE}/api/agent-links`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${jwt}` }, body: JSON.stringify({ action: 'disconnect', id }) })).status

const jwt = await session(ACCOUNT)
if (!jwt) { console.log('could not sign the test account in'); process.exit(1) }

// ───────────────────────────────────────────────────────────────────────────────────────────────
// Generation 1 — @modelcontextprotocol/sdk (the handshake era; what most shipping clients are built on)
// ───────────────────────────────────────────────────────────────────────────────────────────────
{
  const { Client } = await load('sdk', 'dist/esm/client/index.js')
  const { StreamableHTTPClientTransport } = await load('sdk', 'dist/esm/client/streamableHttp.js')
  const { UnauthorizedError } = await load('sdk', 'dist/esm/client/auth.js')
  const { LATEST_PROTOCOL_VERSION } = await load('sdk', 'dist/esm/types.js')
  console.log(`# ${SITE}\n\n# @modelcontextprotocol/sdk ${versionOf('sdk')} (asks for ${LATEST_PROTOCOL_VERSION} in its handshake)`)

  try {
    const transport = new StreamableHTTPClientTransport(new URL(`${SITE}/api/mcp`))
    const client = new Client({ name: 'reference-v1', version: '0' })
    await client.connect(transport)
    check('v1 · public endpoint: the handshake is accepted', transport.protocolVersion === LATEST_PROTOCOL_VERSION, `negotiated ${transport.protocolVersion}, server ${client.getServerVersion()?.name}`)
    const tools = (await client.listTools()).tools
    check('v1 · public endpoint: tools/list', tools.length === 7, `${tools.length} tools`)
    const r = await client.callTool({ name: 'rent_increase_guideline', arguments: { effective: '2027-03-01' } })
    check('v1 · public endpoint: tools/call', r.structuredContent?.pct === 1.9 && !r.isError, JSON.stringify(r.structuredContent))
    await client.close()
  } catch (e) { check('v1 · public endpoint', false, short(e)) }

  for (const host of HOSTS) {
    const label = `v1 · ${new URL(host).host}/mcp`
    const p = provider('v1', jwt)
    try {
      let transport = new StreamableHTTPClientTransport(new URL(`${host}/mcp`), { authProvider: p })
      let client = new Client({ name: 'reference-v1', version: '0' })
      let needed = false
      try { await client.connect(transport) } catch (e) { if (!(e instanceof UnauthorizedError)) throw e; needed = true }
      check(`${label}: without a token the library is sent to authorize — at www, for the address it was given`, needed && p.seen.asked?.at === `${SITE}/oauth/authorize` && p.seen.asked?.resource === `${host}/mcp` && p.seen.asked?.method === 'S256', JSON.stringify(p.seen.asked))
      await transport.finishAuth(p.seen.callback.get('code'))
      check(`${label}: its own code exchange gets tokens`, p.hasTokens(), `scope: ${p.grantedScope()}`)
      transport = new StreamableHTTPClientTransport(new URL(`${host}/mcp`), { authProvider: p })
      client = new Client({ name: 'reference-v1', version: '0' })
      await client.connect(transport)
      const tools = (await client.listTools()).tools
      const who = await client.callTool({ name: 'whoami', arguments: {} })
      check(`${label}: connected with the token — handshake, tools/list, tools/call`, transport.protocolVersion === LATEST_PROTOCOL_VERSION && client.getServerVersion()?.name === 'stayloop-account' && tools.length === 34 && who.structuredContent?.account?.email === ACCOUNT, `negotiated ${transport.protocolVersion}, ${tools.length} tools`)
      await cardsThrough(client, tools, label)
      await client.close()
    } catch (e) { check(label, false, short(e)) }
  }
}

// ───────────────────────────────────────────────────────────────────────────────────────────────
// Generation 2 — @modelcontextprotocol/client (implements 2026-07-28; negotiates with server/discover)
// ───────────────────────────────────────────────────────────────────────────────────────────────
{
  const { Client, StreamableHTTPClientTransport, UnauthorizedError } = await load('client', V2_ENTRY)
  console.log(`\n# @modelcontextprotocol/client ${versionOf('client')} (2026-07-28)`)

  for (const mode of ['auto', { pin: '2026-07-28' }, 'legacy']) {
    const label = `v2 · public endpoint, negotiation ${typeof mode === 'string' ? mode : 'pinned to ' + mode.pin}`
    try {
      const transport = new StreamableHTTPClientTransport(new URL(`${SITE}/api/mcp`))
      const client = new Client({ name: 'reference-v2', version: '0' }, { versionNegotiation: { mode } })
      await client.connect(transport)
      const version = client.getNegotiatedProtocolVersion()
      const tools = (await client.listTools()).tools
      const r = await client.callTool({ name: 'rent_increase_guideline', arguments: { effective: '2027-03-01' } })
      const want = mode === 'legacy' ? '2025-11-25' : '2026-07-28'
      check(label, version === want && tools.length === 7 && r.structuredContent?.pct === 1.9 && client.getServerVersion()?.name === 'stayloop', `negotiated ${version}, ${tools.length} tools, server ${client.getServerVersion()?.name}`)
      await client.close()
    } catch (e) { check(label, false, short(e)) }
  }

  for (const host of HOSTS) {
    const label = `v2 · ${new URL(host).host}/mcp`
    const p = provider('v2', jwt)
    try {
      const make = () => [new StreamableHTTPClientTransport(new URL(`${host}/mcp`), { authProvider: p }), new Client({ name: 'reference-v2', version: '0' }, { versionNegotiation: { mode: 'auto' } })]
      let [transport, client] = make()
      let needed = false
      try { await client.connect(transport) } catch (e) { if (!(e instanceof UnauthorizedError)) throw e; needed = true }
      check(`${label}: without a token the library is sent to authorize — at www, for the address it was given`, needed && p.seen.asked?.at === `${SITE}/oauth/authorize` && p.seen.asked?.resource === `${host}/mcp`, JSON.stringify(p.seen.asked))
      // the whole callback goes back to the library: it checks `iss` against the server's metadata itself
      await transport.finishAuth(p.seen.callback)
      check(`${label}: its own code exchange gets tokens (it checked the issuer on the way)`, p.hasTokens() && p.seen.callback.get('iss') === SITE, `scope: ${p.grantedScope()}`)
      ;[transport, client] = make()
      await client.connect(transport)
      const version = client.getNegotiatedProtocolVersion()
      const tools = (await client.listTools()).tools
      const who = await client.callTool({ name: 'whoami', arguments: {} })
      // HANDSHAKE_FIRST=1: `reference-v2` is on app_config.agent_connect.handshake_first, so the probe is refused the
      // way an earlier server refuses it and the library has to fall back to `initialize` by itself
      check(HANDSHAKE_FIRST ? `${label}: told at the probe to come in by the handshake, the library falls back by itself — initialize, tools/list, tools/call` : `${label}: connected with the token — no handshake, tools/list, tools/call`, version === (HANDSHAKE_FIRST ? '2025-11-25' : '2026-07-28') && client.getServerVersion()?.name === 'stayloop-account' && tools.length === 34 && who.structuredContent?.account?.email === ACCOUNT, `negotiated ${version}, ${tools.length} tools`)
      await cardsThrough(client, tools, label)
      await client.close()
    } catch (e) { check(label, false, short(e)) }
  }
}

// the same library, naming itself with a hosted identity document instead of registering. The document
// is the one Claude Code publishes (loopback redirect URIs, any port) — so this is the request Claude Code makes.
{
  const { Client, StreamableHTTPClientTransport, UnauthorizedError } = await load('client', V2_ENTRY)
  const DOC = 'https://claude.ai/oauth/claude-code-client-metadata'
  const first = HOSTS[0]
  const label = `v2 · ${new URL(first).host}/mcp, named by an identity document`
  const p = provider('v2-cimd', jwt, DOC)
  try {
    const make = () => [new StreamableHTTPClientTransport(new URL(`${first}/mcp`), { authProvider: p }), new Client({ name: 'reference-v2', version: '0' }, { versionNegotiation: { mode: 'auto' } })]
    let [transport, client] = make()
    let needed = false
    try { await client.connect(transport) } catch (e) { if (!(e instanceof UnauthorizedError)) throw e; needed = true }
    check(`${label}: the library chose the document over registration`, needed && p.seen.asked?.client === DOC && registrations[REG_KEY('v2-cimd')]?.client_id === DOC && !('client_id_issued_at' in registrations[REG_KEY('v2-cimd')]), JSON.stringify(p.seen.asked))
    await transport.finishAuth(p.seen.callback)
    ;[transport, client] = make()
    await client.connect(transport)
    const tools = (await client.listTools()).tools
    const listed = (await links(jwt)).find((l) => l.host === 'localhost:8976' && l.name === 'Claude Code')
    check(`${label}: connected; the account holder sees it under the name in the document`, p.hasTokens() && client.getNegotiatedProtocolVersion() === (HANDSHAKE_FIRST ? '2025-11-25' : '2026-07-28') && tools.length === 34 && !!listed, `negotiated ${client.getNegotiatedProtocolVersion()}, ${tools.length} tools, listed as ${listed?.name} (verified: ${listed?.verified})`)
    await client.close()
  } catch (e) { check(label, false, short(e)) }
}

// ── nothing stays connected ────────────────────────────────────────────────────────────────────
const ours = (l) => l.host === 'localhost:8976' && (/^\[TEST\] reference client /.test(l.name) || l.name === 'Claude Code')
const mine = (await links(jwt)).filter(ours)
for (const l of mine) await disconnect(jwt, l.id)
const left = (await links(jwt)).filter(ours)
check('(test setup) every connection this run made is disconnected', left.length === 0, `${mine.length} made, ${left.length} left`)
await fetch(`${SB}/auth/v1/logout?scope=local`, { method: 'POST', headers: { apikey: ANON, Authorization: `Bearer ${jwt}` } }).catch(() => undefined)
console.log(failed ? `\n${failed} FAILED` : '\nall passed')
process.exit(failed ? 1 : 0)
