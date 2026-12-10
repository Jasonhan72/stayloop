// Before the screening-score slot moves to another model: the same [TEST] screenings scored by the current
// default and by the candidate, several times each, side by side. The weekly upgrade only ever PROPOSES a
// model for this slot (lib/models/upgradePlan.ts) — its trial checks that a model reads documents and
// returns the structure, not that it scores a file the way the old one did. This is the check for that.
//
//   node scripts/models/score-compare.mjs <candidate-model-id> <screening-id> [<screening-id>…]
//   RUNS=3            runs per model per screening (default 3)
//   OUT=/abs/x.json   also write every run in full (synthetic test data only)
//   BASE=http://localhost:3000   score with the code in this checkout instead of the live site (start the dev
//                     server first). For trying a change to the scoring rules before it ships: run it once
//                     against the live site and once against localhost, same model, and read the two side
//                     by side. It still reads and writes the production database, and every run is still a
//                     real model call.
//
// Make the screenings first — a strong file and a weak one:
//   PLAYWRIGHT=… node scripts/e2e/screening-chat-flow.mjs landlord --run
//   PLAYWRIGHT=… node scripts/e2e/screening-chat-flow.mjs landlord --run --weak
//
// How it works, and what it touches:
// - The slot honours an account's own pick (user_model_preferences), so the system default is not changed:
//   the test landlord gets the candidate as its pick for the second half, and loses it at the end.
// - The test landlord gets a two-hour Pro trial, so the free plan's limits (3 screenings a month, 3 runs
//   each) do not cut the comparison short. Both are put back as they were, also when a run fails.
// - Only screenings named [TEST]… that belong to landlord-test@stayloop.ai are accepted.
// - Every run is a real scoring run on production (about ten cents, a minute or so); the stored report of
//   that test screening is replaced by the latest run. Under the Pro trial the court lookups run at the
//   Pro tier for both models alike.
// - The service role key and the session token stay inside this process; nothing secret is printed.
// The same model's own runs differ by a point or two: read a difference against that spread.
import { readFileSync, writeFileSync } from 'node:fs'

