// 代客发布 · an agent publishes a landlord client's unit under the agent's own account (2026-12-08).
//
// User, 2026-12-08: 「代客发布（新能力），这个也要做」→ the listing lives under the AGENT's account
// (the landlord client needs no Stayloop account) and the agent goes as far as DRAFTING the lease;
// the signature is the landlord's own.
//
// The database decides everything that matters (supabase/migrations/20261208_represented_listings.sql):
// who may declare a representation, what the public is told (listings.listed_by, derived from the
// RECO registration), when a listing comes off the shelf, and that a lease drafted for such a
// listing can never be sent or signed here. This file is what the pages need around that: the
// landlord clients to choose from, the same readiness rule for display, the one insert, and the
// plain-language text for each refusal the database can give.
import type { SupabaseClient } from '@supabase/supabase-js'

/** Stored on every declaration: which wording the agent agreed to. Change it when the two statements change. */
export const REPRESENTATION_BASIS = 'TRESA-OReg567-05-s12.1-v1'

export type LandlordClient = {
  id: string
  name: string
  representation_agreement_at: string | null
  representation_agreement_expires_at: string | null
}

export type RepProblem =
  | 'registration_not_live' | 'client_not_found' | 'client_not_landlord'
  | 'agreement_dates_missing' | 'agreement_not_started' | 'agreement_expired'
  | 'represented_ontario_only' | 'agent_listings_closed'
  | 'representation_not_found' | 'representation_not_owner' | 'represented_lease_is_draft_only'

const TEXT: Record<RepProblem, { zh: string; en: string }> = {
  registration_not_live: { zh: '你的 RECO 注册核验现在不是有效状态，所以不能代客发布。到「认证与主页」看一下核验进度或更新注册到期日。', en: 'Your RECO registration is not currently verified, so you cannot publish for a client. Check it under Verification & page.' },
  client_not_found: { zh: '在你的客户簿里没有找到这位客户。', en: 'This client is not in your client book.' },
  client_not_landlord: { zh: '这位客户在客户簿里登记的是租客，代客发布只能选房东客户。', en: 'This client is recorded as a tenant; only a landlord client’s home can be published.' },
  agreement_dates_missing: { zh: '这位客户还没有填代理协议的签署日和到期日。到「客户」里补上，再回来发布。', en: 'The representation agreement’s signing and expiry dates are not on file for this client. Add them under Clients, then publish.' },
  agreement_not_started: { zh: '客户簿里这份代理协议的签署日还没到。', en: 'The representation agreement on file has not started yet.' },
  agreement_expired: { zh: '客户簿里这份代理协议已经到期。续签后到「客户」里更新到期日，再发布或重新上架。', en: 'The representation agreement on file has expired. After renewing it, update the expiry date under Clients, then publish or relist.' },
  represented_ontario_only: { zh: '代客发布现在只支持安省的房源：RECO 注册只在安省有效。', en: 'Publishing for a client is available for Ontario homes only: a RECO registration covers Ontario.' },
  agent_listings_closed: { zh: '代客发布还没有对你的账号开放。', en: 'Publishing for a client is not open to your account yet.' },
  representation_not_found: { zh: '没有找到这套房的代表声明，请重新发布一次。', en: 'The representation declaration for this home was not found. Please publish again.' },
  representation_not_owner: { zh: '这份代表声明不属于这套房源所在的账号。', en: 'This declaration does not belong to the account that owns the listing.' },
  represented_lease_is_draft_only: { zh: '这是替房东客户起草的租约：在 Stayloop 里不能发给租客签署，也不能代房东签字。请打印或存成 PDF 交给房东本人。', en: 'This lease was drafted for a landlord client: it cannot be sent for signature here, and you cannot sign for the landlord. Print it or save it as a PDF for the landlord.' },
}

/** The database's refusal → what to tell the person. Null when the message is not one of these codes. */
export function repProblemText(code: string | null | undefined, zh: boolean): string | null {
  const key = (code ?? '').trim() as RepProblem
  const t = TEXT[key]
  return t ? (zh ? t.zh : t.en) : null
}

/** Today's date in Toronto (YYYY-MM-DD): the agreement dates are calendar days there. */
export function torontoToday(now: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Toronto', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now)
}

/**
 * Whether this client's agreement lets a home be published today — the same rule as the database's
 * representation_problem_for(), for showing it before the person presses publish. The database
 * still decides.
 */
