// Before the turn slot's default model is changed: the same questions to the assistant, under the test
// landlord, on the site default and on each model named — as that account's own pick, so the default itself
// is never touched.
//
//   node scripts/models/turn-compare.mjs gemini-4-hydrogen [more model ids…]
//
//   BASE=http://localhost:3000   ask the local build instead of the live site (start the preview first; the
//                                database and the model calls are the live ones either way)
//   RUNS=3                       how many times each question is asked per model (1–8, default 2)
//   QS=late_rent,entry_note      only these questions (keys below)
//   SKIP_DEFAULT=1               leave out the pass on the site default
//   OUT=/path/replies.json       every reply in full, to read side by side
//
// What it prints: time to the first streamed word, time to the finished turn, which model actually answered
// (a turn the configured model wrote outside the JSON contract is answered again — app/api/agent/turn/route.ts,
// the 「reformat」 and 「retry」 steps — and shows here as no first word, a long total, or another model's
// name), reply length, and whether the two rent-increase answers carry the guideline figure.
//
// What it changes: the test landlord's own model pick for the turn slot, for the duration; it is put back at
// the end, also when a call fails. Every turn is a real, billed model call (about a cent) recorded in
// ai_usage under the test landlord. Sign-in is a one-time link minted with the service role key, which is
// read from .env.local into this process and never printed.
//
// It cannot tell which model is 「smarter」: five questions show speed, format and obvious mistakes. Read OUT.
import { readFileSync, writeFileSync } from 'node:fs'