const [, , candidate, ...ids] = process.argv
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
if (!candidate || !ids.length || !ids.every((x) => UUID.test(x))) { console.error('usage: node scripts/models/score-compare.mjs <candidate-model-id> <screening-id> [<screening-id>…]'); process.exit(2) }
const RUNS = Math.max(1, Math.min(5, Number(process.env.RUNS) || 3))
const LIVE = process.env.BASE || 'https://www.stayloop.ai'
if (!/^(https:\/\/www\.stayloop\.ai|http:\/\/localhost:\d+)$/.test(LIVE)) { console.error('BASE must be http://localhost:<port> (or left out for the live site).'); process.exit(2) }
const EMAIL = 'landlord-test@stayloop.ai'
const SLOT = 'screening'
const env = Object.fromEntries(readFileSync('.env.local', 'utf8').split('\n').filter((l) => /^[A-Z_]+=/.test(l)).map((l) => { const i = l.indexOf('='); return [l.slice(0, i), l.slice(i + 1).replace(/^"|"$/g, '')] }))
const SB = env.NEXT_PUBLIC_SUPABASE_URL
const SERVICE = { apikey: env.SUPABASE_SERVICE_ROLE_KEY, Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`, 'Content-Type': 'application/json' }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const rest = async (path, init = {}) => {
  const r = await fetch(`${SB}/rest/v1/${path}`, { ...init, headers: { ...SERVICE, ...(init.headers || {}) } })
  const t = await r.text()
  if (!r.ok) throw new Error(`${path.split('?')[0]} → HTTP ${r.status} ${t.slice(0, 160)}`)
  return t ? JSON.parse(t) : null
}

// ── Who, and on what ─────────────────────────────────────────────────────────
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

const current = (await rest(`app_config?select=value&key=eq.models`))[0]?.value?.[SLOT]
const cand = (await rest(`model_catalog?select=id,label,enabled,user_selectable,allowed_slots&id=eq.${encodeURIComponent(candidate)}`))[0]
if (!current) throw new Error('could not read the current default')
if (!cand || !cand.enabled || !cand.user_selectable || !(cand.allowed_slots || []).includes(SLOT)) { console.error(`${candidate} is not a model an account can pick for the screening slot (not in the catalogue, disabled, not user-selectable, or not allowed on the slot).`); process.exit(1) }
if (candidate === current) { console.error(`${candidate} is already the default.`); process.exit(1) }

const lord = (await rest(`landlords?select=id,plan,pro_trial_until&auth_id=eq.${uid}`))[0]
if (!lord) throw new Error('the test landlord has no landlord record')
const screenings = await rest(`screenings?select=id,tenant_name,landlord_id,status&id=in.(${ids.join(',')})`)
for (const id of ids) {
  const s = screenings.find((x) => x.id === id)
  if (!s) { console.error(`${id}: no such screening.`); process.exit(1) }
  if (!String(s.tenant_name || '').startsWith('[TEST]') || ![uid, lord.id].includes(s.landlord_id)) { console.error(`${id}: not a [TEST] screening of ${EMAIL}. Nothing was done.`); process.exit(1) }
}

// ── The two things that are changed for the duration, and put back ───────────
const prefWas = (await rest(`user_model_preferences?select=model_id&user_id=eq.${uid}&slot=eq.${SLOT}`))[0]?.model_id ?? null
const trialWas = lord.pro_trial_until ?? null
let prefNow = prefWas
async function setPref(model) {
  if (model === prefNow) return
  if (model) await rest('user_model_preferences?on_conflict=user_id,slot', { method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=minimal' }, body: JSON.stringify({ user_id: uid, slot: SLOT, model_id: model, updated_at: new Date().toISOString() }) })
  else await rest(`user_model_preferences?user_id=eq.${uid}&slot=eq.${SLOT}`, { method: 'DELETE', headers: { Prefer: 'return=minimal' } })
  prefNow = model
  // The server keeps an account's picks for 30 seconds.
  await sleep(36_000)
}
async function putBack() {
  const problems = []
  try { prefNow = undefined; if (prefWas) await rest('user_model_preferences?on_conflict=user_id,slot', { method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=minimal' }, body: JSON.stringify({ user_id: uid, slot: SLOT, model_id: prefWas, updated_at: new Date().toISOString() }) }); else await rest(`user_model_preferences?user_id=eq.${uid}&slot=eq.${SLOT}`, { method: 'DELETE', headers: { Prefer: 'return=minimal' } }) } catch (e) { problems.push(`the account's model pick: ${e.message}`) }
  try { await rest(`landlords?id=eq.${lord.id}`, { method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ pro_trial_until: trialWas }) }) } catch (e) { problems.push(`the Pro trial date: ${e.message}`) }
  return problems
}

