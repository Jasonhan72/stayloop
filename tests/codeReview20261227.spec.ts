// Code review of ship192–194 (2026-12-27 · user: 「再做一下代码review」 → 「现在修」). Five things the
// review found in the built-in MCP and the listing cards, each pinned here so it does not come back:
//   1 · a failed read of the switch was remembered for a minute as "off" — cards and the
//       handshake-first list went away for every request a fresh isolate served meanwhile;
//   2 · the preview script installed the trap that shuts the preview address after opening it;
//   3 · a URL-shaped client id in a Basic header was cut at its first colon (`https`);
//   4 · the sentence about listing cards went to every client, also those that draw nothing;
//   5 · the consent endpoint was opened to other origins along with registration and the token endpoint.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { NextRequest } from 'next/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { loadLinkConfig, resetLinkConfigCache } from '@/lib/agentLink/config'
import { oauthJson, ownPageJson } from '@/lib/agentLink/http'
import { basicUser } from '@/lib/agentLink/oauth'
import { CARDS_INSTRUCTION, PERSONAL_INSTRUCTIONS, personalSurface } from '@/lib/agentLink/tools'
import { clientFacts } from '@/lib/mcp/clientSaid'
import { handleMcpBody, MCP_META, type JsonRpcResponse } from '@/lib/mcp/jsonrpc'
import { proxy } from '@/proxy'

const src = (p: string) => readFileSync(join(process.cwd(), p), 'utf8')

describe('1 · the switch: a read that failed is not an answer', () => {
  /** An admin client whose one read of app_config answers what `next()` says at that moment. */
  function admin(next: () => { data?: unknown; error?: unknown }) {
    let reads = 0
    const client = { from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => { reads++; return { data: null, error: null, ...next() } } }) }) }) }
    return { client: client as never, reads: () => reads }
  }
  const ON = { data: { value: { enabled: true, audience: 'test', cards: true, handshake_first: ['Anthropic/', 'Claude-User'] } } }
  const DOWN = { error: { message: 'upstream timeout' } }

  beforeEach(() => { resetLinkConfigCache(); vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-12-27T12:00:00Z')) })
  afterEach(() => { vi.useRealTimers(); resetLinkConfigCache() })

  it('a fresh isolate whose first read fails answers "off" once — and asks again on the very next request', async () => {
    let answer: { data?: unknown; error?: unknown } = DOWN
    const a = admin(() => answer)
    expect(await loadLinkConfig(a.client)).toEqual({ enabled: false, audience: 'test', cards: false, handshakeFirst: [] })
    // the database is back a moment later: the next request must see the real switch, not a remembered failure
    answer = ON
    expect(await loadLinkConfig(a.client)).toEqual({ enabled: true, audience: 'test', cards: true, handshakeFirst: ['Anthropic/', 'Claude-User'] })
    expect(a.reads()).toBe(2)
  })

  it('a good value is kept for a minute, and outlives a failed re-read', async () => {
    let answer: { data?: unknown; error?: unknown } = ON
    const a = admin(() => answer)
    const good = await loadLinkConfig(a.client)
    expect(good.cards).toBe(true)
    await loadLinkConfig(a.client)
    expect(a.reads()).toBe(1)
    // the minute is over and the re-read fails: the last good value goes on, for another minute
    answer = DOWN
    vi.setSystemTime(new Date('2026-12-27T12:01:01Z'))
    expect(await loadLinkConfig(a.client)).toEqual(good)
    expect(await loadLinkConfig(a.client)).toEqual(good)
    expect(a.reads()).toBe(2)
    vi.setSystemTime(new Date('2026-12-27T12:02:02Z'))
    answer = { data: { value: { enabled: true, audience: 'test', cards: false } } }
    expect((await loadLinkConfig(a.client)).cards).toBe(false)
  })

  it('a missing row is an answer ("off"), and is kept like any other', async () => {
    const a = admin(() => ({ data: null }))
    expect((await loadLinkConfig(a.client)).enabled).toBe(false)
    await loadLinkConfig(a.client)
    expect(a.reads()).toBe(1)
  })

  it('the failure path remembers nothing when there is nothing good to remember', () => {
    const config = src('lib/agentLink/config.ts')
    expect(config).toContain('if (!cache) return LINK_CONFIG_DEFAULTS')
    expect(config).not.toContain('cache?.value ?? LINK_CONFIG_DEFAULTS')
  })
})

