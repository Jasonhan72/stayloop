// Server side of the marketplace (service role only): create a work order,
// apply an action, keep the ticket in step, write the event log, send the
// emails and cards. Routes and executors are thin wrappers around this.
// Rules live in ./workOrders (pure) and ./trades (pure).
import type { SupabaseClient } from '@supabase/supabase-js'
import { sendEmail, renderAgentMessageEmail } from '@/lib/email'
import { notifyUser } from '@/lib/push/notify'
import { afterResponse } from '@/lib/afterResponse'
import { leaseProvince } from '@/lib/provinces/lease'
import { rulesFor } from '@/lib/provinces/rules'
import type { OtherProvince } from './workOrders'
import { canAct, entryCancelText, entryNoticeText, entryWindowProblem, invoiceWithinEstimate, mergeCompletion, mergeQuote, quoteExpired, quoteStillAsSeen, resolveEntryPermission, TICKET_STATUS_FOR, validateQuote, type ActorKind, type WoAction, type WorkOrderStatus } from './workOrders'
import { clampGraceDays, providerEligible, tradeForCategory, TRADES, type Trade, isProfessionalTrade } from './trades'
import { declineText, quoteDueAt, validateDecline } from './sla'
import { ensureThread, noteOnWorkOrder, postSystemMessage, replyTokenFor } from '@/lib/threads/server'
import { replyAddress } from '@/lib/threads/emailReply'
import { workOrderSystemLine } from '@/lib/threads/shared'
import { ensureMatter } from '@/lib/matters/server'
import { isProEntitled } from '@/lib/billing/entitlement'
import { pickLandlordRow } from '@/lib/billing/subscriptionState'
import { deadProviderIds, normalizePolicy, rankCandidates, rankReason, shouldAutoApprove, shouldAutoDispatch, type Candidate, type DispatchPolicy } from './dispatchPolicy'
import { isEmergencyMaintenance } from '@/lib/agent/maintenanceTriage'

export type Admin = SupabaseClient
export const SITE = () => (process.env.NEXT_PUBLIC_SITE_URL || 'https://www.stayloop.ai').replace(/\/$/, '')

export type WorkOrderRow = {
  id: string; ticket_id: string; household_id: string; landlord_auth_id: string; provider_id: string | null
  external_email: string | null; external_name: string | null; token: string | null; trade: string | null; scope: string | null
  emergency: boolean; entry_permission: string | null
  quote_amount: number | null; quote_type: string | null; quote_note: string | null; quote_valid_until: string | null; quoted_at: string | null
  approved_amount: number | null; approved_at: string | null; schedule_start: string | null; schedule_end: string | null; entry_notice_sent_at: string | null
  arrived_at: string | null; completed_at: string | null; completion_note: string | null; completion_photos: string[]
  invoice_amount: number | null; invoice_note: string | null; tenant_confirmed_at: string | null; accepted_at: string | null; accepted_by: string | null
  paid_at: string | null; payment_mode: string | null; dispute_reason: string | null; disputed_at: string | null; resolution_note: string | null; cancel_reason: string | null
  status: WorkOrderStatus; created_at: string; updated_at: string
  // 节点 3 (2026-09-26)
  quote_due_at: string | null; sla_overdue_at: string | null; quote_version: number; decline_code: string | null
}

const mintToken = () => (crypto.randomUUID() + crypto.randomUUID()).replace(/-/g, '')

async function event(admin: Admin, woId: string, actorKind: ActorKind, actorId: string | null, ev: string, payload: Record<string, unknown> = {}) {
  await admin.from('work_order_events').insert({ work_order_id: woId, actor_kind: actorKind, actor_id: actorId, event: ev, payload })
}

async function setTicketStatus(admin: Admin, ticketId: string, status: WorkOrderStatus) {
  const t = TICKET_STATUS_FOR[status]
  if (!t) return
  await admin.from('maintenance_tickets').update({ status: t, resolved_at: t === 'done' ? new Date().toISOString() : null }).eq('id', ticketId)
}

/** Household + landlord + tenant contact for a ticket, resolved from membership (never from card metadata). */
/**
 * The province a managed tenancy sits in, as the work-order texts need it: null for Ontario
 * (the Ontario wording and the s.27 window stand), otherwise the code and the governing
 * statute's name (lib/provinces). Work orders and repair emails used to cite the Ontario Act
 * to tenants in every province (code review 2026-11-15, S2-29).
 */
export function otherProvinceOf(household: { address?: string | null; city?: string | null } | null | undefined): OtherProvince | null {
  const code = leaseProvince({ household: household ?? null })
  if (code === 'ON') return null
  const statute = rulesFor(code)?.statute
  return { code, statute: statute ? { zh: statute.zh, en: statute.en } : { zh: '本省的住宅租赁法规', en: 'the residential tenancy law of your province' } }
}

export async function ticketContext(admin: Admin, ticketId: string, callerId?: string | null): Promise<{ ticket: { id: string; title: string; description: string | null; category: string | null; priority: string; household_id: string; status: string }; household: { id: string; address: string; unit: string | null; city: string | null }; landlordAuthId: string | null; tenantEmails: string[]; tenantAuthIds: string[] } | null> {
  const { data: t } = await admin.from('maintenance_tickets').select('id, title, description, category, priority, household_id, status').eq('id', ticketId).maybeSingle()
  if (!t || !t.household_id) return null
  const { data: hh } = await admin.from('households').select('id, address, unit, city').eq('id', t.household_id).maybeSingle()
  if (!hh) return null
  const { data: members } = await admin.from('household_members').select('user_id, role').eq('household_id', hh.id).eq('status', 'active')
  const owners = ((members ?? []) as { user_id: string; role: string }[]).filter((m) => m.role === 'landlord' || m.role === 'property_manager')
  // The caller, when they are an owner-side member, is the landlord of record
  // for this action (a household may have a landlord AND a property manager).
  const landlord = owners.find((m) => callerId && m.user_id === callerId) ?? owners.find((m) => m.role === 'landlord') ?? owners[0]
  const tenantIds = ((members ?? []) as { user_id: string; role: string }[]).filter((m) => m.role === 'tenant').map((m) => m.user_id)
  const emails: string[] = []
  for (const uid of tenantIds) {
    const { data } = await admin.auth.admin.getUserById(uid)
    if (data?.user?.email) emails.push(data.user.email)
  }
  return { ticket: t as never, household: hh as never, landlordAuthId: landlord?.user_id ?? null, tenantEmails: emails, tenantAuthIds: tenantIds }
}

/**
 * What the ticket says about urgency and entry, read apart from ticketContext so
 * the 20261001_A3 columns being absent can only cost the defaults. Emergency is
 * whether the problem is one (RTA s.20/s.26 — no heat, water, gas, flooding,
 * locks…), recorded on the ticket when it is filed; a ticket filed before the
 * column existed is judged from its words. It is never the priority: "urgent ·
 * 24 h" on a dripping tap is not an emergency entry (review 2026-10-01).
 */
export async function ticketFlags(admin: Admin, ticket: { id: string; title: string; description: string | null; category: string | null }): Promise<{ emergency: boolean; entryPermission: string | null }> {
  const { data } = await admin.from('maintenance_tickets').select('entry_permission, emergency').eq('id', ticket.id).maybeSingle()
  const row = (data as { entry_permission?: string | null; emergency?: boolean | null } | null) ?? null
  const recorded = typeof row?.emergency === 'boolean' ? row.emergency : null
  return {
    emergency: recorded ?? isEmergencyMaintenance({ title: ticket.title, description: ticket.description, category: ticket.category }),
    entryPermission: row?.entry_permission ?? null,
  }
}

