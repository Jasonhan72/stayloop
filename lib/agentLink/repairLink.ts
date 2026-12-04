// 个人 agent 的连接 · 第四期「做」第二批 — the repair line, as a connected agent's sheet sees it.
//
// Dispatching a repair, approving a quote and accepting finished work already have executors: the
// landlord's own cards run them (app/api/agent/execute). What those cards preview is the card's
// own title and summary, written when the card was made. A confirmation sheet may not be built
// from that: it must say what would happen NOW, and its fingerprint must change when the facts do.
//
// So for a card that carries a connection, the dry run goes through the marketplace's own rules
// without writing anything — planWorkOrder (every check createWorkOrder makes) and actOnWorkOrder
// with dryRun (every check a decision makes, up to the write) — and hands back the facts the sheet
// is written from. Approving a quote sends the tenant a notice of entry: the dry run returns that
// notice word for word, from the same builder the email uses.
//
// Nothing here returns an email address, a phone number or a contractor's token.
import type { SupabaseClient } from '@supabase/supabase-js'
import { NextResponse } from 'next/server'
import { actOnWorkOrder, entryNoticeOf, planWorkOrder, providerLabel, ticketContext } from '@/lib/marketplace/server'
import { invoiceWithinEstimate } from '@/lib/marketplace/workOrders'
import type { ExecKit, LinkCard } from './linkExecutors'

type Obj = Record<string, unknown>
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const none = (reason: string) => NextResponse.json({ preview: null, reason })
const num = (v: unknown): number | null => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v))

/** The quote a card was written about: what actOnWorkOrder compares with the row before approving. */
export function quoteSeen(metadata: unknown): Obj {
  const m = (metadata && typeof metadata === 'object' ? metadata : {}) as Obj
  const seen: Obj = {}
  if (m.expected_amount != null) seen.expected_amount = m.expected_amount
  if (m.quote_version != null) seen.expected_version = m.quote_version
  if (typeof m.quoted_at === 'string' && m.quoted_at) seen.expected_quoted_at = m.quoted_at
  return seen
}

/** A decision that can no longer be taken because the work order is somewhere else now. */
const movedOn = (error: string) => (error.startsWith('not_from_') ? 'work_order_moved_on' : error)

// ---------------------------------------------------------------------------
// dispatch_work_order — metadata: { ticket_id, provider_id, trade? }
// A connected agent offers a ticket to a provider of the verified network only: an address typed
// into a tool is not somewhere Stayloop sends a tenant's repair on an agent's say-so.
// ---------------------------------------------------------------------------
export async function previewLinkDispatch(admin: SupabaseClient, userId: string, action: LinkCard, kit: ExecKit): Promise<NextResponse> {
  const m = action.metadata || {}
  const ticketId = typeof m.ticket_id === 'string' && UUID_RE.test(m.ticket_id) ? m.ticket_id : null
  const providerId = typeof m.provider_id === 'string' && UUID_RE.test(m.provider_id) ? m.provider_id : null
  if (!ticketId) return none('ticket_id missing')
  if (!providerId) return none('no_candidate')
  const planned = await planWorkOrder(admin, { ticketId, landlordAuthId: userId, providerId, trade: typeof m.trade === 'string' ? m.trade : null, actor: 'landlord' })
  if (!planned.ok) return none(planned.error)
  const { ctx, provider, trade, emergency, entryPermission, policy } = planned.plan
  if (!provider) return none('no_candidate')
  return kit.preview({
    subject: '', body: '', to: null,
    facts: {
      ticket_id: ticketId,
      title: ctx.ticket.title,
      description: ctx.ticket.description ?? '',
      // the contractor is told the city; the full address only after accepting
      city: ctx.household.city ?? '',
      unit: [ctx.household.address, ctx.household.unit ? `#${ctx.household.unit}` : null].filter(Boolean).join(' '),
      provider_id: provider.id,
      provider: provider.trade_name || provider.legal_name,
      trade,
      emergency,
      entry_permission: entryPermission,
      quote_hours: policy.quote_hours,
    },
  })
}

// ---------------------------------------------------------------------------
// approve_quote / accept_completion — metadata: { work_order_id, expected_amount, quote_version, quoted_at }
// ---------------------------------------------------------------------------
export async function previewLinkDecision(admin: SupabaseClient, userId: string, action: LinkCard, kind: 'approve_quote' | 'accept_completion', kit: ExecKit): Promise<NextResponse> {
  const m = action.metadata || {}
  const woId = typeof m.work_order_id === 'string' && UUID_RE.test(m.work_order_id) ? m.work_order_id : null
  if (!woId) return none('work_order_id missing')
  const r = await actOnWorkOrder(admin, { woId, action: kind, by: 'landlord', actorId: userId, payload: kind === 'approve_quote' ? quoteSeen(m) : {}, dryRun: true })
  if (!r.ok) return none(movedOn(r.error))
  const wo = r.wo
  const ctx = await ticketContext(admin, wo.ticket_id, userId)
  if (!ctx) return none('ticket not found')
  const prov = await providerLabel(admin, wo)
  // a contractor outside the network is known by the name the landlord gave, never by their address
  const provider = wo.provider_id ? prov.name : (wo.external_name || 'Contractor')
  const unit = [ctx.household.address, ctx.household.unit ? `#${ctx.household.unit}` : null].filter(Boolean).join(' ')
  const { notice, elsewhere } = entryNoticeOf(ctx.household, wo, provider, ctx.ticket.title)
  // `ontario` decides whether the sheet may mention Ontario's Consumer Protection Act at all
  const common = { work_order_id: woId, ticket_id: wo.ticket_id, household_id: wo.household_id, title: ctx.ticket.title, unit, provider, emergency: wo.emergency === true, ontario: !elsewhere }

  if (kind === 'approve_quote') {
    const told = ctx.tenantEmails.length
    return kit.preview({
      // the notice of entry, exactly as the tenant will get it (nothing goes out when no tenant has joined)
      subject: told ? notice.subject : '', body: told ? notice.body : '', to: null,
      facts: {
        ...common,
        amount: num(wo.quote_amount), quote_type: wo.quote_type ?? null, quote_note: wo.quote_note ?? '',
        quote_version: Number(wo.quote_version) || 1, quoted_at: wo.quoted_at ?? null, quote_valid_until: wo.quote_valid_until ?? null,
        schedule_start: wo.schedule_start ?? null, schedule_end: wo.schedule_end ?? null,
        entry_permission: wo.entry_permission ?? null,
        tenants_notified: told,
      },
    })
  }

  const approved = num(wo.approved_amount)
  const invoice = num(wo.invoice_amount)
  const cpa = invoiceWithinEstimate(approved, invoice)
  return kit.preview({
    subject: '', body: '', to: null,
    facts: {
      ...common,
      approved_amount: approved, invoice_amount: invoice, invoice_note: wo.invoice_note ?? '',
      no_estimate: !approved,
      over_estimate_pct: cpa.ok ? null : (cpa.overBy ?? null),
      completion_note: wo.completion_note ?? '',
      photos: Array.isArray(wo.completion_photos) ? wo.completion_photos.length : 0,
      completed_at: wo.completed_at ?? null,
      tenant_confirmed: !!wo.tenant_confirmed_at,
    },
  })
}
