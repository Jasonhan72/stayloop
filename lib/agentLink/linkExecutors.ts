// 个人 agent 的连接 · 「做」: the executors that exist only for a connected agent's cards.
//
// Filing a repair request and sending a rent-due reminder already had executors (the account's own
// AI Agent proposes those). Posting into a conversation, recording a rent period and confirming
// one the other side recorded did not — in Stayloop a person does those by hand on the page. These
// run the same writes the page makes, as the account, through agent_link_act:
//   · a message goes where the STORED conversation says and as whoever party_for() says the
//     account is in it; a conversation the account is no party to cannot be written to
//   · a rent period is recorded by mark_rent_paid — the only way a period is ever recorded —
//     with its own membership and date rules
//   · a recorded period is confirmed by confirm_rent_payment — the only way one is ever
//     confirmed — which refuses the person who recorded it (第四期, 2026-12-04)
// They run only for a card that carries the connection it was confirmed through; that key is
// written by agent_link_act in the same transaction that approves the card.
//
// The route file cannot export its plumbing (a Route Handler exports handlers only), so it hands
// it over as `kit`.
import type { SupabaseClient } from '@supabase/supabase-js'
import { NextResponse } from 'next/server'
import { notifyThreadParties, postSystemMessage, type ThreadRow } from '@/lib/threads/server'

type Obj = Record<string, unknown>
/** `facts`: what a sheet is written from when the action has no text of its own (lib/agentLink/repairLink.ts); the fingerprint covers it. */
export type ExecPreview = { subject: string; body: string; to: string | null; facts?: Obj }
export type ExecKit = {
  claim: () => Promise<boolean>
  release: (error?: string) => Promise<void>
  lostClaim: () => Promise<NextResponse>
  expire: (result: { reason: string } & Obj) => Promise<NextResponse>
  finalize: (auditAction: string, executionResult: Obj, auditMetadata: Obj) => Promise<NextResponse>
  preview: (p: ExecPreview) => NextResponse
}
export type LinkCard = { id: string; role?: string | null; metadata: Obj | null }

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/
/** Longest message a conversation takes (postSystemMessage cuts at this; nothing may be cut silently). */
export const THREAD_MESSAGE_MAX = 4000
const refuse = (reason: string, status: number) => NextResponse.json({ executed: false, reason }, { status })

/** The connection a card was confirmed through, or null for every other card. */
export function cardLink(metadata: unknown): { link_id: string; name: string } | null {
  const l = (metadata && typeof metadata === 'object' ? (metadata as Obj).agent_link : null) as Obj | null | undefined
  if (!l || typeof l !== 'object' || typeof l.link_id !== 'string' || !UUID_RE.test(l.link_id)) return null
  return { link_id: l.link_id, name: typeof l.name === 'string' && l.name.trim() ? l.name.trim().slice(0, 80) : 'agent' }
}

/** What the audit row carries about it (and nothing when the card was the person's own). */
export function auditVia(metadata: unknown): { via_agent_link?: { link_id: string; name: string } } {
  const l = cardLink(metadata)
  return l ? { via_agent_link: l } : {}
}

/** Exactly what recording a period means, as one line — the sheet's fingerprint covers it. */
export function rentRecordLine(leaseId: string, due: string, paidOn: string, amount: number | null): string {
  return `lease=${leaseId}; due=${due}; paid_on=${paidOn}; recorded_as=${paidOn <= due ? 'paid' : 'late'}; amount=${amount ?? 'unknown'}`
}

const PARTY_LABEL: Record<string, { zh: string; en: string }> = {
  tenant: { zh: '租客', en: 'Tenant' }, landlord: { zh: '房东', en: 'Landlord' }, member: { zh: '用户', en: 'Member' },
}
/** The parties a connection may speak as. A provider's or a broker's conversations are answered in Stayloop. */
export const LINK_THREAD_PARTIES = ['tenant', 'landlord', 'member'] as const

