// Remote MCP · JSON-RPC 2.0 layer (stage 5 · 2026-10-16; both protocol eras since 2026-12-13).
//
// A deliberately small, dependency-free implementation of the MCP methods a
// stateless Streamable HTTP server needs. No sessions, no SSE, no
// server-initiated messages — every request is answered in the same HTTP
// response. The official SDK was not used on purpose: its streamable transport
// brings ReadableStream plumbing and a lockfile churn we do not need for
// request/response tools (design/research/v1/open-api-2026-10.md D5).
//
// The server speaks both eras of the protocol on the same endpoint (the spec's
// "dual-era" server, 2026-07-28 · basic/versioning):
//   · legacy  — revisions up to 2025-11-25 open with `initialize`; we answer it
//     with the revision the client asked for when we know it, else the newest
//     legacy one. `ping`, `tools/list`, `tools/call` follow, plus notifications
//     (no reply) and JSON-RPC batches (2025-03-26 allowed them).
//   · modern  — 2026-07-28 has no handshake: every request names its revision
//     in `params._meta`, mirrored in the MCP-Protocol-Version / Mcp-Method /
//     Mcp-Name headers. `server/discover`, `tools/list`, `tools/call`; every
//     result carries `resultType`; a revision we do not speak is answered with
//     the list of those we do (-32022), a header that disagrees with the body
//     with -32020, an unknown method with 404.
// Which era a request belongs to is decided by the request alone: it carries
// the modern `_meta` protocol version, or it does not.
//
// Views (2026-12-13 · MCP Apps, lib/mcp/apps.ts): a surface may serve HTML views that draw a tool's
// result inside the host. Such a surface also answers `resources/list`, `resources/read` and
// `resources/templates/list` (always empty), in both eras, and says so in its capabilities. A
// surface without views — the public endpoint — has no resources and answers those methods as
// before: method not found.
//
// Everything here is pure (no Request / Response); app/api/mcp/route.ts does
// HTTP, this file does protocol, lib/mcp/tools.ts does the tools.
import { API_VERSION } from '@/lib/api/v1Http'
import { MCP_UI_EXTENSION, uiResourceContents, uiResourceEntry, type McpUiResource } from './apps'
import { callTool, MCP_BOUNDARY, MCP_TOOLS, UnknownToolError, type McpTool, type McpToolContext, type McpToolResult } from './tools'

/** Revisions that open with the `initialize` handshake, newest first. */
export const LEGACY_PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'] as const
/** Revisions that carry their version on every request instead (no handshake), newest first. */
export const MODERN_PROTOCOL_VERSIONS = ['2026-07-28'] as const
/** Everything we speak, newest first: what `server/discover` and an unsupported-version error list. */
export const SUPPORTED_PROTOCOL_VERSIONS = [...MODERN_PROTOCOL_VERSIONS, ...LEGACY_PROTOCOL_VERSIONS] as const
export const LATEST_PROTOCOL_VERSION = MODERN_PROTOCOL_VERSIONS[0]
export const LATEST_LEGACY_PROTOCOL_VERSION = LEGACY_PROTOCOL_VERSIONS[0]

/** The `_meta` keys of the modern era (2026-07-28 · basic/index). */
export const MCP_META = {
  protocolVersion: 'io.modelcontextprotocol/protocolVersion',
  clientInfo: 'io.modelcontextprotocol/clientInfo',
  clientCapabilities: 'io.modelcontextprotocol/clientCapabilities',
  serverInfo: 'io.modelcontextprotocol/serverInfo',
} as const

/** How long a client may keep `server/discover` and `tools/list` before asking again (both change only with a deploy). */
export const MCP_LIST_TTL_MS = 5 * 60_000

export const SERVER_INFO = { name: 'stayloop', title: 'Stayloop · Ontario & Canada rental rules', version: API_VERSION } as const

export const SERVER_INSTRUCTIONS = [
  'Stayloop exposes deterministic Canadian residential-tenancy rules, date arithmetic and openly licensed rent benchmarks as read-only tools.',
  MCP_BOUNDARY.en,
  MCP_BOUNDARY.zh,
  'Pass terms, dates and amounts only — never names, addresses, contact details or identifiers. When you show a rent benchmark, display its `attribution` field verbatim.',
].join(' ')

export type JsonRpcId = string | number | null

export type JsonRpcRequest = { jsonrpc: '2.0'; id?: JsonRpcId; method: string; params?: unknown }
export type JsonRpcError = { code: number; message: string; data?: unknown }
export type JsonRpcResponse = { jsonrpc: '2.0'; id: JsonRpcId; result?: unknown; error?: JsonRpcError }