describe('2 · the preview script shuts the preview address whatever happens after it asks for it', () => {
  it('the trap is installed before the address is opened, and nothing can exit in between', () => {
    const lines = src('scripts/preview-version.sh').split('\n')
    const trap = lines.findIndex((l) => l.startsWith("trap 'node scripts/worker-preview.mjs off' EXIT"))
    const open = lines.findIndex((l) => l.includes('node scripts/worker-preview.mjs on "$ALIAS"'))
    expect(trap).toBeGreaterThan(0)
    expect(open).toBe(trap + 1)
    // the upload — the last thing that can fail before a preview could be open — comes before both
    expect(lines.findIndex((l) => l.startsWith('wrangler versions upload'))).toBeLessThan(trap)
    // `off` is safe to run when nothing was opened: it sets the same value again and reads nothing else
    const preview = src('scripts/worker-preview.mjs')
    expect(preview).toContain("previews_enabled: cmd === 'on'")
    expect(preview).toContain("if (cmd === 'on') {")
  })
})

describe('3 · the client id in a Basic header comes out whole', () => {
  it('a URL-shaped id put in as it is: the separator is the last colon, and nothing is decoded', () => {
    expect(basicUser('https://app.example/oauth/client.json:')).toBe('https://app.example/oauth/client.json')
    expect(basicUser('https://app.example/oauth/client.json:whatever')).toBe('https://app.example/oauth/client.json')
    expect(basicUser('https://app.example:8443/oauth/client.json:')).toBe('https://app.example:8443/oauth/client.json')
    expect(basicUser('https://app.example/a:b/client.json:')).toBe('https://app.example/a:b/client.json')
    expect(basicUser('HTTPS://app.example/client.json:')).toBe('HTTPS://app.example/client.json')
    // a `%` or a `+` in that URL is part of the id
    expect(basicUser('https://app.example/my%20app/c+d.json:')).toBe('https://app.example/my%20app/c+d.json')
    // no separator at all: the colons are the scheme's and a port's, not a password's
    expect(basicUser('https://app.example/oauth/client.json')).toBe('https://app.example/oauth/client.json')
    expect(basicUser('https://app.example:8443/oauth/client.json')).toBe('https://app.example:8443/oauth/client.json')
    // never the bare scheme — what the first-colon cut used to return
    for (const pair of ['https://chatgpt.com/oauth/client.json:', 'https://claude.ai/oauth/mcp-oauth-client-metadata:x', 'https://a.example/c']) expect(basicUser(pair)).not.toBe('https')
  })

  it('a form-encoded id (RFC 6749 §2.3.1) and a registered id are read as before', () => {
    expect(basicUser('https%3A%2F%2Fapp.example%2Foauth%2Fclient.json:')).toBe('https://app.example/oauth/client.json')
    expect(basicUser('slk_abc123:')).toBe('slk_abc123')
    expect(basicUser('slk_abc123:a:b:c')).toBe('slk_abc123')
    expect(basicUser('my+client:')).toBe('my client')
    expect(basicUser(':secret-only')).toBeNull()
    expect(basicUser('')).toBeNull()
    expect(() => basicUser('%E0%A4%A:')).toThrow()
  })

  it('the token endpoint uses it, inside the try that turns a malformed header into "no id"', () => {
    const route = src('app/api/oauth/token/route.ts')
    expect(route).toMatch(/try \{\s*return basicUser\(atob\(m\[1\]\)\)\s*\} catch \{\s*return null/)
    expect(route).not.toContain(".split(':')[0]")
    expect(route).not.toMatch(/client_secret/)
  })
})

describe('4 · the sentence about listing cards goes only to a client that said it draws views', () => {
  const SESSION = { linkId: 'l', userId: 'u', clientName: 'x', clientHost: 'h', verified: false, scopes: ['stayloop'] }
  const ctx = { sb: null }
  const surface = (opts: { cards?: boolean; drawsViews?: boolean }) => personalSurface({} as never, SESSION, ctx, opts)
  const UI = 'io.modelcontextprotocol/ui'

  it('switch on + declared → the sentence; any other combination → the instructions as they always were', () => {
    expect(surface({ cards: true, drawsViews: true }).instructions).toBe(`${PERSONAL_INSTRUCTIONS} ${CARDS_INSTRUCTION}`)
    for (const opts of [{ cards: true }, { cards: true, drawsViews: false }, { drawsViews: true }, { cards: false, drawsViews: true }, {}]) {
      expect(surface(opts).instructions, JSON.stringify(opts)).toBe(PERSONAL_INSTRUCTIONS)
    }
    expect(PERSONAL_INSTRUCTIONS).not.toMatch(/MCP Apps|listing card/)
  })

  it('what the tools carry does not depend on it: a host that draws finds the view either way', () => {
    const named = (s: { tools: { _meta?: unknown }[] }) => s.tools.filter((t) => t._meta).length
    expect(named(surface({ cards: true }))).toBe(2)
    expect(named(surface({ cards: true, drawsViews: true }))).toBe(2)
    expect(surface({ cards: true }).resources).toHaveLength(1)
  })

  it('the endpoint decides it from the request that is being answered — the two that carry instructions are the two that carry the declaration', async () => {
    const route = src('app/api/mcp/me/route.ts')
    expect(route).toContain('personalSurface(admin, session, { sb }, { cards, drawsViews: said?.ui != null })')
    const init = (capabilities: unknown) => JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities, clientInfo: { name: 'c', version: '0' } } })
    const discover = (capabilities: unknown) => JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'server/discover', params: { _meta: { [MCP_META.protocolVersion]: '2026-07-28', [MCP_META.clientInfo]: { name: 'c', version: '0' }, [MCP_META.clientCapabilities]: capabilities } } })
    const draws = { extensions: { [UI]: { mimeTypes: ['text/html;profile=mcp-app'] } } }
    // what the route computes, then what the caller is told
    const told = async (body: string, modern: boolean) => {
      const s = surface({ cards: true, drawsViews: clientFacts(body)?.ui != null })
      const r = await handleMcpBody(body, ctx, s, modern ? { protocolVersion: '2026-07-28', method: 'server/discover', name: null } : undefined)
      return String(((r.body as JsonRpcResponse).result as { instructions?: string }).instructions)
    }
    for (const [body, modern] of [[init(draws), false], [discover(draws), true]] as const) expect(await told(body, modern)).toContain(CARDS_INSTRUCTION)
    // Muse, Gemini: no extensions at all; a client that declares other extensions; one that declares nothing
    for (const caps of [{}, { extensions: {} }, { extensions: { 'io.example/other': {} } }, { roots: {} }]) {
      expect(await told(init(caps), false), JSON.stringify(caps)).toBe(PERSONAL_INSTRUCTIONS)
      expect(await told(discover(caps), true), JSON.stringify(caps)).toBe(PERSONAL_INSTRUCTIONS)
    }
  })
})

