// Who the public is told is renting a unit out, when that is not the landlord (代客发布, 2026-12-08).
//
// A listing an agent publishes for a landlord client carries `listed_by`, written by the database
// from the agent's RECO registration (never from anything typed on a form): the registered name,
// the one permitted descriptor, the employing brokerage — O. Reg. 567/05 s.12.1(1), (3), (4). Every
// surface that names the lister reads it through here, so the name never appears without the
// brokerage and a listing with `listed_by` is never called 「房东直租」.
import { categoryLabel, type AgentCategory } from '@/lib/agentProfile'

export type ListedBy = {
  kind: 'agent'
  name: string
  category: AgentCategory
  brokerage: string
  reco_number: string | null
  /** the agent's public page, when they have opened one */
  slug: string | null
}

/** A stored value → the shape the pages use; null for anything that is not a complete attribution. */
export function parseListedBy(v: unknown): ListedBy | null {
  if (!v || typeof v !== 'object') return null
  const o = v as Record<string, unknown>
  const name = typeof o.name === 'string' ? o.name.trim() : ''
  const brokerage = typeof o.brokerage === 'string' ? o.brokerage.trim() : ''
  if (o.kind !== 'agent' || !name || !brokerage) return null
  const category: AgentCategory = o.category === 'broker' || o.category === 'broker_of_record' ? o.category : 'salesperson'
  const reco = typeof o.reco_number === 'string' && /^[0-9]{7}$/.test(o.reco_number) ? o.reco_number : null
  const slug = typeof o.slug === 'string' && /^[a-z0-9][a-z0-9-]{1,58}[a-z0-9]$/.test(o.slug) ? o.slug : null
  return { kind: 'agent', name, category, brokerage, reco_number: reco, slug }
}

/** 「Mia Chen，地产销售代表」 — the registered name with its descriptor. Shown with the brokerage, never alone. */
export function listedByName(lb: ListedBy, zh: boolean): string {
  return `${lb.name}${zh ? '，' : ', '}${categoryLabel(lb.category, zh ? 'zh' : 'en')}`
}

/** 「Mia Chen，地产销售代表 · Avion Realty Inc., Brokerage」 */
export function listedByLine(lb: ListedBy, zh: boolean): string {
  return `${listedByName(lb, zh)} · ${lb.brokerage}`
}

/** The one-line source label on a card: 「经纪挂牌 · Mia Chen，地产销售代表 · Avion Realty Inc., Brokerage」 */
export function listedByCardLine(lb: ListedBy, zh: boolean): string {
  return `${zh ? '经纪挂牌' : 'Listed by'} · ${listedByLine(lb, zh)}`
}

/**
 * The word for the person an applicant deals with on this listing: the landlord, or — on a
 * represented listing — the listing agent. `cap` starts an English sentence.
 */
export function listerWord(lb: ListedBy | null | undefined, zh: boolean, cap = false): string {
  if (zh) return lb ? '挂牌经纪' : '房东'
  const w = lb ? 'the listing agent' : 'the landlord'
  return cap ? w.charAt(0).toUpperCase() + w.slice(1) : w
}

/** The same without the article, for button labels (「发消息给挂牌经纪」 / "Message the listing agent" are built by the caller). */
export function listerNoun(lb: ListedBy | null | undefined, zh: boolean): string {
  if (zh) return lb ? '挂牌经纪' : '房东'
  return lb ? 'listing agent' : 'landlord'
}

/** One sentence saying on whose behalf: shown wherever an applicant decides to write or apply. */
export function representsLandlordNote(lb: ListedBy, zh: boolean): string {
  return zh
    ? `这套房由挂牌经纪 ${listedByLine(lb, true)} 代表房东出租；你的提问和申请由这位经纪接收和回复，是否出租由房东决定。`
    : `This home is listed by ${listedByLine(lb, false)}, acting for the landlord. Your questions and application go to this agent; the landlord decides.`
}
