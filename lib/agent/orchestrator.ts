// Agent spine — orchestration helpers: role metadata, workflow stage
// labels, status derivation, and a rule-based message handler (MVP).
// Real model calls slot in here later without changing the page.
import { TurnStreamParser } from './turnStream'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { FoldedSource } from './foldedSources'
import type { TurnReceipt } from './receipt'
import type {
  AgentRole,
  AgentStatus,
  ChatAttachment,
  DraftListing,
  ListingCard,
  MemoryItem,
  PendingAction,
  Recommendation,
  WorkflowState,
  MarketInsight,
  FollowUp,
  ChatMessage,
} from './types'
import { writeAuditEvent } from './audit'
import { upsertMemories } from './memory'
import { ATTACH_MAX_BYTES, ATTACH_MAX_FILES } from './attachments'
import { ROLE_THEME } from '../roleTheme'

export const ROLE_META: Record<
  AgentRole,
  { name: string; accent: string; tagline: string; workflowType: string }
> = {
  tenant: {
    name: 'AI Agent',
    accent: ROLE_THEME.tenant.accent,
    tagline: '开口找房、约看、一键申请 —— 资料只在你点头时分享。',
    workflowType: 'tenant_rental',
  },
  landlord: {
    name: 'AI Agent',
    accent: ROLE_THEME.landlord.accent,
    tagline: '读懂每份申请、同步尽调、守住合规 —— 你只点头。',
    workflowType: 'landlord_screening',
  },
  agent: {
    name: 'AI Agent',
    accent: ROLE_THEME.agent.accent,
    tagline: '把行政杂活理顺,把时间留给带看与关系。',
    workflowType: 'agent_fieldwork',
  },
}

// Ordered workflow stages per role → bilingual label, used by
// WorkflowStatusPanel (resolved per lang) and the turn's stage hint.
export const WORKFLOW_STAGES: Record<AgentRole, { key: string; label: { zh: string; en: string } }[]> = {
  tenant: [
    // 2026-11-25: was 「身份验证 · 身份章」 — there is no identity step a tenant does on arrival, and no stamp.
    { key: 'intake', label: { zh: '开始 · 说说你的情况', en: 'Getting started' } },
    { key: 'preference_collection', label: { zh: '设定偏好 · 区域 / 预算 / 户型', en: 'Set preferences · area / budget / layout' } },
    { key: 'passport_readiness', label: { zh: '准备申请包', en: 'Prepare the application pack' } },
    { key: 'shortlist_and_apply', label: { zh: '筛选房源 + 提交意向', en: 'Shortlist homes + apply' } },
    { key: 'application_review', label: { zh: '申请 → 房东审核 → 看房', en: 'Application → landlord review → viewing' } },
    { key: 'sign_and_move_in', label: { zh: '电子签约 + 入住', en: 'E-sign + move in' } },
  ],
  landlord: [
    { key: 'intake', label: { zh: '接入房源 / 申请', en: 'Connect listings / applications' } },
    { key: 'review_inbox', label: { zh: '审阅申请收件箱', en: 'Review application inbox' } },
    { key: 'screening', label: { zh: '多维核查 + 排序', en: 'Multi-dimension screening + ranking' } },
    { key: 'decision', label: { zh: '一页式决策包 → 拍板', en: 'One-page decision pack → decide' } },
    { key: 'lease', label: { zh: '起草租约 + 签署', en: 'Draft lease + sign' } },
  ],
  agent: [
    { key: 'intake', label: { zh: '接入转介', en: 'Take referrals' } },
    { key: 'task_inbox', label: { zh: '任务收件箱', en: 'Task inbox' } },
    { key: 'fieldwork', label: { zh: '带看 / 拍照 / 留痕', en: 'Showings / photos / records' } },
    { key: 'settlement', label: { zh: '成交分成结算', en: 'Deal-split settlement' } },
  ],
}

export function stageIndex(role: AgentRole, stage: string): number {
  const i = WORKFLOW_STAGES[role].findIndex((s) => s.key === stage)
  return i < 0 ? 0 : i
}

