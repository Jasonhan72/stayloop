// What the Worker's own request log says about a personal agent trying to connect: one line per
// request to the MCP endpoint, the OAuth endpoints and the discovery documents — time, method, host
// and path, status, and the few headers that tell the client's generation apart (the protocol version
// it sent, the method header of a no-handshake request, its user agent).
//
// Under a request to the personal endpoint comes the line the endpoint itself wrote about the client
// (lib/mcp/clientSaid.ts): which era it spoke, the tool or view it named, the client's own name, the
// capability names it declared and whether it said it draws views, and how many listing cards rode
// on the answer. `?` = that request did not say (a handshake client introduces itself once, in
// `initialize`); `-` = said, and empty.
//
// This is the first place to look when someone says "it would not connect": the database only knows
// about a connection once consent was given, and only records tool calls — whether the client found
// the metadata, which revision it speaks and where it stopped is only here.
//
//   node scripts/mcp-request-log.mjs            the last 20 minutes
//   node scripts/mcp-request-log.mjs 120        the last 120 minutes (the log keeps a few days)
//
// Reads the Cloudflare token from .env.local in-process (run it from the repository root). Prints no
// token, no query string (they carry OAuth state and codes) and no address of the person connecting.
import { readFileSync } from 'node:fs'

const env = Object.fromEntries(readFileSync('.env.local', 'utf8').split('\n').filter((l) => /^[A-Z_]+=/.test(l)).map((l) => { const i = l.indexOf('='); return [l.slice(0, i), l.slice(i + 1).replace(/^"|"$/g, '')] }))
const minutes = Math.max(1, Number(process.argv[2]) || 20)
const to = Date.now()
const from = to - minutes * 60_000
const SHOWN_HEADERS = ['mcp-protocol-version', 'mcp-method', 'mcp-name', 'user-agent', 'origin']

const query = (queryId, filter) => fetch(`https://api.cloudflare.com/client/v4/accounts/${env.CLOUDFLARE_ACCOUNT_ID}/workers/observability/telemetry/query`, {
  method: 'POST',
  headers: { Authorization: `Bearer ${env.CLOUDFLARE_API_TOKEN}`, 'Content-Type': 'application/json' },
  body: JSON.stringify({
    queryId,
    timeframe: { from, to },
    view: 'events',
    limit: 500,
    dry: false,
    parameters: {
      datasets: ['cloudflare-workers'],
      filters: [{ key: '$metadata.service', operation: 'eq', type: 'string', value: 'stayloop-web' }, filter],
      calculations: [],
      groupBys: [],
      havings: [],
    },
  }),
}).then(async (res) => ({ res, out: await res.json().catch(() => null) }))

// two questions to the same log: the requests, and the lines the endpoint wrote about who was asking
const [{ res, out }, said] = await Promise.all([
  query('mcp-request-log', { key: '$workers.event.request.url', operation: 'regex', type: 'string', value: '/(mcp|api/mcp|api/oauth|oauth/authorize|\\.well-known/oauth)' }),
  query('mcp-client-lines', { key: '$metadata.message', operation: 'includes', type: 'string', value: 'mcp-client era=' }),
])
if (!res.ok || !out?.success) {
  console.log('the log query was refused:', res.status, JSON.stringify(out?.errors ?? out)?.slice(0, 600))
  process.exit(1)
}
// a request and what it logged share a request id; a line whose request is not on the page is shown at the end
const requestOf = (e) => e.$metadata?.requestId ?? e.$workers?.requestId ?? null
const lineOf = (e) => { const m = String(e.$metadata?.message ?? e.source?.message ?? ''); const i = m.indexOf('mcp-client era='); return i < 0 ? null : m.slice(i + 'mcp-client '.length, i + 600).replace(/[\r\n]+/g, ' ') }
const lines = new Map()
if (said.res.ok && said.out?.success) {
  for (const e of said.out.result?.events?.events ?? []) {
    const line = lineOf(e)
    if (line) lines.set(requestOf(e) ?? `? ${e.timestamp}`, { line, at: e.timestamp })
  }
} else console.log('(the lines about the clients could not be read:', said.res.status, JSON.stringify(said.out?.errors ?? said.out)?.slice(0, 300) + ')\n')

const time = (ms) => new Date(ms).toLocaleTimeString('en-CA', { timeZone: 'America/Toronto', hour12: false })
const events = (out.result?.events?.events ?? []).sort((a, b) => a.timestamp - b.timestamp)
const seen = new Set()
let shown = 0
for (const e of events) {
  const w = e.$workers ?? {}
  const rq = w.event?.request ?? {}
  // a line the Worker wrote carries its request too; the request itself is the `cf-worker-event` entry
  if (!rq.url || e.$metadata?.type === 'cf-worker') continue
  const key = requestOf(e) ?? `${e.timestamp} ${rq.url}`
  if (seen.has(key)) continue
  seen.add(key)
  const u = new URL(rq.url)
  const h = rq.headers ?? {}
  const told = SHOWN_HEADERS.filter((k) => h[k]).map((k) => `${k}=${String(h[k]).slice(0, 60)}`).join(' · ')
  console.log(`${time(e.timestamp)}  ${String(rq.method).padEnd(7)} ${u.host}${u.pathname}  → ${w.event?.response?.status ?? '?'}${told ? '   [' + told + ']' : ''}`)
  const about = lines.get(requestOf(e))
  if (about) { console.log(`            ${about.line}`); lines.delete(requestOf(e)) }
  shown++
}
if (lines.size) {
  console.log('\nlines whose request is not listed above:')
  for (const { line, at } of [...lines.values()].sort((a, b) => a.at - b.at)) console.log(`${time(at)}  ${line}`)
}
console.log(`\n${shown} request(s) in the last ${minutes} min (Toronto time)`)