async function actAs(admin: SupabaseClient, userId: string, linkId: string, call: string, args: Obj): Promise<{ data: Obj | null; error: string | null }> {
  const { data, error } = await admin.rpc('agent_link_act', { p_user: userId, p_link: linkId, p_call: call, p_args: args })
  if (error) return { data: null, error: error.message || 'failed' }
  return { data: (data && typeof data === 'object' ? data : null) as Obj | null, error: null }
}

// ---------------------------------------------------------------------------
// thread_message — metadata: { body, reply_thread_id | household_id }
// ---------------------------------------------------------------------------
export async function executeThreadMessage(admin: SupabaseClient, userId: string, callerEmail: string | null, action: LinkCard, preview: boolean, kit: ExecKit): Promise<NextResponse> {
  const m = action.metadata || {}
  const link = cardLink(m)
  if (!link) return preview ? NextResponse.json({ preview: null, reason: 'no_executor_for_type' }) : kit.expire({ reason: 'no_executor_for_type' })
  const body = typeof m.body === 'string' ? m.body : ''
  if (!body.trim()) return refuse('message body is empty', 422)
  if (body.length > THREAD_MESSAGE_MAX) return refuse('message too long', 422)
  const threadId = typeof m.reply_thread_id === 'string' && UUID_RE.test(m.reply_thread_id) ? m.reply_thread_id : null
  const tenancyId = typeof m.household_id === 'string' && UUID_RE.test(m.household_id) ? m.household_id : null
  if (!threadId && !tenancyId) return refuse('no conversation named', 422)

  // Where it goes and as whom — from the stored conversation, as the account. A dry run opens nothing.
  const where = await actAs(admin, userId, link.link_id, 'thread', threadId ? { thread_id: threadId } : { tenancy_id: tenancyId, open: !preview })
  if (where.error) return refuse(/not_a_party|not_found/.test(where.error) ? 'not_a_party' : 'thread unavailable', /not_a_party|not_found/.test(where.error) ? 403 : 500)
  const party = typeof where.data?.party === 'string' ? where.data.party : null
  if (!party) return refuse('not_a_party', 403)
  if (!(LINK_THREAD_PARTIES as readonly string[]).includes(party)) return refuse('not_a_link_party', 403)
  if (preview) return kit.preview({ subject: '', body, to: null })

  const thread = (where.data?.thread ?? null) as ThreadRow | null
  if (!thread?.id) return refuse('thread unavailable', 500)
  if (!(await kit.claim())) return kit.lostClaim()
  const label = typeof where.data?.label === 'string' ? where.data.label : null
  const actingRole = party === 'tenant' || party === 'landlord' ? party : (action.role === 'tenant' || action.role === 'landlord' ? action.role : null)
  const msgId = await postSystemMessage(admin, thread.id, {
    kind: 'message', channel: 'app', senderId: userId, senderKind: party as 'tenant' | 'landlord' | 'member', actingRole, senderLabel: label, body,
    meta: { via: 'agent_link', agent: link.name, link_id: link.link_id, action_id: action.id },
  })
  if (!msgId) {
    await kit.release('message insert failed')
    return refuse('message insert failed', 500)
  }
  // announced the way the page announces a message the person typed: name（role）, relay address, no private email
  const role = PARTY_LABEL[party] ?? PARTY_LABEL.member
  await notifyThreadParties(admin, thread, {
    messageId: msgId, exceptUserId: userId, exceptEmail: callerEmail, preview: body.slice(0, 120), body,
    senderLabel: label ? `${label}（${role.zh}） / ${label} (${role.en})` : `${role.zh} / ${role.en}`,
  })
  const shown = thread.title ? `对话「${thread.title}」` : '对话'
  return kit.finalize('executed_thread_message',
    { ok: true, kind: 'thread', thread_id: thread.id, message_id: msgId, sent_to: shown },
    { sent_to: shown, message_thread_id: thread.id, message_id: msgId, household_id: thread.household_id ?? tenancyId ?? null })
}