export const JSONRPC = {
  PARSE_ERROR: -32700,
  INVALID_REQUEST: -32600,
  METHOD_NOT_FOUND: -32601,
  INVALID_PARAMS: -32602,
  INTERNAL_ERROR: -32603,
  /** 2026-07-28: a request-metadata header is missing or disagrees with the body (HTTP 400). */
  HEADER_MISMATCH: -32020,
  /** 2026-07-28: the request names a protocol revision we do not speak (HTTP 400). */
  UNSUPPORTED_PROTOCOL_VERSION: -32022,
  /** Resource not found, as the handshake revisions say it. 2026-07-28 says it with INVALID_PARAMS (SEP-2164). */
  RESOURCE_NOT_FOUND: -32002,
} as const

export function rpcError(id: JsonRpcId, code: number, message: string, data?: unknown): JsonRpcResponse {
  return { jsonrpc: '2.0', id, error: data === undefined ? { code, message } : { code, message, data } }
}

export function rpcResult(id: JsonRpcId, result: unknown): JsonRpcResponse {
  return { jsonrpc: '2.0', id, result }
}

/**
 * The revision an `initialize` handshake settles on: the one the client asked for when it is a
 * handshake revision we speak, else the newest of those ("the server MUST respond with another
 * protocol version it supports", 2025-11-25 · lifecycle). Never a modern revision — those have no
 * handshake, and a client that asked for 2025-11-25 and was told 2026-07-28 would hang up.
 */
export function negotiateProtocolVersion(requested: unknown): string {
  return typeof requested === 'string' && (LEGACY_PROTOCOL_VERSIONS as readonly string[]).includes(requested) ? requested : LATEST_LEGACY_PROTOCOL_VERSION
}

/** Parse the HTTP body. `batch` = the body was a JSON array (the reply must be an array too). */
/** Messages allowed in one JSON-RPC batch. */
export const MCP_MAX_BATCH = 20

export function parseMcpBody(text: string): { ok: true; messages: unknown[]; batch: boolean } | { ok: false; response: JsonRpcResponse } {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return { ok: false, response: rpcError(null, JSONRPC.PARSE_ERROR, 'Parse error') }
  }
  if (Array.isArray(parsed)) {
    if (parsed.length === 0) return { ok: false, response: rpcError(null, JSONRPC.INVALID_REQUEST, 'Invalid Request: empty batch') }
    // One POST is one tick of the rate limiter: without a ceiling a batch of several hundred
    // tool calls (each may query the database) cost a single request (S2-16).
    if (parsed.length > MCP_MAX_BATCH) return { ok: false, response: rpcError(null, JSONRPC.INVALID_REQUEST, `Invalid Request: batch too large (max ${MCP_MAX_BATCH} messages)`) }
    return { ok: true, messages: parsed, batch: true }
  }
  return { ok: true, messages: [parsed], batch: false }
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}

function validId(v: unknown): v is JsonRpcId {
  return v === null || typeof v === 'string' || (typeof v === 'number' && Number.isFinite(v))
}

/**
 * Handle one JSON-RPC message. Returns `null` for notifications (and for
 * responses a client might send us, which we have no use for) — the HTTP
 * layer answers those with 202 and an empty body.
 */
/**
 * What one endpoint serves. The public endpoint (/api/mcp) is the default: the seven rule tools.
 * The personal endpoint (/api/mcp/me, lib/agentLink/tools.ts) passes its own — the same protocol
 * handling, a different server name, instructions, tool list and dispatcher.
 */
export type McpSurface = {
  info: { name: string; title: string; version: string }
  instructions: string
  tools: McpTool[]
  call: (name: string, args: unknown) => Promise<McpToolResult>
  /** Modern era: who may reuse a cached `server/discover` / `tools/list`. An endpoint behind a token says 'private'. Default 'public'. */
  cacheScope?: 'public' | 'private'
  /** The views this surface serves (MCP Apps). None = no `resources/*` methods at all. */
  resources?: McpUiResource[]
  /**
   * Tell this caller, at the probe, that the way in is the handshake: `server/discover` — what a
   * client that speaks both eras opens with — is refused the way an earlier server refuses it, so
   * the client falls back to `initialize`. Nothing else changes: a request already sent the modern
   * way is served as always, so switching this on cuts off nothing in flight. A shim for one
   * caller at a time (the HTTP layer decides who); the default is off.
   */
  handshakeFirst?: boolean
}

