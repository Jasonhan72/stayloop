// The Worker's preview addresses: on, off, or what they are now.
//
//   node scripts/worker-preview.mjs status
//   node scripts/worker-preview.mjs on <alias>     → prints https://<alias>-stayloop-web.<subdomain>.workers.dev
//   node scripts/worker-preview.mjs off
//
// A version uploaded with `wrangler versions upload --preview-alias <alias>` takes no traffic and is
// reachable only at its preview address — and only while the Worker's `previews_enabled` is on
// (wrangler.jsonc keeps `preview_urls: false`; that is a Worker-level setting, an upload does not change
// it). This turns it on for the length of a check and off again. The zone routes are not touched.
// Leave it OFF: a preview address does not go through the zone's rules.
//
// The API token is read from .env.local in this process and never printed.
import { readFileSync } from 'node:fs'

const env = Object.fromEntries(readFileSync('.env.local', 'utf8').split('\n').filter((l) => /^[A-Z_]+=/.test(l)).map((l) => { const i = l.indexOf('='); return [l.slice(0, i), l.slice(i + 1).replace(/^"|"$/g, '')] }))
const [cmd, alias] = process.argv.slice(2)
if (!['status', 'on', 'off'].includes(cmd) || (cmd === 'on' && !/^[a-z][a-z0-9-]{0,30}$/.test(alias ?? ''))) {
  console.error('usage: node scripts/worker-preview.mjs status | on <alias> | off')
  process.exit(2)
}
const H = { Authorization: `Bearer ${env.CLOUDFLARE_API_TOKEN}`, 'Content-Type': 'application/json' }
const api = `https://api.cloudflare.com/client/v4/accounts/${env.CLOUDFLARE_ACCOUNT_ID}/workers`
const read = async (res) => { try { return await res.json() } catch { return null } }
const now = await read(await fetch(`${api}/scripts/stayloop-web/subdomain`, { headers: H }))
if (!now?.success) { console.error('could not read the setting:', JSON.stringify(now?.errors ?? null)); process.exit(1) }
if (cmd === 'status') { console.log(JSON.stringify(now.result)); process.exit(0) }
// `enabled` is the workers.dev door of the Worker itself: it stays shut either way
const set = await fetch(`${api}/scripts/stayloop-web/subdomain`, { method: 'POST', headers: H, body: JSON.stringify({ enabled: false, previews_enabled: cmd === 'on' }) })
const after = await read(set)
if (!after?.success) { console.error('could not change the setting:', set.status, JSON.stringify(after?.errors ?? null)); process.exit(1) }
console.error(`previews_enabled: ${now.result.previews_enabled} → ${after.result.previews_enabled}`)
if (cmd === 'on') {
  const sub = (await read(await fetch(`${api}/subdomain`, { headers: H })))?.result?.subdomain
  if (!sub) { console.error('could not read the workers.dev subdomain'); process.exit(1) }
  console.log(`https://${alias}-stayloop-web.${sub}.workers.dev`)
}