/** Admin-configurable marketplace rules (app_config key 'marketplace'); defaults when the row is missing. */
export type MarketplaceConfig = { credentialGraceDays: number }
export async function loadMarketplaceConfig(admin: Admin): Promise<MarketplaceConfig> {
  const { data } = await admin.from('app_config').select('value').eq('key', 'marketplace').maybeSingle()
  const v = (data?.value && typeof data.value === 'object' ? data.value : {}) as Record<string, unknown>
  return { credentialGraceDays: clampGraceDays(v.credential_grace_days) }
}

export type CreateInput = {
  ticketId: string
  landlordAuthId: string
  providerId?: string | null
  externalEmail?: string | null
  externalName?: string | null
  scope?: string | null
  entryPermission?: 'anytime' | 'call_first' | 'tenant_present' | null
  emergency?: boolean
  /** The landlord may override the trade inferred from the ticket category (the modal lets them). */
  trade?: string | null
  actor?: ActorKind
  /** The landlord confirmed this in their own personal agent (个人 agent 的连接), not on a Stayloop card: the email footer says so. */
  confirmedOutside?: boolean
}

/** Curated-network dispatch (and therefore auto-dispatch) needs Pro / Team or a running Pro trial. */
export async function networkDispatchAllowed(admin: Admin, landlordAuthId: string): Promise<boolean> {
  const { data: rows } = await admin.from('landlords').select('id, auth_id, plan, pro_trial_until').or(`id.eq.${landlordAuthId},auth_id.eq.${landlordAuthId}`)
  return isProEntitled(pickLandlordRow(rows, landlordAuthId))
}

type ProviderLite = { id: string; auth_id: string; legal_name: string; trade_name: string | null; contact_email: string | null; status: string }
/** Everything an offer is made from, once every rule has passed. Internal: it carries addresses a caller must not hand on. */
export type WorkOrderPlan = {
  ctx: NonNullable<Awaited<ReturnType<typeof ticketContext>>>
  provider: ProviderLite | null
  trade: Trade
  emergency: boolean
  entryPermission: ReturnType<typeof resolveEntryPermission>
  policy: DispatchPolicy
}

/**
 * Every check an offer must pass, and what it would be made from — writing and sending nothing.
 * createWorkOrder starts here; so does the dry run behind a connected agent's confirmation sheet
 * (lib/agentLink/repairLink.ts), which is why the two can never disagree about what is allowed.
 */
export async function planWorkOrder(admin: Admin, i: CreateInput): Promise<{ ok: true; plan: WorkOrderPlan } | { ok: false; error: string; status: number }> {
  const ctx = await ticketContext(admin, i.ticketId, i.landlordAuthId)
  if (!ctx) return { ok: false, error: 'ticket not found', status: 404 }
  if (ctx.landlordAuthId !== i.landlordAuthId) return { ok: false, error: 'not the landlord of this household', status: 403 }
  // A finished or cancelled ticket is never dispatched (a stale suggestion card
  // approved later used to email a contractor and reopen it; sweep 2026-10-01).
  if (ctx.ticket.status === 'done' || ctx.ticket.status === 'cancelled') return { ok: false, error: 'ticket_closed', status: 409 }
  const { data: open } = await admin.from('work_orders').select('id, status').eq('ticket_id', i.ticketId).in('status', ['offered', 'quoted', 'scheduled', 'in_progress', 'completed', 'rework', 'disputed']).limit(1)
  if (open && open.length) return { ok: false, error: 'this ticket already has an open work order', status: 409 }
  let provider: ProviderLite | null = null
  // P2 (V0.6): the curated network is a Pro feature (free in the test month);
  // dispatching to the landlord's own contact stays free on every plan.
  if (i.providerId && !(await networkDispatchAllowed(admin, i.landlordAuthId))) return { ok: false, error: 'pro_required', status: 402 }
  if (i.providerId) {
    const { data } = await admin.from('service_providers').select('id, auth_id, legal_name, trade_name, contact_email, status').eq('id', i.providerId).maybeSingle()
    const row = (data as ProviderLite | null) ?? null
    if (!row || row.status !== 'verified') return { ok: false, error: 'provider not verified', status: 422 }
    provider = row
  }
  const trade: Trade = i.trade && TRADES.some((t) => t.key === i.trade) ? (i.trade as Trade) : tradeForCategory(ctx.ticket.category)
  // Site test 2026-10-28 (G-D1): lawyer / paralegal / insurance broker / photographer are directory-and-referral only
  // (lib/marketplace/trades.ts PROFESSIONAL_TRADES); the dispatcher never creates a work order for them, UI or API.
  if (isProfessionalTrade(trade)) return { ok: false, error: 'professional trade is referral only', status: 422 }
  if (provider) {
    // The UI greys out ineligible providers; the server is the rule (E2E 2026-09-23
    // dispatched a plumber to a locks job through the API). Licensed trades need
    // verified, unexpired credentials; every trade must be listed; the city served.
    const { data: full } = await admin.from('service_providers').select('status, trades, service_cities').eq('id', provider.id).maybeSingle()
    const { data: creds } = await admin.from('provider_credentials').select('kind, expires_at, verified_at').eq('provider_id', provider.id)
    const cfg = await loadMarketplaceConfig(admin)
    const e = providerEligible((full as { status: string; trades: string[]; service_cities: string[] }) ?? { status: 'pending', trades: [], service_cities: [] }, (creds ?? []) as { kind: string; expires_at: string | null; verified_at: string | null }[], trade, ctx.household.city, new Date(), cfg.credentialGraceDays)
    if (!e.ok) return { ok: false, error: `provider_not_eligible:${e.reason}`, status: 422 }
  } else if (!i.externalEmail || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(i.externalEmail)) {
    return { ok: false, error: 'provider_id or a valid external_email required', status: 400 }
  }
  // What the tenant said about entry rides with the ticket; the suggestion card
  // and auto-dispatch carry no choice of their own. Emergency comes from the
  // ticket's problem, never its priority; the landlord's checkbox overrides.
  const flags = await ticketFlags(admin, ctx.ticket)
  const emergency = i.emergency ?? flags.emergency
  const entryPermission = resolveEntryPermission(i.entryPermission, flags.entryPermission)
  // 节点 3: the landlord's policy says how long the contractor has to answer (24–72 h, default 48).
  const policy = await loadDispatchPolicy(admin, i.landlordAuthId)
  return { ok: true, plan: { ctx, provider, trade, emergency, entryPermission, policy } }
}

