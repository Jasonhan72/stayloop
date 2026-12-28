// The built-in MCP server and the personal agents on the market (2026-12-13).
// 用户：「你检查一下，我们这个内建的mcp怎么样了，要可以对接市场上所有主流的个人agent」
//
// What was checked against the live endpoint, the current MCP revision (2026-07-28) and the
// connector documentation of Claude and ChatGPT, and what this file keeps true:
//   · the handshake answers with the revision the client asked for (2024-11-05 … 2025-11-25) —
//     never with 2026-07-28, which has no handshake (a client that asked for 2025-11-25 and was told
//     2026-07-28 hangs up; that is what the server did before today)
//   · 2026-07-28 itself: no handshake, the revision on every request, `server/discover`,
//     `resultType`, the three request-metadata headers checked against the body
//   · the identity documents Claude and ChatGPT actually publish are accepted (ChatGPT's names
//     `private_key_jwt`; the validation used to refuse anything but "none", so ChatGPT could not
//     connect at all)
//   · the bare domain answers the MCP paths itself: stayloop.ai/mcp is what a person types, and a
//     redirect to www loses the client's Authorization header and its `resource` comparison
//   · a browser-based client gets through the preflight on the short address and the OAuth endpoints
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { NextRequest } from 'next/server'
import { describe, expect, it } from 'vitest'
import { OPTIONS as PUBLIC_OPTIONS, POST as PUBLIC_POST } from '@/app/api/mcp/route'
import { GET as RESOURCE_META_SHORT } from '@/app/.well-known/oauth-protected-resource/mcp/route'
import { GET as RESOURCE_META_ROOT } from '@/app/.well-known/oauth-protected-resource/route'
import { APEX_ORIGIN, authorizationServerMetadata, isOurResource, MCP_SHORT_PATH, parseAuthorizeParams, PROD_ORIGIN, protectedResourceMetadata, resourceOriginFor, sanitizeClientMeta, wwwAuthenticate } from '@/lib/agentLink/oauth'
import { personalSurface } from '@/lib/agentLink/tools'
import { httpMetaOf, MCP_CORS_REQUEST_HEADERS } from '@/lib/mcp/httpMeta'
import { decodeHeaderValue, handleMcpBody, isModernMessage, JSONRPC, LATEST_LEGACY_PROTOCOL_VERSION, LEGACY_PROTOCOL_VERSIONS, MCP_LIST_TTL_MS, MCP_META, MODERN_PROTOCOL_VERSIONS, negotiateProtocolVersion, SUPPORTED_PROTOCOL_VERSIONS, type JsonRpcResponse, type McpHttpMeta } from '@/lib/mcp/jsonrpc'
import { MCP_TOOLS } from '@/lib/mcp/tools'
import { proxy } from '@/proxy'

const src = (p: string) => readFileSync(join(__dirname, '..', p), 'utf8')
const ctx = { sb: null }

const one = (r: { body: JsonRpcResponse | JsonRpcResponse[] | null }) => r.body as JsonRpcResponse
const legacy = (method: string, params?: unknown, id: string | number = 1) => JSON.stringify({ jsonrpc: '2.0', id, method, ...(params === undefined ? {} : { params }) })
const meta = (version = '2026-07-28') => ({ [MCP_META.protocolVersion]: version, [MCP_META.clientInfo]: { name: 'spec', version: '0' }, [MCP_META.clientCapabilities]: {} })
const modern = (method: string, params: Record<string, unknown> = {}, version = '2026-07-28', id: string | number = 1) => JSON.stringify({ jsonrpc: '2.0', id, method, params: { ...params, _meta: meta(version) } })
const hdr = (method: string, over: Partial<McpHttpMeta> = {}): McpHttpMeta => ({ protocolVersion: '2026-07-28', method, name: null, ...over })