describe('5 · of the OAuth endpoints, only registration and the token endpoint answer other origins', () => {
  const pinned = (p: string) => proxy(new NextRequest(`https://www.stayloop.ai${p}`, { headers: { host: 'www.stayloop.ai' } })).headers.get('access-control-allow-origin')

  it('the consent endpoint is pinned to the site like every other route; the two a browser-based client needs are not', () => {
    for (const p of ['/api/oauth/consent', '/api/oauth/consent/', '/api/oauth/', '/api/oauth/anything-new', '/api/oauth/tokenx', '/api/oauth/registered']) expect(pinned(p), p).toBe('https://www.stayloop.ai')
    for (const p of ['/api/oauth/token', '/api/oauth/register', '/api/oauth/token/', '/mcp', '/api/mcp/me', '/.well-known/oauth-authorization-server']) expect(pinned(p), p).toBeNull()
  })

  it('the consent endpoint itself invites no other origin: no preflight handler, no Access-Control-* on its answers', async () => {
    const route = src('app/api/oauth/consent/route.ts')
    // the code, without the comment lines that describe it
    const code = route.split('\n').filter((l) => !l.trimStart().startsWith('//')).join('\n')
    expect(code).not.toMatch(/export (const|async function|function) OPTIONS/)
    expect(code).not.toMatch(/preflight|OAUTH_HEADERS|Access-Control/)
    expect(route).toContain("import { ownPageJson as oauthJson, signedInUser } from '@/lib/agentLink/http'")
    const res = ownPageJson({ ok: false, error: 'sign_in' }, 401)
    expect(res.status).toBe(401)
    expect([...res.headers.keys()].filter((k) => k.startsWith('access-control'))).toEqual([])
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(await res.json()).toEqual({ ok: false, error: 'sign_in' })
    // registration and the token endpoint still answer any origin
    for (const f of ['app/api/oauth/token/route.ts', 'app/api/oauth/register/route.ts']) expect(src(f), f).toContain('export const OPTIONS = preflight')
    expect(oauthJson({}).headers.get('access-control-allow-origin')).toBe('*')
  })

  it('our own consent page is the only caller, from this origin', () => {
    expect(src('app/oauth/authorize/page.tsx')).toContain("fetch('/api/oauth/consent'")
    const callers = ['app', 'components', 'lib'].flatMap((dir) => walk(dir)).filter((f) => /\.(ts|tsx)$/.test(f) && !f.startsWith('app/api/oauth/consent/') && /['"`][^'"`]*\/api\/oauth\/consent/.test(src(f)))
    expect(callers).toEqual(['app/oauth/authorize/page.tsx'])
  })

  it('the checks against the live site ask for it', () => {
    expect(src('scripts/route-audit.mjs')).toContain("'oauth consent: not opened to other origins'")
    expect(src('scripts/e2e/agent-link-flow.mjs')).toContain("check('…but not the consent endpoint: only our own page calls it'")
  })
})

describe('the end-to-end script asks the live site for 3 and 4 as well', () => {
  const e2e = src('scripts/e2e/agent-link-flow.mjs')
  it('a client that names itself by a URL refreshes with its id in a Basic header, as it is, and nothing in the form', () => {
    expect(e2e).toContain("{ grant_type: 'refresh_token', refresh_token: t.body?.refresh_token ?? '', resource }, { Authorization: `Basic ${Buffer.from(`${c.id}:`).toString('base64')}` }")
    expect(e2e).toContain('its URL-shaped id sent in a Basic header')
  })
  it('the instructions are read four ways: declared and not, in both eras', () => {
    expect(e2e).toContain("check('cards · the instructions mention the cards to a client that declared the views extension — in both eras — and to no other'")
    expect(e2e).toContain("await modern(access, 'server/discover', {}, { caps: DRAWS })")
  })
})

function walk(dir: string): string[] {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { readdirSync } = require('node:fs') as typeof import('node:fs')
  return readdirSync(join(process.cwd(), dir), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? (e.name === 'node_modules' || e.name.startsWith('.') ? [] : walk(`${dir}/${e.name}`)) : [`${dir}/${e.name}`]))
}
