// 对话里做租客筛查 · 谁能用 (2026-12-08).
//
// The owner's rule:「对于隐私的考虑，这些功能只对完成了注册和KYC流程的用户开放」, and for a landlord
//「有通过核验的房源就算」. The facts come from one database function (screening_chat_gate, migration
// 20261208f) asked with the caller's own session — the conversation route asks it before it lets an
// applicant's documents or a report reach the conversation model, and the browser asks it to decide
// whether the composer keeps extra files for a screening card. This file only turns those facts into
// a yes or a reason. Pure, except readChatGate.
//
//   open              the switch (app_config.screening_chat) is on for this account
//   registered        a real account with a confirmed e-mail (not an anonymous session)
//   landlord          holds the landlord hat
//   agent_live        RECO registration verified by hand and still live
//   verified_listing  at least one listing the account published itself passed the manual check
//   tools             phase two's door (app_config.screening_chat.tools, migration 20261208g): on the card,
//                     the applicant-verification link, the one-time unlock, and an agent's 「也记在客户名下」.
//                     Closed, the card is phase one's and points at the full report
//
// Who may screen at all is a different, older rule (lib/screening/roleGate.ts: a landlord, or an agent
// whose registration is live); this gate sits on top of it and never lets in anyone that rule keeps out.
import type { SupabaseClient } from '@supabase/supabase-js'

export type ChatGateFacts = { open: boolean; registered: boolean; landlord: boolean; agent_live: boolean; verified_listing: boolean; tools: boolean }

export const CLOSED_GATE: ChatGateFacts = { open: false, registered: false, landlord: false, agent_live: false, verified_listing: false, tools: false }

export type ChatGateWhy =
  | 'closed' // the switch is off for this account: the conversation behaves as it did before this existed
  | 'role' // a tenant's conversation, or an account that may not screen in the role it is speaking in
  | 'unregistered'
  | 'agent_not_live' // an agent's conversation, and the registration is not verified or has lapsed
  | 'no_verified_listing' // a landlord with no listing of their own that passed the check, and no live registration
  | null

/** `tools` is only ever true on an eligible gate: nobody who may not screen in the conversation gets its extras. */
export type ChatGate = { open: boolean; eligible: boolean; why: ChatGateWhy; tools: boolean }

export const NO_GATE: ChatGate = { open: false, eligible: false, why: 'closed', tools: false }

/** Only literal booleans count: a missing or malformed answer is a closed gate. */
export function parseChatGateFacts(raw: unknown): ChatGateFacts {
  if (!raw || typeof raw !== 'object') return CLOSED_GATE
  const r = raw as Record<string, unknown>
  const b = (k: string) => r[k] === true
  return { open: b('open'), registered: b('registered'), landlord: b('landlord'), agent_live: b('agent_live'), verified_listing: b('verified_listing'), tools: b('tools') }
}

/**
 * May this account, speaking as `role`, run a screening in the conversation?
 * The role must itself be allowed to screen (landlord hat on a landlord turn, live registration on an
 * agent turn). KYC is about the person, so either proof counts in either conversation.
 */
export function chatGateFor(role: string, facts: ChatGateFacts): ChatGate {
  if (!facts.open) return NO_GATE
  const no = (why: ChatGateWhy): ChatGate => ({ open: true, eligible: false, why, tools: false })
  if (role !== 'landlord' && role !== 'agent') return no('role')
  if (!facts.registered) return no('unregistered')
  if (role === 'agent') {
    // a live registration is both what lets an agent screen and the identity check
    if (!facts.agent_live) return no('agent_not_live')
    return { open: true, eligible: true, why: null, tools: facts.tools }
  }
  if (!facts.landlord) return no('role')
  if (!(facts.agent_live || facts.verified_listing)) return no('no_verified_listing')
  return { open: true, eligible: true, why: null, tools: facts.tools }
}

/** The reason in words, for the card-less reply and for the card's own refusal. */
export function chatGateText(why: ChatGateWhy, zh: boolean): string {
  switch (why) {
    case 'no_verified_listing':
      return zh
        ? '在对话里做租客筛查，要先有一套你自己发布、并通过 Stayloop 核验的房源（这是我们确认房东身份的办法）。还没有的话，筛查页照常可以用。'
        : 'Screening in the conversation needs one listing you published yourself that has passed Stayloop’s check — that is how we confirm a landlord. Until then the screening page works as before.'
    case 'agent_not_live':
      return zh
        ? '在对话里做租客筛查，经纪要先通过 RECO 注册核验，并且注册仍然有效。可以在「认证与主页」里提交或续期。'
        : 'Screening in the conversation needs a RECO registration that has been verified and is still live. Submit or renew it under “Verification & profile”.'
    case 'unregistered':
      return zh ? '在对话里做租客筛查，要先用确认过邮箱的正式账号登录。' : 'Screening in the conversation needs a registered account with a confirmed e-mail.'
    case 'role':
      return zh ? '租客筛查只给房东，或 RECO 注册有效的经纪。' : 'Tenant screening is for landlords and for agents whose RECO registration is live.'
    default:
      return ''
  }
}

/** Ask the database, as the signed-in caller. Any failure is a closed gate. */
export async function readChatGate(client: SupabaseClient): Promise<ChatGateFacts> {
  try {
    const { data, error } = await client.rpc('screening_chat_gate')
    if (error) return CLOSED_GATE
    return parseChatGateFacts(data)
  } catch {
    return CLOSED_GATE
  }
}
