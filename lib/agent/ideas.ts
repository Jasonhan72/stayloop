// "想法" — what the assistant can do for you right now (2026-09-22, Muse
// benchmark item D). Pure and deterministic: no model call. Every idea
// carries a one-line *why* that names its evidence — a memory, the workflow
// stage, a pending card, the reflection profile — so the list never reads
// as generic marketing tips.
//
// Sources, in priority order:
//   1. Things waiting on the user (pending approvals) — always first.
//   2. The reflection profile (user_memories key `user_model`): current_focus
//      and goals become "shall I …" prompts.
//   3. The workflow stage: the next step of the role's pipeline.
//   4. Concrete memories (budget / area / move date …) → a check the
//      assistant can run against real data (rent benchmark, listings, renewals).
//   5. Existing recommendations (RecommendationDeck) as page links.
import { pickCardLang } from '@/lib/ui/cardLang'
import type { AgentRole, BiText, MemoryItem, PendingAction, Recommendation, WorkflowState } from './types'
import { WORKFLOW_STAGES, stageIndex } from './orchestrator'
import { formatMemoryValue } from './memory'

export type Idea = {
  id: string
  text: string
  why: string
  /** Sent into the conversation when tapped (deep link ?prompt=). */
  prompt?: string
  /** Or opened as a page. */
  href?: string
  kind: 'pending' | 'profile' | 'stage' | 'memory' | 'reco'
}

type Lang = 'zh' | 'en'
const t = (lang: Lang, zh: string, en: string) => (lang === 'zh' ? zh : en)
const bi = (v: BiText, lang: Lang) => (typeof v === 'string' ? v : v[lang])

type UserModel = { goals?: string[]; current_focus?: string; constraints?: string[] }

function readUserModel(memories: MemoryItem[]): UserModel | null {
  const row = memories.find((m) => m.key === 'user_model' && m.memory_type === 'system')
  if (!row) return null
  const v = row.value
  if (v && typeof v === 'object') return v as UserModel
  if (typeof v === 'string') {
    try { return JSON.parse(v) as UserModel } catch { return null }
  }
  return null
}

function findMemory(memories: MemoryItem[], re: RegExp): MemoryItem | undefined {
  return memories.find((m) => m.memory_type !== 'system' && (re.test(m.key) || re.test(m.label)))
}

// Keys are the real WORKFLOW_STAGES keys (lib/agent/orchestrator.ts).
const NEXT_STEP_PROMPT: Record<AgentRole, Record<string, { zh: string; en: string }>> = {
  tenant: {
    intake: { zh: '我想找房，先告诉你我的预算、区域和硬条件。', en: 'I want to find a place — let me give you my budget, area and must-haves.' },
    preference_collection: { zh: '按我说过的条件先找 6 套给我看看。', en: 'Find six places matching what I told you.' },
    passport_readiness: { zh: '申请需要准备哪些材料？帮我列清单。', en: 'What documents does an application need? Make me a checklist.' },
    shortlist_and_apply: { zh: '把候选房源做个对比表，告诉我该先看哪套、怎么申请。', en: 'Compare my shortlist and tell me which to see first and how to apply.' },
    application_review: { zh: '房东审核中我该准备什么？看房时能问什么？', en: 'What should I prepare while the landlord reviews, and what can I ask at the viewing?' },
    sign_and_move_in: { zh: '帮我逐条解释安省标准租约里要注意的地方，以及入住前要做什么。', en: 'Walk me through the Ontario standard lease and what to do before move-in.' },
  },
  landlord: {
    intake: { zh: '帮我把房源信息补齐后发布。', en: 'Help me complete the listing and publish it.' },
    review_inbox: { zh: '新申请有几份？帮我按材料齐全度排一下。', en: 'How many new applications? Rank them by completeness.' },
    screening: { zh: '筛查会看哪些文件、不看什么？', en: 'What does screening check, and what does it never check?' },
    decision: { zh: '录取通知和婉拒通知分别该怎么写才合规？', en: 'How do I word an acceptance and a decline compliantly?' },
    lease: { zh: '帮我起草安省标准租约，并提醒我续约的时间点。', en: 'Draft the Ontario standard lease and remind me of the renewal timeline.' },
  },
  agent: {
    intake: { zh: '替房东做租客筛查前，我需要哪三样东西？', en: 'What three things do I need before screening a tenant for a landlord?' },
    task_inbox: { zh: '这套房现在挂多少合适？', en: 'What should this unit list at right now?' },
    fieldwork: { zh: '帮我准备明天的带看包。', en: 'Prep tomorrow’s showing pack for me.' },
    settlement: { zh: '成交后 21 天内我要交什么？押金和附表 B 有哪些红线？', en: 'What must I deliver within 21 days of closing, and what are the hard lines on deposits and Schedule B?' },
  },
}

