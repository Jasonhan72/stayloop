'use client'

// Claude-style conversation panel for a Personal Agent workspace: a scrolling
// message thread (user ↔ agent bubbles) with the input pinned at the bottom.
import { useCallback, useEffect, useRef, useState } from 'react'
import { EXTERNAL_SOURCES, EXTERNAL_SOURCE_LABEL } from '@/lib/listings/externalSources'
import { supabase } from '@/lib/supabase'
import { notifyActivityChanged } from '@/lib/agent/useActivityLog'
import { isEmptyThread, threadLabel } from '@/lib/agent/threadList'
import { appendToThread, listThreads, type ThreadListRow } from '@/lib/agent/threads'
import { receiptIsEmpty } from '@/lib/agent/receipt'
import { useOnChange } from '@/lib/ui/useOnChange'
import { useSyncRef } from '@/lib/ui/useLatest'
import { useT } from '@/lib/i18n'
import AgentInputBar, { type ComposerDraft } from './AgentInputBar'
import { carriesForwardedMail, ownWords } from '@/lib/assistantMail/handoff'
import DraftListingChatCard from './DraftListingChatCard'
import LeaseImportChatCard from './LeaseImportChatCard'
import RentRecordChatCard from './RentRecordChatCard'
import DirectoryChatCard from './DirectoryChatCard'
import PackFillChatCard from './PackFillChatCard'
import type { DirectoryOffer } from '@/lib/agent/directoryIntent'
import ListingChatCard from './ListingChatCard'
import CommercialCompareTable from './CommercialCompareTable'
import BenchmarkTrendChart from './BenchmarkTrendChart'
import { benchmarkAttribution, statcanPeriodLabel, benchmarkLabel } from '@/lib/market/rentBenchmark'
import Link from 'next/link'
import { splitPaths } from '@/lib/agent/replyPaths'
import { pickCardLang } from '@/lib/ui/cardLang'
import { ROLE_THEME } from '@/lib/roleTheme'
import type { AgentRole, AgentStatus, ChatAttachment, ChatMessage, PendingAction, WorkflowState } from '@/lib/agent/types'
import ApprovalActionCard, { StalledActionRow } from './ApprovalActionCard'
import { decidedRowFor, type DecidedRowKind } from '@/lib/agent/chatCopy'
import type { DecideOutcome } from '@/lib/agent/approval-engine'
import { WORKFLOW_STAGES, stageIndex } from '@/lib/agent/orchestrator'
import { LISTINGS_PAGE, nextBatchPrompt, pageListings } from '@/lib/agent/listingPaging'
import { assistantStatusLine } from '@/lib/agent/statusLine'
import { splitCardsByThread, scheduledInThread } from '@/lib/agent/threadCards'
import { AssistantAvatar } from '@/lib/agent/avatars'
import IntakeCard from './IntakeCard'
import ScreeningChatCard, { screeningAskNotSent } from './ScreeningChatCard'
import { SCREENING_RESULT_ASK } from '@/lib/agent/screeningIntent'
import type { SendExtra } from '@/lib/agent/useAgentSession'
import { useScreeningChatGate } from '@/lib/screening/useChatGate'
import { intakeFor, type IntakeSpec } from '@/lib/agent/intake'

export const ACCENT: Record<AgentRole, string> = {
  tenant: ROLE_THEME.tenant.accent,
  landlord: ROLE_THEME.landlord.accent,
  agent: ROLE_THEME.agent.accent,
}

// Quick-start cards shown while the thread is empty.
// `key` names the guided intake in lib/agent/intake.ts: on the workspace page
// (signed in or preview) and the signed-in homepage a tap opens a step-by-step
// card in the thread — one question at a time, chips + free text, a review of
// the composed sentence — instead of dropping a 【…】 fill-in into the composer
// (user 2026-09-27: "不是简单复制这个标题内容到输入，要有一个一步步引导的过程").
// `prompt` is the demo sentence the ANONYMOUS homepage hero still sends as-is.
// The 2026-09-23 lesson stands: an example is never sent as the user's fact
// once they are signed in.
const SUGGESTIONS: Record<AgentRole, { key: string; icon: string; label: { zh: string; en: string }; prompt: { zh: string; en: string } }[]> = {
  tenant: [
    { key: 'find_home', icon: '🔍', label: { zh: '帮我找房', en: 'Find me a home' }, prompt: { zh: '帮我找市中心 $2,500 以内的一居室,最好离地铁近。', en: 'Find me a downtown 1-bed under $2,500, close to the subway.' } },
    { key: 'explain_lease', icon: '📄', label: { zh: '解读租约', en: 'Explain my lease' }, prompt: { zh: '帮我逐条解释租约里最需要注意的条款。', en: 'Walk me through the lease clauses I should watch out for.' } },
    { key: 'repair', icon: '🔧', label: { zh: '发起报修', en: 'Report a repair' }, prompt: { zh: '厨房水槽漏水,帮我整理成报修工单发给房东。', en: 'The kitchen sink is leaking — turn this into a repair ticket for my landlord.' } },
    { key: 'contact_landlord', icon: '✉️', label: { zh: '联系房东', en: 'Contact my landlord' }, prompt: { zh: '帮我给房东写一封信：厨房水龙头 10 月 2 日报修后还没人来，请本周安排维修。', en: 'Write to my landlord: the kitchen tap I reported on Oct 2 has not been looked at — please arrange a repair this week.' } },
    { key: 'applicant_pack', icon: '🗂️', label: { zh: '准备申请包', en: 'Build my application pack' }, prompt: { zh: '帮我准备申请包：申请表会问什么、要传哪些文件、房东会看到什么？', en: 'Help me build my application pack: what do applications ask for, which files should I add, and what does a landlord see?' } },
  ],
  landlord: [
    // The guided card collects the file; the sentence it composes opens the lease import card under the reply (lib/agent/leaseImportIntent.ts).
    { key: 'lease_import', icon: '📑', label: { zh: '导入已签租约', en: 'Import a signed lease' }, prompt: { zh: '我要导入一份已经签好的租约。', en: 'I want to import a lease that is already signed.' } },
    { key: 'screen', icon: '🔎', label: { zh: '租客筛查', en: 'Tenant screening' }, prompt: { zh: '我要筛查一位申请人：告诉我报告会查什么、需要准备哪些材料，然后带我开始。', en: 'I want to screen an applicant: tell me what the report checks, what documents I need, then take me to start.' } },
    { key: 'list', icon: '🏠', label: { zh: '发布房源', en: 'List a property' }, prompt: { zh: '我要发布一个新房源,你来帮我整理信息。', en: 'I want to list a new property — help me put it together.' } },
    { key: 'applications', icon: '📥', label: { zh: '看看新申请', en: 'Review applications' }, prompt: { zh: '帮我看看最新的申请,按质量排序并说明理由。', en: 'Review my latest applications, rank them and explain why.' } },
    { key: 'renewal', icon: '📝', label: { zh: '续约方案', en: 'Renewal options' }, prompt: { zh: '帮我看看哪些租约快到期了,给我续约方案和合规涨幅。', en: 'Which leases are coming up? Give me renewal options with the legal increase.' } },
    { key: 'compliance', icon: '⚖️', label: { zh: '合规检查', en: 'Compliance check' }, prompt: { zh: '帮我检查我的房源和租约有没有 RTA 合规风险。', en: 'Check my listings and leases for RTA compliance risks.' } },
  ],
  // Agent cards follow the Ontario leasing-agent workflow (research
  // 2026-09-13: RECO/TRESA leasing obligations, RTA s.106/s.134, OHRC
  // rental policy): screen the landlord client's applicants, price the
  // unit against real listings + the public rent benchmark, prep the showing, paper the lease,
  // stay inside the rules. Each card is backed by a real capability of
  // /api/agent/turn — no card promises what Brief cannot do.
  agent: [
    { key: 'agent_screen', icon: '🔎', label: { zh: '租客筛查', en: 'Tenant screening' }, prompt: { zh: '我替房东客户收到一份租房申请。帮我筛查这位申请人：告诉我报告会查什么、要申请人提交哪些材料，然后带我开始。', en: 'I have a rental application for my landlord client. Screen the applicant: tell me what the report checks, what the applicant must submit, then take me to start.' } },
    { key: 'pricing', icon: '📊', label: { zh: '挂牌定价', en: 'Price the listing' }, prompt: { zh: '帮客户的房源定租金：拉这个区域同户型的 Stayloop 在租挂牌和 CMHC / 统计局的公开租金基准做比价。', en: "Price my client's unit: pull live listings for the same area and unit type plus the CMHC / StatCan public rent benchmark for comparison." } },
    { key: 'showing', icon: '📋', label: { zh: '带看准备包', en: 'Showing prep pack' }, prompt: { zh: '帮我为下一场带看准备材料包：房东授权回答与不授权回答的清单、现场 checklist、要向申请人收的材料。', en: 'Prep my next showing: what the landlord authorised me to answer and what not, an on-site checklist, and the documents to collect from applicants.' } },
    { key: 'lease_deposit', icon: '📝', label: { zh: '租约与押金', en: 'Lease & deposit' }, prompt: { zh: '客户要签约了：安省标准租约和 OREA Form 400 各管什么、押金最多收多少、哪些费用不能收、签后几天内要给租客副本？', en: 'My client is ready to sign: what do the Ontario Standard Lease and OREA Form 400 each cover, how much deposit is allowed, which charges are prohibited, and when must the tenant get a copy?' } },
    { key: 'boundaries', icon: '🛡️', label: { zh: '合规边界', en: 'Compliance boundaries' }, prompt: { zh: '带看和收申请时：哪些问题不能问（人权法）、哪些话不能替房东答、TRESA 要我先给客户什么文件？', en: 'At showings and intake: which questions are off-limits (Human Rights Code), what must I not answer for the landlord, and what does TRESA require me to give a client first?' } },
  ],
}

