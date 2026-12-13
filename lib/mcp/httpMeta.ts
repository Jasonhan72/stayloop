// Remote MCP · what the two HTTP endpoints share about headers (public /api/mcp and personal /mcp).
import type { McpHttpMeta } from './jsonrpc'

/** The request-metadata headers of a POST (2026-07-28): the body's version, method and tool name, mirrored. */
export function httpMetaOf(headers: Headers): McpHttpMeta {
  const get = (name: string) => {
    const v = (headers.get(name) || '').trim()
    return v ? v : null
  }
  return { protocolVersion: get('mcp-protocol-version'), method: get('mcp-method'), name: get('mcp-name') }
}

/**
 * Request headers an MCP client sends, for the CORS preflight of a browser-based client: the
 * 2026-07-28 request-metadata headers (Mcp-Method, Mcp-Name) next to the ones older revisions
 * used (Mcp-Session-Id, Last-Event-ID — both ignored here, but a client that sends them must not
 * be stopped by the preflight).
 */
export const MCP_CORS_REQUEST_HEADERS = ['content-type', 'accept', 'mcp-protocol-version', 'mcp-method', 'mcp-name', 'mcp-session-id', 'last-event-id'] as const

/** `MCP-Protocol-Version` echoed back when the client sent a plausible one. */
export function echoedProtocolVersion(headers: Headers): string | null {
  const pv = (headers.get('mcp-protocol-version') || '').trim()
  return pv && /^[\x21-\x7e]{1,32}$/.test(pv) ? pv : null
}