// ---------------------------------------------------------------------------
// record_rent — metadata: { lease_id, household_id, due_date, paid_on, amount }
// ---------------------------------------------------------------------------
export async function executeRecordRent(admin: SupabaseClient, userId: string, action: LinkCard, preview: boolean, kit: ExecKit): Promise<NextResponse> {
  const m = action.metadata || {}
  const link = cardLink(m)
  if (!link) return preview ? NextResponse.json({ preview: null, reason: 'no_executor_for_type' }) : kit.expire({ reason: 'no_executor_for_type' })
  const leaseId = typeof m.lease_id === 'string' && UUID_RE.test(m.lease_id) ? m.lease_id : null
  const due = typeof m.due_date === 'string' && DAY_RE.test(m.due_date) ? m.due_date : null
  const paidOn = typeof m.paid_on === 'string' && DAY_RE.test(m.paid_on) ? m.paid_on : null
  if (!leaseId || !due) return refuse('card has no rent period', 422)
  // A record cannot be taken back: the day it was paid is never assumed.
  if (!paidOn) return refuse('paid_on_required', 422)

  // The account must be in the tenancy this lease runs, in the role the card was made in.
  const mine = await actAs(admin, userId, link.link_id, 'rent_check', { lease_id: leaseId })
  if (mine.error) return refuse('tenancy unavailable', 500)
  const memberRole = typeof mine.data?.my_role === 'string' ? mine.data.my_role : null
  if (!mine.data || !memberRole) return refuse('not_a_member', 403)
  const asLandlord = memberRole === 'landlord' || memberRole === 'property_manager'
  if ((action.role === 'landlord') !== asLandlord) return refuse('not_a_member', 403)

  // The period must still be unrecorded (the other party, or the person on the page, may have got there first).
  const { data: rows } = await admin.from('rent_payments').select('status, paid_at, amount').eq('lease_id', leaseId).eq('due_date', due)
  const recorded = ((rows ?? []) as { status: string | null; paid_at: string | null }[]).some((p) => p.status === 'paid' || p.status === 'late' || !!p.paid_at)
  if (recorded) return kit.expire({ reason: 'period_paid', due_date: due })
  const existing = ((rows ?? []) as { amount?: number | string | null }[])[0]?.amount
  const amountRaw = existing ?? mine.data.monthly_rent
  const amount = amountRaw == null || !Number.isFinite(Number(amountRaw)) ? null : Number(amountRaw)
  if (preview) return kit.preview({ subject: '', body: rentRecordLine(leaseId, due, paidOn, amount), to: null })

  if (!(await kit.claim())) return kit.lostClaim()
  const rec = await actAs(admin, userId, link.link_id, 'rent_paid', { lease_id: leaseId, due, paid_on: paidOn })
  if (rec.error || !rec.data) {
    // mark_rent_paid refused (future_period, before_lease, bad_paid_date, no_rent_amount, not_a_member, after_lease)
    const code = (rec.error || 'record failed').match(/future_period|before_lease|after_lease|bad_paid_date|no_rent_amount|not_a_member/)?.[0] ?? 'record failed'
    await kit.release(code)
    return refuse(code, code === 'record failed' ? 500 : 422)
  }
  if (rec.data.paid_on !== paidOn) {
    // someone else's record stands (mark_rent_paid never re-stamps one): this card did nothing
    await kit.release()
    return kit.expire({ reason: 'period_paid', due_date: due })
  }
  const status = rec.data.status === 'late' ? 'late' : 'paid'
  const householdId = typeof mine.data.household_id === 'string' ? mine.data.household_id : null
  return kit.finalize('executed_record_rent',
    { ok: true, kind: 'rent_record', lease_id: leaseId, household_id: householdId, due_date: due, paid_on: paidOn, status, amount },
    { lease_id: leaseId, household_id: householdId, due_date: due, paid_on: paidOn, status, amount })
}

