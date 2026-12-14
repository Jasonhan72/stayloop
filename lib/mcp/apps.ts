// MCP Apps — the official extension through which a tool's result is drawn as a view inside the
// host's conversation instead of being read out as text (io.modelcontextprotocol/ui, revision
// 2026-01-26; github.com/modelcontextprotocol/ext-apps). The server's part is small:
//   · a tool names its view:            tool._meta.ui.resourceUri = "ui://…"
//   · the view is an HTML document:     resources/read → text/html;profile=mcp-app, with the
//                                       origins it may load from declared in _meta.ui.csp
//   · the result carries the view's data in _meta (the host hands the whole result to the view;
//     _meta is not put in front of the model), and stays a complete text answer for every host
//     that draws nothing.
// The view talks to its host over postMessage; none of that reaches this server.
//
// A host that does not know the extension ignores every one of these fields, so they are sent to
// everyone: this server is stateless, and in the handshake era it could not remember what a client
// said it supports anyway.

/** The extension's identifier — the key under `capabilities.extensions` on both sides. */
export const MCP_UI_EXTENSION = 'io.modelcontextprotocol/ui'
/** The MIME type that marks an HTML resource as a view. */
export const MCP_APP_MIME = 'text/html;profile=mcp-app'
/** The revision of the view ⇄ host protocol our views speak. */
export const MCP_APP_PROTOCOL_VERSION = '2026-01-26'

export type McpUiCsp = { connectDomains?: string[]; resourceDomains?: string[]; frameDomains?: string[]; baseUriDomains?: string[] }

/** One view a surface serves. `html` is called per read: the document names the origin it loads photos from, which differs between production and a local preview. */
export type McpUiResource = {
  uri: string
  name: string
  title: string
  description: string
  html: () => string
  /** What the view may load. Without it a host applies `img-src 'self' data:` and nothing else. */
  csp?: () => McpUiCsp
  prefersBorder?: boolean
}

/**
 * What a tool carries to say "draw my result with this view". Both spellings: `ui.resourceUri` is
 * the specification's, the flat `ui/resourceUri` is the one it replaced and that hosts built before
 * the change still read (the reference SDK writes both for the same reason).
 */
export function uiToolMeta(uri: string): Record<string, unknown> {
  return { ui: { resourceUri: uri }, 'ui/resourceUri': uri }
}

/** `resources/list` entry of a view. */
export function uiResourceEntry(r: McpUiResource): Record<string, unknown> {
  return { uri: r.uri, name: r.name, title: r.title, description: r.description, mimeType: MCP_APP_MIME }
}

/** `resources/read` contents of a view: the document, and on the content item the sandbox it asks for. */
export function uiResourceContents(r: McpUiResource): Record<string, unknown> {
  const csp = r.csp?.()
  return {
    uri: r.uri,
    mimeType: MCP_APP_MIME,
    text: r.html(),
    _meta: { ui: { ...(csp ? { csp } : {}), prefersBorder: r.prefersBorder === true } },
  }
}