// ── One scoring run ──────────────────────────────────────────────────────────
const rec = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {})
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null)
const DIMS = ['ability_to_pay', 'credit_health', 'rental_history', 'verification']
async function scoreOnce(id, asked) {
  const started = new Date()
  const out = { screening: id, asked, ok: false }
  try {
    const res = await fetch(`${LIVE}/api/screen-score`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify({ screening_id: id }), signal: AbortSignal.timeout(290_000) })
    const data = await res.json().catch(() => ({}))
    out.seconds = Math.round((Date.now() - started.getTime()) / 1000)
    if (!res.ok || typeof data.error === 'string' || typeof data.overall !== 'number') { out.error = data.error || `HTTP ${res.status}`; return out }
  } catch (e) { out.error = e?.message || 'failed'; return out }
  const row = (await rest(`screenings?select=status,ai_score,v3_tier,tier_reason,hard_gates_triggered,red_flags,ai_summary_zh,ai_summary_en,ai_dimension_notes&id=eq.${id}`))[0] || {}
  const v3 = rec(rec(row.ai_dimension_notes)._v3)
  const dims = rec(rec(v3.rubric).dimensions), scores = rec(v3.scores)
  const trail = rec(rec(v3.cross_doc_verification).income_corroboration)
  const anomalies = Array.isArray(rec(v3.coherence_review).anomalies) ? rec(v3.coherence_review).anomalies : []
  // Which model really answered — the usage log, not what was asked for.
  let used = []
  for (let i = 0; i < 6; i++) {
    used = await rest(`ai_usage?select=slot,model,ok,latency_ms,cost_usd&screening_id=eq.${id}&created_at=gte.${encodeURIComponent(started.toISOString())}&slot=in.(screening,coherence,forensics)`)
    if (used.some((u) => u.slot === 'screening')) break
    await sleep(1500)
  }
  const of = (slot) => used.filter((u) => u.slot === slot)
  Object.assign(out, {
    ok: row.status === 'scored',
    overall: num(row.ai_score),
    tier: v3.tier || row.v3_tier || null,
    tier_reason: v3.tier_reason ?? row.tier_reason ?? null,
    gates: Array.isArray(v3.hard_gates_triggered) && v3.hard_gates_triggered.length ? v3.hard_gates_triggered : row.hard_gates_triggered || [],
    red_flags: Array.isArray(v3.red_flags) && v3.red_flags.length ? v3.red_flags : row.red_flags || [],
    dims: Object.fromEntries(DIMS.map((k) => [k, num(dims[k]) ?? num(scores[k])])),
    income: num(v3.effective_monthly_income) ?? num(v3.detected_monthly_income),
    // What the score is computed FROM. The four items are fixed rules over what the model read, so two
    // models differ in the reading: is the income backed by the bank statement, which contradictions.
    income_trail: typeof trail.verdict === 'string' ? trail.verdict : null,
    income_trail_why: typeof trail.detail === 'string' ? trail.detail.slice(0, 300) : null,
    // What the backend compared the amounts on, and the figures the model reported (lib/screening/incomeTrail.ts).
    income_trail_basis: typeof trail.amount_basis === 'string' ? trail.amount_basis : null,
    income_trail_figures: [trail.claimed_monthly, trail.deposits_monthly, trail.stub_gross_monthly].map((n) => (num(n) == null ? '–' : Math.round(n))).join(' / ') + ` / ${trail.stub_net_matches ?? '–'}`,
    rules: (Array.isArray(rec(v3.rubric).hits) ? rec(v3.rubric).hits : []).map((h) => `${h.code}${typeof h.delta === 'number' ? ` ${h.delta > 0 ? '+' : ''}${h.delta}` : ''}`),
    // Did the model transcribe the uploaded credit report, and was it counted? Whether it transcribes a
    // report forensics judged forged varies run to run; the credit item must not (lib/screening/forgedCreditReport.ts).
    credit_file: !v3.credit_report ? 'not transcribed' : rec(v3.credit_report).unreliable === true ? `transcribed, not counted (${rec(v3.credit_report).unreliable_kind || 'unreliable'})` : 'transcribed and counted',
    credit_rules: (Array.isArray(rec(v3.rubric).hits) ? rec(v3.rubric).hits : []).filter((h) => h.dim === 'credit_health').map((h) => h.code),
    gate_cap: num(v3.gate_cap),
    anomalies: anomalies.map((a) => `[${a.severity || '?'}] ${String(a.claim_en || '').slice(0, 220)}`),
    coverage: num(v3.evidence_coverage),
    summary_zh: row.ai_summary_zh || null,
    summary_en: row.ai_summary_en || null,
    scored_by: [...new Set(of('screening').map((u) => u.model))],
    coherence_by: [...new Set(of('coherence').map((u) => u.model))],
    model_calls_failed: used.filter((u) => !u.ok && u.slot !== 'forensics').length,
    forensics_calls_failed: of('forensics').filter((u) => !u.ok).length,
    cost_usd: Math.round(used.filter((u) => u.slot !== 'forensics').reduce((n, u) => n + (Number(u.cost_usd) || 0), 0) * 10000) / 10000,
    score_ms: of('screening').reduce((n, u) => n + (u.latency_ms || 0), 0) || null,
  })
  return out
}

// ── Run ──────────────────────────────────────────────────────────────────────
const runs = []
let problems = []
console.log(`${EMAIL} · ${ids.length} screening(s) × ${RUNS} run(s) × 2 models · current default ${current} · candidate ${candidate} · scored by ${LIVE}`)
try {
  await rest(`landlords?id=eq.${lord.id}`, { method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ pro_trial_until: new Date(Date.now() + 2 * 3600_000).toISOString() }) })
  for (const model of [current, candidate]) {
    await setPref(model === current ? null : model)
    for (const id of ids) {
      for (let i = 0; i < RUNS; i++) {
        const r = await scoreOnce(id, model)
        runs.push(r)
        const wrong = r.ok && !(r.scored_by.length === 1 && r.scored_by[0] === model)
        if (wrong) r.ok = false, (r.error = `scored by ${r.scored_by.join(', ') || 'nothing in the log'}, not ${model}`)
        console.log(`  ${model.padEnd(18)} ${id.slice(0, 8)} #${i + 1}  ${r.ok ? `${r.overall}/100 · ${r.tier} · ${DIMS.map((k) => r.dims[k] ?? '–').join(' / ')} · ${r.seconds}s · $${r.cost_usd}` : `FAILED — ${r.error}`}`)
      }
    }
  }
} finally {
  problems = await putBack()
}