/** What a surface says it can do: tools always; resources and the views extension only when it serves views. */
export function capabilitiesOf(surface?: McpSurface): Record<string, unknown> {
  return surface?.resources?.length ? { tools: {}, resources: {}, extensions: { [MCP_UI_EXTENSION]: {} } } : { tools: {} }
}

const viewOf = (surface: McpSurface | undefined, uri: unknown): McpUiResource | null =>
  (typeof uri === 'string' && surface?.resources?.find((r) => r.uri === uri)) || null

export async function handleMcpMessage(msg: unknown, ctx: McpToolContext, surface?: McpSurface): Promise<JsonRpcResponse | null> {
  if (!isPlainObject(msg)) return rpcError(null, JSONRPC.INVALID_REQUEST, 'Invalid Request: expected a JSON-RPC object')
  // A response (result/error without method) from the client: nothing to do.
  if (!('method' in msg) && ('result' in msg || 'error' in msg)) return null
  const id = 'id' in msg ? msg.id : undefined
  if (msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
    return rpcError(validId(id) ? id : null, JSONRPC.INVALID_REQUEST, 'Invalid Request: jsonrpc must be "2.0" and method a string')
  }
  const method = msg.method
  const params = isPlainObject(msg.params) ? msg.params : {}
  const isNotification = id === undefined
  if (method.startsWith('notifications/')) return null
  if (!validId(id)) return rpcError(null, JSONRPC.INVALID_REQUEST, 'Invalid Request: id must be a string, number or null')
  if (isNotification) return null // a request without id is a notification: no reply by definition

  switch (method) {
    case 'initialize':
      return rpcResult(id, {
        protocolVersion: negotiateProtocolVersion(params.protocolVersion),
        capabilities: capabilitiesOf(surface),
        serverInfo: surface?.info ?? SERVER_INFO,
        instructions: surface?.instructions ?? SERVER_INSTRUCTIONS,
      })
    case 'ping':
      return rpcResult(id, {})
    case 'tools/list':
      return rpcResult(id, { tools: surface?.tools ?? MCP_TOOLS })
    case 'tools/call': {
      const name = params.name
      if (typeof name !== 'string' || !name) return rpcError(id, JSONRPC.INVALID_PARAMS, 'Invalid params: name is required')
      const args = params.arguments
      if (args !== undefined && !isPlainObject(args)) return rpcError(id, JSONRPC.INVALID_PARAMS, 'Invalid params: arguments must be an object')
      try {
        return rpcResult(id, surface ? await surface.call(name, args) : await callTool(name, args, ctx))
      } catch (err) {
        if (err instanceof UnknownToolError) return rpcError(id, JSONRPC.INVALID_PARAMS, `Unknown tool: ${err.tool}`)
        return rpcError(id, JSONRPC.INTERNAL_ERROR, 'Internal error')
      }
    }
    case 'resources/list':
      if (!surface?.resources?.length) break
      return rpcResult(id, { resources: surface.resources.map(uiResourceEntry) })
    case 'resources/templates/list':
      if (!surface?.resources?.length) break
      return rpcResult(id, { resourceTemplates: [] })
    case 'resources/read': {
      if (!surface?.resources?.length) break
      const view = viewOf(surface, params.uri)
      if (!view) return rpcError(id, JSONRPC.RESOURCE_NOT_FOUND, 'Resource not found', { uri: typeof params.uri === 'string' ? params.uri.slice(0, 200) : null })
      return rpcResult(id, { contents: [uiResourceContents(view)] })
    }
  }
  return rpcError(id, JSONRPC.METHOD_NOT_FOUND, `Method not found: ${method}`)
}

// ── the modern era (2026-07-28): no handshake, the revision travels with every request ────────────

/**
 * The request-metadata headers of a Streamable HTTP POST (2026-07-28 · transports/streamable-http):
 * the body's protocol version, method and (for tools/call) tool name, mirrored for intermediaries.
 * When the HTTP layer passes them, a modern request is checked against them.
 */
export type McpHttpMeta = { protocolVersion: string | null; method: string | null; name: string | null }

/** Does this message carry the modern per-request protocol version? That alone selects the era. */
export function isModernMessage(msg: unknown): boolean {
  if (!isPlainObject(msg) || !isPlainObject(msg.params)) return false
  const meta = msg.params._meta
  return isPlainObject(meta) && MCP_META.protocolVersion in meta
}