/** Step ③: create the offer and invite the contractor (email + push for providers with an account). */
export async function createWorkOrder(admin: Admin, i: CreateInput): Promise<{ ok: true; wo: WorkOrderRow } | { ok: false; error: string; status: number }> {
  const planned = await planWorkOrder(admin, i)
  if (!planned.ok) return planned
  const { ctx, provider, trade, emergency, entryPermission, policy } = planned.plan
  // The token is the external contact's credential; account holders reach the job through /provider/jobs.
  const token = provider ? null : mintToken()
  // 节点 3: the contractor's clock starts now.
  const dueAt = quoteDueAt(new Date(), policy.quote_hours)
  const { data: wo, error } = await admin.from('work_orders').insert({
    ticket_id: i.ticketId, household_id: ctx.household.id, landlord_auth_id: i.landlordAuthId,
    provider_id: provider?.id ?? null, external_email: provider ? null : i.externalEmail!.trim().toLowerCase(), external_name: provider ? null : (i.externalName || '').trim().slice(0, 120) || null,
    token, trade, scope: (i.scope || ctx.ticket.title).slice(0, 2000), emergency, entry_permission: entryPermission, status: 'offered',
    quote_due_at: dueAt,
  }).select('*').single()
  if (error || !wo) return { ok: false, error: error?.message || 'insert failed', status: 500 }
  await event(admin, wo.id, i.actor ?? 'landlord', i.landlordAuthId, 'offered', { provider_id: provider?.id ?? null, external_email: wo.external_email, trade, emergency })
  afterResponse(ensureMatter(admin, 'work_order', wo.id)) // 节点 5: hangs off the household's rental matter
  // A suggestion card for this ticket is now moot (the landlord dispatched by hand or via another card).
  // Expired before the ticket status changes: the A3 trigger would otherwise retire it first, as
  // 'ticket_status_changed', and the more specific 'dispatched' could never be shown.
  await admin.from('agent_pending_actions').update({ status: 'expired', execution_result: { ok: false, reason: 'dispatched' } }).eq('status', 'pending').eq('action_type', 'dispatch_work_order').contains('metadata', { ticket_id: i.ticketId })
  await setTicketStatus(admin, i.ticketId, 'offered')
  // 节点 4: the tri-party thread (tenant · landlord · contractor) opens with the offer.
  {
    const who = provider ? (provider.trade_name || provider.legal_name) : (i.externalName || wo.external_email || 'contractor')
    await noteOnWorkOrder(admin, { id: wo.id, household_id: ctx.household.id, scope: ctx.ticket.title, landlord_auth_id: i.landlordAuthId }, `已派单给 ${who} · 请在 ${policy.quote_hours} 小时内报价 / Offered to ${who} · quote within ${policy.quote_hours} h`, { event: 'offered', quote_due_at: dueAt })
  }

  const unit = [ctx.household.address, ctx.household.unit ? `#${ctx.household.unit}` : null].filter(Boolean).join(' ')
  const link = provider ? `${SITE()}/provider/jobs` : `${SITE()}/w/${token}`
  const subject = `${emergency ? '【紧急】' : ''}维修派单 · ${ctx.household.city || ''} · ${ctx.ticket.title} / ${emergency ? 'URGENT ' : ''}Work order`
  const body =
    `您好${provider ? `，${provider.trade_name || provider.legal_name}` : i.externalName ? `，${i.externalName}` : ''}，\n\n房东通过 Stayloop 向您派了一张维修工单：\n\n  • 问题：${ctx.ticket.title}\n  • 说明：${ctx.ticket.description || '（无）'}\n  • 位置：${ctx.household.city || ''}（详细地址接单后可见）\n  • 紧急程度：${emergency ? '紧急' : '一般'}\n  • 进入方式：${entryPermission === 'tenant_present' ? '须租客在场' : entryPermission === 'call_first' ? '进入前先电话' : '按 24 小时通知进入'}\n  • 请在 ${policy.quote_hours} 小时内回应（截止 ${new Date(dueAt).toLocaleString('zh-CN', { timeZone: 'America/Toronto', dateStyle: 'medium', timeStyle: 'short' })}）——逾期房东可能改派\n\n请打开链接接单并报价，或婉拒（婉拒请选原因）：\n${link}\n\n费用由房东承担；报价一经房东批准，最终账单不得超出报价 10%（安省《消费者保护法》）。\n\n` +
    `Hi${provider ? ` ${provider.trade_name || provider.legal_name}` : i.externalName ? ` ${i.externalName}` : ''},\n\nA landlord sent you a work order on Stayloop:\n\n  • Issue: ${ctx.ticket.title}\n  • Details: ${ctx.ticket.description || '(none)'}\n  • Location: ${ctx.household.city || ''} (full address after you accept)\n  • Urgency: ${emergency ? 'urgent' : 'normal'}\n  • Entry: ${entryPermission === 'tenant_present' ? 'the tenant must be present' : entryPermission === 'call_first' ? 'call the tenant before entering' : 'on 24-hour notice'}\n  • Please answer within ${policy.quote_hours} h (by ${new Date(dueAt).toLocaleString('en-CA', { timeZone: 'America/Toronto', dateStyle: 'medium', timeStyle: 'short' })}) — after that the landlord may reassign\n\nOpen the link to accept with a quote, or decline (with a reason):\n${link}\n\nThe landlord pays; once a quote is approved the invoice may not exceed it by more than 10% (Ontario Consumer Protection Act).`
  const to = provider ? (provider.contact_email || null) : wo.external_email
  if (to) {
    const { html, text } = renderAgentMessageEmail({ subject, body, confirmedOutside: i.confirmedOutside })
    // Relay (消息系统 A 期): a reply goes into the work-order conversation, never to the landlord's inbox.
    const replyTo = await relayReplyTo(admin, wo as WorkOrderRow, to, provider ? 'provider' : 'external', provider?.auth_id ?? null, provider ? (provider.trade_name || provider.legal_name) : (i.externalName || null), ctx.ticket.title)
    await sendEmail({ to, subject, html, text, replyTo, fromName: '房东 经 Stayloop' })
  }
  if (provider?.auth_id) afterResponse(notifyUser(admin, provider.auth_id, { kind: 'approval', title: `新工单 / New work order · ${ctx.ticket.title}`, body: unit, url: '/provider/jobs' }))
  return { ok: true, wo: wo as WorkOrderRow }
}

export type ActInput = {
  woId: string
  action: WoAction
  by: ActorKind
  actorId: string | null
  payload?: Record<string, unknown>
  /** Make every check and return the row as it WOULD stand — nothing is written, nobody is told (a connected agent's confirmation sheet). */
  dryRun?: boolean
  /** The landlord confirmed this in their own personal agent, not on a Stayloop card: the email footers say so. */
  confirmedOutside?: boolean
}

