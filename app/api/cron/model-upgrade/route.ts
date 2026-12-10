// POST /api/cron/model-upgrade — the two scheduled halves of the default-model upgrade (x-cron-secret only;
// an admin acts through /api/admin/model-upgrade). See lib/models/autoUpgrade.ts.
//   {"task": "upgrade"}  pg_cron `model-upgrade-weekly`, Mondays 13:55 UTC, after the weekly discovery
//   {"task": "watch"}    pg_cron `model-upgrade-watch`, daily 14:05 UTC
// Anything else is the watch: the harmless half.
import { NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { secretMatches } from '@/lib/cron/secret'
import { emailRollbacks, emailUpgradeSummary, runAutoUpgrade, watchRecentSwitches } from '@/lib/models/autoUpgrade'

export async function POST(req: Request) {
  const secret = process.env.CRON_SECRET
  const given = (req.headers.get('x-cron-secret') || '').trim()
  if (!secret || !given || !(await secretMatches(given, secret))) return NextResponse.json({ error: 'Authentication required' }, { status: 401 })
  let body: { task?: unknown } = {}
  try { body = await req.json() } catch { /* empty body = watch */ }
  const admin = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false, autoRefreshToken: false } })
  if (body.task === 'upgrade') {
    const report = await runAutoUpgrade(admin)
    const emailed = await emailUpgradeSummary(admin, report)
    return NextResponse.json({ ...report, emailed })
  }
  const watch = await watchRecentSwitches(admin)
  const emailed = await emailRollbacks(admin, watch)
  return NextResponse.json({ ...watch, emailed })
}