// Status is derived: an open approval dominates; otherwise Result if there's
// recent output; otherwise Idle. Understanding/Working are transient (set by
// the input bar while a message is in flight).
export function deriveStatus(pending: PendingAction[]): AgentStatus {
  if (pending.some((p) => p.status === 'pending')) return 'approval'
  return 'result'
}

export function nextBestAction(
  role: AgentRole,
  workflow: WorkflowState,
  pending: PendingAction[],
  lang: 'zh' | 'en' = 'zh'
): string {
  const open = pending.find((p) => p.status === 'pending')
  if (open) return open.title
  const stages = WORKFLOW_STAGES[role]
  const idx = stageIndex(role, workflow.current_stage)
  const cur = stages[idx]
  if (!cur) return lang === 'zh' ? '准备就绪' : 'Ready'
  return lang === 'zh' ? `下一步 · ${cur.label.zh}` : `Next · ${cur.label.en}`
}

/** The agent's suggestion list carries both 「RECO 注册核验」 and 「公开你的经纪主页」; which one applies
 *  depends on the registration (2026-11-17: a verified agent was told to go and get verified). Until the
 *  hats are known neither is shown. Other hats' lists pass through. */
export function recommendationsForAgent<T extends { id: string }>(items: readonly T[], registrationLive: boolean | null): T[] {
  return items.filter((r) => (r.id === 'verify' ? registrationLive === false : r.id === 'profile' ? registrationLive === true : true))
}

// MVP rule-based recommendations. For tenants we surface the next concrete
// move; later this reads from listings/applications.
export function buildRecommendations(
  role: AgentRole,
  _workflow: WorkflowState
): Recommendation[] {
  switch (role) {
    case 'tenant':
      return [
        { id: 'passport', title: { zh: '备好收入材料', en: 'Get your income documents ready' }, description: { zh: '工资单、在职信和近 3 个月流水放在一起，房东要时一次交齐。', en: 'Keep pay stubs, the employment letter and 3 months of statements together so you can send them in one go.' }, href: '/tenant/passport', badge: 'NUDGE' },
        { id: 'browse', title: { zh: '看 AI 今天筛的房源', en: "See today's AI-screened listings" }, description: { zh: '已按你的预算与区域过滤。', en: 'Filtered by your budget and area.' }, href: '/listings', badge: 'SHORTLIST' },
        { id: 'apps', title: { zh: '查看申请进度', en: 'Track application progress' }, description: { zh: '跟踪每份意向与房东回应。', en: 'Follow each application and landlord response.' }, href: '/tenant/applications', badge: 'STATUS' },
      ]
    case 'landlord':
      return [
        { id: 'applicants', title: { zh: '审阅新申请', en: 'Review new applications' }, description: { zh: '按质量排序并逐条解释。', en: 'Ranked by quality, each one explained.' }, href: '/landlord/applicants', badge: 'INBOX' },
        { id: 'screening', title: { zh: '多维核查报告', en: 'Multi-dimension screening report' }, description: { zh: '身份 / 收入 / 历史 / 行为,逐项可解释。', en: 'Identity / income / history / behaviour — each explainable.' }, href: '/screening', badge: 'SCREENING' },
        { id: 'finance', title: { zh: '租约与续约', en: 'Leases & renewals' }, description: { zh: '到期前 120 天给出合规续约方案。', en: 'Compliant renewal options 120 days before expiry.' }, href: '/landlord/leases', badge: 'LEASES' },
      ]
    case 'agent':
      return [
        { id: 'tasks', title: { zh: '今日任务', en: "Today's tasks" }, description: { zh: '带看 / 拍照 / Listing prep,授权范围已标注。', en: 'Showings / photos / listing prep, authorization scope marked.' }, href: '/agent/tasks', badge: 'TASKS' },
        { id: 'clients', title: { zh: '客户与回复', en: 'Clients & replies' }, description: { zh: '客户档案与跟进记录。', en: 'Client files and follow-ups.' }, href: '/agent/clients', badge: 'CLIENTS' },
        { id: 'verify', title: { zh: 'RECO 注册核验', en: 'RECO registration check' }, description: { zh: '认证后进入租客可选的经纪目录。', en: 'Once verified you appear in the tenant-facing directory.' }, href: '/agent/verify', badge: 'VERIFY' },
        // Shown instead of the one above once the registration is verified (lib/agent/ideas.ts swaps them).
        { id: 'profile', title: { zh: '认证与公开主页', en: 'Verification & public profile' }, description: { zh: '核验已通过。在这里公开或更新你的主页：介绍、语言、服务区域。', en: 'Your registration is verified. Publish or update your profile here: introduction, languages, areas.' }, href: '/agent/verify', badge: 'PROFILE' },
      ]
    default:
      return []
  }
}