/** Every transition after the offer. Validates the actor + state, writes the row, event, ticket status, emails and cards. */
export async function actOnWorkOrder(admin: Admin, i: ActInput): Promise<{ ok: true; wo: WorkOrderRow } | { ok: false; error: string; status: number }> {
  const { data: wo } = await admin.from('work_orders').select('*').eq('id', i.woId).maybeSingle<WorkOrderRow>()
  if (!wo) return { ok: false, error: 'work order not found', status: 404 }
  const gate = canAct(i.action, wo.status, i.by)
  if (!gate.ok) return { ok: false, error: gate.reason || 'not allowed', status: 409 }
  // Landlord-side actions bind to the row's landlord whoever the caller is —
  // executors take work_order_id from client-writable card metadata (review 2026-09-23).
  if (i.by === 'landlord' && i.actorId !== wo.landlord_auth_id) return { ok: false, error: 'not the landlord of this work order', status: 403 }
  const p = i.payload || {}
  const now = new Date().toISOString()
  const patch: Record<string, unknown> = { status: gate.to }
  const evPayload: Record<string, unknown> = {}

  if (i.action === 'approve_quote' && !wo.emergency) {
    const ctx0 = await ticketContext(admin, wo.ticket_id)
    if (!ctx0 || ctx0.tenantEmails.length === 0) return { ok: false, error: 'no_tenant_email', status: 422 }
  }
  switch (i.action) {
    case 'accept':
    case 'quote': {
      // A revision keeps every term it does not resend (window, note, type, validity).
      const q = validateQuote(mergeQuote(wo, p))
      if (!q.ok) return { ok: false, error: `quote_${q.reason}`, status: 400 }
      // 节点 3: every accept / quote is a version; the events table keeps each one, the row keeps the count.
      const version = (Number(wo.quote_version) || 0) + 1
      Object.assign(patch, { quote_amount: q.value!.amount, quote_type: q.value!.type, quote_note: q.value!.note ?? null, quote_valid_until: q.value!.valid_until ?? null, quoted_at: now, schedule_start: q.value!.schedule_start ?? null, schedule_end: q.value!.schedule_end ?? null, quote_version: version })
      Object.assign(evPayload, q.value, { version })
      break
    }
    case 'decline': {
      // 节点 3: a decline needs a reason (code; a note when the code is "other").
      const d = validateDecline({ code: p.code, reason: p.reason })
      if (!d.ok) return { ok: false, error: d.reason, status: 400 }
      Object.assign(patch, { decline_code: d.value.code, cancel_reason: d.value.note })
      Object.assign(evPayload, { code: d.value.code, reason: d.value.note })
      break
    }
    case 'cancel':
      patch.cancel_reason = String(p.reason || '').slice(0, 1000) || null
      evPayload.reason = patch.cancel_reason
      break
    case 'approve_quote': {
      // The version the landlord saw must be the version on the row: amount,
      // quote_version and quoted_at (a re-quote between the card and the click —
      // same amount, new window — would otherwise be approved blind).
      if (!quoteStillAsSeen(wo, p)) return { ok: false, error: 'quote_changed', status: 409 }
      if (quoteExpired(wo.quote_valid_until)) return { ok: false, error: 'quote_expired', status: 422 }
      const { data: hhRow } = await admin.from('households').select('address, city').eq('id', wo.household_id).maybeSingle()
      const win = entryWindowProblem({ emergency: wo.emergency, scheduleStart: wo.schedule_start, scheduleEnd: wo.schedule_end, otherProvince: otherProvinceOf(hhRow as { address?: string | null; city?: string | null } | null) })
      if (win) return { ok: false, error: `entry_window_${win}`, status: 422 }
      Object.assign(patch, { approved_amount: wo.quote_amount, approved_at: now })
      if (p.auto_policy === true) evPayload.auto_policy = true
      break
    }
    case 'reject_quote':
      patch.cancel_reason = String(p.reason || 'quote rejected').slice(0, 1000)
      break
    case 'arrive':
      patch.arrived_at = now
      break
    case 'complete': {
      // After rework, what the payload omits (the invoice above all) is kept from the row.
      const c = mergeCompletion(wo, p)
      if (!c.ok) return { ok: false, error: c.reason, status: 400 }
      Object.assign(patch, { completed_at: now, ...c.value })
      const cpa = invoiceWithinEstimate(wo.approved_amount, c.value.invoice_amount)
      Object.assign(evPayload, { invoice_amount: c.value.invoice_amount, over_estimate_pct: cpa.ok ? null : cpa.overBy })
      break
    }
    case 'tenant_confirm':
      patch.tenant_confirmed_at = now
      break
    case 'accept_completion':
      Object.assign(patch, { accepted_at: now, accepted_by: i.actorId })
      break
    case 'request_rework':
      patch.resolution_note = String(p.reason || '').slice(0, 2000) || null
      evPayload.reason = patch.resolution_note
      break
    case 'dispute':
      Object.assign(patch, { dispute_reason: String(p.reason || '').slice(0, 2000) || null, disputed_at: now, disputed_by: i.actorId })
      evPayload.reason = patch.dispute_reason
      break
    case 'resolve_dispute':
      Object.assign(patch, { resolution_note: String(p.note || '').slice(0, 2000) || null, accepted_at: wo.accepted_at ?? now })
      break
    case 'mark_paid':
      Object.assign(patch, { paid_at: now, payment_mode: 'offline' })
      break
    case 'close':
      break
  }
  if (['declined', 'cancelled', 'expired', 'closed'].includes(String(gate.to))) patch.token = null
  if (i.dryRun) return { ok: true, wo: { ...wo, ...patch } as WorkOrderRow }
  let q = admin.from('work_orders').update(patch).eq('id', wo.id).eq('status', wo.status)
  if (i.action === 'approve_quote') q = wo.quoted_at ? q.eq('quoted_at', wo.quoted_at) : q.is('quoted_at', null)
  const { data: updated, error } = await q.select('*').maybeSingle<WorkOrderRow>()
  if (error || !updated) return { ok: false, error: error?.message || 'state changed, retry', status: 409 }
  await event(admin, wo.id, i.by, i.actorId, i.action, evPayload)
  // 节点 4: every transition is one system line on the work-order thread, so all three parties read the same timeline.
  await noteOnWorkOrder(admin, { id: wo.id, household_id: wo.household_id, scope: wo.scope, landlord_auth_id: wo.landlord_auth_id }, workOrderSystemLine(i.action, evPayload), { event: i.action })
  if (gate.to !== wo.status) await setTicketStatus(admin, wo.ticket_id, gate.to!)
  // A decision taken directly on the hub supersedes the matching pending card
  // (otherwise approving it later would fail with not_from_<status>).
  const cardType = i.action === 'approve_quote' || i.action === 'reject_quote' ? 'approve_quote' : i.action === 'accept_completion' || i.action === 'request_rework' || i.action === 'dispute' ? 'accept_completion' : i.action === 'cancel' ? null : null
  if (cardType) await admin.from('agent_pending_actions').update({ status: 'expired', execution_result: { ok: false, reason: 'decided_on_work_order' } }).eq('status', 'pending').eq('action_type', cardType).contains('metadata', { work_order_id: wo.id })
  if (i.action === 'cancel' || i.action === 'decline') await admin.from('agent_pending_actions').update({ status: 'expired', execution_result: { ok: false, reason: 'work_order_closed' } }).eq('status', 'pending').in('action_type', ['approve_quote', 'accept_completion']).contains('metadata', { work_order_id: wo.id })
  // The "overdue · reassign?" card only makes sense while the offer is unanswered:
  // any move out of 'offered' (accept, quote, decline, cancel) retires it.
  if (wo.status === 'offered' && gate.to !== 'offered') await admin.from('agent_pending_actions').update({ status: 'expired', execution_result: { ok: false, reason: 'work_order_already_answered' } }).eq('status', 'pending').eq('action_type', 'work_order_overdue').contains('metadata', { work_order_id: wo.id })
  await sideEffects(admin, updated, i)
  return { ok: true, wo: updated }
}

/** The Reply-To for an email about a work order: the recipient's own reply address on its conversation. */
async function relayReplyTo(admin: Admin, wo: WorkOrderRow, to: string, kind: 'provider' | 'external' | 'tenant', userId: string | null, label: string | null, title: string): Promise<string | undefined> {
  const th = await ensureThread(admin, 'work_order', wo.id, { householdId: wo.household_id, title, createdBy: wo.landlord_auth_id })
  if (!th) return undefined
  const token = await replyTokenFor(admin, th.id, to, { kind, userId, label })
  return token ? replyAddress(token) : undefined
}

/**
 * The notice of entry the tenant gets when a quote is approved, and the rule it is recorded under.
 * One builder for the email and for anything that shows the notice before it goes out.
 */
export function entryNoticeOf(household: { address: string; unit: string | null; city: string | null }, wo: Pick<WorkOrderRow, 'schedule_start' | 'schedule_end' | 'entry_permission' | 'emergency'>, provider: string, title: string) {
  const unit = [household.address, household.unit ? `#${household.unit}` : null].filter(Boolean).join(' ')
  const elsewhere = otherProvinceOf(household)
  const entryRule = elsewhere ? `${wo.emergency ? 'emergency-entry' : 'entry-notice'}:${elsewhere.code}` : wo.emergency ? 'RTA-26-emergency-entry' : 'RTA-27-entry-notice'
  const notice = entryNoticeText({ unit, scheduleStart: wo.schedule_start, scheduleEnd: wo.schedule_end, provider, scope: title, entryPermission: wo.entry_permission, emergency: wo.emergency, otherProvince: elsewhere })
  return { unit, elsewhere, entryRule, notice }
}

