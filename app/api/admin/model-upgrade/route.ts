// POST /api/admin/model-upgrade — what an admin does on /admin/models about the weekly default-model
// upgrade (lib/models/autoUpgrade.ts). Admin JWT only; every write goes through the same functions the
// scheduled job uses.
//   { action: 'check' }        run the whole check now and report it — nothing is switched or written
//                              (it does make the trial calls, a few cents)
//   { action: 'run' }          the weekly run, now: switches what an `auto` slot may switch, files proposals
//   { action: 'apply', id }    accept a proposal
//   { action: 'dismiss', id }  decline a proposal (that model is not offered for that slot again)
//   { action: 'revert', id }   take a switch back (that model is not tried on that slot again)
import { NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { applyProposal, dismissProposal, revertChange, runAutoUpgrade } from '@/lib/models/autoUpgrade'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export async function POST(req: Request) {
  const authHeader = (req.headers.get('authorization') || '').replace(/[^\x20-\x7E]/g, '').trim()
  if (!authHeader) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })
  const sb = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, { global: { headers: { Authorization: authHeader } }, auth: { persistSession: false, autoRefreshToken: false } })
  const { data: ud, error: ue } = await sb.auth.getUser()
  if (ue || !ud?.user) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })
  const { data: isAdmin } = await sb.rpc('is_stayloop_admin')
  if (!isAdmin) return NextResponse.json({ error: 'forbidden' }, { status: 403 })

  let body: { action?: unknown; id?: unknown } = {}
  try { body = await req.json() } catch { /* empty */ }
  const admin = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false, autoRefreshToken: false } })

  if (body.action === 'check' || body.action === 'run') {
    return NextResponse.json(await runAutoUpgrade(admin, { dryRun: body.action === 'check', actorId: ud.user.id }))
  }
  const id = typeof body.id === 'string' && UUID.test(body.id) ? body.id : ''
  if (!id) return NextResponse.json({ error: 'id required' }, { status: 400 })
  const r =
    body.action === 'apply' ? await applyProposal(admin, id, ud.user.id)
    : body.action === 'dismiss' ? await dismissProposal(admin, id, ud.user.id)
    : body.action === 'revert' ? await revertChange(admin, id, ud.user.id, 'admin')
    : null
  if (!r) return NextResponse.json({ error: 'unknown action' }, { status: 400 })
  return NextResponse.json(r, { status: r.ok ? 200 : r.error === 'not_found' ? 404 : 409 })
}