// The Personal Agent turn (architecture §03/§04 + L3/L4). Calls the server
// reasoning route (/api/agent/turn — Claude + Compliance Guardrail), then
// persists what it learned through the caller's RLS-scoped client: implicit
// memory writes, a proposed approval card, and an audit event. The agent
// PROPOSES — the returned pending action still requires the user to approve it.
export type AgentTurn = {
  result: { title: string; body: string }
  memoryWrites: MemoryItem[]
  proposedAction: PendingAction | null
  nextStage: string | null
  listings?: ListingCard[]
  listingsSource?: 'stayloop' | 'realtor' | 'external'
  listingsNotice?: string
  listingsPage?: number
  links?: ChatMessage['links']
  market?: MarketInsight
  followups?: FollowUp[]
  draftListing?: DraftListing
  /** Set by the server when the person asked to import a signed lease; never on an anonymous turn. */
  leaseImport?: { id: string }
  /** Set by the server when a landlord or tenant said rent was received or paid; never on an anonymous turn. */
  rentRecord?: { id: string }
  /** Set by the server when a tenant asked to get the application pack ready; never on an anonymous turn. */
  packFill?: { id: string }
  /** 对话里做租客筛查 (2026-12-08): the reply carries the screening card. */
  screening?: { id: string }
  /** The reply rests on an applicant's documents or a screening report (the route says so). */
  applicantContent?: boolean
  /** Set by the server when the person asked for someone from the directory; never on an anonymous turn. */
  directory?: ChatMessage['directory']
  urlImages?: string[]
  /** What the turn read / did (lib/agent/receipt.ts). */
  receipt?: TurnReceipt
  /** Knowledge-base references the reply cited (lib/kb/cite.ts). */
  knowledge?: ChatMessage['knowledge']
  /** Where things came from (lib/agent/foldedSources.ts). */
  sources?: FoldedSource[]
}

/** A PDF attachment with a base64 payload (by MIME type, or by extension when the browser gave none). */
export function isPdfAttachment(a: ChatAttachment): boolean {
  if (a.isImage || !a.dataUrl.includes(';base64,')) return false
  return a.isPdf === true || a.mediaType === 'application/pdf' || /\.pdf$/i.test(a.name)
}
// base64 inflates 4/3 over the 4 MB file cap.
const PDF_B64_MAX_CHARS = Math.ceil(ATTACH_MAX_BYTES / 3) * 4