export async function providerLabel(admin: Admin, wo: WorkOrderRow): Promise<{ name: string; email: string | null; authId: string | null }> {
  if (wo.provider_id) {
    const { data } = await admin.from('service_providers').select('legal_name, trade_name, contact_email, auth_id').eq('id', wo.provider_id).maybeSingle()
    if (data) return { name: data.trade_name || data.legal_name, email: data.contact_email, authId: data.auth_id }
  }
  return { name: wo.external_name || wo.external_email || 'Contractor', email: wo.external_email, authId: null }
}

/** Emails / cards after a transition. Never throws — the state change already happened. */
async function sideEffects(admin: Admin, wo: WorkOrderRow, i: ActInput): Promise<void> {
  try {
    const ctx = await ticketContext(admin, wo.ticket_id)
    if (!ctx) return
    const unit = [ctx.household.address, ctx.household.unit ? `#${ctx.household.unit}` : null].filter(Boolean).join(' ')
    const prov = await providerLabel(admin, wo)
    const provReplyTo = prov.email ? await relayReplyTo(admin, wo, prov.email, wo.provider_id ? 'provider' : 'external', prov.authId, prov.name, ctx.ticket.title) : undefined
    const money = (n: number | null) => (n == null ? '—' : `$${Number(n).toLocaleString('en-CA', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`)
    const landlordUrl = `/h/${wo.household_id}?tab=maintenance`

    if ((i.action === 'accept' || i.action === 'quote') && wo.emergency) {
      // P2 (V0.6): emergency pre-authorisation. The landlord approved, in
      // advance, emergency quotes up to a cap; approve as the row's landlord
      // (same checks as a click) and tell them. The CPA 10% rule still binds
      // the invoice to this amount. Over the cap → the normal card below.
      const policy = await loadDispatchPolicy(admin, wo.landlord_auth_id)
      if (shouldAutoApprove(policy, wo)) {
        const r = await actOnWorkOrder(admin, { woId: wo.id, action: 'approve_quote', by: 'landlord', actorId: wo.landlord_auth_id, payload: { expected_amount: wo.quote_amount, expected_version: wo.quote_version, auto_policy: true } })
        if (r.ok) {
          await admin.from('agent_audit_events').insert({ actor_id: wo.landlord_auth_id, actor_type: 'system', action: 'work_order_quote_auto_approved', target_type: 'work_order', target_id: wo.id, metadata: { amount: wo.quote_amount, cap: policy.emergency_cap } })
          afterResponse(notifyUser(admin, wo.landlord_auth_id, { kind: 'event', title: `紧急报价 ${money(wo.quote_amount)} 已按预授权批准 / Pre-approved`, body: `${prov.name} · ${ctx.ticket.title}`, url: landlordUrl }))
          return
        }
        console.warn('[marketplace] emergency auto-approve failed, falling back to a card:', r.error)
      }
    }
    if (i.action === 'accept' || i.action === 'quote') {
      // Step ⑤ card for the landlord: approve the quote (executor sends the entry notice).
      // One card per quote version, never rewritten: a revision retires the old
      // card and writes a new one, so approving what was on screen can only ever
      // approve that version (quote_changed otherwise).
      await admin.from('agent_pending_actions').update({ status: 'expired', execution_result: { ok: false, reason: 'quote_changed' } }).eq('user_id', wo.landlord_auth_id).eq('action_type', 'approve_quote').eq('status', 'pending').contains('metadata', { work_order_id: wo.id })
      const v = Number(wo.quote_version) || 1
      const title = `批准报价${v > 1 ? `（第 ${v} 版）` : ''}：${prov.name} · ${money(wo.quote_amount)} · ${ctx.ticket.title}`
      const summary = `${prov.name} 对「${ctx.ticket.title}」（${unit}）报价 ${money(wo.quote_amount)}${wo.quote_type === 'hourly_estimate' ? '（按工时估算）' : '（固定价）'}${wo.schedule_start ? `，可到场 ${new Date(wo.schedule_start).toLocaleString('en-CA', { timeZone: 'America/Toronto' })}` : ''}。${wo.quote_note ? `说明：${wo.quote_note} ` : ''}批准后：${otherProvinceOf(ctx.household) ? '我会给租客发书面进入通知。' : wo.emergency ? '紧急件按 RTA s.26 可不提前通知，仍会通知租客。' : '我会给租客发 RTA s.27 的 24 小时进入通知。'}最终账单不得超出报价 10%。`
      const meta = { work_order_id: wo.id, ticket_id: wo.ticket_id, household_id: wo.household_id, expected_amount: wo.quote_amount, quote_version: v, quoted_at: wo.quoted_at, source: 'work_order' }
      await admin.from('agent_pending_actions').insert({
        user_id: wo.landlord_auth_id, role: 'landlord', action_type: 'approve_quote', title, summary,
        recipient_label: ctx.tenantEmails[0] ?? null, data_scope: ['工单', '报价', '进入时间'], excluded_data: ['租约', '筛查报告'], risk_level: 'low', status: 'pending', requires_approval: true,
        metadata: meta,
      })
      afterResponse(notifyUser(admin, wo.landlord_auth_id, { kind: 'approval', title: `报价 ${money(wo.quote_amount)} · ${ctx.ticket.title}`, body: prov.name, url: '/landlord/todo' }))
    }
    if (i.action === 'decline') {
      afterResponse(notifyUser(admin, wo.landlord_auth_id, { kind: 'event', title: `服务商婉拒 · ${ctx.ticket.title}`, body: `${prov.name} · ${declineText(wo.decline_code, wo.cancel_reason, true)}`, url: landlordUrl }))
      // 节点 3: a decline is not a dead end — the landlord gets the next candidate at once
      // (a card, or an auto-dispatch under their policy), never the one who declined.
      await suggestDispatch(admin, wo.landlord_auth_id, wo.ticket_id, { excludeProviderIds: wo.provider_id ? [wo.provider_id] : [], because: 'declined' })
    }
    if (i.action === 'approve_quote') {
      // Entry notice to the tenant (RTA s.27 / s.26) + tell the contractor.
      const { entryRule, notice } = entryNoticeOf(ctx.household, wo, prov.name, ctx.ticket.title)
      if (ctx.tenantEmails.length) {
        const { html, text } = renderAgentMessageEmail({ subject: notice.subject, body: notice.body, confirmedOutside: i.confirmedOutside })
        // One email per tenant: each carries that tenant's own reply address on the work-order conversation.
        let anyOk = false
        for (const te of ctx.tenantEmails) {
          const rt = await relayReplyTo(admin, wo, te, 'tenant', null, null, ctx.ticket.title)
          const one = await sendEmail({ to: te, subject: notice.subject, html, text, replyTo: rt, fromName: '房东 经 Stayloop' })
          anyOk = anyOk || one.ok
        }
        const r = { ok: anyOk }
        if (r.ok) await admin.from('work_orders').update({ entry_notice_sent_at: new Date().toISOString() }).eq('id', wo.id)
        // 节点 4: a copy of the formal notice in the thread — the email is the notice, the copy is the record.
        const th = await ensureThread(admin, 'work_order', wo.id, { householdId: wo.household_id, title: ctx.ticket.title, createdBy: wo.landlord_auth_id })
        if (th) await postSystemMessage(admin, th.id, { kind: 'formal_copy', senderKind: 'landlord', senderId: wo.landlord_auth_id, actingRole: 'landlord', senderLabel: '房东 · 进入通知 / Landlord · notice of entry', body: `${notice.subject}\n\n${notice.body}`, meta: { notice: 'entry', rule: entryRule, sent_to: ctx.tenantEmails, sent: r.ok } })
        // The record says what happened: notice_sent only when an email actually went out (review 2026-10-01).
        await admin.from('compliance_events').insert({ user_id: wo.landlord_auth_id, role: 'landlord', source: 'work_order', rule_id: entryRule, severity: 'info', target_type: 'work_order', target_id: wo.id, metadata: { household_id: wo.household_id, notice_sent: r.ok } }).then(() => undefined, () => undefined)
      } else {
        // No tenant email on the household (an emergency with nobody joined yet): no notice went out — record that too.
        await admin.from('compliance_events').insert({ user_id: wo.landlord_auth_id, role: 'landlord', source: 'work_order', rule_id: entryRule, severity: 'info', target_type: 'work_order', target_id: wo.id, metadata: { household_id: wo.household_id, notice_sent: false, reason: 'no_tenant_email' } }).then(() => undefined, () => undefined)
      }
      for (const uid of ctx.tenantAuthIds) afterResponse(notifyUser(admin, uid, { kind: 'event', title: `进入通知 · ${ctx.ticket.title}`, body: notice.subject, url: `/h/${wo.household_id}` }))
      const cSubject = `报价已批准 · ${ctx.ticket.title} · ${unit} / Quote approved`
      const cBody = `房东已批准您的报价 ${money(wo.approved_amount)}。地址：${unit}。${wo.entry_permission === 'tenant_present' ? '须租客在场。' : wo.entry_permission === 'call_first' ? '进入前请先电话联系租客。' : ''}到场后请在工单页点「已到场」，完工后上传说明与账单。\n${wo.provider_id ? `${SITE()}/provider/jobs` : `${SITE()}/w/${wo.token}`}\n\nQuote ${money(wo.approved_amount)} approved. Address: ${unit}. Tap "Arrived" on the job page when on site; add notes and the invoice when done.`
      if (prov.email) { const { html, text } = renderAgentMessageEmail({ subject: cSubject, body: cBody, confirmedOutside: i.confirmedOutside }); await sendEmail({ to: prov.email, subject: cSubject, html, text, replyTo: provReplyTo, fromName: '房东 经 Stayloop' }) }
      if (prov.authId) afterResponse(notifyUser(admin, prov.authId, { kind: 'event', title: '报价已批准 / Quote approved', body: `${ctx.ticket.title} · ${unit}`, url: '/provider/jobs' }))
    }
    if (i.action === 'reject_quote' || i.action === 'cancel') {
      const subj = `工单已取消 · ${ctx.ticket.title} / Work order cancelled`
      if (prov.email && i.by === 'landlord') { const { html, text } = renderAgentMessageEmail({ subject: subj, body: `房东取消了这张工单。${wo.cancel_reason ? `原因：${wo.cancel_reason}` : ''}\n\nThe landlord cancelled this work order.` }); await sendEmail({ to: prov.email, subject: subj, html, text }) }
      if (i.by !== 'landlord') afterResponse(notifyUser(admin, wo.landlord_auth_id, { kind: 'event', title: `服务商取消 · ${ctx.ticket.title}`, body: prov.name, url: landlordUrl }))
    }
    if (i.action === 'cancel' && wo.entry_notice_sent_at) {
      // The tenant was formally told someone would enter (email + push + a copy in
      // the thread); the cancellation reaches them through the same channels, or
      // they keep the window free for nobody (sweep 2026-10-01).
      const off = entryCancelText({ unit, scheduleStart: wo.schedule_start, scheduleEnd: wo.schedule_end, provider: prov.name, scope: ctx.ticket.title, byContractor: i.by !== 'landlord', reason: wo.cancel_reason })
      const sentTo: string[] = []
      if (ctx.tenantEmails.length) {
        const { html, text } = renderAgentMessageEmail({ subject: off.subject, body: off.body })
        for (const te of ctx.tenantEmails) {
          const rt = await relayReplyTo(admin, wo, te, 'tenant', null, null, ctx.ticket.title)
          const one = await sendEmail({ to: te, subject: off.subject, html, text, replyTo: rt, fromName: 'Stayloop' })
          if (one.ok) sentTo.push(te)
        }
      }
      const th = await ensureThread(admin, 'work_order', wo.id, { householdId: wo.household_id, title: ctx.ticket.title, createdBy: wo.landlord_auth_id })
      if (th) await postSystemMessage(admin, th.id, { kind: 'formal_copy', senderKind: 'system', senderLabel: 'Stayloop · 进入取消 / Entry cancelled', body: `${off.subject}\n\n${off.body}`, meta: { notice: 'entry_cancelled', sent_to: sentTo, sent: sentTo.length > 0, by: i.by } })
      for (const uid of ctx.tenantAuthIds) afterResponse(notifyUser(admin, uid, { kind: 'event', title: `进入取消 · ${ctx.ticket.title} / Entry cancelled`, body: off.subject, url: `/h/${wo.household_id}?tab=maintenance` }))
    }
    if (i.action === 'arrive') {
      for (const uid of ctx.tenantAuthIds) afterResponse(notifyUser(admin, uid, { kind: 'event', title: `服务商已到场 · ${ctx.ticket.title}`, body: prov.name, url: `/h/${wo.household_id}` }))
      afterResponse(notifyUser(admin, wo.landlord_auth_id, { kind: 'event', title: `已到场 · ${ctx.ticket.title}`, body: prov.name, url: landlordUrl }))
    }
    if (i.action === 'complete') {
      const cpa = invoiceWithinEstimate(wo.approved_amount, wo.invoice_amount)
      const noEstimate = !wo.approved_amount || Number(wo.approved_amount) === 0
      const title = `验收完工：${prov.name} · ${ctx.ticket.title}${wo.invoice_amount != null ? ` · 账单 ${money(wo.invoice_amount)}` : ''}`
      const summary = `${prov.name} 报告「${ctx.ticket.title}」（${unit}）已完工。${wo.completion_note ? `说明：${wo.completion_note} ` : ''}${wo.invoice_amount != null ? `账单 ${money(wo.invoice_amount)}（批准报价 ${money(wo.approved_amount)}）。` : ''}${noEstimate ? '⚠ 这单没有事先的估价（报价为 0 / 上门看后定价），不受《消费者保护法》10% 规则保护——请按实际工作核对账单。' : cpa.ok ? '' : `⚠ 账单超出批准报价 ${cpa.overBy}%，超过《消费者保护法》允许的 10%，除非你批准过增项——请先核对。`}${wo.tenant_confirmed_at ? '租客已确认问题解决。' : '租客尚未确认，可以先问租客。'}批准 = 验收；不满意请在工单页选「要求返工」或「争议」。`
      await admin.from('agent_pending_actions').insert({
        user_id: wo.landlord_auth_id, role: 'landlord', action_type: 'accept_completion', title, summary,
        recipient_label: null, data_scope: ['完工说明', '账单'], excluded_data: ['租约', '筛查报告'], risk_level: cpa.ok && !noEstimate ? 'low' : 'medium', status: 'pending', requires_approval: true,
        metadata: { work_order_id: wo.id, ticket_id: wo.ticket_id, household_id: wo.household_id, source: 'work_order' },
      })
      afterResponse(notifyUser(admin, wo.landlord_auth_id, { kind: 'approval', title: `完工待验收 · ${ctx.ticket.title}`, body: prov.name, url: '/landlord/todo' }))
      for (const uid of ctx.tenantAuthIds) afterResponse(notifyUser(admin, uid, { kind: 'approval', title: `问题解决了吗？· ${ctx.ticket.title}`, body: '请在租约页确认 / Please confirm on your tenancy page', url: `/h/${wo.household_id}?tab=maintenance` }))
    }
    if (i.action === 'tenant_confirm') {
      afterResponse(notifyUser(admin, wo.landlord_auth_id, { kind: 'event', title: `租客确认已解决 · ${ctx.ticket.title}`, body: unit, url: landlordUrl }))
    }
    if (i.action === 'accept_completion' || i.action === 'request_rework' || i.action === 'mark_paid') {
      const label = i.action === 'accept_completion' ? '房东已验收 / Accepted' : i.action === 'request_rework' ? `房东要求返工 / Rework requested${wo.resolution_note ? `：${wo.resolution_note}` : ''}` : '房东已标记付款 / Marked as paid'
      if (prov.email) { const { html, text } = renderAgentMessageEmail({ subject: `${label} · ${ctx.ticket.title}`, body: `${label}\n${ctx.ticket.title} · ${unit}\n${wo.provider_id ? `${SITE()}/provider/jobs` : wo.token ? `${SITE()}/w/${wo.token}` : ''}`, confirmedOutside: i.confirmedOutside }); await sendEmail({ to: prov.email, subject: `${label} · ${ctx.ticket.title}`, html, text, replyTo: provReplyTo, fromName: '房东 经 Stayloop' }) }
      if (prov.authId) afterResponse(notifyUser(admin, prov.authId, { kind: 'event', title: label, body: ctx.ticket.title, url: '/provider/jobs' }))
    }
    if (i.action === 'dispute') {
      afterResponse(notifyUser(admin, wo.landlord_auth_id, { kind: 'event', title: `工单进入争议 · ${ctx.ticket.title}`, body: wo.dispute_reason || '', url: landlordUrl }))
    }
  } catch (e) {
    console.warn('[marketplace] side effects failed:', (e as Error).message)
  }
}

