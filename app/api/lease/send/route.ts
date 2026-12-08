// /api/lease/send — landlord sends the drafted lease to the tenant for
// online signing. Generates the tenant's capability token (the signing link
// doubles as the tenant's PERMANENT read-only access to the document after
// signing — no account required), emails the invitation, audits the send.
import { underHourlyLimit } from '@/lib/rateLimit'
import { NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { sendLeaseInvitation, type LeaseForSend } from '@/lib/lease/sendLease'
import { leaseHasTerms } from '@/lib/lease/leaseState'


export async function POST(req: Request) {
  const rawAuth = req.headers.get('authorization') || ''
  const authHeader = rawAuth.replace(/[^\x20-\x7E]/g, '').trim()
  if (!authHeader) return NextResponse.json({ error: 'Authentication required' }, { status: 401 })
  const sb = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    { global: { headers: { Authorization: authHeader } }, auth: { persistSession: false, autoRefreshToken: false } },
  )
  const { data: ud, error: ue } = await sb.auth.getUser()
  if (ue || !ud?.user) return NextResponse.json({ error: 'Invalid session' }, { status: 401 })

  let body: { lease_id?: string }
  try { body = await req.json() } catch { return NextResponse.json({ error: 'invalid JSON' }, { status: 400 }) }
  if (!body.lease_id) return NextResponse.json({ error: 'lease_id required' }, { status: 400 })

  // RLS proves the caller can READ the lease — but tenants and household
  // members can read too, so sending additionally requires the caller to be
  // the lease's landlord (review 2026-09-19).
  const { data: lease, error: le } = await sb
    .from('lease_documents')
    .select('id, landlord_id, status, terms, tenant_email, representation_id')
    .eq('id', body.lease_id)
    .maybeSingle()
  if (le || !lease) return NextResponse.json({ error: 'lease not found' }, { status: 404 })
  const { data: mine } = await sb.from('landlords').select('id').eq('auth_id', ud.user.id)
  if (!(mine ?? []).some((l: { id: string }) => l.id === lease.landlord_id)) {
    return NextResponse.json({ error: 'only the landlord can send this lease' }, { status: 403 })
  }
  // 代客发布 (2026-12-08): a lease on a listing an agent published for a landlord is the agent's draft.
  // It is never sent for signature from the agent's account — the landlord signs it in person
  // (the database refuses too: trigger guard_lease_representation).
  if ((lease as { representation_id?: string | null }).representation_id) {
    return NextResponse.json({ error: 'represented_lease_is_draft_only', detail: 'a lease on a listing published for a landlord client is a draft: the landlord signs it, not the agent' }, { status: 409 })
  }
  // Imported / quick-entered records (status imported / active / ended) are not in the signing
  // flow: sending one only minted a token for nothing to sign (sweep 2026-10-01).
  if (!leaseHasTerms(lease.terms)) {
    return NextResponse.json({ error: 'lease_no_terms', detail: 'only a drafted lease with full terms can be sent for signing' }, { status: 409 })
  }
  if (!['draft', 'sent'].includes(String(lease.status))) {
    return NextResponse.json({ error: 'lease_not_sendable', detail: 'this lease is no longer waiting to be sent (signed or ended)' }, { status: 409 })
  }
  if (!(await underHourlyLimit(`mail:lease-send:${ud.user.id}`, 10, false))) {
    return NextResponse.json({ error: 'hourly send limit reached' }, { status: 429, headers: { 'Retry-After': '3600' } })
  }

  // sign_token is not client-readable (site test 2026-10-17, T6-D2): the full row comes from service role.
  const adminSb = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false, autoRefreshToken: false } })
  const { data: full } = await adminSb
    .from('lease_documents')
    .select('id, landlord_id, form_type, status, terms, tenant_name, tenant_email, unit_label, sign_token, sent_at, landlord_signature, tenant_signature')
    .eq('id', lease.id)
    .maybeSingle()
  if (!full) return NextResponse.json({ error: 'lease not found' }, { status: 404 })
  const sent = await sendLeaseInvitation(adminSb, full as LeaseForSend, ud.user.id)
  if (!sent.ok) return NextResponse.json({ error: sent.error }, { status: sent.status })
  return NextResponse.json({ ok: true, sent_to: lease.tenant_email })
}