describe('the handshake era: the client gets the revision it asked for', () => {
  it('every handshake revision is answered with itself', async () => {
    expect([...LEGACY_PROTOCOL_VERSIONS]).toEqual(['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'])
    for (const v of LEGACY_PROTOCOL_VERSIONS) {
      expect(negotiateProtocolVersion(v), v).toBe(v)
      const r = await handleMcpBody(legacy('initialize', { protocolVersion: v, capabilities: {}, clientInfo: { name: 'spec', version: '0' } }), ctx)
      expect(r.status).toBe(200)
      expect((one(r).result as { protocolVersion: string }).protocolVersion, v).toBe(v)
    }
  })
  it('a revision we do not know is answered with the newest handshake revision — never with one that has no handshake', () => {
    expect(LATEST_LEGACY_PROTOCOL_VERSION).toBe('2025-11-25')
    for (const asked of ['2099-01-01', '2026-07-28', '', undefined, 7, null]) expect(negotiateProtocolVersion(asked), String(asked)).toBe('2025-11-25')
    expect((MODERN_PROTOCOL_VERSIONS as readonly string[]).includes(negotiateProtocolVersion('2026-07-28'))).toBe(false)
  })
  it('the handshake-era answers keep their shape: no resultType, ping answers, a batch is answered as a batch', async () => {
    const list = one(await handleMcpBody(legacy('tools/list'), ctx)).result as Record<string, unknown>
    expect(Object.keys(list)).toEqual(['tools'])
    expect(one(await handleMcpBody(legacy('ping'), ctx)).result).toEqual({})
    const batch = await handleMcpBody(JSON.stringify([JSON.parse(legacy('ping', undefined, 1)), JSON.parse(legacy('tools/list', undefined, 2))]), ctx)
    expect(batch.status).toBe(200)
    expect((batch.body as JsonRpcResponse[]).map((r) => r.id)).toEqual([1, 2])
    // an unknown method is still a 200 with a JSON-RPC error here: only the modern era maps it to 404
    const unknown = await handleMcpBody(legacy('resources/list'), ctx)
    expect([unknown.status, one(unknown).error?.code]).toEqual([200, JSONRPC.METHOD_NOT_FOUND])
  })
  it('a handshake-era request is never held to the modern headers, whatever MCP-Protocol-Version it carries', async () => {
    // a client that was told "2026-07-28" by the handshake before today keeps sending that header
    const r = await handleMcpBody(legacy('tools/list'), ctx, undefined, { protocolVersion: '2026-07-28', method: null, name: null })
    expect(r.status).toBe(200)
    expect((one(r).result as { tools: unknown[] }).tools.length).toBe(MCP_TOOLS.length)
  })
})