/** Public token view for an external contractor (no account): what they may see before / after accepting. */
export async function peekByToken(admin: Admin, token: string): Promise<{ wo: WorkOrderRow; ticket: { title: string; description: string | null; category: string | null; priority: string }; address: { city: string | null; full: string | null }; landlordEmail: string | null } | null> {
  if (!/^[A-Za-z0-9]{32,}$/.test(token)) return null
  const { data: wo } = await admin.from('work_orders').select('*').eq('token', token).maybeSingle<WorkOrderRow>()
  if (!wo) return null
  const ctx = await ticketContext(admin, wo.ticket_id)
  if (!ctx) return null
  const accepted = !['offered', 'declined', 'cancelled', 'expired'].includes(wo.status)
  // Relay (消息系统 A 期): the contractor talks to the landlord in the conversation below, not by personal email.
  const landlordEmail: string | null = null
  return { wo, ticket: { title: ctx.ticket.title, description: ctx.ticket.description, category: ctx.ticket.category, priority: ctx.ticket.priority }, address: { city: ctx.household.city, full: accepted ? [ctx.household.address, ctx.household.unit ? `#${ctx.household.unit}` : null, ctx.household.city].filter(Boolean).join(', ') : null }, landlordEmail }
}

/** The landlord's dispatch policy row (defaults when none). */
export async function loadDispatchPolicy(admin: Admin, landlordAuthId: string): Promise<DispatchPolicy> {
  // quote_hours too: without it every offer silently got the 48 h default (sweep 2026-10-01).
  const { data } = await admin.from('dispatch_policies').select('mode, emergency_auto_approve, emergency_cap, preferred, quote_hours').eq('landlord_auth_id', landlordAuthId).maybeSingle()
  return normalizePolicy(data as never)
}

