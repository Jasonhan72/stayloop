// GET /.well-known/oauth-protected-resource/mcp — RFC 9728 metadata for the short address of the
// personal MCP endpoint (https://www.stayloop.ai/mcp). Same authorization server as /api/mcp/me.
import { oauthJson, preflight } from '@/lib/agentLink/http'
import { MCP_SHORT_PATH, originFor, protectedResourceMetadata, resourceOriginFor } from '@/lib/agentLink/oauth'

export async function GET(req: Request) {
  return oauthJson(protectedResourceMetadata(originFor(req), MCP_SHORT_PATH, resourceOriginFor(req)), 200, { 'Cache-Control': 'public, max-age=300' })
}

export const OPTIONS = preflight
