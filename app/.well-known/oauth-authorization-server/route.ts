// GET /.well-known/oauth-authorization-server — RFC 8414 metadata. Stayloop is the authorization
// server for its own personal MCP endpoint: authorization code + PKCE S256, public clients only.
import { oauthJson, preflight } from '@/lib/agentLink/http'
import { authorizationServerMetadata, originFor } from '@/lib/agentLink/oauth'

export async function GET(req: Request) {
  return oauthJson(authorizationServerMetadata(originFor(req)), 200, { 'Cache-Control': 'public, max-age=300' })
}

export const OPTIONS = preflight