describe('2026-07-28: no handshake, the revision travels with every request', () => {
  it('a request is modern when — and only when — its _meta names the protocol version', () => {
    expect(isModernMessage(JSON.parse(modern('tools/list')))).toBe(true)
    expect(isModernMessage(JSON.parse(legacy('tools/list')))).toBe(false)
    expect(isModernMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'x', _meta: { progressToken: 't' } } })).toBe(false)
    expect(isModernMessage([])).toBe(false)
    expect(isModernMessage(null)).toBe(false)
  })
  it('server/discover lists every revision we speak, the capabilities, who we are, and how long to keep it', async () => {
    const r = await handleMcpBody(modern('server/discover'), ctx, undefined, hdr('server/discover'))
    expect(r.status).toBe(200)
    const res = one(r).result as Record<string, unknown>
    expect(res.resultType).toBe('complete')
    expect(res.supportedVersions).toEqual([...SUPPORTED_PROTOCOL_VERSIONS])
    expect(res.supportedVersions).toEqual(['2026-07-28', '2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'])
    expect(res.capabilities).toEqual({ tools: {} })
    expect((res._meta as Record<string, { name: string }>)[MCP_META.serverInfo].name).toBe('stayloop')
    expect(typeof res.instructions).toBe('string')
    expect([res.ttlMs, res.cacheScope]).toEqual([MCP_LIST_TTL_MS, 'public'])
  })
  it('tools/list and tools/call carry resultType; the tool result itself is unchanged', async () => {
    const list = one(await handleMcpBody(modern('tools/list'), ctx, undefined, hdr('tools/list'))).result as Record<string, unknown>
    expect(list.resultType).toBe('complete')
    expect((list.tools as unknown[]).length).toBe(MCP_TOOLS.length)
    expect([list.ttlMs, list.cacheScope]).toEqual([MCP_LIST_TTL_MS, 'public'])
    const args = { name: 'rent_increase_guideline', arguments: { effective: '2027-01-01' } }
    const called = one(await handleMcpBody(modern('tools/call', args), ctx, undefined, hdr('tools/call', { name: 'rent_increase_guideline' }))).result as Record<string, unknown>
    const before = one(await handleMcpBody(legacy('tools/call', args), ctx)).result as Record<string, unknown>
    expect(called.resultType).toBe('complete')
    expect({ ...called, resultType: undefined }).toEqual({ ...before, resultType: undefined })
    expect(called.isError).toBeUndefined()
    expect((called.structuredContent as { pct?: number }).pct).toBe(1.9)
  })
  it('an endpoint behind a token says its lists are private to that authorization', async () => {
    const surface = personalSurface({} as never, { linkId: 'l', userId: 'u', clientName: 'x', clientHost: 'h', verified: false, scopes: ['stayloop'] }, ctx)
    expect(surface.cacheScope).toBe('private')
    const list = one(await handleMcpBody(modern('tools/list'), ctx, surface, hdr('tools/list'))).result as Record<string, unknown>
    expect(list.cacheScope).toBe('private')
    const found = one(await handleMcpBody(modern('server/discover'), ctx, surface, hdr('server/discover'))).result as Record<string, unknown>
    expect(found.cacheScope).toBe('private')
    expect((found._meta as Record<string, { name: string }>)[MCP_META.serverInfo].name).toBe('stayloop-account')
  })
  it('a revision we do not speak: 400 with the list of those we do, so the client can pick one', async () => {
    for (const v of ['2027-03-01', '1900-01-01', '2025-11-25']) {
      const r = await handleMcpBody(modern('tools/list', {}, v), ctx, undefined, hdr('tools/list', { protocolVersion: v }))
      expect(r.status, v).toBe(400)
      expect(one(r).error).toMatchObject({ code: -32022, message: 'Unsupported protocol version', data: { supported: [...SUPPORTED_PROTOCOL_VERSIONS], requested: v } })
    }
  })
  it('a header that is missing or disagrees with the body is refused with -32020', async () => {
    const refused = async (method: string, params: Record<string, unknown>, h: McpHttpMeta) => {
      const r = await handleMcpBody(modern(method, params), ctx, undefined, h)
      return [r.status, one(r).error?.code]
    }
    expect(await refused('tools/list', {}, { protocolVersion: null, method: 'tools/list', name: null })).toEqual([400, -32020])
    expect(await refused('tools/list', {}, { protocolVersion: '2025-11-25', method: 'tools/list', name: null })).toEqual([400, -32020])
    expect(await refused('tools/list', {}, { protocolVersion: '2026-07-28', method: null, name: null })).toEqual([400, -32020])
    expect(await refused('tools/list', {}, { protocolVersion: '2026-07-28', method: 'tools/call', name: null })).toEqual([400, -32020])
    const args = { name: 'list_rules', arguments: {} }
    expect(await refused('tools/call', args, hdr('tools/call'))).toEqual([400, -32020])
    expect(await refused('tools/call', args, hdr('tools/call', { name: 'rent_benchmark' }))).toEqual([400, -32020])
    // and the same request with the right headers goes through
    const ok = await handleMcpBody(modern('tools/call', args), ctx, undefined, hdr('tools/call', { name: 'list_rules' }))
    expect([ok.status, one(ok).error]).toEqual([200, undefined])
  })
  it('Mcp-Name may arrive base64-wrapped; it is decoded before it is compared', async () => {
    expect(decodeHeaderValue('list_rules')).toBe('list_rules')
    expect(decodeHeaderValue('=?base64?SGVsbG8sIOS4lueVjA==?=')).toBe('Hello, 世界')
    expect(decodeHeaderValue('=?base64?!!!?=')).toBe('=?base64?!!!?=') // not the sentinel shape: the value itself
    expect(decodeHeaderValue('=?base64?/w==?=')).toBeNull() // the shape, but not UTF-8
    const wrapped = `=?base64?${btoa('list_rules')}?=`
    const r = await handleMcpBody(modern('tools/call', { name: 'list_rules', arguments: {} }), ctx, undefined, hdr('tools/call', { name: wrapped }))
    expect(r.status).toBe(200)
  })
  it('a method this revision does not have is a 404 with a JSON-RPC body — initialize and ping included', async () => {
    for (const m of ['initialize', 'ping', 'resources/list', 'no/such']) {
      const r = await handleMcpBody(modern(m), ctx, undefined, hdr(m))
      expect([r.status, one(r).error?.code], m).toEqual([404, JSONRPC.METHOD_NOT_FOUND])
    }
  })
  it('an unknown tool is a JSON-RPC error the model can read, not an HTTP failure', async () => {
    const r = await handleMcpBody(modern('tools/call', { name: 'nope', arguments: {} }), ctx, undefined, hdr('tools/call', { name: 'nope' }))
    expect([r.status, one(r).error?.code, one(r).error?.message]).toEqual([200, JSONRPC.INVALID_PARAMS, 'Unknown tool: nope'])
  })
  it('a modern request goes on its own: inside a batch it is refused', async () => {
    const r = await handleMcpBody(JSON.stringify([JSON.parse(modern('tools/list'))]), ctx)
    expect([r.status, one(r).error?.code]).toEqual([400, JSONRPC.INVALID_REQUEST])
  })
  it('without the HTTP layer (no headers given) the body alone decides; a notification gets no answer', async () => {
    expect((await handleMcpBody(modern('tools/list'), ctx)).status).toBe(200)
    const note = JSON.stringify({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { _meta: meta() } })
    expect(await handleMcpBody(note, ctx)).toEqual({ status: 202, body: null })
  })
})

