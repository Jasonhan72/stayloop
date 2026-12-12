// What the AI conversation finishes, as an index: one entry per capability — its name, who has it, and the page
// of the product it belongs to (2026-12-12, second part of design/ai-agent-showcase-plan-2026-12-11.md: 「产品页的
// 模块、首页四个身份下面的模块，可以…带一个小标签『对话里能办』。一处数据，自动跟着变」).
//
// Two places read it:
//   · /ai builds its seven cards on these entries (lib/agent/capabilities.ts adds the sentence and the three
//     lines to each), so the page and the lines below cannot name different things;
//   · the 「对话里能办」 line (components/agent/InChatLine.tsx) — on the product page under each module
//     (`inChatOnPage`), and on the homepage under each identity's modules (`inChatFor`).
//
// It is small on purpose: the homepage's first load reads it, and the details stay with /ai.
//
// Who has a capability is what the conversation route does today (tests/aiPage20261211 holds each `roles` to
// the route's own condition), and for the product list's modules it is the same fact lib/agent/productModules.ts
// records as `reach` — tests/inChatLine20261212 holds the two together, module by module and role by role.
import type { AgentRole } from './types'

export type Words = { zh: string; en: string }
export type InChatKey = 'lease' | 'rent' | 'screening' | 'pack' | 'directory' | 'listings' | 'repair'

export type InChatEntry = {
  key: InChatKey
  title: Words
  /** who has it, in the order shown */
  roles: AgentRole[]
  /** the page of the product this belongs to: a module of the product list, or one of the header's own two (listings, screening) */
  page: string
  /** a gate an ordinary account may not pass, in two or three words — the line says it wherever it names the capability */
  gate?: Words
  /** the name as one role should read it, where the capability is narrower for that role than its name says */
  titleAs?: Partial<Record<AgentRole, Words>>
}

export const IN_CHAT_INDEX: InChatEntry[] = [
  { key: 'lease', title: { zh: '导入已签的租约', en: 'Bring in a signed lease' }, roles: ['landlord', 'tenant', 'agent'], page: '/leases/import' },
  { key: 'rent', title: { zh: '记租金', en: 'Record the rent' }, roles: ['landlord', 'tenant'], page: '/leases/import' },
  {
    key: 'screening', title: { zh: '租客筛查', en: 'Tenant screening' }, roles: ['landlord', 'agent'], page: '/screening',
    // a landlord with a verified listing of their own, an agent with a live RECO registration (lib/screening/chatGate.ts)
    gate: { zh: '需通过核验', en: 'verified accounts only' },
  },
  { key: 'pack', title: { zh: '填申请包', en: 'Fill the application pack' }, roles: ['tenant'], page: '/tenant/passport' },
  {
    key: 'directory', title: { zh: '找经纪、找师傅', en: 'Find an agent or a tradesperson' }, roles: ['landlord', 'tenant', 'agent'], page: '/agents',
    // lib/agent/directoryIntent.ts: a tenant's broken thing is a repair request, not a tradesperson to find;
    // an agent's own conversation is not where one looks for an agent
    titleAs: {
      tenant: { zh: '找经纪和专业服务', en: 'Find an agent or a professional' },
      agent: { zh: '找师傅和专业服务', en: 'Find a tradesperson or a professional' },
    },
  },
  { key: 'listings', title: { zh: '找房', en: 'Find a home' }, roles: ['tenant'], page: '/listings' },
  { key: 'repair', title: { zh: '报修', en: 'Report a repair' }, roles: ['tenant'], page: '/services' },
]

export function inChatEntry(key: InChatKey): InChatEntry {
  const e = IN_CHAT_INDEX.find((x) => x.key === key)
  if (!e) throw new Error(`no in-chat entry: ${key}`)
  return e
}

/** What the conversation finishes that belongs to a page of the product, for whoever has it. */
export function inChatOnPage(href: string): InChatEntry[] {
  return IN_CHAT_INDEX.filter((e) => e.page === href)
}

/** What the conversation finishes for one role. */
export function inChatFor(role: AgentRole): InChatEntry[] {
  return IN_CHAT_INDEX.filter((e) => e.roles.includes(role))
}

const ROLE_WORD: Record<AgentRole, Words> = {
  landlord: { zh: '房东', en: 'landlords' },
  tenant: { zh: '租客', en: 'tenants' },
  agent: { zh: '经纪', en: 'agents' },
}

/**
 * One entry as the line names it. For a role (`as`): the name as that role reads it. For no role (the product
 * page): the name, and whose it is when it is not all three's. A gate is said either way.
 */
export function inChatLabel(e: InChatEntry, zh: boolean, as?: AgentRole): string {
  const title = (as && e.titleAs?.[as]) || e.title
  const notes: string[] = []
  if (!as && e.roles.length < 3) notes.push(e.roles.map((r) => (zh ? ROLE_WORD[r].zh : ROLE_WORD[r].en)).join(zh ? ' · ' : ' and '))
  if (e.gate) notes.push(zh ? e.gate.zh : e.gate.en)
  if (!notes.length) return zh ? title.zh : title.en
  return zh ? `${title.zh}（${notes.join('，')}）` : `${title.en} (${notes.join(', ')})`
}