export async function runAgentTurn(args: {
  // client/userId are absent on the anonymous path — there is nothing to
  // persist to and no RLS scope to persist under.
  client?: SupabaseClient
  userId?: string
  role: AgentRole
  agentName: string
  message: string
  memories: MemoryItem[]
  workflow: WorkflowState
  stageLabel?: string
  attachments?: ChatAttachment[]
  exclude?: string[]
  history?: { role: 'user' | 'agent'; text: string; applicant?: boolean }[]
  /** 对话里做租客筛查: a finished screening this conversation is about — the route reads the report under the caller's session. */
  screeningRef?: string
  /** The turn the screening card starts when scoring ends (the assistant goes through the report). */
  screeningResult?: boolean
  /** 第二期: the person came from a finished screening's page (「到 AI 对话里继续」) — the reply carries that screening's card. */
  screeningOpen?: boolean
  /** How many files the composer kept for the screening card (it takes more than a turn can read). */
  carryFiles?: number
  live: boolean
  // Anonymous preview turn: call the route WITHOUT Authorization (the server
  // runs real reasoning under its own strict per-IP limit) and skip every
  // persistence step — no memory upsert, no pending action, no audit event.
  anonymous?: boolean
  // UI language for the few client-authored strings in the turn result.
  lang?: 'zh' | 'en'
  /** The conversation this turn belongs to (agent_threads.id) — approval cards show only in it, and outcomes reopen it. */
  threadId?: string | null
  /** Asks the route to stream (2026-11-17): called with the reply text drafted so far, '' when a draft is
   *  withdrawn (a second model call started). The finished turn still comes back as the return value. */
  onDraft?: (text: string, sources?: ChatMessage['sources']) => void
}): Promise<AgentTurn> {
  const { client, userId, role, agentName, message, memories, workflow, stageLabel, attachments, exclude, history, live } = args
  const lang = args.lang === 'en' ? 'en' : 'zh'
  const anonymous = !!args.anonymous || !args.client || !args.userId
  const name = agentName || ROLE_META[role].name

  // Images → base64 blocks the route forwards to Claude Vision; all filenames
  // are passed as context so the agent knows what was attached.
  const images = (attachments ?? [])
    .filter((a) => a.isImage && a.dataUrl.includes(';base64,'))
    .map((a) => ({ media_type: a.mediaType, data: a.dataUrl.split(';base64,')[1] }))
  const attachmentNames = (attachments ?? []).map((a) => a.name)
  // Chips with no bytes behind them: an account that may screen in the conversation keeps a screening's worth
  // of files in the composer, and a turn carries only the first three small ones. The route is told which
  // names came without content, so the model is not left believing it saw a picture it was given only the name of.
  const unreadNames = (attachments ?? []).filter((a) => !a.dataUrl.includes(';base64,')).map((a) => a.name)
  // PDF attachments (乙 #9, 2026-10-16) → base64 the route extracts the text layer from
  // (≤ 3 files, ≤ 4 MB each — the same limits the composer applies). Anonymous previews
  // send them too; the server reads only the first one there.
  const documents = (attachments ?? [])
    .filter(isPdfAttachment)
    .slice(0, ATTACH_MAX_FILES)
    .map((a) => ({ name: a.name.slice(0, 120), media_type: 'application/pdf', data: a.dataUrl.split(';base64,')[1] }))
    .filter((d) => d.data.length <= PDF_B64_MAX_CHARS)

  // Authed turns attach the caller's session token (per-user cost gate).
  // Anonymous preview turns send NO Authorization — the route runs them under
  // its own strict per-IP anonymous limit with zero persistence.
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (!anonymous) {
    const { data: sessionData } = await client!.auth.getSession()
    const accessToken = sessionData?.session?.access_token
    if (!accessToken) throw new Error('turn failed: no session')
    headers.Authorization = `Bearer ${accessToken}`
  }

  // Hard client-side ceiling: the route heartbeats whitespace while it works,
  // so a stalled turn would otherwise hang this await indefinitely. 100s
  // aborts fetch AND body read; the error message matches the existing
  // /timeout/ classifier in useAgentSession's fallback copy.
  let res: Response
  let rawBody = ''
  // Stream mode: the finished turn as the stream delivered it (null = read the body as one JSON).
  let streamedTurn: Record<string, unknown> | null = null
  try {
    res = await fetch('/api/agent/turn', {
      method: 'POST',
      headers,
      body: JSON.stringify({ role, agentName: name, message, memories, workflow, stageLabel, images, attachment_names: attachmentNames, documents, exclude: exclude ?? [], history: history ?? [], lang, ...(!anonymous && args.screeningRef ? { screening_ref: args.screeningRef, ...(args.screeningResult ? { screening_result: true } : {}), ...(args.screeningOpen ? { screening_open: true } : {}) } : {}), ...(!anonymous && args.carryFiles ? { carry_files: args.carryFiles } : {}), ...(unreadNames.length ? { unread_names: unreadNames } : {}), ...(args.onDraft ? { stream: true } : {}) }),
      signal: AbortSignal.timeout(100_000),
    })
    // A 429 says which limit: Retry-After 600 = the site-wide anonymous cap, 3600 = this visitor's hour.
    if (!res.ok) throw new Error(`turn failed: ${res.status}${res.status === 429 ? ` retry-after=${res.headers.get('Retry-After') ?? ''}` : ''}`)
    // The route streams heartbeat whitespace then the JSON body; errors that
    // occur mid-stream arrive as { error } inside a 200 body.
    const reader = args.onDraft ? res.body?.getReader() : null
    if (reader) {
      // Draft events as they arrive, then the finished turn. Works against a server that did not
      // stream as well: the parser reads a single JSON body as the final payload.
      const parser = new TurnStreamParser()
      const decoder = new TextDecoder()
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        if (parser.feed(decoder.decode(value, { stream: true }))) args.onDraft!(parser.draft, (parser.sources ?? undefined) as ChatMessage['sources'])
      }
      parser.feed(decoder.decode())
      parser.end()
      if (!parser.final) throw new Error('turn failed: empty body')
      streamedTurn = parser.final
    } else {
      rawBody = await res.text()
    }
  } catch (e) {
    const name_ = (e as Error)?.name
    if (name_ === 'TimeoutError' || name_ === 'AbortError') throw new Error('turn failed: timeout')
    throw e
  }
  const turn = (streamedTurn ?? JSON.parse(rawBody)) as {
    error?: string
    reply: string
    memory_writes: MemoryItem[]
    proposed_action: null | {
      action_type: string
      title: string
      summary: string
      recipient_label?: string | null
      data_scope: string[]
      excluded_data: string[]
      risk_level: 'low' | 'medium' | 'high'
      metadata?: Record<string, string>
    }
    next_stage: string | null
    listings?: ListingCard[]
    listings_source?: 'stayloop' | 'realtor' | 'external'
    listings_notice?: string
    external_links?: ChatMessage['links']
    listings_page?: number
    market?: MarketInsight
    followups?: FollowUp[]
    draft_listing?: DraftListing
    lease_import?: { id: string }
    rent_record?: { id: string }
    directory?: ChatMessage['directory']
    pack_fill?: { id: string }
    screening?: { id: string }
    applicant_content?: boolean
    receipt?: TurnReceipt
    knowledge?: ChatMessage['knowledge']
    sources?: FoldedSource[]
    url_images?: string[]
    guardrail?: { flagged: boolean; notes: string[] }
  }

  if (turn.error) throw new Error(turn.error)

  const modelWrites = anonymous ? [] : (turn.memory_writes ?? [])

  // §05 — persist implicit memory (RLS-scoped). Best-effort. Never for
  // anonymous turns (no user, and the server already strips the writes).
  // The session merges the rows AS STORED (role, the pinned memory_type, source),
  // never the model's raw items — those can carry a type the row does not have,
  // and the panel's forget / edit then matched nothing (sweep 2026-10-01, C3).
  let memoryWrites: MemoryItem[] = []
  if (live && !anonymous && modelWrites.length && client && userId) {
    memoryWrites = await upsertMemories(client, userId, role, modelWrites)
  }

  // Build the pending action. The model only proposes; this is an approval card.
  // Anonymous turns never carry one (server forces proposed_action=null; the
  // guard here is belt-and-suspenders — there is no userId to attribute it to).
  let proposedAction: PendingAction | null = null
  let replyBody = turn.reply
  if (turn.proposed_action && !anonymous && userId) {
    const pa = turn.proposed_action
    const base = {
      user_id: userId,
      workflow_id: workflow.workflow_id ?? null,
      role,
      action_type: pa.action_type,
      title: pa.title,
      summary: pa.summary,
      recipient_label: pa.recipient_label ?? null,
      data_scope: pa.data_scope ?? [],
      excluded_data: pa.excluded_data ?? [],
      risk_level: pa.risk_level,
      status: 'pending' as const,
      requires_approval: true,
      expires_at: null,
      // thread_id: the conversation this card was proposed in — the approval
      // audit event (decide_pending_action) and the execution audit copy it, so
      // the card shows only in that conversation, and its outcome can reopen it.
      metadata: { origin: 'agent_turn', ...(pa.metadata ?? {}), thread_id: args.threadId ?? null },
    }
    let id = (globalThis.crypto?.randomUUID?.() as string) || `act-${Date.now()}`
    let created_at = new Date().toISOString()
    let insertFailed = false
    if (live && client) {
      const { data, error } = await client
        .from('agent_pending_actions')
        .insert(base)
        .select('id,created_at')
        .single()
      if (!error && data) {
        id = data.id as string
        created_at = (data.created_at as string) ?? created_at
      } else if (error) {
        // A card that never persisted can't be approved — returning it would
        // render a phantom approval card. Drop it and tell the user instead.
        insertFailed = true
        console.warn('[agent] pending insert failed', error.message)
      }
    }
    if (insertFailed) {
      replyBody += lang === 'zh'
        ? '\n\n（提议动作保存失败，请重试）'
        : '\n\n(The proposed action failed to save — please try again)'
    } else {
      proposedAction = { ...base, id, created_at }
    }
  }

  // Audit the turn (best-effort, RLS-scoped). Anonymous turns leave no trail
  // by contract — there is no actor to attribute the event to.
  if (!anonymous && client && userId) {
    await writeAuditEvent(client, {
      actorId: userId,
      actorType: 'user',
      action: `${role}_agent_turn`,
      targetType: 'agent_message',
      metadata: {
        message: message.slice(0, 500),
        thread_id: args.threadId ?? null,
        // Reply snippet feeds the nightly reflection pass (lib/agent/reflection.ts)
        // — without it the user-model synthesis only sees one side of the dialogue.
        // A reply that rests on an applicant's documents or a screening report is not kept here at all,
        // and the row says so: the reflection pass leaves the whole turn out of the account's profile.
        reply: turn.applicant_content === true ? '' : (replyBody || '').slice(0, 400),
        ...(turn.applicant_content === true ? { applicant_content: true } : {}),
        proposed: proposedAction?.action_type ?? null,
        // The guardrail is the compliance backstop we tell landlords exists;
        // its verdict was computed on every turn and then thrown away, so an
        // OHRC block or a stripped "already sent" claim left no trace in the
        // audit log the /audit pages render.
        guardrail_flagged: turn.guardrail?.flagged ?? false,
        guardrail_notes: (turn.guardrail?.notes ?? []).slice(0, 12),
      },
    })
  }

  return {
    result: { title: lang === 'zh' ? `${name} 回复` : `${name} replied`, body: replyBody },
    memoryWrites,
    proposedAction,
    nextStage: turn.next_stage,
    listings: turn.listings,
    listingsSource: turn.listings_source,
    listingsNotice: turn.listings_notice,
    listingsPage: turn.listings_page,
    links: turn.external_links,
    market: turn.market,
    followups: turn.followups,
    draftListing: turn.draft_listing,
    // an import needs an account: an anonymous turn never carries the card, whatever the response says
    leaseImport: !anonymous && turn.lease_import && typeof turn.lease_import.id === 'string' ? { id: turn.lease_import.id } : undefined,
    rentRecord: !anonymous && turn.rent_record && typeof turn.rent_record.id === 'string' ? { id: turn.rent_record.id } : undefined,
    directory: !anonymous && turn.directory && typeof turn.directory.id === 'string' && ['agents', 'repairs', 'professional'].includes(turn.directory.kind) ? turn.directory : undefined,
    packFill: !anonymous && turn.pack_fill && typeof turn.pack_fill.id === 'string' ? { id: turn.pack_fill.id } : undefined,
    screening: !anonymous && turn.screening && typeof turn.screening.id === 'string' ? { id: turn.screening.id } : undefined,
    applicantContent: !anonymous && turn.applicant_content === true ? true : undefined,
    receipt: turn.receipt,
    knowledge: turn.knowledge,
    sources: turn.sources,
    urlImages: turn.url_images,
  }
}