/** `=?base64?…?=` is how a header carries a value that is not plain ASCII; anything else is the value itself. */
export function decodeHeaderValue(raw: string): string | null {
  const m = /^=\?base64\?([A-Za-z0-9+/]*={0,2})\?=$/.exec(raw)
  if (!m) return raw
  try {
    const bin = atob(m[1])
    const bytes = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return null
  }
}

type Outcome = { status: number; body: JsonRpcResponse | JsonRpcResponse[] | null }
const mismatch = (id: JsonRpcId, what: string): Outcome => ({ status: 400, body: rpcError(id, JSONRPC.HEADER_MISMATCH, `Header mismatch: ${what}`) })
const complete = (id: JsonRpcId, result: Record<string, unknown>): Outcome => ({ status: 200, body: rpcResult(id, { resultType: 'complete', ...result }) })

async function handleModernMessage(msg: Record<string, unknown>, ctx: McpToolContext, surface: McpSurface | undefined, http: McpHttpMeta | undefined): Promise<Outcome> {
  const rawId = 'id' in msg ? msg.id : undefined
  if (msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
    return { status: 400, body: rpcError(validId(rawId) ? rawId : null, JSONRPC.INVALID_REQUEST, 'Invalid Request: jsonrpc must be "2.0" and method a string') }
  }
  if (rawId === undefined) return { status: 202, body: null } // a notification: nothing to answer
  if (!validId(rawId)) return { status: 400, body: rpcError(null, JSONRPC.INVALID_REQUEST, 'Invalid Request: id must be a string, number or null') }
  const id = rawId
  const method = msg.method
  const params = msg.params as Record<string, unknown>
  const version = (params._meta as Record<string, unknown>)[MCP_META.protocolVersion]
  if (typeof version !== 'string' || !version) return { status: 400, body: rpcError(id, JSONRPC.INVALID_REQUEST, `Invalid Request: _meta["${MCP_META.protocolVersion}"] must be a string`) }

  // the headers say what the body says, or the request is refused (a gateway may have routed on them)
  if (http) {
    if (!http.protocolVersion) return mismatch(id, 'the MCP-Protocol-Version header is required')
    if (http.protocolVersion !== version) return mismatch(id, 'the MCP-Protocol-Version header does not match the protocol version in the request body')
  }
  if (!(MODERN_PROTOCOL_VERSIONS as readonly string[]).includes(version)) {
    return { status: 400, body: rpcError(id, JSONRPC.UNSUPPORTED_PROTOCOL_VERSION, 'Unsupported protocol version', { supported: [...SUPPORTED_PROTOCOL_VERSIONS], requested: version.slice(0, 40) }) }
  }
  if (http) {
    if (!http.method) return mismatch(id, 'the Mcp-Method header is required')
    if (http.method !== method) return mismatch(id, 'the Mcp-Method header does not match the method in the request body')
    if (method === 'tools/call') {
      if (!http.name) return mismatch(id, 'the Mcp-Name header is required for tools/call')
      if (decodeHeaderValue(http.name) !== params.name) return mismatch(id, 'the Mcp-Name header does not match params.name')
    }
    // the same header names the resource of a read (transports · request metadata headers)
    if (method === 'resources/read' && surface?.resources?.length) {
      if (!http.name) return mismatch(id, 'the Mcp-Name header is required for resources/read')
      if (decodeHeaderValue(http.name) !== params.uri) return mismatch(id, 'the Mcp-Name header does not match params.uri')
    }
  }

  const cacheScope = surface?.cacheScope ?? 'public'
  switch (method) {
    case 'server/discover':
      return complete(id, {
        supportedVersions: [...SUPPORTED_PROTOCOL_VERSIONS],
        capabilities: capabilitiesOf(surface),
        instructions: surface?.instructions ?? SERVER_INSTRUCTIONS,
        _meta: { [MCP_META.serverInfo]: surface?.info ?? SERVER_INFO },
        ttlMs: MCP_LIST_TTL_MS,
        cacheScope,
      })
    case 'tools/list':
      return complete(id, { tools: surface?.tools ?? MCP_TOOLS, ttlMs: MCP_LIST_TTL_MS, cacheScope })
    case 'tools/call': {
      const name = params.name
      if (typeof name !== 'string' || !name) return { status: 200, body: rpcError(id, JSONRPC.INVALID_PARAMS, 'Invalid params: name is required') }
      const args = params.arguments
      if (args !== undefined && !isPlainObject(args)) return { status: 200, body: rpcError(id, JSONRPC.INVALID_PARAMS, 'Invalid params: arguments must be an object') }
      try {
        const result = surface ? await surface.call(name, args) : await callTool(name, args, ctx)
        return complete(id, { ...result })
      } catch (err) {
        if (err instanceof UnknownToolError) return { status: 200, body: rpcError(id, JSONRPC.INVALID_PARAMS, `Unknown tool: ${err.tool}`) }
        return { status: 200, body: rpcError(id, JSONRPC.INTERNAL_ERROR, 'Internal error') }
      }
    }
    // a view's document changes only with a deploy, like the tool list: the same lifetime, the same scope
    case 'resources/list':
      if (!surface?.resources?.length) break
      return complete(id, { resources: surface.resources.map(uiResourceEntry), ttlMs: MCP_LIST_TTL_MS, cacheScope })
    case 'resources/templates/list':
      if (!surface?.resources?.length) break
      return complete(id, { resourceTemplates: [], ttlMs: MCP_LIST_TTL_MS, cacheScope })
    case 'resources/read': {
      if (!surface?.resources?.length) break
      const view = viewOf(surface, params.uri)
      // this revision says "no such resource" with Invalid Params (SEP-2164)
      if (!view) return { status: 200, body: rpcError(id, JSONRPC.INVALID_PARAMS, 'Resource not found', { uri: typeof params.uri === 'string' ? params.uri.slice(0, 200) : null }) }
      return complete(id, { contents: [uiResourceContents(view)], ttlMs: MCP_LIST_TTL_MS, cacheScope })
    }
  }
  // `initialize` and `ping` are not methods of this revision either: 404 with a JSON-RPC body is
  // how a modern server says "I am modern, and I do not have that" (transports · protocol version header)
  return { status: 404, body: rpcError(id, JSONRPC.METHOD_NOT_FOUND, `Method not found: ${method}`) }
}