export function buildIdeas(args: {
  role: AgentRole
  lang: Lang
  agentName: string
  memories: MemoryItem[]
  workflow: WorkflowState | null
  pendingActions: PendingAction[]
  recommendations: Recommendation[]
}): Idea[] {
  const { role, lang, memories, workflow, pendingActions, recommendations } = args
  const out: Idea[] = []
  const seen = new Set<string>()
  const push = (i: Idea) => {
    const k = (i.prompt || i.href || i.text).toLowerCase()
    if (seen.has(k)) return
    seen.add(k)
    out.push(i)
  }

  // 1. Waiting on you.
  const pending = pendingActions.filter((a) => a.status === 'pending')
  if (pending.length) {
    push({
      id: 'pending',
      kind: 'pending',
      text: t(lang, `有 ${pending.length} 件事等你点头：${pickCardLang(pending[0].title, 'zh')}`, `${pending.length} waiting for your nod: ${pickCardLang(pending[0].title, 'en')}`),
      why: t(lang, '我不会替你决定，批准后才执行', 'I never decide for you — nothing runs until you approve'),
      href: `/${role}/todo`,
    })
  }

  // 2. Reflection profile.
  const um = readUserModel(memories)
  if (um?.current_focus) {
    push({
      id: 'focus',
      kind: 'profile',
      text: t(lang, `继续推进：${um.current_focus}`, `Keep going on: ${um.current_focus}`),
      why: t(lang, '这是你最近几次对话的重点', 'This is what your recent conversations centred on'),
      prompt: t(lang, `关于「${um.current_focus}」，下一步我该做什么？`, `About "${um.current_focus}" — what is my next step?`),
    })
  }
  for (const g of (um?.goals ?? []).slice(0, 2)) {
    push({
      id: `goal:${g}`,
      kind: 'profile',
      text: t(lang, `替你看看「${g}」进展到哪了`, `Check how "${g}" is going`),
      why: t(lang, '你提过这个目标', 'You mentioned this goal'),
      prompt: t(lang, `「${g}」现在进展到哪了？还差什么？`, `Where does "${g}" stand and what is still missing?`),
    })
  }

  // 3. Workflow next step.
  if (workflow) {
    const stages = WORKFLOW_STAGES[role]
    const idx = stageIndex(role, workflow.current_stage)
    const cur = stages[idx]
    const nxt = stages[idx + 1]
    const p = cur ? NEXT_STEP_PROMPT[role][cur.key] : undefined
    if (cur && p) {
      push({
        id: `stage:${cur.key}`,
        kind: 'stage',
        text: p[lang],
        why: t(lang, `你现在在「${cur.label.zh}」这一步${nxt ? `，下一步是「${nxt.label.zh}」` : ''}`, `You are at "${cur.label.en}"${nxt ? `, next is "${nxt.label.en}"` : ''}`),
        prompt: p[lang],
      })
    }
  }

  // 4. Concrete memories → a real check.
  const budget = findMemory(memories, /budget|预算/i)
  const area = findMemory(memories, /area|neighbou?rhood|区域|地区|location/i)
  if (role === 'tenant' && (budget || area)) {
    const b = budget ? formatMemoryValue(budget, lang) : ''
    const a = area ? formatMemoryValue(area, lang) : ''
    push({
      id: 'market',
      kind: 'memory',
      text: t(lang, `查一下${a ? ` ${a} ` : ''}这个季度的公开租金基准`, `Check this quarter’s public rent benchmark${a ? ` for ${a}` : ''}`),
      why: t(lang, `你记在案的${b ? `预算 ${b}` : ''}${b && a ? '、' : ''}${a ? `区域 ${a}` : ''}`, `From your saved ${b ? `budget ${b}` : ''}${b && a ? ' and ' : ''}${a ? `area ${a}` : ''}`),
      prompt: t(lang, `${a ? a : '我要找的区域'}${b ? `，预算 ${b}` : ''}，现在的行情怎么样？`, `${a ? a : 'my area'}${b ? `, budget ${b}` : ''} — what is the market like now?`),
    })
  }
  const moveDate = findMemory(memories, /move.?(in|date)|搬|入住/i)
  if (moveDate) {
    const d = formatMemoryValue(moveDate, lang)
    push({
      id: 'move',
      kind: 'memory',
      text: t(lang, `按「${d}」倒推，现在该做什么`, `Work back from "${d}" — what is due now`),
      why: t(lang, '你说过这个时间', 'You told me this date'),
      prompt: t(lang, `我计划 ${d} 搬家，从现在到那天每一步该什么时候做？`, `I plan to move ${d}; when should each step happen between now and then?`),
    })
  }
  if (role === 'landlord') {
    const unit = findMemory(memories, /address|unit|地址|房源|property/i)
    if (unit) {
      const u = formatMemoryValue(unit, lang)
      push({
        id: 'unit',
        kind: 'memory',
        text: t(lang, `看看 ${u} 现在的挂牌中位数`, `Check the current asking median for ${u}`),
        why: t(lang, '这是你记在案的房源', 'This is the unit on file'),
        prompt: t(lang, `${u} 同区同户型现在挂多少？`, `What are similar units to ${u} listing at now?`),
      })
    }
  }

  // 5. Existing recommendations as page links.
  for (const r of recommendations.slice(0, 3)) {
    if (!r.href) continue
    push({ id: `reco:${r.id}`, kind: 'reco', text: bi(r.title, lang), why: bi(r.description, lang), href: r.href })
  }

  return out.slice(0, 8)
}