/** Track record behind the ranking: this landlord's finished jobs per provider, ratings, acceptance. */
async function candidateStats(admin: Admin, landlordAuthId: string, cands: Candidate[]): Promise<Candidate[]> {
  const ids = cands.map((c) => c.provider_id)
  if (!ids.length) return cands
  const [{ data: wos }, { data: revs }] = await Promise.all([
    admin.from('work_orders').select('provider_id, landlord_auth_id, status').in('provider_id', ids).limit(2000),
    admin.from('provider_reviews').select('provider_id, overall').in('provider_id', ids).limit(2000),
  ])
  return cands.map((c) => {
    const mine = ((wos ?? []) as { provider_id: string; landlord_auth_id: string; status: string }[]).filter((w) => w.provider_id === c.provider_id)
    const offers = mine.filter((w) => w.status !== 'offered')
    const accepted = offers.filter((w) => !['declined', 'expired'].includes(w.status))
    const rs = ((revs ?? []) as { provider_id: string; overall: number }[]).filter((r) => r.provider_id === c.provider_id)
    return {
      ...c,
      landlordJobsDone: mine.filter((w) => w.landlord_auth_id === landlordAuthId && ['accepted', 'paid', 'closed'].includes(w.status)).length,
      rating: rs.length ? rs.reduce((x, r) => x + Number(r.overall), 0) / rs.length : null,
      reviews: rs.length,
      acceptRate: offers.length >= 3 ? accepted.length / offers.length : null,
    }
  })
}

/** Services marketplace step ③: after a ticket lands (or comes back after a
 *  decline / overdue withdrawal), suggest the dispatch to the landlord as a
 *  card, or auto-dispatch under their policy. With no eligible candidate there
 *  is no card (its approve button could only fail): a push to the ticket page
 *  instead. Shared by the maintenance executor and /api/maintenance/notify. */
export type SuggestOptions = {
  /** providers not to offer again (the one who declined / went overdue) */
  excludeProviderIds?: string[]
  /** why the ticket is back on the landlord's desk — named in the card */
  because?: 'declined' | 'overdue'
}
/** What the landlord is told when no provider can be suggested. Pure, so the wording is testable. */
export function noCandidateMessage(i: { network: boolean; excludedEligible: number; because?: SuggestOptions['because']; title: string }): { title: string; body: string; bodyZh: string; bodyEn: string } {
  const why = !i.network
    ? { zh: '已核验服务商网络是 Pro 功能', en: 'The verified provider network is a Pro feature' }
    : i.excludedEligible > 0
      ? { zh: `能接这单的 ${i.excludedEligible} 家已核验服务商都已婉拒、逾期或被撤回过这张工单（你仍可在工单页手动再派给其中一家）`, en: `All ${i.excludedEligible} verified provider${i.excludedEligible > 1 ? 's' : ''} who could take this job already declined it, let it lapse or had it withdrawn (you can still pick one by hand on the ticket page)` }
      : { zh: '精选网络里暂时没有覆盖这个工种与区域、资质有效的服务商', en: 'No verified provider in the network covers this trade and area right now' }
  const lead = i.because === 'declined' ? { zh: '上一位服务商婉拒了。', en: 'The previous contractor declined. ' } : i.because === 'overdue' ? { zh: '逾期的派单已撤回。', en: 'The overdue offer was withdrawn. ' } : { zh: '', en: '' }
  const bodyZh = `${lead.zh}${why.zh}——在工单页把它派给你自己的联系人（只需一个邮箱）。`
  const bodyEn = `${lead.en}${why.en} — send it to your own contact on the ticket page (just an email).`
  return { title: `派单需要你来选 · ${i.title} / Dispatch needs you`, body: `${bodyZh} / ${bodyEn}`, bodyZh, bodyEn }
}

