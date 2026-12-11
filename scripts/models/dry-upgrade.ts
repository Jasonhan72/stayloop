// What would the weekly default-model upgrade do right now? Switches nothing and writes nothing — it reads the
// live catalogue and does make the trial calls (a few cents; they show up in ai_usage under slot `test`).
//
//   npx tsx scripts/models/dry-upgrade.ts                       the whole check, one paragraph per slot
//   npx tsx scripts/models/dry-upgrade.ts trial <model id>...   each slot's trial on the models named
//                                                                (no ids = each slot's current default)
//
// Run from the repo root. Keys are read from .env.local into this process and never printed.
// The rules: lib/models/upgradePlan.ts. The job itself: lib/models/autoUpgrade.ts.
import { readFileSync } from 'node:fs'
import { createClient } from '@supabase/supabase-js'

const WANT = new Set(['NEXT_PUBLIC_SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY', 'ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'GEMINI_API_KEY', 'DEEPSEEK_API_KEY', 'MOONSHOT_API_KEY', 'DASHSCOPE_API_KEY', 'ZHIPU_API_KEY'])
for (const line of readFileSync('.env.local', 'utf8').split('\n')) {
  const m = line.match(/^([A-Z0-9_]+)=(.*)$/)
  if (m && WANT.has(m[1])) process.env[m[1]] = m[2].trim().replace(/^"(.*)"$/, '$1')
}

async function main() {
  // Imported after the keys are in the environment: the model modules read them when they load.
  const up = await import('../../lib/models/autoUpgrade')
  const plan = await import('../../lib/models/upgradePlan')
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL, key = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !key) throw new Error('NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY missing from .env.local')
  const admin = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } })

  if (process.argv[2] === 'trial') {
    const cfg = await import('../../lib/modelConfig')
    const trial = await import('../../lib/models/trial')
    const catalog = await cfg.getCatalog()
    const defaults = await cfg.getModels()
    const ids = process.argv.slice(3)
    for (const slot of cfg.MODEL_SLOTS) {
      for (const id of ids.length ? ids : [defaults[slot]]) {
        const def = cfg.findModel(id, catalog)
        if (!def) { console.log(slot.padEnd(10), id.padEnd(24), 'not in the catalogue'); continue }
        const r = await trial.runTrial(slot, def, null)
        console.log(slot.padEnd(10), id.padEnd(24), r.ok ? 'PASS' : 'FAIL', `${r.latencyMs} ms`, r.error || '')
      }
    }
    return
  }

  const started = Date.now()
  const r = await up.runAutoUpgrade(admin, { dryRun: true })
  if (!r.enabled) { console.log('The switch (app_config.model_upgrade) is off: nothing was checked.'); return }
  console.log(r.prices.read ? `Public price table read: it can fill ${r.prices.filled.length} price(s), update ${r.prices.updated.length}${r.prices.updated.length ? ` (${r.prices.updated.join('; ')})` : ''} and date ${r.prices.dated} model(s).` : 'The public price table could not be read: unpriced models are not compared.')
  for (const s of r.slots) {
    console.log(`\n[${s.slot}] mode=${s.mode} result=${s.result}${s.note ? ` note=${s.note}` : ''}`)
    console.log('  ' + plan.outcomeText(s, 'zh', true))
    if (s.baseline) console.log('  baseline', JSON.stringify(s.baseline))
    for (const c of s.candidates) console.log('  candidate', c.id, c.basis, c.verdict, c.priceRatio === undefined ? '' : c.priceRatio.toFixed(3), JSON.stringify(c.pricing ?? null), (c.releasedAt || '').slice(0, 10), c.trial ? JSON.stringify(c.trial) : '', c.slow ? 'SLOW' : '')
  }
  console.log(`\n${Math.round((Date.now() - started) / 1000)} s · nothing was changed`)
}

main().catch((e: unknown) => { console.error('failed:', e instanceof Error ? e.message : e); process.exit(1) })