describe('the public endpoint over HTTP', () => {
  const URL_ = 'https://www.stayloop.ai/api/mcp'
  const post = (body: string, headers: Record<string, string> = {}) => PUBLIC_POST(new Request(URL_, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers }, body }))
  it('a 2025-11-25 client is told 2025-11-25', async () => {
    const res = await post(legacy('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'spec', version: '0' } }))
    expect(((await res.json()) as { result: { protocolVersion: string } }).result.protocolVersion).toBe('2025-11-25')
  })
  it('a modern request with its three headers is served; the same body without them is a 400 the client recognises', async () => {
    const body = modern('tools/call', { name: 'list_rules', arguments: {} })
    const ok = await post(body, { 'mcp-protocol-version': '2026-07-28', 'mcp-method': 'tools/call', 'mcp-name': 'list_rules' })
    expect(ok.status).toBe(200)
    expect(((await ok.json()) as { result: { resultType: string } }).result.resultType).toBe('complete')
    expect(ok.headers.get('mcp-protocol-version')).toBe('2026-07-28')
    const bare = await post(body)
    expect(bare.status).toBe(400)
    expect(((await bare.json()) as { error: { code: number } }).error.code).toBe(-32020)
    const discover = await post(modern('server/discover'), { 'mcp-protocol-version': '2026-07-28', 'mcp-method': 'server/discover' })
    expect(((await discover.json()) as { result: { supportedVersions: string[] } }).result.supportedVersions[0]).toBe('2026-07-28')
  })
  it('the preflight lets a browser-based client send the request-metadata headers', async () => {
    const res = await PUBLIC_OPTIONS(new Request(URL_, { method: 'OPTIONS', headers: { origin: 'https://inspector.example', 'access-control-request-method': 'POST', 'access-control-request-headers': 'mcp-method,mcp-name,mcp-protocol-version,content-type' } }))
    const allowed = (res.headers.get('access-control-allow-headers') || '').split(',')
    for (const h of ['content-type', 'accept', 'mcp-protocol-version', 'mcp-method', 'mcp-name', 'mcp-session-id', 'last-event-id', 'x-client-id']) expect(allowed, h).toContain(h)
    expect(res.headers.get('access-control-allow-origin')).toBe('*')
    expect([...MCP_CORS_REQUEST_HEADERS]).toContain('mcp-method')
    expect(httpMetaOf(new Headers({ 'MCP-Protocol-Version': ' 2026-07-28 ', 'Mcp-Method': 'tools/list' }))).toEqual({ protocolVersion: '2026-07-28', method: 'tools/list', name: null })
  })
  it('both endpoints hand the headers to the protocol layer', () => {
    expect(src('app/api/mcp/route.ts')).toContain('handleMcpBody(text, ctx, undefined, httpMetaOf(req.headers))')
    expect(src('app/api/mcp/me/route.ts')).toContain('await handleMcpBody(text, { sb }, surface, httpMetaOf(req.headers))')
    expect(src('app/api/mcp/me/route.ts')).toContain("[...MCP_CORS_REQUEST_HEADERS, 'authorization']")
    expect(src('app/api/mcp/me/route.ts')).toContain("'Access-Control-Expose-Headers': 'WWW-Authenticate, MCP-Protocol-Version'")
  })
})

// The identity documents as their owners publish them (read 2026-12-13). ChatGPT's is the one that
// matters: `token_endpoint_auth_method` is private_key_jwt, and it names "none" as a method it accepts.
const CHATGPT_DOC = {
  client_id: 'https://chatgpt.com/oauth/client.json', client_uri: 'https://chatgpt.com/', client_name: 'ChatGPT',
  redirect_uris: ['https://chatgpt.com/connector_platform_oauth_redirect'], logo_uri: 'https://persistent.oaistatic.com/sonic/misc/openai-logo.png',
  token_endpoint_auth_method: 'private_key_jwt', token_endpoint_auth_methods_supported: ['none', 'private_key_jwt'],
  grant_types: ['authorization_code', 'refresh_token', 'urn:ietf:params:oauth:grant-type:jwt-bearer'], response_types: ['code'],
  token_endpoint_auth_signing_alg: 'RS256', jwks_uri: 'https://chatgpt.com/oauth/jwks.json',
}
const CLAUDE_DOC = {
  client_id: 'https://claude.ai/oauth/mcp-oauth-client-metadata', client_name: 'Claude', client_uri: 'https://claude.ai',
  redirect_uris: ['https://claude.ai/api/mcp/auth_callback'], grant_types: ['authorization_code', 'refresh_token', 'urn:ietf:params:oauth:grant-type:jwt-bearer'],
  response_types: ['code'], token_endpoint_auth_method: 'none',
}
const CLAUDE_CODE_DOC = {
  client_id: 'https://claude.ai/oauth/claude-code-client-metadata', client_name: 'Claude Code', client_uri: 'https://claude.ai',
  redirect_uris: ['http://localhost/callback', 'http://127.0.0.1/callback'], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none',
}