export async function suggestDispatch(admin: Admin, landlordAuthId: string, ticketId: string, opts: SuggestOptions = {}): Promise<void> {
  try {
    const ctx = await ticketContext(admin, ticketId)
    if (!ctx) return
    // Only a ticket still waiting for someone gets a suggestion: one the landlord
    // took in hand, finished or cancelled does not (sweep 2026-10-01).
    if (ctx.ticket.status !== 'new') return
    // A ticket with an open work order needs no suggestion (createWorkOrder would refuse anyway).
    const { data: openWo } = await admin.from('work_orders').select('id').eq('ticket_id', ticketId).in('status', ['offered', 'quoted', 'scheduled', 'in_progress', 'completed', 'rework', 'disputed']).limit(1)
    if (openWo && openWo.length) return
    const trade = tradeForCategory(ctx.ticket.category)
    // Never re-offer a contractor this ticket already went to without result
    // (declined, expired, cancelled) — not just the latest one.
    const { data: prior } = await admin.from('work_orders').select('provider_id, status').eq('ticket_id', ticketId).not('provider_id', 'is', null)
    const exclude = new Set([...(opts.excludeProviderIds ?? []), ...deadProviderIds((prior ?? []) as { provider_id: string | null; status: string }[])])
    const { data: provs } = await admin.from('service_providers').select('id, legal_name, trade_name, status, trades, service_cities').eq('status', 'verified').contains('trades', [trade]).limit(20)
    const network = await networkDispatchAllowed(admin, landlordAuthId)
    const cfg = await loadMarketplaceConfig(admin)
    const eligible: Candidate[] = []
    // Eligible providers left out only because this ticket already went to them:
    // "nobody covers this trade" would be untrue when they exist.
    let excludedEligible = 0
    if (network) for (const p of (provs ?? []) as { id: string; legal_name: string; trade_name: string | null; status: string; trades: string[]; service_cities: string[] }[]) {
      const { data: creds } = await admin.from('provider_credentials').select('kind, expires_at, verified_at').eq('provider_id', p.id)
      const ok = providerEligible(p, (creds ?? []) as { kind: string; expires_at: string | null; verified_at: string | null }[], trade, ctx.household.city, new Date(), cfg.credentialGraceDays).ok
      if (exclude.has(p.id)) { if (ok) excludedEligible++; continue }
      if (ok) eligible.push({ provider_id: p.id, name: p.trade_name || p.legal_name })
    }
    // P2 (V0.6): rank by the landlord's preference and track record, then
    // follow their dispatch policy. Auto-dispatch goes through createWorkOrder,
    // i.e. the same landlord check and eligibility rule as a manual dispatch.
    const policy = await loadDispatchPolicy(admin, landlordAuthId)
    const preferredId = policy.preferred[trade] ?? null
    const ranked = rankCandidates(await candidateStats(admin, landlordAuthId, eligible), preferredId)
    const candidates = ranked.slice(0, 5).map((c) => ({ provider_id: c.provider_id, name: c.name, reason: rankReason(c, preferredId) }))
    const emergency = (await ticketFlags(admin, ctx.ticket)).emergency
    const tradeLabel = TRADES.find((t) => t.key === trade)
    const unit = [ctx.household.address, ctx.household.unit ? `#${ctx.household.unit}` : null].filter(Boolean).join(' ')
    if (shouldAutoDispatch(policy, emergency, candidates.length)) {
      const top = candidates[0]
      const r = await createWorkOrder(admin, { ticketId, landlordAuthId, providerId: top.provider_id, trade, emergency, actor: 'system' })
      if (r.ok) {
        await admin.from('agent_audit_events').insert({ actor_id: landlordAuthId, actor_type: 'system', action: 'work_order_auto_dispatched', target_type: 'work_order', target_id: r.wo.id, metadata: { ticket_id: ticketId, provider_id: top.provider_id, reason: top.reason, mode: policy.mode, emergency } })
        afterResponse(notifyUser(admin, landlordAuthId, { kind: 'event', title: `已按你的派单策略派给 ${top.name} / Auto-dispatched`, body: `${ctx.ticket.title} · ${unit}`, url: `/h/${ctx.household.id}?tab=maintenance` }))
        return
      }
      console.warn('[marketplace] auto-dispatch failed, falling back to a card:', r.error)
    }
    if (opts.because) await admin.from('agent_pending_actions').update({ status: 'expired', execution_result: { ok: false, reason: 'superseded' } }).eq('status', 'pending').eq('action_type', 'dispatch_work_order').contains('metadata', { ticket_id: ticketId })
    if (!candidates.length) {
      // Nobody to dispatch to: a card with an approve button could only fail. Tell
      // the landlord where to send it to their own contact, and leave a trail.
      const msg = noCandidateMessage({ network, excludedEligible, because: opts.because, title: ctx.ticket.title })
      const ticketPath = `/h/${ctx.household.id}?tab=maintenance`
      // It asks the landlord to act, so it is an 'approval' push (reaches quiet
      // devices too); with no device reached, the same text goes by email.
      const pushed = Number(await notifyUser(admin, landlordAuthId, { kind: 'approval', title: msg.title, body: msg.body, url: ticketPath }).catch(() => 0)) || 0
      let emailed = false
      if (!pushed) {
        try {
          const { data: u } = await admin.auth.admin.getUserById(landlordAuthId)
          const to = u?.user?.email
          if (to) {
            const body = `${msg.bodyZh}\n${SITE()}${ticketPath}\n\n${msg.bodyEn}\n${SITE()}${ticketPath}`
            const { html, text } = renderAgentMessageEmail({ subject: msg.title, body })
            emailed = (await sendEmail({ to, subject: msg.title, html, text, fromName: 'Stayloop' })).ok === true
          }
        } catch (e) { console.warn('[marketplace] no-candidate email failed:', (e as Error).message) }
      }
      await admin.from('agent_audit_events').insert({ actor_id: landlordAuthId, actor_type: 'system', action: 'work_order_dispatch_no_candidate', target_type: 'maintenance_ticket', target_id: ticketId, acting_role: 'landlord', metadata: { household_id: ctx.household.id, trade, network, because: opts.because ?? null, excluded: Array.from(exclude), excluded_eligible: excludedEligible, pushed, emailed } }).then(() => undefined, () => undefined)
      return
    }
    await admin.from('agent_pending_actions').insert({
      user_id: landlordAuthId, role: 'landlord', action_type: 'dispatch_work_order',
      title: `派单：${ctx.ticket.title} · ${unit}`,
      summary: (opts.because === 'declined' ? '上一位服务商婉拒了这张工单，' : opts.because === 'overdue' ? '上一位服务商逾期未报价、派单已撤回，' : '') + `租客的报修「${ctx.ticket.title}」需要${tradeLabel?.zh ?? '维修'}。` + `精选网络里有 ${candidates.length} 家资质在有效期内的服务商可派，排第一的是 ${candidates[0].name}（${candidates[0].reason}）${candidates.length > 1 ? `，其余：${candidates.slice(1).map((c) => c.name).join('、')}` : ''}。批准 = 向第一位发出派单邀请（可在工单页改派或派给自己的联系人）。` + (emergency ? ' 紧急件：进入按 RTA s.26 可不提前通知。' : ' 非紧急：批准报价时我会给租客发 24 小时进入通知（RTA s.27）。'),
      recipient_label: candidates[0].name, data_scope: ['工单内容', '地址（接单后）'], excluded_data: ['租约', '筛查报告', '租金记录'], risk_level: 'low', status: 'pending', requires_approval: true,
      metadata: { ticket_id: ticketId, household_id: ctx.household.id, candidates, provider_id: candidates[0].provider_id, source: 'work_order' },
    })
  } catch (e) { console.warn('[marketplace] suggestDispatch failed:', (e as Error).message) }
}