/**
 * What a listed caller hears at the probe (surface.handshakeFirst): 400 and a JSON-RPC error that
 * is not one of this revision's own (-32020…-32022). That is the signal the 2026-07-28 transport
 * names for an earlier server (Streamable HTTP · backward compatibility: a 400 whose body is not a
 * recognized modern error → fall back to `initialize`), and what the official client's probe
 * classifier files under "legacy". Nothing runs on this path.
 */
function probeSaysHandshake(msg: Record<string, unknown>): Outcome {
  const rawId = 'id' in msg ? msg.id : undefined
  if (rawId === undefined) return { status: 202, body: null }
  return { status: 400, body: rpcError(validId(rawId) ? rawId : null, JSONRPC.INVALID_REQUEST, 'Invalid Request: this server answers this client in the handshake revisions — start with initialize') }
}

/**
 * Handle a whole body (single message or batch) in order. `body` is null when there is nothing to
 * answer (notifications). `http` — the request-metadata headers — is what the HTTP layer saw; with
 * it, a modern request is validated against its headers as the 2026-07-28 transport requires.
 */
export async function handleMcpBody(text: string, ctx: McpToolContext, surface?: McpSurface, http?: McpHttpMeta): Promise<Outcome> {
  const parsed = parseMcpBody(text)
  if (!parsed.ok) return { status: 400, body: parsed.response }
  if (!parsed.batch && isModernMessage(parsed.messages[0])) {
    const first = parsed.messages[0] as Record<string, unknown>
    if (surface?.handshakeFirst && first.method === 'server/discover') return probeSaysHandshake(first)
    return handleModernMessage(first, ctx, surface, http)
  }
  // 2026-07-28: "the body MUST be a single JSON-RPC request or notification". Batches belong to the handshake era.
  if (parsed.batch && parsed.messages.some(isModernMessage)) {
    return { status: 400, body: rpcError(null, JSONRPC.INVALID_REQUEST, 'Invalid Request: a request that names its protocol version in _meta is sent on its own, not in a batch') }
  }
  const responses: JsonRpcResponse[] = []
  for (const m of parsed.messages) {
    const r = await handleMcpMessage(m, ctx, surface)
    if (r) responses.push(r)
  }
  if (!responses.length) return { status: 202, body: null }
  if (parsed.batch) return { status: 200, body: responses }
  const only = responses[0]
  // A single malformed message is a 400 like the parse error; a well-formed
  // request that we cannot serve (unknown method / tool) is still a 200 reply.
  return { status: only.error && only.error.code === JSONRPC.INVALID_REQUEST ? 400 : 200, body: only }
}