describe('what a client says about itself', () => {
  it('the documents Claude and ChatGPT publish are accepted as they are', () => {
    for (const doc of [CHATGPT_DOC, CLAUDE_DOC, CLAUDE_CODE_DOC]) {
      const s = sanitizeClientMeta(doc, 'cimd')
      expect(s.ok, doc.client_name).toBe(true)
      expect(s.ok && s.meta).toMatchObject({ client_name: doc.client_name, redirect_uris: doc.redirect_uris })
    }
  })
  it('a metadata document cannot hold a shared secret: one that names a client_secret method is refused', () => {
    for (const m of ['client_secret_basic', 'client_secret_post', 'client_secret_jwt']) expect(sanitizeClientMeta({ ...CLAUDE_DOC, token_endpoint_auth_method: m }, 'cimd').ok, m).toBe(false)
    expect(sanitizeClientMeta({ ...CLAUDE_DOC, token_endpoint_auth_method: 7 }, 'cimd').ok).toBe(false)
  })
  it('a registration that asks for a secret is registered as the public client every client here is', async () => {
    for (const m of ['client_secret_basic', 'client_secret_post', 'private_key_jwt', 'none', undefined]) {
      expect(sanitizeClientMeta({ redirect_uris: ['https://agent.example/cb'], ...(m ? { token_endpoint_auth_method: m } : {}) }).ok, String(m)).toBe(true)
    }
    const route = src('app/api/oauth/register/route.ts')
    expect(route).toContain("token_endpoint_auth_method: 'none'")
    expect(route).not.toMatch(/client_secret\s*:/)
    // and the server still offers nothing but "none": no client is ever authenticated by a secret
    expect(authorizationServerMetadata(PROD_ORIGIN).token_endpoint_auth_methods_supported).toEqual(['none'])
    expect(src('lib/agentLink/server.ts')).toContain("sanitizeClientMeta(doc, 'cimd')")
  })
  it('the rest of the rules did not move: https or loopback redirect URIs, the code grant', () => {
    expect(sanitizeClientMeta({ ...CHATGPT_DOC, redirect_uris: ['http://chatgpt.com/cb'] }, 'cimd').ok).toBe(false)
    expect(sanitizeClientMeta({ ...CHATGPT_DOC, redirect_uris: ['cursor://callback'] }, 'cimd').ok).toBe(false)
    expect(sanitizeClientMeta({ ...CHATGPT_DOC, grant_types: ['client_credentials'] }, 'cimd').ok).toBe(false)
    expect(sanitizeClientMeta({ ...CHATGPT_DOC, redirect_uris: [] }, 'cimd').ok).toBe(false)
  })
})

describe('the token endpoint takes what an OAuth 2.1 client sends', () => {
  it('redirect_uri is checked when it is sent and not demanded when it is not', () => {
    const server = src('lib/agentLink/server.ts')
    expect(server).toContain("if (form.redirect_uri != null && form.redirect_uri !== g.redirect_uri) return tokenErr('invalid_grant'")
    expect(server).not.toContain('if (form.redirect_uri !== g.redirect_uri)')
    // PKCE is what binds the code, and it is not optional
    expect(server).toContain("if (!validVerifier(form.code_verifier)) return tokenErr('invalid_request'")
    expect(server).toContain('if ((await pkceChallenge(form.code_verifier as string)) !== g.code_challenge)')
  })
  it('the client id may come in the form or as the user of a Basic header; a secret is never read', () => {
    const route = src('app/api/oauth/token/route.ts')
    expect(route).toContain('const clientId = clientIdOf(req, form)')
    expect(route.match(/client_id: clientId/g)?.length).toBe(2)
    expect(route).not.toMatch(/client_secret/)
  })
})

