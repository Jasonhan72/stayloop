// /mcp — the personal MCP endpoint at the address a person can say out loud: stayloop.ai/mcp
// (2026-12-03, after the first real connection: 「连接的说法要简单一点」). It is the same endpoint as
// /api/mcp/me — same handler, same tokens, same tools; only the address in the 401 challenge and in
// the protected-resource metadata follows the path the agent used, because a client compares the
// metadata's `resource` with the URL it connected to.
export { GET, POST, OPTIONS, DELETE, PUT, PATCH } from '../api/mcp/me/route'
