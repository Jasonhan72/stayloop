// 对话里做租客筛查 · 第二期 (2026-12-08): an agent's 「也记在客户名下」.
//
// A verified agent screens in their own name. When a landlord client has confirmed a delegation that
// allows screening and is still live, the screening can also be recorded under that client: the client
// then reads the report in their own account, and the agent keeps reading it only while the delegation
// is live (row-level security on `screenings`). It is the screening page's `?delegation=<id>` — the
// client table's 「发起筛查」 — offered on the card.
//
// What decides is the stored delegation, not this list: `guard_screening_delegation` checks, when the
// row is inserted, that the delegation is the caller's, active, unexpired and allows screening, and
// freezes `delegation_id` afterwards. The list only spares the person a refusal. It offers what the
// client table offers: landlord clients only — a screening is of a landlord client's applicants; for a
// tenant client the agent is on the other side — and never preselects one.
import { getSupabaseBrowser } from '@/lib/supabase'
import { allows, type DelegationAction, type DelegationStatus } from '@/lib/delegations/shared'

export type ScreenDelegation = { id: string; who: string; until: string }

type Row = { id: string; principal_name: string | null; principal_email: string | null; client_id: string | null; allowed_actions: DelegationAction[] | null; status: DelegationStatus; expires_at: string }

/** Which of these delegations a screening may be recorded under, given each client's side. Pure. */
export function screenableDelegations(rows: Row[], clientRole: Record<string, string | null | undefined>, now: Date = new Date()): ScreenDelegation[] {
  const out: ScreenDelegation[] = []
  for (const d of rows) {
    if (!d || !d.client_id || clientRole[d.client_id] !== 'landlord') continue
    if (!allows({ status: d.status, expires_at: d.expires_at, allowed_actions: d.allowed_actions ?? [] }, 'screen', now)) continue
    const who = (d.principal_name || d.principal_email || '').trim()
    if (!who) continue
    out.push({ id: d.id, who, until: d.expires_at.slice(0, 10) })
  }
  return out
}

/** The signed-in agent's own live delegations that allow screening, landlord clients only. Any failure = none. */
export async function readScreenDelegations(uid: string): Promise<ScreenDelegation[]> {
  try {
    const sb = getSupabaseBrowser()
    const { data } = await sb
      .from('delegations')
      .select('id, principal_name, principal_email, client_id, allowed_actions, status, expires_at')
      .eq('delegate_auth_id', uid)
      .eq('status', 'active')
      .gt('expires_at', new Date().toISOString())
      .order('expires_at', { ascending: true })
      .limit(50)
    const rows = (data ?? []) as Row[]
    const ids = Array.from(new Set(rows.map((r) => r.client_id).filter((x): x is string => !!x)))
    if (!ids.length) return []
    const { data: clients } = await sb.from('agent_clients').select('id, client_role').in('id', ids)
    const role: Record<string, string | null> = {}
    for (const c of (clients ?? []) as { id: string; client_role: string | null }[]) role[c.id] = c.client_role
    return screenableDelegations(rows, role)
  } catch {
    return []
  }
}

/** The database's refusal of a delegation that ended between the card being read and the run starting. */
export const DELEGATION_DB_ERROR = 'delegation_invalid'
export const delegationEndedText = (zh: boolean) =>
  zh
    ? '这份委托已经失效（到期，或被客户撤销），所以这次筛查没有建立。把「报告记在谁名下」改成只记在你名下，或换一位客户，再开始。'
    : 'That delegation has ended (it expired, or the client revoked it), so the screening was not created. Change “who the report is recorded under” to yourself only, or pick another client, and start again.'