describe('the bare domain is a second address of the same resource', () => {
  const at = (url: string, headers: Record<string, string> = {}) => ({ url, headers: new Headers(headers) })
  it('the resource is named with the host the agent used; the authorization server is always www', () => {
    expect(APEX_ORIGIN).toBe('https://stayloop.ai')
    expect(resourceOriginFor(at('https://stayloop.ai/mcp', { host: 'stayloop.ai' }))).toBe(APEX_ORIGIN)
    expect(resourceOriginFor(at('https://www.stayloop.ai/mcp', { host: 'www.stayloop.ai' }))).toBe(PROD_ORIGIN)
    expect(resourceOriginFor(at('https://www.stayloop.ai/mcp', { 'x-forwarded-host': 'stayloop.ai' }))).toBe(APEX_ORIGIN)
    expect(resourceOriginFor(at('https://screening.stayloop.ai/mcp', { host: 'screening.stayloop.ai' }))).toBe(PROD_ORIGIN)
    expect(resourceOriginFor(at('https://evil.example/mcp', { host: 'evil.example' }))).toBe(PROD_ORIGIN)
    expect(resourceOriginFor(at('http://localhost:3000/mcp', { host: 'localhost:3000' }))).toBe('http://localhost:3000')
    expect(resourceOriginFor({ url: 'https://stayloop.ai/mcp' })).toBe(APEX_ORIGIN)
    const doc = protectedResourceMetadata(PROD_ORIGIN, MCP_SHORT_PATH, APEX_ORIGIN)
    expect(doc.resource).toBe('https://stayloop.ai/mcp')
    expect(doc.authorization_servers).toEqual(['https://www.stayloop.ai'])
    expect(wwwAuthenticate(PROD_ORIGIN, undefined, MCP_SHORT_PATH, APEX_ORIGIN)).toContain('resource_metadata="https://stayloop.ai/.well-known/oauth-protected-resource/mcp"')
    // the issuer does not follow the host: one authorization server, on www
    expect(authorizationServerMetadata(PROD_ORIGIN).issuer).toBe('https://www.stayloop.ai')
  })
  it('a token may be asked for either address of the endpoint, on either host — and for nothing else', () => {
    for (const r of ['https://stayloop.ai/mcp', 'https://stayloop.ai/mcp/', 'https://stayloop.ai/api/mcp/me', 'https://www.stayloop.ai/mcp', 'https://www.stayloop.ai/api/mcp/me']) expect(isOurResource(r, PROD_ORIGIN), r).toBe(true)
    for (const r of ['https://stayloop.ai/api/mcp', 'https://screening.stayloop.ai/mcp', 'https://stayloop.ai.evil.example/mcp', 'http://stayloop.ai/mcp', 'https://stayloop.ai/']) expect(isOurResource(r, PROD_ORIGIN), r).toBe(false)
    // a local preview has one origin
    expect(isOurResource('https://stayloop.ai/mcp', 'http://localhost:3000')).toBe(false)
    const q = new URLSearchParams({ response_type: 'code', client_id: 'slk_x', redirect_uri: 'https://agent.example/cb', code_challenge: 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM', code_challenge_method: 'S256', resource: 'https://stayloop.ai/mcp' })
    expect(parseAuthorizeParams(q, PROD_ORIGIN).ok).toBe(true)
  })
  it('the metadata routes answer with the host they were asked on', async () => {
    const short = (await (await RESOURCE_META_SHORT(new Request('https://stayloop.ai/.well-known/oauth-protected-resource/mcp', { headers: { host: 'stayloop.ai' } }))).json()) as { resource: string; authorization_servers: string[] }
    expect(short).toMatchObject({ resource: 'https://stayloop.ai/mcp', authorization_servers: ['https://www.stayloop.ai'] })
    const www = (await (await RESOURCE_META_SHORT(new Request('https://www.stayloop.ai/.well-known/oauth-protected-resource/mcp', { headers: { host: 'www.stayloop.ai' } }))).json()) as { resource: string }
    expect(www.resource).toBe('https://www.stayloop.ai/mcp')
    const root = (await (await RESOURCE_META_ROOT(new Request('https://stayloop.ai/.well-known/oauth-protected-resource', { headers: { host: 'stayloop.ai' } }))).json()) as { resource: string }
    expect(root.resource).toBe('https://stayloop.ai/api/mcp/me')
  })
})

describe('the proxy: what the bare domain answers itself, and who may read across origins', () => {
  const run = (url: string, host: string, headers: Record<string, string> = {}) => proxy(new NextRequest(url, { headers: { host, ...headers } }))
  const passes = (res: Response) => res.status === 200 && !res.headers.get('location')
  it('the MCP paths and the OAuth discovery files are served on stayloop.ai — no hop to www', () => {
    for (const p of ['/mcp', '/mcp/', '/api/mcp', '/api/mcp/me', '/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp', '/.well-known/oauth-protected-resource/api/mcp/me', '/.well-known/oauth-authorization-server']) {
      expect(passes(run(`https://stayloop.ai${p}`, 'stayloop.ai')), p).toBe(true)
    }
  })
  it('everything else on the bare domain still goes to www — pages, the sign-in page, the token endpoint, look-alike paths', () => {
    for (const p of ['/', '/pricing', '/listings', '/oauth/authorize', '/api/oauth/token', '/api/oauth/register', '/api/agent/turn', '/mcpx', '/mcp/anything', '/api/mcpx', '/.well-known/mcp/server.json', '/llms.txt', '/settings']) {
      const res = run(`https://stayloop.ai${p}?a=1`, 'stayloop.ai')
      expect(res.status, p).toBe(308)
      expect(res.headers.get('location'), p).toBe(`https://www.stayloop.ai${p}?a=1`)
    }
  })
  it('plain http is still sent to https — to the same host for the MCP paths, to www for the rest', () => {
    const mcp = run('http://stayloop.ai/mcp', 'stayloop.ai', { 'x-forwarded-proto': 'http' })
    expect([mcp.status, mcp.headers.get('location')]).toEqual([308, 'https://stayloop.ai/mcp'])
    const page = run('http://stayloop.ai/pricing', 'stayloop.ai', { 'x-forwarded-proto': 'http' })
    expect([page.status, page.headers.get('location')]).toEqual([308, 'https://www.stayloop.ai/pricing'])
  })
  it('www and the screening door are as they were', () => {
    expect(passes(run('https://www.stayloop.ai/mcp', 'www.stayloop.ai'))).toBe(true)
    expect(passes(run('https://www.stayloop.ai/pricing', 'www.stayloop.ai'))).toBe(true)
    const door = run('https://screening.stayloop.ai/mcp', 'screening.stayloop.ai')
    expect([door.status, door.headers.get('location')]).toEqual([308, 'https://www.stayloop.ai/screening'])
  })
  it('the short address and the OAuth endpoints keep the cross-origin answer their handlers give; pages stay pinned to the site', () => {
    const pinned = (p: string) => run(`https://www.stayloop.ai${p}`, 'www.stayloop.ai').headers.get('access-control-allow-origin')
    for (const p of ['/mcp', '/api/mcp', '/api/mcp/me', '/api/oauth/token', '/api/oauth/register', '/.well-known/oauth-authorization-server', '/api/v1/rules']) expect(pinned(p), p).toBeNull()
    // the consent endpoint is our own page's: it stays pinned (codeReview20261227)
    for (const p of ['/', '/pricing', '/oauth/authorize', '/api/oauth/consent', '/api/agent/turn', '/api/agent-links', '/mcpx', '/api/oauthx', '/settings']) expect(pinned(p), p).toBe('https://www.stayloop.ai')
    // the handlers themselves answer `*`: no cookie is read on any of them
    expect(src('lib/agentLink/http.ts')).toContain("'Access-Control-Allow-Origin': '*'")
  })
})

describe('the checks that run against the live site', () => {
  it('the route audit asks for the handshake revision, the no-handshake revision, the preflights and the bare domain', () => {
    const audit = src('scripts/route-audit.mjs')
    for (const name of ["'mcp initialize 2025-11-25 → answered with 2025-11-25'", "'mcp server/discover (2026-07-28, no handshake) → every revision we speak'", "'mcp 2026-07-28 request without its headers → 400 -32020'", "'mcp short address: preflight from another origin → *'", "'oauth token endpoint: preflight from another origin → *'", "'apex /mcp answers itself → 401 naming the apex metadata'", "'apex sign-in page still goes to www'"]) expect(audit, name).toContain(name)
    // the bare-domain probes are production's own: on a preview address they would be asking the live site
    expect(audit).toContain("if (BASE === 'https://www.stayloop.ai') {")
  })
  it('the end-to-end script walks the consent as ChatGPT and as Claude, with the client ids they really use, and never opens their redirect address', () => {
    const e2e = src('scripts/e2e/agent-link-flow.mjs')
    expect(e2e).toContain("id: 'https://chatgpt.com/oauth/client.json', back: 'https://chatgpt.com/connector_platform_oauth_redirect', sendsRedirect: false")
    expect(e2e).toContain("id: 'https://claude.ai/oauth/mcp-oauth-client-metadata', back: 'https://claude.ai/api/mcp/auth_callback', sendsRedirect: true")
    expect(e2e).toContain("action: 'disconnect', id: listed.id")
    expect(e2e).not.toMatch(/fetch\((?:to|yes\.body\.redirect|back)\b/)
    // and it no longer asks the handshake for a revision that has none
    expect(e2e).not.toContain("'initialize', { protocolVersion: '2026-07-28'")
  })
})

describe('the reference client libraries are pointed at the live site by a script that keeps nothing', () => {
  const script = src('scripts/e2e/mcp-reference-clients.mjs')
  it('both generations, both hosts, registration and an identity document', () => {
    expect(script).toContain("load('sdk', 'dist/esm/client/streamableHttp.js')")
    expect(script).toContain("load('client', V2_ENTRY)")
    expect(script).toContain("const HOSTS = SITE === 'https://www.stayloop.ai' ? ['https://stayloop.ai', SITE] : [SITE]")
    expect(script).toContain("for (const mode of ['auto', { pin: '2026-07-28' }, 'legacy'])")
    expect(script).toContain("const DOC = 'https://claude.ai/oauth/claude-code-client-metadata'")
  })
  it('the libraries are not dependencies of the project; the script says where to find them', () => {
    const pkg = JSON.parse(src('package.json')) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> }
    for (const name of Object.keys({ ...pkg.dependencies, ...pkg.devDependencies })) expect(name).not.toMatch(/^@modelcontextprotocol\//)
    expect(script).toContain('const SDK = process.env.MCP_SDK')
    expect(script).not.toMatch(/from '@modelcontextprotocol|import\('@modelcontextprotocol/)
  })
  it('it answers the consent as a test account, prints no token, and disconnects what it made', () => {
    expect(script).toContain("const ACCOUNT = 'landlord-test@stayloop.ai'")
    expect(script).toContain("action: 'approve', query: url.search.slice(1)")
    expect(script).toContain("for (const l of mine) await disconnect(jwt, l.id)")
    expect(script).not.toMatch(/console\.log\([^)]*(access_token|refresh_token|tokens\b(?!\.scope))/)
    expect(script).toContain(".replace(/sl[ar]_[A-Za-z0-9_-]+/g, '<token>')")
  })
})

describe('the request log script shows where a client stopped, and nothing about the person', () => {
  const script = src('scripts/mcp-request-log.mjs')
  it('host and path without the query string; only the headers that tell a client generation apart', () => {
    expect(script).toContain("const SHOWN_HEADERS = ['mcp-protocol-version', 'mcp-method', 'mcp-name', 'user-agent', 'origin']")
    expect(script).toContain('${u.host}${u.pathname}')
    expect(script).not.toMatch(/u\.search|u\.href|searchParams/)
    expect(script).not.toMatch(/cf-connecting-ip|x-real-ip|x-forwarded-for/)
  })
  it('the token is read in-process and never printed', () => {
    expect(script).toContain("readFileSync('.env.local', 'utf8')")
    expect(script).not.toMatch(/console\.log\([^)]*(CLOUDFLARE_API_TOKEN|Authorization)/)
  })
})

describe('what agents are told', () => {
  const llms = src('public/llms.txt')
  it('llms.txt names the address, both hosts, the revisions and the ten actions', () => {
    expect(llms).toContain('MCP server URL: https://www.stayloop.ai/mcp')
    expect(llms).toContain('https://stayloop.ai/mcp')
    for (const v of SUPPORTED_PROTOCOL_VERSIONS) expect(llms, v).toContain(v)
    expect(llms).toContain('Beyond the ten confirmed actions above')
    expect(llms).not.toContain('four confirmed actions')
    expect(llms).toMatch(/redirect URI[^.]*https/i)
  })
  it('the tool names both directories ask for stay within their limits; every tool has a title and its hints', async () => {
    const surface = personalSurface({} as never, { linkId: 'l', userId: 'u', clientName: 'x', clientHost: 'h', verified: false, scopes: ['stayloop'] }, ctx)
    for (const t of surface.tools) {
      expect(t.name, t.name).toMatch(/^[a-z][a-z0-9_]{0,63}$/)
      expect(t.title.length, t.name).toBeGreaterThan(0)
      expect(typeof t.annotations.readOnlyHint, t.name).toBe('boolean')
      expect(typeof t.annotations.destructiveHint, t.name).toBe('boolean')
      expect(t.annotations.title, t.name).toBe(t.title)
      // no tool parameter is mirrored into a header: nothing for a client to get wrong
      expect(JSON.stringify(t.inputSchema), t.name).not.toContain('x-mcp-header')
    }
  })
})