// ---------------------------------------------------------------------------
// confirm_rent — metadata: { lease_id, household_id, due_date }
// The other party's confirmation of a period someone recorded. It cannot be taken back.
// ---------------------------------------------------------------------------
/** Exactly what is being confirmed, as one line — the sheet's fingerprint covers it. */
export function rentConfirmLine(leaseId: string, due: string, paidOn: string | null, status: string, amount: number | null): string {
  return `lease=${leaseId}; due=${due}; recorded_paid_on=${paidOn ?? 'unknown'}; recorded_as=${status}; amount=${amount ?? 'unknown'}`
}
const torontoDay = (iso: string | null | undefined): string | null => {
  const t = iso ? Date.parse(iso) : NaN
  return Number.isFinite(t) ? new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Toronto', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(t)) : null
}

export async function executeConfirmRent(admin: SupabaseClient, userId: string, action: LinkCard, preview: boolean, kit: ExecKit): Promise<NextResponse> {
  const m = action.metadata || {}
  const link = cardLink(m)
  if (!link) return preview ? NextResponse.json({ preview: null, reason: 'no_executor_for_type' }) : kit.expire({ reason: 'no_executor_for_type' })
  const leaseId = typeof m.lease_id === 'string' && UUID_RE.test(m.lease_id) ? m.lease_id : null
  const due = typeof m.due_date === 'string' && DAY_RE.test(m.due_date) ? m.due_date : null
  if (!leaseId || !due) return refuse('card has no rent period', 422)

  // The account must be in the tenancy this lease runs, in the role the card was made in.
  const mine = await actAs(admin, userId, link.link_id, 'rent_check', { lease_id: leaseId })
  if (mine.error) return refuse('tenancy unavailable', 500)
  const memberRole = typeof mine.data?.my_role === 'string' ? mine.data.my_role : null
  if (!mine.data || !memberRole) return refuse('not_a_member', 403)
  const asLandlord = memberRole === 'landlord' || memberRole === 'property_manager'
  if ((action.role === 'landlord') !== asLandlord) return refuse('not_a_member', 403)

  // What stands on the record now: it must be recorded, by someone else, and not confirmed yet.
  const { data: rows } = await admin.from('rent_payments').select('status, paid_at, amount, tenant_id, confirmed_by').eq('lease_id', leaseId).eq('due_date', due)
  const row = ((rows ?? []) as { status: string | null; paid_at: string | null; amount: number | string | null; tenant_id: string | null; confirmed_by: string | null }[])[0] ?? null
  if (!row || (row.status !== 'paid' && row.status !== 'late')) return refuse('not_recorded', 422)
  if (row.confirmed_by) return kit.expire({ reason: 'already_confirmed', due_date: due })
  if (!row.tenant_id || row.tenant_id === userId) return refuse('self_confirm', 422)
  const amount = row.amount == null || !Number.isFinite(Number(row.amount)) ? null : Number(row.amount)
  const paidOn = torontoDay(row.paid_at)
  if (preview) return kit.preview({ subject: '', body: rentConfirmLine(leaseId, due, paidOn, row.status, amount), to: null, facts: { due_date: due, paid_on: paidOn, status: row.status, amount } })

  if (!(await kit.claim())) return kit.lostClaim()
  const rec = await actAs(admin, userId, link.link_id, 'rent_confirm', { lease_id: leaseId, due })
  if (rec.error || !rec.data) {
    const code = (rec.error || 'confirm failed').match(/not_recorded|self_confirm|not_a_member/)?.[0] ?? 'confirm failed'
    await kit.release(code)
    return refuse(code, code === 'confirm failed' ? 500 : 422)
  }
  if (rec.data.confirmed_by_me !== true) {
    // someone else's confirmation stands (confirm_rent_payment hands an earlier one back unchanged): this card did nothing
    await kit.release()
    return kit.expire({ reason: 'already_confirmed', due_date: due })
  }
  const householdId = typeof mine.data.household_id === 'string' ? mine.data.household_id : null
  return kit.finalize('executed_confirm_rent',
    { ok: true, kind: 'rent_confirm', lease_id: leaseId, household_id: householdId, due_date: due, paid_on: paidOn, status: row.status, amount },
    { lease_id: leaseId, household_id: householdId, due_date: due, paid_on: paidOn, status: row.status, amount })
}