// ── Side by side ─────────────────────────────────────────────────────────────
const mean = (xs, places = 1) => (xs.length ? Math.round((xs.reduce((a, b) => a + b, 0) / xs.length) * 10 ** places) / 10 ** places : null)
const count = (xs) => { const m = new Map(); for (const x of xs) m.set(x, (m.get(x) || 0) + 1); return [...m].map(([k, n]) => `${k}×${n}`).join(', ') || '—' }
for (const id of ids) {
  console.log(`\n── ${id} ──`)
  for (const model of [current, candidate]) {
    const ok = runs.filter((r) => r.screening === id && r.asked === model && r.ok)
    const all = runs.filter((r) => r.screening === id && r.asked === model)
    console.log(`${model}  (${ok.length}/${all.length} runs)`)
    if (!ok.length) continue
    console.log(`  overall   ${ok.map((r) => r.overall).join(', ')}   mean ${mean(ok.map((r) => r.overall))}`)
    console.log(`  tier      ${count(ok.map((r) => r.tier))}`)
    for (const k of DIMS) console.log(`  ${k.padEnd(15)} ${ok.map((r) => r.dims[k] ?? '–').join(', ')}   mean ${mean(ok.map((r) => r.dims[k]).filter((x) => x != null))}`)
    console.log(`  income    ${ok.map((r) => r.income ?? '–').join(', ')}`)
    console.log(`  bank trail ${count(ok.map((r) => r.income_trail || 'none'))}`)
    for (const r of ok) if (r.income_trail_why) console.log(`     · ${r.income_trail} (amounts settled on: ${r.income_trail_basis || 'not reported'}; claimed / deposits / stub gross, monthly / deposits match the stub: ${r.income_trail_figures}): ${r.income_trail_why}`)
    console.log(`  credit file ${count(ok.map((r) => r.credit_file))} · credit rules: ${count(ok.map((r) => r.credit_rules.join('+') || 'none'))}`)
    console.log(`  gates     ${count(ok.flatMap((r) => r.gates))}`)
    console.log(`  red flags ${count(ok.flatMap((r) => r.red_flags))}`)
    console.log(`  anomalies ${ok.map((r) => r.anomalies.length).join(', ')} a run`)
    for (const [claim, n] of [...ok.flatMap((r) => r.anomalies).reduce((m, a) => m.set(a.slice(0, 90), (m.get(a.slice(0, 90)) || 0) + 1), new Map())]) console.log(`     · ×${n} ${claim}`)
    if (ok.some((r) => r.forensics_calls_failed)) console.log(`  forensics calls that failed (its own model, the same for both): ${ok.map((r) => r.forensics_calls_failed).join(', ')}`)
    console.log(`  time      ${mean(ok.map((r) => r.seconds))} s a run · scoring call ${mean(ok.map((r) => r.score_ms).filter(Boolean))} ms · $${mean(ok.map((r) => r.cost_usd), 4)} a run (scoring + coherence)`)
  }
}
if (process.env.OUT) { writeFileSync(process.env.OUT, JSON.stringify({ at: new Date().toISOString(), current, candidate, runs }, null, 1)); console.log(`\nfull results: ${process.env.OUT}`) }
const after = { pref: (await rest(`user_model_preferences?select=model_id&user_id=eq.${uid}&slot=eq.${SLOT}`))[0]?.model_id ?? null, trial: (await rest(`landlords?select=pro_trial_until&id=eq.${lord.id}`))[0]?.pro_trial_until ?? null }
const same = (a, b) => (a === b) || (a && b && Date.parse(a) === Date.parse(b))
if (problems.length || after.pref !== prefWas || !same(after.trial, trialWas)) { console.error(`\nNOT PUT BACK: ${problems.join('; ') || 'the account is not as it was'} — the test landlord's screening model pick should be ${prefWas ?? 'none'} and pro_trial_until ${trialWas ?? 'null'}.`); process.exit(1) }
console.log(`\nThe test landlord is as it was (no model pick of its own: ${prefWas === null}; trial date restored). The system default was never changed.`)
process.exit(runs.some((r) => !r.ok) ? 1 : 0)