/** The screening a later reply went through, for the screening card at `i`: the first one before the next card.
 *  (A card that was opened on a finished screening carries its own reference on the same message.) */
function screeningResultAfter(messages: ChatMessage[], i: number): string | undefined {
  for (let j = i + 1; j < messages.length; j++) {
    if (messages[j].screening) return undefined
    if (messages[j].screeningRef) return messages[j].screeningRef
  }
  return undefined
}

export default function AgentChat({
  role,
  agentName,
  status,
  messages,
  streamingText = null,
  streamingSources,
  onSend,
  onListingsShown,
  fill = false,
  pendingActions,
  onDecide,
  live = false,
  memoryCount = 0,
  workflow = null,
  scheduled,
  onUndo,
  draft,
  phaseLabel,
  phoneFill = false,
  hero = false,
  avatar = null,
  threadLoading = false,
  currentThreadId = null,
  avatarFallback = 'role',
  device = false,
  threadScopedCards = false,
  todoHref,
  onOpenAssistant,
}: {
  role: AgentRole
  agentName: string
  status: AgentStatus
  messages: ChatMessage[]
  /** The reply while it is being written (2026-11-17): shown in the agent's bubble in place of the
   *  thinking line, and replaced by the finished message. */
  streamingText?: string | null
  /** The folded-in sources of the reply being written: the same header line the finished message carries. */
  streamingSources?: ChatMessage['sources']
  onSend: (message: string, attachments?: ChatAttachment[], extra?: SendExtra) => void | Promise<void>
  /** Called with the addresses a 「换一批」 click reveals, so later searches exclude them. */
  onListingsShown?: (addresses: string[]) => void
  // `fill`: the parent sets the height (homepage hero sizes the chat to the
  // phone viewport). Default keeps the 70vh phone height the workspaces use.
  fill?: boolean
  // Muse benchmark 2026-09-22 (items B/C). Below lg the approval cards live
  // at the top of the thread; the avatar line shows what the assistant is
  // doing and opens the AI Agent sheet. Omit all four and the chat renders
  // exactly as before (homepage hero).
  pendingActions?: PendingAction[]
  /** May resolve with what the decision became (useAgentSession.decide); the collapsed line follows it. */
  onDecide?: (id: string, decision: 'approved' | 'rejected', option?: 'A' | 'B') => void | Promise<unknown>
  live?: boolean
  memoryCount?: number
  workflow?: WorkflowState | null
  /** Approved actions waiting out their undo window (lifecycle plan §2.5). */
  scheduled?: Record<string, { title: string; executeAt: number; threadId?: string | null }>
  onUndo?: (id: string) => void | Promise<void>
  /** Composer prefill from the page (workspace deep links). */
  draft?: ComposerDraft | null
  /** Lifecycle phase for the status line (replaces the V4 workflow stage). */
  phaseLabel?: string | null
  /** Phone (below md): the parent column sets the height and the chat bleeds edge to edge; md+ keeps the card. */
  phoneFill?: boolean
  /** Web assistant page (Muse web reference, 2026-09-25): the conversation IS the
   *  page — no card chrome, a 760px message column, no per-message orb, approvals
   *  in the thread at every width, a pill composer; the identity header hides from
   *  lg where the AssistantPanel shows it. Phones render exactly as phoneFill. */
  hero?: boolean
  /** Chosen avatar preset (lib/agent/avatars.tsx); null = the role orb. */
  avatar?: string | null
  /** A live thread is being fetched — hold the quick starts until it lands. */
  threadLoading?: boolean
  /** The open conversation (approval cards are scoped to it) and how to reopen another one. */
  currentThreadId?: string | null
  onOpenThread?: (id: string) => void | Promise<void>
  /** Signed-in workspace chat: show only this conversation's approval cards (lib/agent/threadCards.ts); the rest get a one-line pointer to `todoHref`. */
  threadScopedCards?: boolean
  todoHref?: string
  /** The chat head (avatar / status line) opens the AI Agent panel as a sheet below lg (2026-10-04); the page owns it. */
  onOpenAssistant?: () => void
  /** 'brand' = the signed-in user's one assistant (same face under every hat); 'role' = a demo persona's orb. */
  avatarFallback?: 'role' | 'brand'
  /** The workspace page owns the avatar state (the sheet's pencil changes it, 2026-09-27). */
  onAvatarChange?: (key: string | null) => void
  /** With `hero`: the phone layout at EVERY width — the chat sits in a phone-sized
   *  frame on a wide page (the homepage film, 2026-09-28: three people's phones
   *  side by side on a desktop), where the md:/lg: classes would otherwise switch
   *  to the web assistant page. Header shown, per-message orb, one-column quick
   *  starts, the phone composer row. */
  device?: boolean
}) {
  const { lang } = useT()
  const zh = lang === 'zh'
  const accent = ACCENT[role]
  // Quick-action templates land here; the page's deep-link draft wins when newer.
  const [chipDraft, setChipDraft] = useState<ComposerDraft | null>(null)
  const composerDraft = draft && (!chipDraft || draft.nonce > chipDraft.nonce) ? draft : chipDraft
  // Guided intake (2026-09-27): the open step-by-step card, if any. Workspace
  // page (hero) and any signed-in chat open one; the anonymous homepage demo
  // still sends the example sentence.
  const [intake, setIntake] = useState<{ spec: IntakeSpec; icon: string } | null>(null)
  const guided = live || hero
  // Cards the user decided in this session collapse to one line instead of
  // vanishing (the session hook drops them from pendingActions).
  const [decided, setDecided] = useState<{ id: string; title: string; decision: Decision }[]>([])
  // The line records what the decision became (an approval the RPC retired is not 「已批准」); one line per card.
  const recordDecided = (id: string, title: string, outcome: unknown, decision: 'approved' | 'rejected', stalledCard: boolean) => {
    const kind = decidedRowFor(outcome as DecideOutcome | undefined, decision, stalledCard)
    setDecided((prev) => {
      const rest = prev.filter((d) => d.id !== id)
      return kind ? [...rest, { id, title, decision: kind }].slice(-5) : rest
    })
  }
  // Only this conversation's cards appear in it; a new conversation starts clean (2026-10-04).
  const { here: cardsHere, elsewhere: cardsElsewhere } = splitCardsByThread(pendingActions ?? [], currentThreadId, threadScopedCards)
  const pending = cardsHere.filter((a) => a.status === 'pending')
  // Approved but not run (tab closed during the undo window, or the run failed): 现在执行 / 放弃.
  const stalled = cardsHere.filter((a) => a.status === 'approved')
  const scheduledIds = Object.keys(scheduled ?? {}).filter((id) => scheduledInThread(scheduled![id], currentThreadId, threadScopedCards))
  const elsewhereCount = cardsElsewhere.length
  // A decided line steps aside while the same card is counting down, waiting to be retried, or back to pending (undo).
  const liveIds = new Set([...pending.map((a) => a.id), ...stalled.map((a) => a.id), ...scheduledIds])
  const stageLabel = (() => {
    if (phaseLabel) return phaseLabel
    if (!workflow) return ''
    const st = WORKFLOW_STAGES[role][stageIndex(role, workflow.current_stage)]
    return st ? st.label[lang] : ''
  })()
  // Waiting = proposed or approved-not-run, here and in other chats — the same number as the panel's 待办 badge.
  const accountPending = cardsHere.length + cardsElsewhere.length
  const statusLine = assistantStatusLine({ status, pendingCount: accountPending, hasApprovals: !!pendingActions, stageLabel, memoryCount, zh })
  // A session chat (it has approvals) keeps the shadowed avatar and the normal-case status line, as before;
  // only a page that owns the AI Agent sheet makes the head a button (the homepage film's heads stay still).
  const sessionChat = !!pendingActions
  const canOpenSheet = !!onOpenAssistant
  // "↓" appears once the user has scrolled up more than ~160px from the newest
  // message (user 2026-09-25); tapping it returns to the bottom.
  const threadRef = useRef<HTMLDivElement>(null)
  // Scroll the thread itself, never the page: scrolling an element into view
  // also scrolls every scrolling ancestor, so a chat embedded in a longer page
  // (the homepage showcase, 2026-09-28) yanked the whole window to it on every
  // new message.
  const scrollToEnd = () => {
    const el = threadRef.current
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' })
  }
  const [showJump, setShowJump] = useState(false)
  const onThreadScroll = () => {
    const el = threadRef.current
    if (!el) return
    setShowJump(el.scrollHeight - el.scrollTop - el.clientHeight > 120)
  }
  const thinking = status === 'understanding' || status === 'working'
  // Listing cards come in pages of six; the server sends up to two pages per
  // turn. offset per message id: 0 = first page, 6 = the six ranked after.
  const [listingOffset, setListingOffset] = useState<Record<string, number>>({})
  // Per-conversation UI state: the collapsed "decided" lines, listing page
  // offsets (message ids repeat across threads) and an unsent chip template
  // belong to the thread they were made in (review 2026-09-25).
  useOnChange(currentThreadId, () => {
    setIntake(null)
    setDecided([])
    setListingOffset({})
    setChipDraft(null)
  })
  // A reply closes the guided card (own state, adjusted in the render where the count changes).
  useOnChange(messages.length, () => { if (messages.length > 1) setIntake(null) })
  useOnChange(`${messages.length}:${thinking}`, () => setShowJump(false))
  // 对话里做租客筛查 (2026-12-08): when a screening card's run is scored, the assistant is asked — on the
  // person's behalf, with no bubble of theirs — to go through the report. Held back while a turn is under way.
  // An account that may screen in the conversation gets the short screening guide (it hands the files to the card).
  const screenGate = useScreeningChatGate(live ? role : null)
  const guideOpts = { screeningChat: screenGate.eligible }
  // Stable across renders: the card keeps the function it was given for as long as its run lasts.
  const onSendRef = useRef(onSend); useSyncRef(onSendRef, onSend)
  const askLangRef = useRef(lang); useSyncRef(askLangRef, lang)
  const busyRef = useRef(false); useSyncRef(busyRef, thinking || threadLoading)
  // An ask that waits for a turn to end remembers the conversation it was made in: sent into whichever
  // conversation is open by then, the report and the sentence asked on the person's behalf landed in another
  // thread, and the card that asked never went through its report.
  const threadIdRef = useRef<string | null>(currentThreadId ?? null); useSyncRef(threadIdRef, currentThreadId ?? null)
  const scoredWaiting = useRef<{ id: string; thread: string | null }[]>([])
  const sendExplain = useCallback((id: string) => {
    void onSendRef.current(SCREENING_RESULT_ASK[askLangRef.current === 'en' ? 'en' : 'zh'], undefined, { screeningRef: id, screeningResult: true, silent: true })
  }, [])
  const explainScreening = useCallback((id: string) => {
    if (!busyRef.current) { sendExplain(id); return }
    if (!scoredWaiting.current.some((w) => w.id === id)) scoredWaiting.current.push({ id, thread: threadIdRef.current })
  }, [sendExplain])
  useEffect(() => {
    if (thinking || threadLoading) return
    const here = currentThreadId ?? null
    let next = scoredWaiting.current.shift()
    // made in another conversation: not sent here — its card asks again the next time it is on screen
    while (next && next.thread !== here) { screeningAskNotSent(next.id); next = scoredWaiting.current.shift() }
    if (next) sendExplain(next.id)
  }, [thinking, threadLoading, currentThreadId, sendExplain])
  useEffect(() => {
    scrollToEnd()
  }, [messages.length, thinking])
  // While the reply is being written the view follows it — unless the reader has scrolled up to read something.
  const streamingLen = streamingText ? streamingText.length : 0
  useEffect(() => {
    const el = threadRef.current
    if (!streamingLen || !el) return
    if (el.scrollHeight - el.scrollTop - el.clientHeight < 160) el.scrollTop = el.scrollHeight
  }, [streamingLen])

  return (
    <div className={`flex flex-col overflow-hidden bg-white ${hero ? 'h-full' : fill ? 'h-full rounded-2xl border border-line-divider shadow-sm' : phoneFill ? 'h-full md:h-[70vh] md:rounded-2xl md:border md:border-line-divider md:shadow-sm lg:h-full' : pendingActions ? 'h-[calc(100dvh-150px)] sm:h-[70vh] sm:rounded-2xl sm:border sm:border-line-divider sm:shadow-sm lg:h-full' : 'h-[70vh] rounded-2xl border border-line-divider shadow-sm lg:h-full'}`}>
      {/* header — centred avatar, name below it, then the status line, on every
          breakpoint (user 2026-09-24: "avatar 放中间，下面放名字", phone and web
          alike). Compact (~80px on phones, ~110px on desktop). Avatar / status
          open the AI Agent sheet (2026-10-04). */}
      <div className={`flex flex-none flex-col items-center px-4 pb-2 pt-3 ${device ? '' : 'md:border-b md:border-line-divider md:px-5 md:pb-3 md:pt-5'} ${hero && !device ? 'lg:hidden' : ''}`}>
        <button
          type="button"
          onClick={() => onOpenAssistant?.()}
          disabled={!canOpenSheet}
          aria-label={canOpenSheet ? (zh ? `打开 AI 助理 ${agentName}` : `Open your AI Agent ${agentName}`) : agentName}
          className={`flex-none rounded-full h-11 w-11 ${device ? '' : 'md:h-14 md:w-14'} ${sessionChat ? 'shadow-[0_4px_14px_rgba(27,27,60,.16)]' : ''} ${canOpenSheet ? '' : 'cursor-default'}`}
        >
          <AssistantAvatar avatar={avatar} role={role} className="h-full w-full" fallback={avatarFallback} />
        </button>
        <div className="flex min-w-0 max-w-full flex-col items-center">
          {/* Workspace page below lg (where the AssistantPanel is not shown): the
              hat as a text label beside the name (user 2026-09-25) — on the same
              row, so the phone header stays as short as before. */}
          {/* Plain, medium-weight name like Muse's — no pill (user 2026-09-25). */}
          <div className={`max-w-full truncate text-[17px] font-medium leading-tight tracking-tight text-ink ${device ? '' : 'md:text-[19px]'} mt-2`}>{agentName}</div>
          {/* No hat label by the name (user 2026-09-25, final round: "把所有这里的角色标记都去掉") —
              hats switch in the Header's identity menu. The status line opens the AI Agent sheet. */}
          <button type="button" onClick={() => onOpenAssistant?.()} disabled={!canOpenSheet} className={`mt-1 flex max-w-full items-center gap-1.5 font-mono text-[10.5px] tracking-eyebrow text-body-3 ${sessionChat ? 'normal-case' : 'uppercase'} ${canOpenSheet ? '' : 'cursor-default'}`}>
              <span className={`h-1.5 w-1.5 flex-none rounded-full ${status === 'working' || status === 'understanding' ? 'animate-pulse' : ''}`} style={{ background: accountPending ? '#F59E0B' : '#34D399' }} /> <span className="truncate">{statusLine}</span>
            </button>
        </div>
      </div>

      {/* thread */}
      <div className="relative flex min-h-0 flex-1 flex-col">
      <div ref={threadRef} onScroll={onThreadScroll} data-chat-thread className={`flex-1 overflow-y-auto px-4 py-4 ${device ? '' : hero ? 'md:px-10 md:py-6' : 'md:px-5 md:py-5'}`}>
      <div className={hero ? 'mx-auto w-full max-w-[760px] space-y-4' : 'space-y-4'}>
        {messages.map((m, i) => (
          <div key={m.id} className={'flex ' + (m.role === 'user' ? 'justify-end' : 'justify-start')}>
            {m.role === 'agent' && (
              <AssistantAvatar avatar={avatar} role={role} className={`mr-2 mt-0.5 h-7 w-7 flex-none ${hero && !device ? 'md:hidden' : ''}`} fallback={avatarFallback} />
            )}
            <div
              className={
                'flex min-w-0 flex-col gap-2 ' +
                (m.role === 'user' ? 'max-w-[82%] items-end' : m.listings?.length ? 'max-w-full flex-1' : 'max-w-[92%]')
              }
            >
              <div
                className={
                  'whitespace-pre-wrap rounded-2xl px-4 py-2.5 text-[14px] leading-relaxed ' +
                  (m.role === 'user' ? 'rounded-tr-sm text-white' : 'rounded-tl-sm bg-surface-chip text-body')
                }
                style={m.role === 'user' ? { background: accent } : undefined}
              >
                {m.role === 'agent' && m.sources && m.sources.length > 0 && (
                  <div data-testid="folded-sources" className="mb-1.5 text-[11.5px] leading-snug text-body-3">
                    {zh ? '折进来的：' : 'Folded in: '}
                    {m.sources.map((src, k) => (
                      <span key={`${src.href}-${k}`}>{k > 0 && ' · '}<Link href={src.href} className="text-brand underline-offset-2 hover:underline">{zh ? src.zh : src.en}</Link></span>
                    ))}
                  </div>
                )}
                {linkifyPaths(m.text)}
              </div>
              {m.role === 'user' && m.attachments && m.attachments.length > 0 && (
                <div className="flex flex-wrap justify-end gap-2">
                  {m.attachments.map((a, i) => {
                    const k = a.dataUrl.slice(0, 48) + a.name + i
                    return a.isImage && a.dataUrl ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img key={k} src={a.dataUrl} alt={a.name} className="h-24 w-24 rounded-lg border border-line-divider object-cover" />
                    ) : (
                      <span key={k} className="flex items-center gap-1.5 rounded-lg border border-line-divider bg-surface-chip px-2.5 py-1.5 text-[12px] text-body-2">
                        {a.isImage ? '🖼' : '📄'} {a.name}
                      </span>
                    )
                  })}
                </div>
              )}
              {m.role === 'agent' && m.listings && m.listings.length > 0 && (
                <div className="w-full">
                  {/* Street/building query with no exact-address hit — the
                      honest "same area, not that building" caveat. Matches
                      the external note bar's amber. */}
                  {m.listingsNotice && (
                    <div className="mb-1.5 text-[12px] leading-snug" style={{ color: '#B45309' }}>
                      {m.listingsNotice}
                    </div>
                  )}
                  {/* Responsive wrap grid — cards flow onto extra rows instead of
                      widening/clipping the chat container; tracks container width. */}
                  {(() => {
                    const size = m.listingsPage ?? LISTINGS_PAGE
                    const offset = listingOffset[m.id] ?? 0
                    const page = pageListings(m.listings, offset, size)
                    const shownTo = Math.min(offset + size, m.listings.length)
                    return (
                      <>
                        <div className="mb-1.5 font-mono text-[10.5px] uppercase tracking-eyebrow text-body-3">
                          {listingsHeader(page.visible, lang)}
                        </div>
                        <div className="grid gap-3 pb-2" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(min(240px, 100%), 1fr))' }}>
                          {page.visible.map((l) => (
                            <div key={l.id} className="min-w-0">
                              <ListingChatCard l={l} />
                            </div>
                          ))}
                        </div>
                        {/* Commercial shortlist: the whole set side by side —
                            area / clear / ask / TMI / annual / zoning / flags. */}
                        {m.listings.some((l) => l.kind === 'commercial') && <CommercialCompareTable listings={m.listings} />}
                        {/* 「换一批」: first click reveals the six ranked after (no
                            model turn); once nothing is held back it becomes a
                            real search — the server excludes every shown address. */}
                        <div className="flex items-center justify-between gap-3 pb-1">
                          <span className="font-mono text-[10.5px] uppercase tracking-eyebrow text-body-3">
                            {lang === 'zh' ? `第 ${offset + 1}–${shownTo} 套` : `${offset + 1}–${shownTo} of ${m.listings.length}`}
                          </span>
                          <button
                            type="button"
                            disabled={thinking}
                            onClick={() => {
                              if (page.next === 'reveal') {
                                const next = pageListings(m.listings!, offset + size, size)
                                onListingsShown?.(next.visible.map((l) => l.address))
                                setListingOffset((cur) => ({ ...cur, [m.id]: offset + size }))
                              } else void onSend(nextBatchPrompt(lang === 'zh'))
                            }}
                            className="rounded-full border border-line-strong bg-white px-4 py-1.5 text-[13px] font-semibold text-body transition hover:bg-surface-chip disabled:opacity-50"
                          >
                            {page.next === 'reveal'
                              ? (lang === 'zh' ? `换一批 · 还有 ${page.remaining} 套` : `Next batch · ${page.remaining} more`)
                              : (lang === 'zh' ? `换一批 · 再找 ${size} 套` : `Next batch · find ${size} more`)}
                          </button>
                        </div>
                      </>
                    )
                  })()}
                </div>
              )}
              {/* Proactive market context — real prices computed server-side */}
              {/* Deep links to Realtor.ca / Rentals.ca / Kijiji with the person's
                  criteria — where the rest of each site's results are. */}
              {m.role === 'agent' && !!m.links?.length && (
                <div className="mt-2 flex flex-wrap gap-2" data-testid="external-links">
                  {m.links.map((l) => (
                    <a key={l.url} href={l.url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 rounded-full border border-line-divider bg-white px-3 py-1 text-[12.5px] font-semibold text-brand hover:bg-surface-2">
                      {l.label} ↗
                    </a>
                  ))}
                </div>
              )}
              {m.role === 'agent' && m.market && (
                <div className="w-full max-w-[480px] rounded-xl border border-line-divider bg-white p-3.5">
                  <div className="flex items-center gap-1.5 font-mono text-[10px] font-bold uppercase tracking-eyebrow text-body-3">
                    📊 {lang === 'zh' ? `${m.market.area}${m.market.beds ? ` · ${m.market.beds} 房+` : ''} 真实行情` : `${m.market.area}${m.market.beds ? ` · ${m.market.beds}bd+` : ''} live market`}
                    {m.market.sample > 0 && (
                      <span className="font-normal normal-case">· {lang === 'zh' ? `样本 ${m.market.sample} 套` : `${m.market.sample} listings`}</span>
                    )}
                  </div>
                  {/* sample-derived rows only when a live asking-price sample
                      exists — a benchmark-only market (sample 0) skips straight to
                      the official benchmark below */}
                  {m.market.sample > 0 && (
                    <>
                      <div className="mt-2 flex items-baseline gap-3">
                        <span className="text-[18px] font-extrabold tracking-tight">${m.market.min.toLocaleString()}–${m.market.max.toLocaleString()}</span>
                        <span className="text-[12px] text-body-3">{lang === 'zh' ? '中位' : 'median'} <b className="text-body">${m.market.median.toLocaleString()}</b></span>
                      </div>
                      {/* budget position bar */}
                      <div className="relative mt-2.5 h-[6px] rounded-full bg-surface-chip">
                        <div className="absolute inset-y-0 rounded-full" style={{ left: '0%', width: '100%', background: 'linear-gradient(90deg,#6EE7B7,#FBBF24,#F87171)' , opacity: 0.35 }} />
                        {m.market.budget != null && m.market.max > m.market.min && (
                          <span
                            className="absolute top-1/2 h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white shadow"
                            style={{ background: accent, left: `${Math.min(98, Math.max(2, ((m.market.budget - m.market.min) / (m.market.max - m.market.min)) * 100))}%` }}
                            title={lang === 'zh' ? '你的预算' : 'Your budget'}
                          />
                        )}
                      </div>
                      <p className="mt-2 text-[12px] leading-relaxed text-body-2">
                        {marketVerdict(m.market, lang, role)}
                      </p>
                    </>
                  )}
                  {/* Official benchmark (2026-10-13): CMHC Rental Market Survey
                      average rent for the zone / condo sub-area (annual), or
                      StatCan's quarterly asking rent when CMHC has no row —
                      openly licensed, attribution printed under the figure. */}
                  {m.market.benchmark && (() => {
                    const b = m.market.benchmark
                    const bed = m.market.beds != null ? Math.min(m.market.beds, 3) : null
                    const what = lang === 'zh' ? (b.source === 'statcan' ? '挂牌均价' : '均租') : b.source === 'statcan' ? 'avg asking rent' : 'avg rent'
                    const bedLabel = bed == null ? '' : lang === 'zh' ? `${bed}${bed >= 3 ? '+' : ''} 房 ` : `${bed}${bed >= 3 ? '+' : ''}-bed `
                    const yoy = b.prev_avg != null && b.prev_avg > 0 ? (((b.avg - b.prev_avg) / b.prev_avg) * 100).toFixed(1) : null
                    return (
                      <div className="mt-2 border-t border-line-divider pt-2" data-testid="market-benchmark">
                        <p className="text-[11.5px] leading-relaxed text-body-3">
                          {lang === 'zh' ? '官方基准 · ' : 'Official benchmark · '}{benchmarkLabel(b, lang)}
                          {lang === 'zh' ? '：' : ': '}{bedLabel}{what} ${b.avg.toLocaleString()}
                          {yoy != null && <> · {lang === 'zh' ? '同比' : 'YoY'} {yoy}%</>}
                        </p>
                        {b.alt && (
                          <p className="text-[11.5px] leading-relaxed text-body-3" data-testid="market-benchmark-alt">
                            {lang === 'zh' ? `${b.alt.kind === 'condo' ? '出租公寓单元' : '专门出租公寓楼'} · CMHC · ${b.alt.area}：${bedLabel}均租 $${b.alt.avg.toLocaleString()}` : `${b.alt.kind === 'condo' ? 'Rental condo units' : 'Purpose-built apartments'} · CMHC · ${b.alt.area}: ${bedLabel}avg rent $${b.alt.avg.toLocaleString()}`}
                          </p>
                        )}
                        {b.source === 'cmhc' && b.asking && (
                          <p className="text-[11.5px] leading-relaxed text-body-3" data-testid="market-benchmark-asking">
                            {lang === 'zh' ? `统计局 ${statcanPeriodLabel(b.asking.period, 'zh')} 多伦多 CMA 挂牌均价：${bedLabel}$${b.asking.avg.toLocaleString()}` : `Statistics Canada ${statcanPeriodLabel(b.asking.period, 'en')} Toronto CMA asking average: ${bedLabel}$${b.asking.avg.toLocaleString()}`}
                          </p>
                        )}
                        <p className="mt-0.5 text-[10.5px] text-body-3">{benchmarkAttribution(b, lang)}</p>
                      </div>
                    )
                  })()}
                  {m.market.benchmark?.history && m.market.benchmark.history.length >= 4 && (
                    <BenchmarkTrendChart history={m.market.benchmark.history} accent={accent} lang={lang} />
                  )}
                </div>
              )}
              {m.role === 'agent' && ((m.receipt && !receiptIsEmpty(m.receipt)) || (m.memoryNotes && m.memoryNotes.length > 0)) && (
                <TurnReceiptCard receipt={m.receipt} memoryNotes={m.memoryNotes} knowledge={m.knowledge} zh={zh} />
              )}
              {m.role === 'agent' && live && currentThreadId && m.text.trim() && i > 0 && (
                <SendToTopic message={m} role={role} currentThreadId={currentThreadId} zh={zh} />
              )}
              {/* Proactive clarifying questions — tap an answer to send it */}
              {m.role === 'agent' && m.followups && m.followups.length > 0 && (
                <div className="w-full max-w-[480px] space-y-2.5">
                  {m.followups.map((f) => (
                    <div key={f.question}>
                      <div className="mb-1.5 text-[12px] font-bold text-body-2">{f.question}</div>
                      <div className="flex flex-wrap gap-1.5">
                        {f.options.map((o) => (
                          <button
                            key={o}
                            onClick={() => onSend(o)}
                            className="rounded-full border border-line-strong bg-white px-3 py-1.5 text-[12.5px] font-semibold text-body transition hover:text-white"
                            onMouseEnter={(e) => { e.currentTarget.style.background = accent; e.currentTarget.style.borderColor = accent }}
                            onMouseLeave={(e) => { e.currentTarget.style.background = ''; e.currentTarget.style.borderColor = '' }}
                          >
                            {o}
                          </button>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              )}
              {m.role === 'agent' && m.draftListing && (
                <div className="w-[280px]">
                  <DraftListingChatCard draft={m.draftListing} />
                </div>
              )}
              {/* 「导入已签租约」 finished in the thread (2026-11-24): the card under the reply, with the files the question carried */}
              {m.role === 'agent' && m.leaseImport && live && (
                <LeaseImportChatCard offer={m.leaseImport} role={role} attachments={messages[i - 1]?.role === 'user' ? messages[i - 1].attachments : undefined} />
              )}
              {/* 「记租金」 finished in the thread (2026-11-24): the card under the reply, started from what the person said */}
              {m.role === 'agent' && m.rentRecord && live && (
                <RentRecordChatCard offer={m.rentRecord} role={role} said={messages[i - 1]?.role === 'user' ? ownWords(messages[i - 1].text) : undefined} />
              )}
              {/* 「找人」 finished in the thread (2026-11-24): the directory's own rows and cards under the reply; the assistant sees none of them */}
              {m.role === 'agent' && m.directory && live && (
                <DirectoryChatCard offer={m.directory as DirectoryOffer} role={role} />
              )}
              {/* 「准备申请包」 finished in the thread (2026-11-25): the card under the reply, with the files the question carried */}
              {m.role === 'agent' && m.packFill && live && (
                <PackFillChatCard offer={m.packFill} role={role} attachments={messages[i - 1]?.role === 'user' ? messages[i - 1].attachments : undefined} />
              )}
              {/* 「租客筛查」 started in the thread (2026-12-08): the card under the reply takes every file the message
                  brought (not only the three the turn showed the model), never those of a forwarded e-mail */}
              {m.role === 'agent' && m.screening && live && (
                <ScreeningChatCard
                  offer={m.screening}
                  role={role}
                  attachments={messages[i - 1]?.role === 'user' ? messages[i - 1].attachments : undefined}
                  carryId={messages[i - 1]?.role === 'user' ? messages[i - 1].carryId : undefined}
                  fromMail={messages[i - 1]?.role === 'user' && carriesForwardedMail(messages[i - 1].text)}
                  resultRef={m.screeningRef ?? screeningResultAfter(messages, i)}
                  onScored={explainScreening}
                  tools={screenGate.tools}
                />
              )}
            </div>
          </div>
        ))}
        {/* Empty-state quick starts — one tap sends the prompt */}
        {/* Approvals at the END of the thread, where the auto-scroll lands
            (phone + tablet; the lg controls column shows the same cards).
            Decided ones collapse to one line. */}
        {onDecide && (decided.length > 0 || pending.length > 0 || stalled.length > 0 || scheduledIds.length > 0) && (
          <div className={`space-y-3 ${hero ? '' : 'lg:hidden'}`}>
            {decided.filter((d) => !liveIds.has(d.id)).map((d) => (
              <ScheduledRow key={d.id} id={d.id} title={d.title} decision={d.decision} onUndo={onUndo} zh={zh} />
            ))}
            {/* The countdown shows as soon as the approval is recorded (and for one resumed after a reload), not only after it ran. */}
            {scheduledIds.map((id) => (
              <ScheduledRow key={`run-${id}`} id={id} title={scheduled![id].title} decision="approved" scheduled={scheduled![id]} onUndo={onUndo} zh={zh} />
            ))}
            {stalled.map((a) => (
              <StalledActionRow
                key={`stalled-${a.id}`}
                action={a}
                compact
                onDecide={async (id, decision, option) => {
                  const outcome = await onDecide(id, decision, option)
                  recordDecided(id, a.title, outcome, decision, true)
                }}
              />
            ))}
            {pending.map((a) => (
              <ApprovalActionCard
                key={a.id}
                action={a}
                compact
                onDecide={async (id, decision, option) => {
                  const outcome = await onDecide(id, decision, option)
                  recordDecided(id, a.title, outcome, decision, false)
                }}
              />
            ))}
          </div>
        )}
        {onDecide && elsewhereCount > 0 && todoHref && !threadLoading && (
          <a href={todoHref} data-testid="cards-elsewhere" className={`block rounded-xl border border-dashed border-line-strong px-3.5 py-2.5 text-[12.5px] text-body-2 transition hover:border-brand hover:text-brand ${hero ? '' : 'lg:hidden'}`}>
            {zh ? `另有 ${elsewhereCount} 件待办来自其他对话，在待办页处理 →` : `${elsewhereCount} more to-do${elsewhereCount === 1 ? '' : 's'} from other conversations — open To-do →`}
          </a>
        )}
        {threadLoading && (
          <div className="py-6 text-center font-mono text-[11px] text-body-3">{zh ? '读取对话…' : 'Loading the conversation…'}</div>
        )}
        {/* Not in a device frame: the film scripts every turn, and five quick starts would bury a phone-sized thread. */}
        {!device && messages.length <= 1 && !thinking && !threadLoading && !intake && (
          <div className={`pl-9 pt-1 ${hero ? 'md:pl-0' : ''}`}>
            <div className="mb-2.5 font-mono text-[10.5px] font-bold uppercase tracking-eyebrow text-body-3">
              {guided ? (lang === 'zh' ? '从这里开始 · 我一步步问清楚，你只需要选' : 'Start here — I ask step by step, you tap') : (lang === 'zh' ? '试试这些 · 一句话开工' : 'Try one — a single sentence starts the work')}
            </div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {SUGGESTIONS[role].map((s) => (
                <button
                  key={s.label.en}
                  onClick={() => { const spec = guided ? intakeFor(s.key, guideOpts) : null; if (spec) setIntake({ spec, icon: s.icon }); else void onSend(s.prompt[lang]) }}
                  className="group flex items-center gap-3 rounded-xl border border-line-divider bg-white px-3.5 py-3 text-left transition hover:shadow-sm"
                  style={{ borderColor: undefined }}
                  onMouseEnter={(e) => { e.currentTarget.style.borderColor = accent }}
                  onMouseLeave={(e) => { e.currentTarget.style.borderColor = '' }}
                >
                  <span className="flex h-8 w-8 flex-none items-center justify-center rounded-lg text-[15px]" style={{ background: `${accent}14` }}>
                    {s.icon}
                  </span>
                  <span className="min-w-0">
                    <span className="block text-[13px] font-bold">{s.label[lang]}</span>
                    <span className="block truncate text-[11.5px] text-body-3">{guided && intakeFor(s.key, guideOpts) ? intakeFor(s.key, guideOpts)!.outline[lang] : s.prompt[lang]}</span>
                  </span>
                </button>
              ))}
            </div>
          </div>
        )}
        {intake && messages.length <= 1 && (
          <div className={`pt-1 ${hero ? 'md:pl-0' : 'pl-9'}`}>
            <IntakeCard
              spec={intake.spec}
              icon={intake.icon}
              lang={lang}
              accent={accent}
              onClose={() => setIntake(null)}
              onDraft={(text) => { setIntake(null); setChipDraft({ text, nonce: Date.now() }) }}
              onSend={async (text, atts) => { setIntake(null); await onSend(text, atts) }}
            />
          </div>
        )}
        {thinking && (
          <div className="flex justify-start">
            <AssistantAvatar avatar={avatar} role={role} className={`mr-2 mt-0.5 h-7 w-7 flex-none ${hero && !device ? 'md:hidden' : ''}`} fallback={avatarFallback} />
            {streamingText
              ? (
                // The reply as it is written. Same bubble as a finished message, so nothing jumps when the
                // finished one (with its cards and receipt) takes its place. Polite live region off: the
                // finished message is what a screen reader should read, once.
                <div className="max-w-[92%] min-w-0" aria-hidden="true" data-testid="agent-streaming">
                  <div className="whitespace-pre-wrap rounded-2xl rounded-tl-sm bg-surface-chip px-4 py-2.5 text-[14px] leading-relaxed text-body">
                    {streamingSources && streamingSources.length > 0 && (
                      <div className="mb-1.5 text-[11.5px] leading-snug text-body-3">
                        {zh ? '折进来的：' : 'Folded in: '}
                        {streamingSources.map((src, k) => <span key={`${src.href}-${k}`}>{k > 0 && ' · '}<span className="text-brand">{zh ? src.zh : src.en}</span></span>)}
                      </div>
                    )}
                    {linkifyPaths(streamingText)}<span className="sl-stream-caret" />
                  </div>
                  <style jsx>{`
                    .sl-stream-caret { display: inline-block; width: 6px; height: 1em; margin-left: 2px; vertical-align: -2px; border-radius: 1px; background: #94a3b8; animation: sl-caret 1s steps(2, start) infinite; }
                    @keyframes sl-caret { to { visibility: hidden; } }
                    @media (prefers-reduced-motion: reduce) { .sl-stream-caret { animation: none; } }
                  `}</style>
                </div>
              )
              : <ThinkingIndicator status={status} lang={lang} />}
          </div>
        )}
      </div>
      </div>
      {showJump && (
        <button
          type="button"
          onClick={scrollToEnd}
          aria-label={zh ? '回到最新消息' : 'Jump to the latest message'}
          className="absolute bottom-4 left-1/2 z-10 flex h-10 w-10 -translate-x-1/2 items-center justify-center rounded-full text-white shadow-lg ring-1 ring-white/30 transition hover:opacity-90"
          style={{ background: 'rgba(27,27,60,0.85)' }}
        >
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 5v14M5 12l7 7 7-7" /></svg>
        </button>
      )}
      </div>

      {/* input */}
      <div className={device ? 'border-t border-line-divider p-2' : hero ? 'border-t border-line-divider p-2 md:border-t-0 md:px-10 md:pb-5 md:pt-1' : 'border-t border-line-divider p-2 md:p-3'}>
        <div className={hero ? 'mx-auto max-w-[760px]' : ''}>
          <AgentInputBar agentName={agentName} role={role} onSend={onSend} disabled={thinking || threadLoading} draft={composerDraft} pill={hero} />
        </div>
      </div>
    </div>
  )
}

function marketVerdict(m: NonNullable<ChatMessage['market']>, lang: 'zh' | 'en', role: AgentRole = 'tenant'): string {
  // Agent pricing turns: the sample is comparables for a client's unit, so
  // the verdict reads as a pricing anchor rather than a tenant's budget.
  if (role === 'agent') {
    return lang === 'zh'
      ? `同区域同户型当前挂牌中位数 $${m.median.toLocaleString()}；按房源自身条件（楼层、朝向、家具、车位、入住时间）在区间内上下调整。`
      : `Current asking median for this area and unit type is $${m.median.toLocaleString()}; adjust within the range for the unit's own attributes (floor, exposure, furnishing, parking, move-in date).`
  }
  if (m.budget == null) {
    return lang === 'zh'
      ? '还没有预算 — 参考这个区间设一个,我按它帮你筛。'
      : 'No budget set yet — pick one from this range and I filter to it.'
  }
  if (m.budget < m.min) {
    return lang === 'zh'
      ? `你的预算 $${m.budget.toLocaleString()} 低于该区域当前区间,建议放宽预算或看邻近区域。`
      : `Your $${m.budget.toLocaleString()} budget sits below the current range — consider stretching it or nearby areas.`
  }
  if (m.budget < m.median) {
    return lang === 'zh'
      ? `你的预算 $${m.budget.toLocaleString()} 在中位以下,选择偏紧但可行 — 手快有。`
      : `Your $${m.budget.toLocaleString()} budget is below median — doable but tight; move fast on good ones.`
  }
  return lang === 'zh'
    ? `你的预算 $${m.budget.toLocaleString()} 在中位以上,该区域选择充裕,可以挑剔一点。`
    : `Your $${m.budget.toLocaleString()} budget clears the median — plenty of choice here, be picky.`
}

function listingsHeader(listings: NonNullable<ChatMessage['listings']>, lang: 'zh' | 'en'): string {
  const stay = listings.filter((l) => l.source === 'stayloop').length
  const parts: string[] = []
  if (stay) parts.push(lang === 'zh' ? `STAYLOOP ${stay} 套` : `STAYLOOP ${stay}`)
  // One count per site, in the fixed order — the header says where every card came from.
  let ext = 0
  for (const s of EXTERNAL_SOURCES) {
    const n = listings.filter((l) => l.source === s).length
    if (!n) continue
    ext += n
    parts.push(lang === 'zh' ? `${EXTERNAL_SOURCE_LABEL[s].toUpperCase()} ${n} 套` : `${EXTERNAL_SOURCE_LABEL[s].toUpperCase()} ${n}`)
  }
  return parts.join(' · ') + (ext ? (lang === 'zh' ? ' · 外部未经验证' : ' · UNVERIFIED EXTERNAL') : '')
}

function Dot({ delay }: { delay: string }) {
  return (
    <span
      className="inline-block h-1.5 w-1.5 animate-bounce rounded-full"
      style={{ background: '#A1A1AA', animationDelay: delay }}
    />
  )
}


// "Thinking…" indicator (2026-08-24): staged labels that advance with wall
// time, so a 10-second generation reads as progress instead of silence —
// understanding → thinking → checking your data → drafting the answer.
const THINKING_STAGES: { zh: string; en: string }[] = [
  { zh: '正在理解你的问题', en: 'Understanding your question' },
  { zh: '思考中', en: 'Thinking' },
  { zh: '正在核对你的数据', en: 'Checking your data' },
  { zh: '正在整理建议', en: 'Drafting the answer' },
]

function ThinkingIndicator({ status, lang }: { status: AgentStatus; lang: 'zh' | 'en' }) {
  const baseStage = status === 'understanding' ? 0 : 1
  const [stage, setStage] = useState(baseStage)
  useOnChange(status, () => setStage(baseStage))
  useEffect(() => {
    if (status !== 'working') return
    // Advance 思考中 → 核对数据 → 整理建议, then hold on the last stage.
    const timers = [
      setTimeout(() => setStage(2), 4000),
      setTimeout(() => setStage(3), 9000),
    ]
    return () => timers.forEach(clearTimeout)
  }, [status])
  const label = THINKING_STAGES[stage][lang === 'zh' ? 'zh' : 'en']
  return (
    <div className="flex items-center gap-2 rounded-2xl rounded-tl-sm bg-surface-chip px-4 py-3">
      <span className="flex items-center gap-1">
        <Dot delay="0s" />
        <Dot delay="0.15s" />
        <Dot delay="0.3s" />
      </span>
      <span className="sl-thinking-shimmer text-[12.5px] font-medium">{label}…</span>
      <style jsx>{`
        .sl-thinking-shimmer {
          background: linear-gradient(90deg, #94a3b8 20%, #334155 50%, #94a3b8 80%);
          background-size: 200% 100%;
          -webkit-background-clip: text;
          background-clip: text;
          color: transparent;
          animation: sl-shimmer 1.8s linear infinite;
        }
        @keyframes sl-shimmer {
          0% { background-position: 180% 0; }
          100% { background-position: -20% 0; }
        }
      `}</style>
    </div>
  )
}

// A decided card collapsed to one line. While the approval is inside its
// undo window it shows a live countdown and an 撤销 button (Muse/EliseAI
// plans 2026-09-22: sends can't be recalled, so the recall lives before the
// send).
type Decision = DecidedRowKind
function ScheduledRow({ id, title, decision, scheduled, onUndo, zh }: { id: string; title: string; decision: Decision; scheduled?: { title: string; executeAt: number }; onUndo?: (id: string) => void | Promise<void>; zh: boolean }) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!scheduled) return
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [scheduled])
  const left = scheduled ? Math.max(0, Math.ceil((scheduled.executeAt - now) / 1000)) : 0
  return (
    <div className="flex items-center gap-2 rounded-xl border border-line-divider bg-surface-chip px-3.5 py-2 text-[12.5px] text-body-2">
      <span className={decision === 'approved' ? 'text-success' : 'text-body-3'}>{decision === 'approved' ? '✓' : '✕'}</span>
      <span className="min-w-0 flex-1 truncate">
        {decision === 'rejected'
          ? (zh ? '已拒绝' : 'Rejected')
          : decision === 'abandoned'
            ? (zh ? '已放弃 · 没有执行' : 'Dropped · not run')
            : decision === 'expired'
              ? (zh ? '已失效 · 没有执行' : 'Expired · not run')
              : decision === 'not_run'
                ? (zh ? '没有执行 · 原因见上方消息' : 'Not run · see the message above')
                : scheduled
                  ? (zh ? `已批准 · ${left} 秒后执行` : `Approved · runs in ${left}s`)
                  // The outcome (sent / expired / failed) is the agent's line just above — this row never claims it.
                  : (zh ? '已批准 · 结果见上方消息' : 'Approved · see the result above')} · {pickCardLang(title, zh ? 'zh' : 'en')}
      </span>
      {scheduled && onUndo && (
        <button type="button" onClick={() => onUndo(id)} className="flex-none rounded-full border border-line-strong bg-white px-2.5 py-[3px] text-[11.5px] font-semibold text-body hover:border-danger hover:text-danger">{zh ? '撤销' : 'Undo'}</button>
      )}
    </div>
  )
}

// Internal paths the assistant is told to mention (e.g. /screening/app) render as links;
// everything else stays plain text. The list and the splitting live in lib/agent/replyPaths.ts.
function linkifyPaths(text: string) {
  const parts = splitPaths(text)
  if (parts.length === 1 && typeof parts[0] === 'string') return text
  return parts.map((part, i) =>
    typeof part === 'string'
      ? part
      : <Link key={i} href={part.href} className="font-semibold underline underline-offset-2" style={{ color: '#00ACE4' }}>{part.href}</Link>,
  )
}

// 回执卡 (第一批 ①③, 2026-10-25): what the turn read and did, one ✓ line each, then
// 「记住了：…」 for the memories it stored. Plain lines, no numbers the server did not count.
function TurnReceiptCard({ receipt, memoryNotes, knowledge, zh }: { receipt?: ChatMessage['receipt']; memoryNotes?: string[]; knowledge?: ChatMessage['knowledge']; zh: boolean }) {
  const read = receipt?.read ?? []
  const did = receipt?.did ?? []
  const refs = knowledge ?? []
  return (
    <div data-testid="turn-receipt" className="w-full max-w-[480px] rounded-xl border border-line-divider bg-white/70 px-3 py-2 text-[12px] leading-relaxed text-body-2">
      {read.length > 0 && (
        <div>
          <span className="font-mono text-[10px] uppercase tracking-eyebrow text-body-3">{zh ? '读了' : 'Read'}</span>
          {read.map((i, k) => <div key={`r${k}`}><span className="text-success">✓</span> {zh ? i.zh : i.en}</div>)}
        </div>
      )}
      {did.length > 0 && (
        <div className={read.length ? 'mt-1' : ''}>
          <span className="font-mono text-[10px] uppercase tracking-eyebrow text-body-3">{zh ? '做了' : 'Did'}</span>
          {did.map((i, k) => <div key={`d${k}`}><span className="text-success">✓</span> {zh ? i.zh : i.en}</div>)}
        </div>
      )}
      {memoryNotes && memoryNotes.length > 0 && (
        <div className={read.length || did.length ? 'mt-1 border-t border-line-divider pt-1' : ''}>
          {memoryNotes.map((n, k) => <div key={`m${k}`} data-testid="memory-note">{n}</div>)}
        </div>
      )}
      {refs.length > 0 && (
        <div className={read.length || did.length || memoryNotes?.length ? 'mt-1 border-t border-line-divider pt-1' : ''} data-testid="kb-references">
          <span className="font-mono text-[10px] uppercase tracking-eyebrow text-body-3">{zh ? '参考原文' : 'Sources'}</span>
          {refs.map((r) => (
            <div key={r.n} className="min-w-0 truncate">
              <span className="font-mono text-[10.5px] text-body-3">[{r.n}]</span>{' '}
              <a href={r.url} target="_blank" rel="noopener noreferrer" className="text-brand underline-offset-2 hover:underline">{r.title}{r.ref ? ` · ${r.ref}` : ''}</a>
              {r.date && <span className="text-body-3"> · {zh ? '合并至' : 'as of'} {r.date}</span>}
              {!r.inForce && <span className="text-amber-700"> · {zh ? '尚未生效' : 'not yet in force'}</span>}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

// 「送到 … 话题」(第三批 ⑦, 2026-10-25, Muse's 「已送到 X 侧聊天」): copy this reply into another
// conversation of the same hat as an assistant message, so a conclusion reached here is on
// record there too. The copy is appended with appendToThread; nothing is moved or deleted.
function SendToTopic({ message, role, currentThreadId, zh }: { message: ChatMessage; role: AgentRole; currentThreadId: string; zh: boolean }) {
  const { lang } = useT()
  const [open, setOpen] = useState(false)
  const [rows, setRows] = useState<ThreadListRow[] | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [done, setDone] = useState<string | null>(null)
  const load = async () => {
    setOpen(true)
    if (rows) return
    const all = await listThreads(supabase, 100).catch(() => [] as ThreadListRow[])
    setRows(all.filter((r) => r.role === role && r.id !== currentThreadId && !isEmptyThread(r, currentThreadId)))
  }
  const send = async (t: ThreadListRow) => {
    setBusy(t.id)
    const copy: ChatMessage = { id: `${message.id}-sent-${Date.now().toString(36)}`, role: 'agent', text: `${zh ? '（从另一段对话送来的结论）' : '(Sent over from another chat)'}\n${message.text}` }
    await appendToThread(supabase, t.id, [copy])
    setBusy(null); setOpen(false)
    setDone(zh ? `已送到「${threadLabel(t, lang)}」` : `Sent to “${threadLabel(t, lang)}”`)
    notifyActivityChanged()
  }
  return (
    <div className="relative text-[11.5px]" data-testid="send-to-topic">
      {done ? (
        <span className="text-success">✓ {done}</span>
      ) : (
        <button type="button" onClick={() => (open ? setOpen(false) : void load())} className="text-body-3 underline-offset-2 hover:text-body hover:underline">{zh ? '送到话题…' : 'Send to a topic…'}</button>
      )}
      {open && !done && (
        <div role="menu" className="absolute left-0 top-full z-30 mt-1 max-h-64 w-72 overflow-y-auto rounded-xl border border-line-divider bg-white py-1 text-[13px] shadow-lg">
          {rows === null ? (
            <div className="px-3 py-2 text-body-3">{zh ? '读取中…' : 'Loading…'}</div>
          ) : rows.length === 0 ? (
            <div className="px-3 py-2 text-body-3">{zh ? '这个身份下没有别的话题。' : 'No other topic in this role.'}</div>
          ) : rows.map((t) => (
            <button key={t.id} type="button" role="menuitem" disabled={!!busy} onClick={() => void send(t)} className="block w-full truncate px-3 py-2 text-left hover:bg-surface-chip disabled:opacity-50">
              {busy === t.id ? '…' : threadLabel(t, lang)}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
