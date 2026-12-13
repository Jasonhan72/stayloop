// GET /.well-known/oauth-protected-resource — RFC 9728 metadata for the personal MCP endpoint
// (/api/mcp/me): which authorization server issues its tokens. Also served at the path-suffixed
// address (…/oauth-protected-resource/api/mcp/me), which is the one a client tries first.
import { oauthJson, preflight } from '@/lib/agentLink/http'
import { MCP_PATH, originFor, protectedResourceMetadata, resourceOriginFor } from '@/lib/agentLink/oauth'

export async function GET(req: Request) {
  return oauthJson(protectedResourceMetadata(originFor(req), MCP_PATH, resourceOriginFor(req)), 200, { 'Cache-Control': 'public, max-age=300' })
}

export const OPTIONS = preflight
