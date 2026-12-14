// What a client says about itself in a request to the personal endpoint — read for two things:
//
//   · one line in the Worker's own log per request (`mcp-client …`), so that "the listing cards did
//     not appear in product X" can be answered from the log instead of guessed: which client asked,
//     in which era of the protocol, whether it said it can draw views, and whether anyone ever
//     asked for the view (scripts/mcp-request-log.mjs prints the line under its request);
//   · the handshake-first shim (jsonrpc.ts `handshakeFirst`), which is chosen by who is asking.
//
// Software facts only. Never arguments, never anything about the account, never a token: the method,
// the name of the tool or the view, the client's own name and version, the revision it asked for,
// the capability names it declared. Every value is cut to a short run of plain characters — a
// client writes these strings, and a log line is not a place for whatever it likes.
import { MCP_UI_EXTENSION } from './apps'

const META_VERSION = 'io.modelcontextprotocol/protocolVersion'
const META_CLIENT = 'io.modelcontextprotocol/clientInfo'
const META_CAPS = 'io.modelcontextprotocol/clientCapabilities'

export type ClientFacts = {
  /** modern = the revision travels in `_meta` (2026-07-28); handshake = it does not; batch = several messages at once */
  era: 'modern' | 'handshake' | 'batch'
  method: string
  /** the tool of a `tools/call`, the view of a `resources/read`; otherwise empty */
  name: string
  client: string
  clientVersion: string
  /** the revision this request names: `_meta` (modern) or the one `initialize` asks for; otherwise empty */
  protocol: string
  /** the capability names the client declared in this request; null = this request says nothing about them */
  caps: string[] | null
  extensions: string[]
  /** the MIME types the client says it draws views in; null = it did not declare the views extension here */
  ui: string[] | null
}

const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null)
const word = (v: unknown, max = 64): string => (typeof v === 'string' ? v.replace(/[^A-Za-z0-9._/:+@=;-]/g, '_').slice(0, max) : '')
const names = (v: unknown): string[] => Object.keys(obj(v) ?? {}).map((k) => word(k, 48)).filter(Boolean).sort().slice(0, 12)

/** Pure: the request body → what the client said. null when the body is not a JSON-RPC message at all. */
export function clientFacts(text: string): ClientFacts | null {
  let parsed: unknown
  try { parsed = JSON.parse(text) } catch { return null }
  if (Array.isArray(parsed)) return { era: 'batch', method: `${Math.min(parsed.length, 999)}_messages`, name: '', client: '', clientVersion: '', protocol: '', caps: null, extensions: [], ui: null }
  const msg = obj(parsed)
  if (!msg) return null
  const params = obj(msg.params) ?? {}
  const meta = obj(params._meta)
  const modern = !!meta && META_VERSION in meta
  const method = word(msg.method, 48)
  // where a client introduces itself: in every request (modern), or once, in `initialize` (handshake)
  const info = obj(modern ? meta?.[META_CLIENT] : method === 'initialize' ? params.clientInfo : null)
  const declared = modern ? (META_CAPS in (meta ?? {}) ? obj(meta?.[META_CAPS]) ?? {} : null) : method === 'initialize' ? obj(params.capabilities) ?? {} : null
  const extensions = obj(declared?.extensions)
  const views = obj(extensions?.[MCP_UI_EXTENSION])
  return {
    era: modern ? 'modern' : 'handshake',
    method,
    name: method === 'tools/call' ? word(params.name, 64) : method === 'resources/read' ? word(params.uri, 96) : '',
    client: word(info?.name, 48),
    clientVersion: word(info?.version, 24),
    protocol: word(modern ? meta?.[META_VERSION] : method === 'initialize' ? params.protocolVersion : '', 24),
    caps: declared ? names(declared) : null,
    extensions: names(extensions),
    ui: views ? (Array.isArray(views.mimeTypes) ? views.mimeTypes.map((m) => word(m, 40)).filter(Boolean).slice(0, 4) : []) : null,
  }
}

/** Pure: one log line. `-` = said, and empty; `?` = this request did not say. */
export function clientLine(f: ClientFacts, extra: Record<string, string | number> = {}): string {
  const list = (xs: string[] | null) => (xs === null ? '?' : xs.length ? xs.join(',') : '-')
  const parts: [string, string][] = [
    ['era', f.era], ['method', f.method || '-'], ['name', f.name || '-'],
    ['client', f.client ? `${f.client}${f.clientVersion ? '/' + f.clientVersion : ''}` : '?'], ['protocol', f.protocol || '?'],
    ['caps', list(f.caps)], ['ext', f.caps === null ? '?' : list(f.extensions)], ['ui', f.caps === null ? '?' : f.ui === null ? 'no' : f.ui.length ? f.ui.join(',') : 'yes'],
    ...Object.entries(extra).map(([k, v]): [string, string] => [word(k, 24), word(String(v), 48) || '-']),
  ]
  return `mcp-client ${parts.map(([k, v]) => `${k}=${v}`).join(' ')}`
}

/**
 * The one place the line is written. The endpoint that holds the token has no logging call of its
 * own (a guard says so); it hands this function the facts above and four short words, nothing else.
 */
export function logClient(f: ClientFacts | null, extra: Record<string, string | number>): void {
  if (f) console.log(clientLine(f, extra))
}

/**
 * Pure: is this caller on the handshake-first list (app_config.agent_connect.handshake_first)? An entry
 * is the beginning of a client name (`Anthropic/`) or of a User-Agent (`Claude-User`), compared
 * without regard to case; `*` is everyone. An empty list is nobody.
 */
export function onHandshakeFirstList(list: readonly string[], client: string, userAgent: string | null | undefined): boolean {
  const who = [client, userAgent ?? ''].map((s) => s.trim().toLowerCase()).filter(Boolean)
  return list.some((entry) => {
    const e = entry.trim().toLowerCase()
    return e === '*' || (!!e && who.some((w) => w.startsWith(e)))
  })
}