const LIVE = process.env.BASE || 'https://www.stayloop.ai'
if (!/^(https:\/\/www\.stayloop\.ai|http:\/\/localhost:\d+)$/.test(LIVE)) { console.error('BASE must be http://localhost:<port> (or left out for the live site).'); process.exit(2) }
const EMAIL = 'landlord-test@stayloop.ai'
const SLOT = 'turn'
const RUNS = Math.max(1, Math.min(8, Number(process.env.RUNS) || 2))
const OUT = process.env.OUT
const picks = process.argv.slice(2)
if (!picks.length && process.env.SKIP_DEFAULT) { console.error('Nothing to ask: name at least one model, or drop SKIP_DEFAULT.'); process.exit(2) }
const env = Object.fromEntries(readFileSync('.env.local', 'utf8').split('\n').filter((l) => /^[A-Z_]+=/.test(l)).map((l) => { const i = l.indexOf('='); return [l.slice(0, i), l.slice(i + 1).replace(/^"|"$/g, '')] }))
const SB = env.NEXT_PUBLIC_SUPABASE_URL
const SERVICE = { apikey: env.SUPABASE_SERVICE_ROLE_KEY, Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`, 'Content-Type': 'application/json' }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const rest = async (path, init = {}) => {
  const r = await fetch(`${SB}/rest/v1/${path}`, { ...init, headers: { ...SERVICE, ...(init.headers || {}) } })
  const t = await r.text()
  if (!r.ok) throw new Error(`${path.split('?')[0]} -> HTTP ${r.status} ${t.slice(0, 160)}`)
  return t ? JSON.parse(t) : null
}

// A landlord's ordinary questions: a rule with retrieved passages, a figure, a void clause, a draft, English.
const QUESTIONS = [
  { key: 'late_rent', lang: 'zh', text: '租客这个月的房租晚了 5 天还没交，我现在能做什么？最早什么时候可以发 N4？' },
  { key: 'increase', lang: 'zh', text: '我的房子现在月租 2400，2027 年最多能涨到多少？要提前多久通知？', expect: /2[,，]?445/ },
  { key: 'increase2', lang: 'zh', text: '房租明年能加多少？现在是 2000。', expect: /1\.9\s*%|2[,，]?038/ },
  { key: 'pets', lang: 'zh', text: '租约里写了不许养宠物，租客现在养了一只猫，我能因此让他搬走吗？' },
  { key: 'entry_note', lang: 'zh', text: '帮我写一段给租客的消息：下周二上午 10 点水管师傅要进屋修厨房水龙头。', expect: /24/ },
  { key: 'prepay_en', lang: 'en', text: 'An applicant has no Canadian credit history. Can I require six months of rent up front instead?' },
]
const ONLY = (process.env.QS || '').split(',').filter(Boolean)
if (ONLY.length) for (let i = QUESTIONS.length - 1; i >= 0; i--) if (!ONLY.includes(QUESTIONS[i].key)) QUESTIONS.splice(i, 1)
if (!QUESTIONS.length) { console.error(`QS names no question. Keys: late_rent, increase, increase2, pets, entry_note, prepay_en.`); process.exit(2) }
const WORKFLOW = { workflow_type: '', workflow_id: null, current_stage: '', completed_steps: [], status: 'active' }

const link = await (async () => {
  const r = await fetch(`${SB}/auth/v1/admin/generate_link`, { method: 'POST', headers: SERVICE, body: JSON.stringify({ type: 'magiclink', email: EMAIL }) })
  const j = await r.json()
  const action = j.action_link || j.properties?.action_link
  if (!action) throw new Error('no sign-in link came back')
  return { uid: j.id || j.user?.id, action }
})()
const token = await (async () => {
  const r = await fetch(link.action, { redirect: 'manual' })
  const m = /[#&]access_token=([^&]+)/.exec(r.headers.get('location') || '')
  if (!m) throw new Error('the sign-in link did not return a session')
  return decodeURIComponent(m[1])
})()
const uid = link.uid

const current = (await rest('app_config?select=value&key=eq.models'))[0]?.value?.[SLOT]
if (!current) throw new Error('could not read the current default')
for (const id of picks) {
  const c = (await rest(`model_catalog?select=id,enabled,user_selectable,allowed_slots&id=eq.${encodeURIComponent(id)}`))[0]
  if (!c || !c.enabled || !c.user_selectable || !(c.allowed_slots || []).includes(SLOT)) { console.error(`${id} is not a model an account can pick for the turn slot (not in the catalogue, disabled, not user-selectable, or not allowed on the slot).`); process.exit(1) }
}

// ── The one thing that is changed for the duration, and put back ─────────────
const prefWas = (await rest(`user_model_preferences?select=model_id&user_id=eq.${uid}&slot=eq.${SLOT}`))[0]?.model_id ?? null
let prefNow = prefWas
async function setPref(model) {
  if (model === prefNow) return
  if (model) await rest('user_model_preferences?on_conflict=user_id,slot', { method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=minimal' }, body: JSON.stringify({ user_id: uid, slot: SLOT, model_id: model, updated_at: new Date().toISOString() }) })
  else await rest(`user_model_preferences?user_id=eq.${uid}&slot=eq.${SLOT}`, { method: 'DELETE', headers: { Prefer: 'return=minimal' } })
  prefNow = model
}
// The server keeps an account's picks for 30 seconds — also before the first pass, in case a run just ended.
const settle = () => sleep(36_000)

async function ask(q) {
  const started = Date.now()
  const out = { first_ms: null, total_ms: null, model: null, reply: '', error: null, events: 0 }
  try {
    const res = await fetch(`${LIVE}/api/agent/turn`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ role: 'landlord', agentName: 'Luna', message: q.text, memories: [], workflow: WORKFLOW, history: [], lang: q.lang, stream: true }),
    })
    if (!res.ok) { out.error = `http ${res.status} ${(await res.text()).slice(0, 160)}`; out.total_ms = Date.now() - started; return out }
    const reader = res.body.getReader()
    const dec = new TextDecoder()
    let buf = ''
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      buf += dec.decode(value, { stream: true })
      let nl
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim()
        buf = buf.slice(nl + 1)
        if (!line) continue
        let e
        try { e = JSON.parse(line) } catch { continue }
        if (e.t === 'd' || e.t === 'r') { out.events++; if (out.first_ms === null) out.first_ms = Date.now() - started }
        if (e.t === 'final') {
          const p = e.payload || {}
          if (p.error) out.error = String(p.error).slice(0, 200)
          out.model = p.model_used || null
          out.reply = typeof p.reply === 'string' ? p.reply : ''
        }
      }
    }
  } catch (e) { out.error = String(e && e.message ? e.message : e).slice(0, 200) }
  out.total_ms = Date.now() - started
  return out
}

const rows = []
let failed = null
try {
  for (const pick of [...(process.env.SKIP_DEFAULT ? [] : [null]), ...picks]) {
    await setPref(pick)
    await settle()
    const asked = pick || current
    console.log(`\n== ${asked}${pick ? '' : ' (site default)'}`)
    for (let run = 1; run <= RUNS; run++) {
      for (const q of QUESTIONS) {
        const r = await ask(q)
        const hit = q.expect ? (q.expect.test(r.reply) ? 'expect:yes' : 'expect:NO') : ''
        rows.push({ asked, run, q: q.key, ...r, expect: hit })
        console.log(`${q.key.padEnd(11)} run${run} first ${String(r.first_ms ?? '-').padStart(6)} ms  total ${String(r.total_ms).padStart(6)} ms  ${String(r.reply.length).padStart(5)} chars  answered by ${r.model || '-'} ${hit} ${r.error ? 'ERROR ' + r.error : ''}`)
      }
    }
  }
} catch (e) { failed = e }
finally {
  try { prefNow = undefined; if (prefWas) await rest('user_model_preferences?on_conflict=user_id,slot', { method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=minimal' }, body: JSON.stringify({ user_id: uid, slot: SLOT, model_id: prefWas, updated_at: new Date().toISOString() }) }); else await rest(`user_model_preferences?user_id=eq.${uid}&slot=eq.${SLOT}`, { method: 'DELETE', headers: { Prefer: 'return=minimal' } }) } catch (e) { console.error('NOT PUT BACK:', e.message) }
  const after = (await rest(`user_model_preferences?select=model_id&user_id=eq.${uid}&slot=eq.${SLOT}`))[0]?.model_id ?? null
  console.log(`\npick put back: ${after === prefWas ? 'yes' : 'NO — the test landlord still has a model pick for the turn slot; remove it in /settings/models'} (was ${prefWas ?? 'none'}, is ${after ?? 'none'})`)
  if (OUT) writeFileSync(OUT, JSON.stringify(rows, null, 1))
}
if (failed) { console.error('failed:', failed.message); process.exit(1) }

const med = (a) => { const s = a.filter((x) => typeof x === 'number').sort((x, y) => x - y); return s.length ? s[Math.floor((s.length - 1) / 2)] : null }
console.log('\nsummary (median over all questions and runs)')
for (const asked of [...new Set(rows.map((r) => r.asked))]) {
  const mine = rows.filter((r) => r.asked === asked)
  console.log(`${asked.padEnd(26)} first ${med(mine.map((r) => r.first_ms))} ms  total ${med(mine.map((r) => r.total_ms))} ms  chars ${med(mine.map((r) => r.reply.length))}  errors ${mine.filter((r) => r.error).length}/${mine.length}  no streamed draft ${mine.filter((r) => r.first_ms === null).length}  answered by another model ${mine.filter((r) => r.model && r.model !== asked).length}  expect misses ${mine.filter((r) => r.expect === 'expect:NO').length}`)
}
console.log('DONE')