/** Human labels for agent_audit_events.action codes (the audit page and the panel's 「最近替你办完」). */
export function auditActionLabel(action: string, lang: Lang, metadata?: Record<string, unknown>): string {
  const m = metadata || {}
  const to = typeof m.sent_to === 'string' ? m.sent_to : ''
  // Receipts say what actually went out (review 2026-10-01): a ticket whose email failed,
  // a needs-more request (not a decision), a quote approved without an entry notice.
  const ticketEmailed = m.emailed !== false
  const needsMore = m.decision === 'needs_more'
  const entryNoticeSent = m.entry_notice_sent !== false
  const hat = typeof m.hat === 'string' ? m.hat : ''
  const hatZh = ({ tenant: '租客', landlord: '房东', agent: '经纪', provider: '服务商' } as Record<string, string>)[hat] ?? ''
  const hatEn = ({ tenant: 'tenant', landlord: 'landlord', agent: 'agent', provider: 'provider' } as Record<string, string>)[hat] ?? 'new'
  // 个人 agent 的连接 · 第三期: what a connected personal agent did after the person confirmed it there.
  const viaRaw = m.via_agent_link as { name?: unknown } | null | undefined
  const via = viaRaw && typeof viaRaw === 'object' ? (typeof viaRaw.name === 'string' && viaRaw.name.trim() ? viaRaw.name.trim().slice(0, 60) : 'agent') : ''
  const rentDue = typeof m.due_date === 'string' ? m.due_date : ''
  const rentLate = m.status === 'late'
  const listingAt = typeof m.address === 'string' && m.address.trim() ? [m.address.trim(), typeof m.unit === 'string' && m.unit.trim() ? `#${m.unit.trim()}` : ''].filter(Boolean).join(' ').slice(0, 120) : ''
  const map: Record<string, { zh: string; en: string }> = {
    turn: { zh: '和你对话了一轮', en: 'A conversation turn' },
    agent_turn: { zh: '和你对话了一轮', en: 'A conversation turn' },
    approve_action: { zh: '你批准了一个动作', en: 'You approved an action' },
    reject_action: { zh: '你拒绝了一个动作', en: 'You rejected an action' },
    executed_send_renewal_letter: { zh: `发出续约函${to ? ` · ${to}` : ''}`, en: `Renewal letter sent${to ? ` · ${to}` : ''}` },
    executed_send_message: { zh: `发出消息${to ? ` · ${to}` : ''}`, en: `Message sent${to ? ` · ${to}` : ''}` },
    executed_rent_reminder: { zh: `发出租金提醒${to ? ` · ${to}` : ''}`, en: `Rent reminder sent${to ? ` · ${to}` : ''}` },
    executed_renewal_checkpoint: { zh: '续约触点已知悉', en: 'Renewal checkpoint acknowledged' },
    executed_showing_request: { zh: `看房请求已确认${to ? ` · ${to}` : ''}`, en: `Showing request accepted${to ? ` · ${to}` : ''}` },
    executed_listing_inquiry: { zh: `回复了房源提问${to ? ` · ${to}` : ''}`, en: `Listing question answered${to ? ` · ${to}` : ''}` },
    memory_forgotten: { zh: '按你的要求忘掉了一条记忆', en: 'Forgot a memory at your request' },
    terms_accepted: { zh: '你同意了服务条款（含房源信息使用规则）', en: 'You accepted the Terms (including the listing-data rules)' },
    listing_viewed: { zh: '你查看了一套房源', en: 'You viewed a listing' },
    listings_searched: { zh: '你搜索了房源', en: 'You searched listings' },
    password_renewed: { zh: '你更新了密码', en: 'You renewed your password' },
    memory_edited: { zh: '按你的要求改了一条记忆', en: 'Edited a memory at your request' },
    reflection: { zh: '更新了对你的了解', en: 'Updated what it knows about you' },
    // Actions seen in production on 2026-09-25 that used to fall through as
    // "pending action approved" / "work order dispatched" in the log.
    pending_action_approved: via
      ? { zh: `你在 ${via} 里确认了一件事`, en: `You confirmed an action in ${via}` }
      : { zh: '你批准了一张待批卡', en: 'You approved a card' },
    executed_thread_message: { zh: `发出消息${to ? ` · ${to}` : ''}`, en: `Message sent${to ? ` · ${to}` : ''}` },
    executed_record_rent: { zh: `记了一期租金${rentDue ? ` · ${rentDue} 到期的一期` : ''}${rentLate ? '（记为迟付）' : ''}`, en: `Rent payment recorded${rentDue ? ` · the period due ${rentDue}` : ''}${rentLate ? ' (as late)' : ''}` },
    executed_confirm_rent: { zh: `确认了对方记的一期租金${rentDue ? ` · ${rentDue} 到期的一期` : ''}`, en: `Rent record confirmed${rentDue ? ` · the period due ${rentDue}` : ''}` },
    // 第五期 (2026-12-08): a registered agent's listing for a landlord client, and a listing taken off the market or put back.
    executed_listing_publish: { zh: `代客发布了一套房源${listingAt ? ` · ${listingAt}` : ''}（等加照片和核验）`, en: `Home listed for a landlord client${listingAt ? ` · ${listingAt}` : ''} (awaiting photos and review)` },
    executed_listing_shelf: m.on_shelf === true
      ? { zh: `房源重新上架${listingAt ? ` · ${listingAt}` : ''}`, en: `Listing put back on the market${listingAt ? ` · ${listingAt}` : ''}` }
      : { zh: `房源下架${listingAt ? ` · ${listingAt}` : ''}`, en: `Listing taken off the market${listingAt ? ` · ${listingAt}` : ''}` },
    pending_action_rejected: { zh: '你拒绝了一张待批卡', en: 'You rejected a card' },
    approval_undone: { zh: '你在 60 秒内撤销了一次批准', en: 'You undid an approval within 60 s' },
    executed_maintenance_request: ticketEmailed
      ? { zh: `报修工单已建立并通知房东${to ? ` · ${to}` : ''}`, en: `Repair ticket filed and the landlord notified${to ? ` · ${to}` : ''}` }
      : { zh: '报修工单已建立，但通知房东的邮件没有发出', en: 'Repair ticket filed, but the email to the landlord did not go out' },
    executed_send_decision: needsMore
      ? { zh: `发出补材料通知${to ? ` · ${to}` : ''}`, en: `Request for more documents sent${to ? ` · ${to}` : ''}` }
      : { zh: `发出录取 / 婉拒通知${to ? ` · ${to}` : ''}`, en: `Decision notice sent${to ? ` · ${to}` : ''}` },
    executed_send_lease: { zh: `发出租约签署邀请${to ? ` · ${to}` : ''}`, en: `Lease sent for signature${to ? ` · ${to}` : ''}` },
    executed_dispatch_work_order: { zh: '按你的批准派出了维修工单', en: 'Work order dispatched as approved' },
    executed_approve_quote: entryNoticeSent
      ? { zh: '按你的批准通过了报价并发出进入通知', en: 'Quote approved and the entry notice sent' }
      : { zh: '按你的批准通过了报价；进入通知没有发出', en: 'Quote approved; the entry notice did not go out' },
    executed_accept_completion: { zh: '按你的批准验收了完工', en: 'Completion accepted as approved' },
    executed_relist_prompt: { zh: '重新挂牌提醒已知悉', en: 'Re-list prompt acknowledged' },
    work_order_dispatched: { zh: '你派出了一张维修工单', en: 'You dispatched a work order' },
    work_order_auto_dispatched: { zh: '按你的派单策略自动派出了维修工单', en: 'Work order auto-dispatched under your policy' },
    work_order_quote_auto_approved: { zh: '按你的预授权批准了紧急报价', en: 'Emergency quote approved under your pre-authorisation' },
    work_order_quote_overdue: { zh: '服务商逾期未报价，已提醒对方并给你改派建议', en: 'Contractor missed the quote deadline — reminded, reassignment suggested' },
    executed_work_order_overdue: { zh: '按你的批准撤回了逾期派单并重新建议', en: 'Overdue offer withdrawn and re-suggested as approved' },
    credential_expiry_reminder: { zh: '提醒了你即将到期的资质', en: 'Reminded you of an expiring credential' },
    delegation_proposed: { zh: '你向客户发出了委托确认请求', en: 'You asked a client to confirm a delegation' },
    delegation_confirmed: { zh: '委托已确认', en: 'Delegation confirmed' },
    delegation_revoked: { zh: '委托已撤销', en: 'Delegation revoked' },
    thread_attachment_viewed: { zh: '你查看了对话里的一个附件', en: 'You viewed a thread attachment' },
    thread_attachment_downloaded: { zh: '你下载了对话里的一个附件', en: 'You downloaded a thread attachment' },
    thread_export_generated: { zh: '你导出了一段聊天记录', en: 'You exported a chat history' },
    matter_export_generated: { zh: '你导出了一件事务的聊天记录', en: 'You exported a matter’s chat history' },
    work_order_receipt_generated: { zh: '你生成了一张工单结算回执', en: 'You generated a work-order settlement receipt' },
    assistant_avatar_generated: { zh: '你为 AI 助理生成了一个新头像', en: 'You generated a new avatar for the AI Agent' },
    application_file_viewed: { zh: '你查看了一份申请材料', en: 'You viewed an application document' },
    screening_created_from_application: { zh: '你从申请一键发起了筛查', en: 'You started a screening from an application' },
    lease_sent_for_signature: { zh: '你发出了租约签署邀请', en: 'You sent a lease for signature' },
    lease_signed_tenant: { zh: '租客签署了租约', en: 'The tenant signed the lease' },
    lease_signed_landlord: { zh: '房东签署了租约', en: 'The landlord signed the lease' },
    household_created_from_esign: { zh: '双签完成，在管租约已自动建立', en: 'Both signed — the managed tenancy was created' },
    maintenance_ticket_notified: { zh: '报修工单已通知对方', en: 'The other side was told about the repair ticket' },
    trust_api_screen_started: { zh: '合作方通过 Stayloop API 发起了筛查', en: 'A partner started a screening through the Stayloop API' },
    trust_api_passport_verify: { zh: '合作方通过 Stayloop API 读取了你授权的护照范围', en: 'A partner read the passport scopes you shared through the Stayloop API' },
    // Sweep 2026-10-01: events the fix pass started writing.
    work_order_dispatch_no_candidate: { zh: '没有符合资质的服务商可派——需要你在报修单上手动指派', en: 'No qualified provider to dispatch — assign one on the ticket' },
    delegation_link_resent: { zh: '你重新发送了委托确认链接', en: 'You re-sent a delegation confirmation link' },
    application_decision_drafted: { zh: '你起草了一份申请决定通知（等你批准后才发出）', en: 'You drafted an application decision notice (sent only once you approve it)' },
    // V0.8 (2026-10-17): consumer file access (Consumer Reporting Act s.12 / s.13 / s.12.1).
    consumer_request_created: { zh: '一位申请人请求查看自己的筛查档案', en: 'An applicant asked to see their screening file' },
    consumer_request_verified: { zh: '申请人确认了邮箱并提交了身份信息', en: 'The applicant confirmed their email and identity details' },
    consumer_file_disclosed: { zh: '向申请人披露了筛查档案', en: 'The screening file was disclosed to the applicant' },
    consumer_dispute_filed: { zh: '申请人对档案中的一项提出争议', en: 'The applicant disputed an item in their file' },
    consumer_dispute_resolved: { zh: '一项争议已处理（更正 / 补充 / 删除 / 维持）', en: 'A dispute was resolved (corrected / supplemented / deleted / maintained)' },
    correction_notice_emailed: { zh: '向收到过报告的人发出了更正通知', en: 'A correction notice was emailed to report recipients' },
    consumer_alert_set: { zh: '申请人在档案上设置了身份警示', en: 'The applicant placed an alert on their file' },
    consumer_email_verified: { zh: '申请人点开了确认邮件', en: 'The applicant opened the confirmation email' },
    consumer_request_confirm_match: { zh: '管理员确认了档案请求与筛查记录的匹配', en: 'An administrator confirmed which screening records belong to the request' },
    consumer_request_close: { zh: '管理员关闭了一条档案请求', en: 'An administrator closed a file request' },
    consumer_request_mark_delivered: { zh: '管理员记录了邮寄 / 电话方式的披露', en: 'An administrator recorded a mail / phone disclosure' },
    consumer_alert_revoked: { zh: '申请人撤销了身份警示', en: 'The applicant removed the alert from their file' },
    agent_profile_contact: { zh: '经公开主页联系了经纪', en: 'Contacted an agent from their public profile' },
    mls_handoff_requested: { zh: '请认证经纪把房源挂到 MLS®', en: 'Asked a verified agent to list the unit on MLS®' },
    mls_handoff_posted: { zh: '经纪回填了 MLS® 挂牌号与链接', en: 'The agent recorded the MLS® number and link' },
    mls_handoff_declined: { zh: '经纪未承接 MLS® 挂牌', en: 'The agent declined the MLS® listing' },
    mls_handoff_removed: { zh: 'MLS® 挂牌记录已撤下', en: 'MLS® listing record taken down' },
    agent_photo_set: { zh: '更新了主页照片', en: 'Profile photo updated' },
    routine_ran: { zh: `例行任务跑了一次${typeof m.title === 'string' ? ` · ${m.title}` : ''}${typeof m.count === 'number' ? ` · ${m.count} 项` : ''}`, en: `Routine ran${typeof m.title === 'string' ? ` · ${m.title}` : ''}${typeof m.count === 'number' ? ` · ${m.count} item(s)` : ''}` },
    agent_photo_removed: { zh: '移除了主页照片', en: 'Profile photo removed' },
    // V1.0 stage 4 (2026-10-16): applicant pack.
    applicant_pack_file_added: { zh: '你往申请包里添加了一份文件', en: 'You added a file to your application pack' },
    applicant_pack_file_removed: { zh: '你从申请包里删除了一份文件', en: 'You removed a file from your application pack' },
    applicant_pack_presented: { zh: '你出示了申请包（一键填入申请 / 导出 PDF / 分享）', en: 'You presented your application pack (filled an application / exported a PDF / shared)' },
    // V1.0 stage 3 (2026-10-16): rent evidence, confirmation, reminders, notice service records.
    rent_evidence_attached: { zh: '你给一期租金附上了回执', en: 'You attached a receipt to a rent period' },
    rent_confirmed: { zh: '你确认了对方记录的一期租金', en: 'You confirmed a rent period the other side recorded' },
    rent_due_pushed: { zh: 'AI 助理提醒了租客租金快到期', en: 'The AI Agent reminded the tenant that rent is due soon' },
    t776_export_generated: { zh: '你导出了一年的 T776 收支对照表', en: 'You exported a year’s T776 statement' },
    rent_late_pushed: { zh: 'AI 助理提醒了你一期租金到期后还没记收', en: 'The AI Agent nudged you about a rent period due with nothing recorded' },
    executed_rent_overdue: { zh: '你已知悉一期租金逾期（只是知悉，没有发出任何通知）', en: 'You acknowledged an overdue rent period (nothing was sent)' },
    executed_takedown_reminder: { zh: '你确认外面的房源帖子都撤下了，记录已关掉', en: 'You confirmed the outside ads are down; the records are closed' },
    notice_served_recorded: { zh: '你记录了一份官方通知的送达', en: 'You recorded serving an official notice' },
    // V1.0 stage 2 (2026-10-16): agent intake links.
    agent_intake_link_created: { zh: '你生成了一条客户收件链接', en: 'You created a client intake link' },
    agent_intake_link_revoked: { zh: '你撤销了一条客户收件链接', en: 'You revoked a client intake link' },
    agent_intake_received: { zh: '客户通过收件链接交来了材料，筛查记录已建立', en: 'A client sent documents through your intake link — a screening record was created' },
    tenant_landlord_contact_saved: { zh: '你记下了房东的联系邮箱', en: 'You saved your landlord\'s contact e-mail' },
    approval_abandoned: { zh: '你放弃了一张已批准但还没执行的卡片，什么也没有发出', en: 'You dropped an approved card that had not run — nothing was sent' },
    household_lease_attached_from_esign: { zh: '双签完成，新租约已接到原来的在管租约上', en: 'Both signed — the new lease was attached to the existing managed tenancy' },
    household_import_corrected: { zh: '你更正了导入的在管租约信息', en: 'You corrected an imported tenancy record' },
    // Audit 2026-10-12 (minor): events routes / triggers write that fell through as raw English.
    terms_confirmation_emailed: { zh: '已给你发了服务条款确认邮件', en: 'Terms confirmation email sent to you' },
    application_file_downloaded: { zh: '你下载了一份申请材料', en: 'You downloaded an application document' },
    hat_activated: { zh: `开通了${hatZh}身份`, en: `Activated the ${hatEn} role` },
    delegation_expired: { zh: '委托已到期', en: 'Delegation expired' },
    provider_verified: { zh: '管理员核验通过了服务商资料', en: 'Admin verified the provider profile' },
    provider_rejected: { zh: '管理员未通过服务商资料', en: 'Admin rejected the provider profile' },
    provider_suspended: { zh: '管理员暂停了服务商', en: 'Admin suspended the provider' },
    provider_expired: { zh: '管理员标记服务商资质已过期', en: 'Admin marked the provider’s credentials expired' },
    marketplace_config_changed: { zh: '管理员修改了服务市场设置（资质过期宽限）', en: 'Admin changed a marketplace setting (credential grace period)' },
    trust_api_key_created: { zh: '管理员发放了一把 Stayloop API 密钥', en: 'Admin issued a Stayloop API key' },
    trust_api_key_updated: { zh: '管理员更新了一把 Stayloop API 密钥', en: 'Admin updated a Stayloop API key' },
  }
  const hit = map[action] ?? map[action.replace(/^(tenant|landlord|agent)_/, '')]
  // done after the person confirmed it in their personal agent: the line says so, every time
  // (the repair executors' labels say 「按你的批准…」 for a card approved on Stayloop; said once is enough)
  if (hit && via && /^executed_/.test(action)) return lang === 'zh' ? `经 ${via} 确认 · ${hit.zh.replace(/^按你的批准/, '')}` : `Confirmed in ${via} · ${hit.en.replace(/ as approved$/, '')}`
  if (hit) return hit[lang]
  return action.replace(/_/g, ' ')
}