export function clientProblem(c: Pick<LandlordClient, 'representation_agreement_at' | 'representation_agreement_expires_at'>, today: string): RepProblem | null {
  const from = (c.representation_agreement_at ?? '').slice(0, 10)
  const to = (c.representation_agreement_expires_at ?? '').slice(0, 10)
  if (!from || !to) return 'agreement_dates_missing'
  if (from > today) return 'agreement_not_started'
  if (to < today) return 'agreement_expired'
  return null
}

/** The landlord clients in the signed-in agent's own client book (RLS: own rows only). */
export async function loadLandlordClients(sb: SupabaseClient): Promise<LandlordClient[]> {
  const { data, error } = await sb.from('agent_clients')
    .select('id, name, representation_agreement_at, representation_agreement_expires_at')
    .eq('client_role', 'landlord').order('name', { ascending: true }).limit(500)
  if (error) return []
  return (data ?? []) as LandlordClient[]
}

/** Is 代客发布 open for the signed-in account? (app_config.agent_listings, decided in the database.) */
export async function agentListingsOpen(sb: SupabaseClient): Promise<boolean> {
  const { data, error } = await sb.rpc('agent_listings_open')
  return !error && data === true
}

/** How the declared home is named inside the second statement: 「地址，单元 3」 / "address, unit 3". */
export function declaredWhere(address: string, unit: string | null | undefined, zh: boolean): string {
  const u = (unit ?? '').trim()
  return [address.trim(), u ? (zh ? `单元 ${u}` : `unit ${u}`) : ''].filter(Boolean).join(zh ? '，' : ', ')
}

/**
 * The two statements a registered agent makes when publishing a landlord client's home — one
 * wording, used by the publish page's dialog (two checkboxes) and by the confirmation sheet a
 * connected personal agent shows (lib/agentLink/listingLink.ts). REPRESENTATION_BASIS names this
 * wording: change the text and the version together.
 */
export function representationStatements(where: string, zh: boolean): { agreement: string; consent: string } {
  return zh
    ? { agreement: '我的经纪公司与这位房东签有书面代理协议，现在有效。', consent: `业主已书面同意刊登这套房（${where}）的地址、租金和照片。` }
    : { agreement: 'My brokerage has a written representation agreement with this landlord, and it is in force.', consent: `The owner has consented in writing to advertising this home (${where}): its address, rent and photos.` }
}

/** What Stayloop does with the two statements — the paragraph under them on the page, and a note on the sheet. */
export function representationRecordNote(zh: boolean): string {
  return zh
    ? 'Stayloop 记录你的这两项声明和当时的注册资料，不替你保管协议原件。注册失效或协议到期时，这套房会自动下架。租约可以在 Stayloop 上起草，签字只能由房东本人完成。'
    : 'Stayloop records these two statements and your registration as it stood; it does not keep the agreement itself. If the registration lapses or the agreement expires, the home comes off the market automatically. You can draft the lease on Stayloop; only the landlord signs it.'
}

/**
 * Record the agent's declaration for one home. The id is made here so nothing has to be read back;
 * who the agent is, the registration and the agreement dates are written by the database.
 */
export async function declareRepresentation(sb: SupabaseClient, input: { clientId: string; address: string; unit?: string | null }): Promise<{ id: string | null; error: string | null }> {
  const id = crypto.randomUUID()
  const { error } = await sb.from('listing_representations').insert({
    id, client_id: input.clientId, address: input.address.trim().slice(0, 300), unit: (input.unit ?? '').trim().slice(0, 40) || null,
    agreement_confirmed: true, owner_consent_confirmed: true, basis_version: REPRESENTATION_BASIS,
  })
  return error ? { id: null, error: error.message } : { id, error: null }
}

/** For the listing-management rows: which of the agent's own listings are a client's, and whose. */
export async function loadRepresentationsOf(sb: SupabaseClient, ids: string[]): Promise<Map<string, { client_name: string; agreement_expires_at: string; client_id: string }>> {
  const out = new Map<string, { client_name: string; agreement_expires_at: string; client_id: string }>()
  const wanted = Array.from(new Set(ids.filter(Boolean)))
  if (!wanted.length) return out
  const { data } = await sb.from('listing_representations').select('id, client_id, client_name, agreement_expires_at').in('id', wanted.slice(0, 200))
  for (const r of (data ?? []) as { id: string; client_id: string; client_name: string; agreement_expires_at: string }[]) out.set(r.id, { client_name: r.client_name, agreement_expires_at: r.agreement_expires_at, client_id: r.client_id })
  return out
}
