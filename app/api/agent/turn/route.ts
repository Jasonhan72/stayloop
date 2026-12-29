// /api/agent/turn — the Personal Agent reasoning step (architecture L3/L4).
// STATELESS by design: the client passes the RLS-scoped session context
// (memory + workflow), this route runs the role's reasoning through Claude,
// applies the Compliance Guardrail, and returns { reply, memory_writes,
// proposed_action, next_stage }. The client persists results via its own
// RLS-scoped Supabase client (same pattern as memory.ts / approval-engine.ts).
// The Anthropic key stays server-side only.
import { droppedProposalNote, gateProposedAction, sanitizeActionMetadata } from '@/lib/agent/maintenanceTriage'
import { buildFoldedSources, type FoldedSource } from '@/lib/agent/foldedSources'
import { tenantCardRecipient } from '@/lib/agent/chatCopy'
import { NextResponse } from 'next/server'
import { carriesForwardedMail, ownWords } from '@/lib/assistantMail/handoff'
import { RECEIPT_MAX_LINES, type TurnReceipt } from '@/lib/agent/receipt'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import type { AgentRole, DraftListing, ListingCard, MemoryItem, WorkflowState } from '@/lib/agent/types'
import { asksAboutRentIncrease } from '@/lib/agent/rentIncreaseAsk'
import { buildSystemPrompt, RENEWAL_INTENT_RE, renewalPlaybook, renewalLeaseFallback, landlordRenewalFacts, landlordListingsBlock, OUT_OF_PROVINCE_FACTS_HEADING, OUTPUT_FORMAT_TAIL, REFORMAT_ASK } from '@/lib/agent/prompts'
import { parseTurnDocuments, extractAttachmentTexts, renderDocumentBlocks, detectDocumentProvince, type TurnDocument } from '@/lib/agent/attachmentText'
import { ANON_TURNS_PER_HOUR, ANON_TURNS_SITE_PER_HOUR } from '@/lib/agent/anonLimits'
import { hasUnfilledTemplate, applyGuardrail, dropDoneSignOff, plainLiveWording, sanitizeDraftListing, dropUnsaidDraftFacts, nonOntarioProvince, provinceOfDraft, provinceOfOwnedListingInMessage, type TurnOutput } from '@/lib/agent/guardrail'
import { aiFactsBlock, effectiveProvince, provinceName, type ProvinceCode, type ProvinceRow } from '@/lib/provinces'
import { matchOwnedListing, mergeWithExisting, type OwnedListingRow } from '@/lib/agent/draftExisting'
import { flattenMarkdown, isProviderCapacityError } from '@/lib/agent/turnHelpers'
import { isPublicHost, readTextCapped } from '@/lib/net/publicUrl'
import { isMlsHost, isExternalSource, sourceNames, MLS_READ_REFUSED_REASON, EXTERNAL_LINKS_NOTE, type ExternalLink, type ExternalSource } from '@/lib/listings/externalSources'
import { externalSourcesFor, loadExternalListingsConfig } from '@/lib/listings/externalConfig'
import { bucketAnonIp, clampMemories, normalizeWorkflow, safeParseJson, salvageReply } from '@/lib/agent/turnHelpers'
import { searchListings, NO_EXTERNAL_PAGE } from '@/lib/agent/listingSearch'
import { applyHardConstraints, constraintsNote } from '@/lib/agent/hardConstraints'
import { commercialKind, summarizeCommercial } from '@/lib/agent/commercialSearch'
import { underHourlyLimit, underCostLimits } from '@/lib/rateLimit'
import { LINKED_LEASE_NOTE, linkedAgentAddendum, linkedTurnOf } from '@/lib/agentLink/linkedTurn'
import { buildUserContextDetailed, EMPTY_READ, type ContextRead, parseLookup, runLookup, screeningReportLookup } from '@/lib/agent/userContext'
import { needsReflection, reflectUser, USER_MODEL_KEY, userModelToPromptBlock } from '@/lib/agent/reflection'
import { sanitizePersona, sanitizeVibe } from '@/lib/agent/assistantProfile'
import { getCloudflareContext } from '@opennextjs/cloudflare'
import { DEFAULT_MODELS, getModel, getModelForUser, getCatalog, findModel, type CatalogModel } from '@/lib/modelConfig'
// Knowledge base (RAG, 2026-10-27, design/rag-knowledge-base-plan-2026-10-27.md §8): the law text for law / procedure questions.
import { loadKbConfig, kbEnabledFor } from '@/lib/kb/config'
import { kbSearch, type KbHit } from '@/lib/kb/search'
import { shouldRetrieve } from '@/lib/kb/trigger'
import { kbPromptBlock, checkCitations, citationAllowance, referenceList, kbReceiptLine, type CitationAllowance, type KbReference } from '@/lib/kb/cite'
import { loadPendingNotices, noticePromptBlock } from '@/lib/kb/notices'
import { llmChat, llmChatStream, LlmHttpError, LlmKeyMissingError, LlmTruncatedError, type ChatMessage } from '@/lib/llmChat'
import { createReplyStreamer, type TurnStreamEvent } from '@/lib/agent/replyStream'
import { afterResponse } from '@/lib/afterResponse'
import { LEASE_IMPORT_TURN_NOTE, wantsLeaseImport } from '@/lib/agent/leaseImportIntent'
import { RENT_RECORD_TURN_NOTE, wantsRentRecord } from '@/lib/agent/rentRecordIntent'
import { directoryAsk, directoryTurnNote } from '@/lib/agent/directoryIntent'
import { PACK_FILL_TURN_NOTE, wantsPackFill } from '@/lib/agent/packFillIntent'
import { APPLICANT_MATERIAL_RULE, APPLICANT_REPLY_PLACEHOLDER, SCREENING_IN_CHAT_RULE, SCREENING_MAIL_NOTE, SCREENING_OPEN_MISSED_NOTE, SCREENING_OPEN_TURN_NOTE, screeningCardToolsRule, screeningGateNote, screeningResultTurnNote, screeningTurnNote, wantsAnotherScreening, wantsScreening } from '@/lib/agent/screeningIntent'
import { CLOSED_GATE, NO_GATE, chatGateFor, readChatGate, type ChatGate, type ChatGateFacts } from '@/lib/screening/chatGate'
import { REPORT_FACT_COLUMNS, isScreeningId, reportPromptBlock, type ReportRow } from '@/lib/screening/reportFacts'
import { pinForApplicantData } from '@/lib/screening/applicantModel'
import { screeningChatOpenToAll } from '@/lib/screening/chatSwitch'


// ── Auth + rate limiting ─────────────────────────────────────────────────────
// This route spends real money (Claude call + up to 3 server-side URL
// fetches per turn), so every path is gated by a durable rate limit:
// - Authorization header present → must be a valid Supabase session
//   (401 otherwise), then per-user hourly limit via bump_agent_rate_limit.
// - No Authorization header → ANONYMOUS PREVIEW mode: real reasoning for
//   the homepage's ask box, strictly limited (ANON_TURNS_PER_HOUR per hashed IP via
//   bump_anon_rate_limit, service-role only, fail-closed), zero persistence
//   (memory_writes/proposed_action forced empty server-side).
const RATE_LIMIT_PER_HOUR = 60
const ANON_RATE_LIMIT_PER_HOUR = ANON_TURNS_PER_HOUR
const ANON_GLOBAL_PER_HOUR = ANON_TURNS_SITE_PER_HOUR

// Appended to the system prompt for anonymous preview turns. The server also
// hard-strips memory_writes/proposed_action from the output — this is the
// soft instruction, that is the enforcement.
const ANON_PROMPT_ADDENDUM = `

# 未登录预览会话（重要约束）
这是一个未登录访客的预览会话:
- 只做三类事:找房(search 照常可用)、市场行情解读、租约条款/租房流程解释。
- proposed_action 永远输出 null —— 不要拟议任何关键动作。
- memory_writes 永远输出空数组 [] —— 这个会话没有持久记忆,不要声称"我记住了/我已记下"。
- 当用户想提交申请、准备申请包、发布房源、保存偏好、联系房东/租客等需要账号的能力时,自然地说明"登录后我可以替你……",然后把当下能答的部分照样答好。
- 「产品模块」里写着「在对话里也能办」的那些卡(导入租约的卡、记租金的卡、目录卡、申请包卡)只在登录后的对话里出现,这个预览会话里不会有。用户想导入租约、记租金、找经纪和服务商或准备申请包时:直接说明要先登录,登录后在对话里说同一句话就会出现那张卡(找人现在可以先打开目录页看);【不要】让他在这里「再说一句」来唤起卡片,也不要说下面有卡。申请包卡只在【租客身份】的对话里出现:当前是房东或经纪身份时,要说「登录后在租客身份的对话里说」,不要说登录后在这里说就有。`

type TurnRequest = {
  role: AgentRole
  agentName: string
  message: string
  memories: MemoryItem[]
  workflow: WorkflowState
  stageLabel?: string
  images?: { media_type: string; data: string }[]
  attachment_names?: string[]
  // Names among attachment_names whose bytes did not come with the turn (too large, or past the three a
  // turn carries): the model is told it cannot see them. Only ever adds that note.
  unread_names?: string[]
  // PDF attachments (base64, ≤ 4 MB each, ≤ 3; anonymous turns read the first only) — the
  // server extracts the text layer (lib/agent/attachmentText.ts) so 「解读租约」 reads the lease.
  documents?: TurnDocument[]
  exclude?: string[]
  // `applicant`: that earlier reply rested on an applicant's documents or a screening report (the browser
  // marks it). It reaches the model again only on a turn that is itself about a screening.
  history?: { role: 'user' | 'agent'; text: string; applicant?: boolean }[]
  // UI language of the caller — drives the reply-language instruction and
  // every server-authored string appended to the reply (guardrail notes,
  // fallbacks). Defaults to zh (the product's primary language).
  lang?: 'zh' | 'en'
  // 2026-11-17: the caller can read a streamed body — reply text as it is written, then the finished
  // turn (lib/agent/replyStream.ts). Without it the body is what it always was: whitespace, then one JSON.
  stream?: boolean
  // 对话里做租客筛查 (2026-12-08). screening_ref: a screening of the caller's own that this conversation is
  // about (the card in it finished) — the report rides along, if the account passes the gate and row-level
  // security lets the caller read the row. screening_result: the turn the card starts when scoring ends.
  // carry_files: how many files the composer handed to the card (it takes more than a turn can read).
  screening_ref?: string
  screening_result?: boolean
  // 第二期: the person came from that screening's own page (「到 AI 对话里继续」) — the reply carries its card
  // when the report could be read and the account's `tools` door is open.
  screening_open?: boolean
  carry_files?: number
}

const VALID_ROLES = new Set<AgentRole>(['tenant', 'landlord', 'agent'])

// How much the turn model thinks before it starts writing (2026-11-17). Measured on gemini-3.7-flash with
// the real system prompt, five representative questions, both settings: at the model's default the first
// reply text came after 7–14 s (total 10–17 s); at 'low' after 1.6–2.3 s (total 4–6 s), with the same
// JSON validity, the same cards and drafts and answers of the same substance. 'minimal' is rejected by
// that model. Only Gemini's endpoint receives the field (lib/llmChat.ts); a model that refuses it is
// retried without it. To go back to the model's default, set this to undefined.
const TURN_REASONING_EFFORT: 'low' | 'medium' | 'high' | undefined = 'low'

const URL_RE = /https?:\/\/[^\s<>"')\]]+/gi

type FetchResult = { content: string | null; images: string[]; reason?: string }

const IMG_MD_RE = /!\[[^\]]*\]\((https?:\/\/[^\s)]+)\)/gi
const IMG_TAG_RE = /<img[^>]+src=["'](https?:\/\/[^\s"'>]+)/gi
const OG_IMG_RE = /(?:property|name)=["']og:image["'][^>]*content=["'](https?:\/\/[^\s"'>]+)/gi

const EXCLUDE_IMG = /logo|icon|avatar|favicon|pixel|tracking|badge|button|sprite|1x1|platform-assets|search-bar|\/user\/|profile_pic|\.svg|\.gif|\.mov|\.mp4|\.webm|\.css|\.js(?:\?|$)/i

function extractImageUrls(text: string): string[] {
  const seen = new Set<string>()
  const urls: string[] = []
  for (const re of [IMG_MD_RE, IMG_TAG_RE, OG_IMG_RE]) {
    re.lastIndex = 0
    let m: RegExpExecArray | null
    while ((m = re.exec(text)) !== null) {
      const u = m[1]
      if (!seen.has(u) && !EXCLUDE_IMG.test(u) && u.length > 20) {
        seen.add(u)
        urls.push(u)
      }
    }
  }
  // Listing-gallery preference: Airbnb serves the ACTUAL listing photos from
  // im/pictures/hosting/… — when those exist, use only them (everything else
  // on the page is UI chrome, host avatars or "similar listings" thumbs).
  // Also upgrade Airbnb's size hint to a card-quality width.
  const gallery = urls.filter((u) => /im\/pictures\/(?:hosting|miso|prohost-api)\//i.test(u))
  const picked = (gallery.length ? gallery : urls).slice(0, 8)
  return picked.map((u) => u.replace(/([?&]im_w=)\d+/, '$11200'))
}

/** Direct-read fallback: bytes of the page read at most. */
const DIRECT_READ_MAX_BYTES = 1_500_000
/** One image attachment, base64 characters at most (≈ 4 MB of image, the same size as a PDF attachment). */
const IMAGE_MAX_BASE64_CHARS = 5_600_000

async function fetchUrlContent(url: string): Promise<FetchResult> {
  try {
    const parsed = new URL(url)
    if (!['http:', 'https:'].includes(parsed.protocol)) {
      return { content: '[blocked: only http/https URLs allowed]', images: [] }
    }
    // Host-dashboard URLs (Airbnb hosting editor, Realtor member portals…)
    // sit behind login — no reader can fetch them. Return a precise hint so
    // the model tells the user exactly what link WOULD work, instead of
    // guessing at the listing contents.
    if (/airbnb\.[a-z.]+$/i.test(parsed.hostname) && /\/hosting\//i.test(parsed.pathname)) {
      return {
        content: '[无法读取：这是 Airbnb 房东后台链接（/hosting/…），需要登录，任何抓取服务都读不到。请让用户提供该房源的公开页面链接（形如 https://www.airbnb.ca/rooms/12345），或直接把房源描述/截图发进来。切勿根据这个链接猜测房源内容。]',
        images: [],
      }
    }
    const host = parsed.hostname.toLowerCase()
    if (host === 'localhost' || host.endsWith('.local') || host.startsWith('127.') || host.startsWith('10.') || host.startsWith('192.168.') || host === '[::1]' || host.startsWith('169.254.') || /^172\.(1[6-9]|2[0-9]|3[01])\./.test(host) || host === '0.0.0.0' || host.endsWith('.internal')) {
      return { content: '[blocked: private/internal URLs not allowed]', images: [] }
    }
    // IP-literal escape hatches the dotted-prefix checks above can't see:
    // bare decimal (http://2130706433 = 127.0.0.1), hex (0x7f000001), and
    // bracketed IPv6 (::ffff:127.0.0.1, fd00::/8, …). Some URL parsers
    // canonicalize these, some don't — reject them all conservatively; no
    // legitimate listing/marketing page is served off a raw IP literal.
    if (/^\d+$/.test(host) || /^0x/i.test(host) || host.startsWith('[')) {
      return { content: '[blocked: IP-literal URLs not allowed]', images: [] }
    }
    // The shared host rule (lib/net/publicUrl.ts) on top of the checks above: it also knows a
    // trailing dot (`localhost.`), `.internal` / `.lan` names and the reserved ranges this copy
    // never listed (S3-2).
    if (!isPublicHost(parsed.hostname)) {
      return { content: '[blocked: private/internal URLs not allowed]', images: [] }
    }
    // Dotted all-numeric host = IPv4 literal. Re-check private ranges on the
    // parsed octets (catches unusual spellings), and reject leading-zero
    // octets outright — octal ambiguity (0177.0.0.1) can hide a private IP.
    const segs = host.split('.')
    if (segs.length === 4 && segs.every((s) => /^\d+$/.test(s))) {
      const n = segs.map(Number)
      const octal = segs.some((s) => s.length > 1 && s.startsWith('0'))
      const priv =
        n[0] === 0 || n[0] === 10 || n[0] === 127 ||
        (n[0] === 172 && n[1] >= 16 && n[1] <= 31) ||
        (n[0] === 192 && n[1] === 168) ||
        (n[0] === 169 && n[1] === 254) ||
        (n[0] === 100 && n[1] >= 64 && n[1] <= 127)
      if (octal || priv || n.some((x) => x > 255)) {
        return { content: '[blocked: private/internal URLs not allowed]', images: [] }
      }
    }
  } catch {
    return { content: '[invalid URL]', images: [] }
  }
  // A pasted Realtor.ca / MLS listing page is not opened (2026-10-13). The 2026-12-08 search reads list
  // pages by criteria; one listing's own page pasted into the chat stays out (lib/listings/externalSources.ts).
  if (isMlsHost(url)) return { content: null, images: [], reason: MLS_READ_REFUSED_REASON }
  const jinaKey = process.env.JINA_API_KEY
  let failReason = jinaKey ? '' : 'no reader key configured'
  try {
    if (jinaKey) {
      const res = await fetch(`https://r.jina.ai/${encodeURI(url)}`, {
        headers: {
          Authorization: `Bearer ${jinaKey}`,
          Accept: 'application/json',
          'X-Return-Format': 'markdown',
        },
        signal: AbortSignal.timeout(18000),
      })
      if (res.ok) {
        const json = await res.json() as { data?: { content?: string; title?: string; warning?: string; httpStatus?: number; url?: string } }
        // The reader follows redirects: a short link can end on Realtor.ca. The page it
        // actually read is refused like the address typed in (S2-8).
        if (json.data?.url && isMlsHost(json.data.url)) return { content: null, images: [], reason: MLS_READ_REFUSED_REASON }
        const content = json.data?.content?.trim()
        if (content) {
          const title = json.data?.title ? `# ${json.data.title}\n\n` : ''
          const warning = json.data?.warning ? `[注意: ${json.data.warning}]\n\n` : ''
          const images = extractImageUrls(content)
          return { content: (warning + title + content).slice(0, 8000), images }
        }
        failReason = 'reader returned empty content'
      } else {
        failReason = `reader http ${res.status}`
      }
    }
    // redirect:'manual' — following redirects would let a public URL 302 to
    // an internal/link-local address AFTER the hostname blocklist check.
    const res = await fetch(url, {
      headers: { 'User-Agent': 'Stayloop-Agent/1.0', Accept: 'text/html,text/plain,*/*' },
      signal: AbortSignal.timeout(6000),
      redirect: 'manual',
    })
    if (!res.ok) return { content: null, images: [], reason: `${failReason}; direct http ${res.status}`.replace(/^; /, '') }
    const ct = res.headers.get('content-type') || ''
    if (!ct.includes('text/') && !ct.includes('json') && !ct.includes('xml')) return { content: null, images: [], reason: `non-text content (${ct.slice(0, 40)})` }
    // Capped: only the first 6,000 characters of text are used, and an endless or huge body
    // must not be read into Worker memory whole (S3-2).
    const html = await readTextCapped(res, DIRECT_READ_MAX_BYTES)
    const images = extractImageUrls(html)
    const stripped = html
      .replace(/<script[\s\S]*?<\/script>/gi, '')
      .replace(/<style[\s\S]*?<\/style>/gi, '')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s{2,}/g, ' ')
      .trim()
    return { content: stripped.slice(0, 6000) || null, images, reason: stripped ? undefined : `${failReason}; direct returned empty text`.replace(/^; /, '') }
  } catch (e) {
    return { content: null, images: [], reason: `${failReason}; ${(e as Error)?.name === 'TimeoutError' ? 'fetch timeout' : (e as Error)?.message?.slice(0, 60) || 'fetch failed'}`.replace(/^; /, '') }
  }
}

function normalizeOutput(parsed: Record<string, unknown> | null, fallbackReply: string, lang: 'zh' | 'en' = 'zh'): TurnOutput {
  if (!parsed) return { reply: fallbackReply, memoryWrites: [], proposedAction: null, nextStage: null }

  const memoryWrites = Array.isArray(parsed.memory_writes)
    ? (parsed.memory_writes as Record<string, unknown>[])
        .filter((m) => m && typeof m.key === 'string')
        .map((m) => ({
          key: String(m.key),
          label: String(m.label ?? m.key),
          value: m.value ?? null,
          memory_type: String(m.memory_type ?? 'preference'),
          confidence: typeof m.confidence === 'number' ? m.confidence : 0.8,
        }))
    : []

  const pa = parsed.proposed_action as Record<string, unknown> | null | undefined
  // Which types may become a card at all is decided after the guardrail
  // (gateProposedAction): renewal letters, lease sends and applicant decisions
  // carry ids a chat turn never has, so they are dropped there, not renamed.
  const proposedAction =
    pa && typeof pa === 'object' && typeof pa.action_type === 'string'
      ? {
          action_type: String(pa.action_type),
          title: String(pa.title ?? (lang === 'zh' ? '待你确认' : 'Awaiting your confirmation')),
          summary: String(pa.summary ?? ''),
          recipient_label: pa.recipient_label ? String(pa.recipient_label) : null,
          data_scope: Array.isArray(pa.data_scope) ? (pa.data_scope as unknown[]).map(String) : [],
          excluded_data: Array.isArray(pa.excluded_data) ? (pa.excluded_data as unknown[]).map(String) : [],
          risk_level: (['low', 'medium', 'high'].includes(String(pa.risk_level))
            ? String(pa.risk_level)
            : 'medium') as 'low' | 'medium' | 'high',
          // Executor inputs the model may fill (maintenance_request needs
          // title/description/priority). Strings only, clamped; nothing
          // here is trusted as a recipient — executors resolve those from
          // the caller's own rows.
          metadata: sanitizeActionMetadata(pa.metadata),
        }
      : null

  return {
    reply: typeof parsed.reply === 'string' && parsed.reply.trim() ? parsed.reply : fallbackReply,
    memoryWrites,
    proposedAction,
    nextStage: typeof parsed.next_stage === 'string' ? parsed.next_stage : null,
  }
}

export async function POST(req: Request) {
  // Cost gate BEFORE any token spend. With an Authorization header the
  // caller must hold a valid session (401 otherwise — the authed path is
  // unchanged). WITHOUT one this is an anonymous preview turn: allowed, but
  // behind a strict fail-closed per-IP hourly limit and zero persistence.
  const rawAuth = req.headers.get('authorization') || ''
  const authHeader = rawAuth.replace(/[^\x20-\x7E]/g, '').trim()
  const anonymous = !authHeader
  // 个人 agent 的连接 · 「问」(2026-12-03): a turn started in process for a connected personal agent
  // (lib/agentLink/ask.ts). The mark is a WeakMap entry on this Request object — nothing sent over
  // the network can carry it. Such a turn has no Authorization header, so it IS an anonymous turn
  // below: no card, no memory, none of the account's rows read with the person's session, no lookup,
  // no reflection. What differs is marked with `linked` — who is speaking, the facts it is given,
  // no URL fetched, and limits that belong to the connection (applied by the caller) instead of an IP.
  const linked = anonymous ? linkedTurnOf(req) : null
  // RLS-scoped client of the AUTHED caller — kept for later reads that must
  // stay inside the user's own row visibility (renewal-intent lease lookup).
  let sbAuth: SupabaseClient | null = null
  // Authed caller's auth.users id (null for anonymous) — drives per-user model preference.
  let turnUserId: string | null = null
  // The preview caller's hashed IP bucket — also the caller key for the external-listings limit below.
  let anonCaller: string | null = null
  if (linked) {
    // the connection's own daily cap and the site-wide ceiling were applied before this call (lib/agentLink/ask.ts)
  } else if (anonymous) {
    // Limit key: SHA-256 of the caller IP (Cloudflare's cf-connecting-ip in
    // prod, first x-forwarded-for hop otherwise). Hashing keeps raw IPs out
    // of the rate-limit table; 'unknown' collapses header-less callers into
    // one shared bucket, which fails safe (tighter, not looser).
    const rawIp =
      req.headers.get('cf-connecting-ip') ||
      (req.headers.get('x-forwarded-for') || '').split(',')[0].trim() ||
      'unknown'
    // IPv6 /64 bucketing — see bucketAnonIp in lib/agent/turnHelpers.ts.
    const ip = bucketAnonIp(rawIp)
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('anon:' + ip))
    const anonKey = Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join('')
    anonCaller = anonKey
    // bump_anon_rate_limit is service-role-only by design (revoked from
    // anon/authenticated) — the service client never leaves this handler.
    // Fail-closed: missing key / RPC error / over limit all → 429.
    let underAnonLimit = false
    const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY
    if (serviceKey) {
      try {
        const svc = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, serviceKey, {
          auth: { persistSession: false, autoRefreshToken: false },
        })
        const { data: ok, error: anonErr } = await svc.rpc('bump_anon_rate_limit', {
          p_key: anonKey,
          p_limit: ANON_RATE_LIMIT_PER_HOUR,
        })
        underAnonLimit = !anonErr && ok === true
      } catch {
        underAnonLimit = false
      }
    }
    // Site-wide ceiling on anonymous turns: the per-IP limit alone lets a
    // few hundred rotating addresses burn model + Jina credit without bound
    // (review 2026-09-19). Fail-open — a limiter outage must not close the
    // homepage demo.
    if (underAnonLimit && !(await underHourlyLimit('global-anon-agent-turns', ANON_GLOBAL_PER_HOUR, true))) {
      return NextResponse.json(
        { error: '匿名体验当前访问量过大，请稍后再试或登录后使用。/ The anonymous preview is busy — try again shortly or sign in.' },
        { status: 429, headers: { 'Retry-After': '600' } },
      )
    }
    if (!underAnonLimit) {
      return NextResponse.json(
        { error: `匿名体验每小时限 ${ANON_RATE_LIMIT_PER_HOUR} 条 —— 登录后不受此额度限制。` },
        { status: 429, headers: { 'Retry-After': '3600' } },
      )
    }
  } else {
    sbAuth = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
      { global: { headers: { Authorization: authHeader } } },
    )
    const { data: ud, error: ue } = await sbAuth.auth.getUser()
    if (ue || !ud?.user) {
      return NextResponse.json({ error: 'Invalid session' }, { status: 401 })
    }
    if (ud.user.is_anonymous) {
      // A minted anonymous JWT is not a member: it must not get its own
      // 60/h bucket nor persisted memories (review 2026-09-14). Treat it
      // exactly like the unauthenticated preview path.
      return NextResponse.json({ error: 'anonymous sessions use the preview path (no Authorization header)' }, { status: 401 })
    }
    turnUserId = ud.user.id
    // Durable per-user hourly limit (edge module state is per-isolate and
    // resets on recycle, so it can't gate spend). Fail-closed on error: if the
    // limiter can't be reached we'd rather 429 than allow unbounded paid calls.
    const { data: underLimit, error: rlErr } = await sbAuth.rpc('bump_agent_rate_limit', { p_limit: RATE_LIMIT_PER_HOUR })
    if (rlErr || underLimit === false) {
      return NextResponse.json(
        { error: 'Rate limit exceeded — retry later' },
        { status: 429, headers: { 'Retry-After': '600' } },
      )
    }
  }

  let body: TurnRequest
  try {
    body = (await req.json()) as TurnRequest
  } catch {
    return NextResponse.json({ error: 'invalid JSON body' }, { status: 400 })
  }

  const { role, message } = body
  // Input clamps (anonymous AND authed): every string here is interpolated
  // into the system/user prompt, so unbounded client payloads are unbounded
  // token spend. Truncate, don't reject — oversized-but-honest clients keep
  // working.
  const agentName = typeof body.agentName === 'string' ? body.agentName.slice(0, 40) : ''
  const uiLang: 'zh' | 'en' = body.lang === 'en' ? 'en' : 'zh'
  let imgs = (Array.isArray(body.images) ? body.images : [])
    .filter((im) => im && typeof im.data === 'string' && im.data.length <= IMAGE_MAX_BASE64_CHARS && /^image\//.test(im.media_type || ''))
    .slice(0, 3)
  const attachmentNames = Array.isArray(body.attachment_names) ? body.attachment_names.slice(0, 10).map((n) => String(n).slice(0, 120)) : []
  const unreadNames = new Set(Array.isArray(body.unread_names) ? body.unread_names.slice(0, 20).map((n) => String(n).slice(0, 120)) : [])
  // PDF attachments: count / size clamps here (anonymous: first file only); the text budget
  // (12,000 per file · 25,000 total · 6,000 anonymous) is applied at extraction time.
  let docs = parseTurnDocuments(body.documents, { anonymous })
  if (!VALID_ROLES.has(role) || typeof message !== 'string' || (!message.trim() && imgs.length === 0 && docs.length === 0)) {
    return NextResponse.json({ error: 'role and message (or an attachment) are required' }, { status: 400 })
  }

  const apiKey = process.env.ANTHROPIC_API_KEY
  if (!apiKey) {
    return NextResponse.json({ error: 'agent reasoning unavailable' }, { status: 503 })
  }

  // Input clamps + partial-workflow hardening — see lib/agent/turnHelpers.ts.
  const memories = clampMemories(body.memories)
  const workflow: WorkflowState = normalizeWorkflow(body.workflow)
  // ── 续约/涨租/谈判专线(租客) ──────────────────────────────────────────────
  // Two-stage intent detection. Stage 1 (here, pre-LLM, deterministic
  // keywords on the message + recent user history): inject the RTA facts
  // pack and the tenant's REAL lease so the model reasons from evidence.
  // Stage 2 (post-LLM, below): the model's own `intent` field — either
  // trigger suppresses listing cards while keeping the market-stats card.
  const histUserText = (Array.isArray(body.history) ? body.history : [])
    .filter((h) => h && h.role === 'user')
    .slice(-4)
    .map((h) => String(h.text || ''))
    .join('\n')
  const renewalCtx =
    role === 'tenant' && (RENEWAL_INTENT_RE.test(message) || RENEWAL_INTENT_RE.test(histUserText))
  // Landlords asking about renewal get the same RTA facts (guideline by effective year, N1, the 2018
  // exemption) — without them the model quotes an old 2.5% (homepage example, 2026-10-01).
  // (Turned off below when the turn is clearly about the landlord's listing in another province.)
  // 2026-12-10: also when the question never says 涨租 —「月租 2400，2027 年最多能涨到多少」 got no facts and
  // three models answered that the 2027 guideline was not published (lib/agent/rentIncreaseAsk.ts).
  let landlordRenewalCtx =
    role === 'landlord' &&
    (RENEWAL_INTENT_RE.test(message) || RENEWAL_INTENT_RE.test(histUserText) || asksAboutRentIncrease(message) || asksAboutRentIncrease(histUserText))
  // Lease-derived market hints (area/beds), used when the model's search
  // object doesn't carry them — the negotiation evidence should be priced
  // against WHERE THE TENANT LIVES, not a generic Toronto sample.
  let leaseArea: string | null = null
  let leaseNeighborhood: string | null = null
  let leaseBeds: number | null = null
  let renewalAddendum = ''
  if (renewalCtx) {
    let leaseBlock = linked ? LINKED_LEASE_NOTE : renewalLeaseFallback(anonymous ? 'anonymous' : 'none')
    if (!anonymous && sbAuth) {
      try {
        // RLS ("leases_parties") scopes rows to this tenant — no explicit
        // tenant_id filter needed (and the tenants.id ≠ auth.uid mapping
        // lives inside the policy). Active lease first, latest end_date wins.
        const { data: leaseRows } = await sbAuth
          .from('lease_documents')
          .select('status,monthly_rent,start_date,end_date,unit_label,tenant_name,form_type,terms,listing:listings(address,unit,city,neighborhood,bedrooms)')
          .in('status', ['active', 'signed_both', 'signed_tenant', 'sent'])
          .order('end_date', { ascending: false, nullsFirst: false })
          .limit(5)
        const prio: Record<string, number> = { active: 0, signed_both: 1, signed_tenant: 2, sent: 3 }
        const rows = (leaseRows ?? []) as Record<string, unknown>[]
        const lease = rows.sort(
          (a, b) => (prio[String(a.status)] ?? 9) - (prio[String(b.status)] ?? 9),
        )[0]
        if (lease) {
          // Both terms schemas (ontario_standard / trreb) share these paths;
          // every field is optional — render only what actually exists.
          const terms = (lease.terms ?? {}) as {
            landlord_legal_name?: string
            rent?: { amount?: number }
            term?: { start_date?: string; end_date?: string; type?: string }
            unit?: { street?: string; unit?: string; city?: string }
            premises?: { street?: string; unit?: string; city?: string }
          }
          const listing = (lease.listing ?? null) as
            | { address?: string; unit?: string; city?: string; neighborhood?: string; bedrooms?: number }
            | null
          const loc = terms.unit ?? terms.premises
          const address =
            [loc?.unit, loc?.street, loc?.city].filter(Boolean).join(', ') ||
            [listing?.unit, listing?.address, listing?.city].filter(Boolean).join(', ') ||
            (lease.unit_label ? String(lease.unit_label) : '')
          const rent = Number(lease.monthly_rent) || terms.rent?.amount || null
          const start = (lease.start_date as string) || terms.term?.start_date || null
          const end = (lease.end_date as string) || terms.term?.end_date || null
          const termType =
            terms.term?.type === 'monthly' ? 'month-to-month(逐月)' : terms.term?.type === 'fixed' ? '固定租期' : null
          const statusZh =
            lease.status === 'active' ? 'active(生效中)' : `${lease.status}(已签署/待生效)`
          leaseNeighborhood = listing?.neighborhood || null
          leaseArea = listing?.neighborhood || listing?.city || loc?.city || null
          leaseBeds = typeof listing?.bedrooms === 'number' ? listing.bedrooms : null
          leaseBlock =
            '## 你的租约(Stayloop 数据库真实记录 —— ①里引用这些条款,不要改动数字)\n' +
            [
              address ? `- 地址: ${address}` : null,
              rent ? `- 月租: $${rent}` : null,
              start || end ? `- 租期: ${start || '?'} → ${end || '(未填)'}${termType ? `(${termType})` : ''}` : null,
              `- 状态: ${statusZh}`,
              terms.landlord_legal_name ? `- 房东: ${terms.landlord_legal_name}` : null,
            ]
              .filter(Boolean)
              .join('\n') +
            '\n(缺的字段就是数据库里没有 —— 需要时请用户补充,不要臆测。)'
        }
      } catch (e) {
        console.warn('[agent/turn] renewal lease lookup failed', (e as Error).message)
      }
    }
    renewalAddendum = renewalPlaybook(leaseBlock)
  }

  // Landlord context: the landlord's OWN listings, straight from the DB.
  // Without this the landlord agent had no listing data at all (search only
  // runs for tenants) and answered "我这边没有这个房源的记录" about a listing
  // sitting right in /dashboard/listings (case: 89 Estelle Avenue, 2026-08-23).
  // The table (and the rules of any province outside Ontario it contains) is
  // built by landlordListingsBlock in lib/agent/prompts.ts.
  let landlordAddendum = ''
  // Province of the owned listing this message is about (2026-10-02 · 外省房源用外省法规):
  // feeds the guardrail when the turn drafts nothing; null = Ontario behaviour.
  let ownedRows: OwnedListingRow[] = []
  let messageProvince: ProvinceCode | null = null
  if (role === 'landlord' && !anonymous && sbAuth) {
    try {
      // Dual-ID invariant: listings.landlord_id references landlords.id
      // (profileId), which may differ from auth.uid() — resolve both.
      const { data: lp } = await sbAuth
        .from('landlords')
        .select('id')
        .or(`id.eq.${turnUserId},auth_id.eq.${turnUserId}`)
      const ids = Array.from(new Set([...(lp ?? []).map((r: { id: string }) => r.id), turnUserId].filter(Boolean))) as string[]
      const { data: myListings } = await sbAuth
        .from('listings')
        .select('title,description,images,amenities,address,unit,city,neighborhood,monthly_rent,bedrooms,bathrooms,sqft,is_active,verification_status,source,slug,id,province,postal_code')
        .in('landlord_id', ids)
        .or('status.is.null,status.neq.archived')
        .order('created_at', { ascending: false })
        .limit(20)
      if (myListings && myListings.length) {
        landlordAddendum = landlordListingsBlock(myListings as Record<string, unknown>[])
        ownedRows = myListings as unknown as OwnedListingRow[]
        messageProvince = provinceOfOwnedListingInMessage(message, ownedRows)
        // The RTA renewal pack is Ontario's: a renewal question about a listing in another
        // province gets that province's facts (in the table block) instead.
        if (nonOntarioProvince(messageProvince)) landlordRenewalCtx = false
      }
    } catch (e) {
      console.warn('[agent/turn] landlord listings lookup failed', (e as Error).message)
    }
  }

  // Per-user data snapshot (applications / screenings / leases / maintenance
  // …, RLS-scoped) — the agent must KNOW the user's own Stayloop data, not
  // deny it. Failures degrade to an empty block.
  let userContextAddendum = ''
  // Long-term user model ("学习画像") — synthesized by lib/agent/reflection.ts,
  // injected on every authed turn so the agent starts out knowing the person.
  type UserModelRow = { value?: unknown; updated_at?: string | null }
  let userModelRow: UserModelRow | null = null
  // Row counts of the snapshot, for the receipt (读了什么).
  let ctxRead: ContextRead = EMPTY_READ
  // 折进来的来源 (第二批 ⑤): unread messages + scan cards, injected and echoed back as linked items.
  let folded: { text: string; items: FoldedSource[] } = { text: '', items: [] }
  // The speaking style and persona the person set on their assistant (assistant_profiles, RLS self).
  let vibe: string | null = null
  let persona: string | null = null
  // 代客发布 (2026-12-08): is it open for this account? Asked with the person's own session (rpc
  // agent_listings_open), only on an agent's signed-in turn; decides which publish rule the model hears.
  let agentListings = false
  // 对话里做租客筛查 (2026-12-08): the gate's facts for this account, asked with the person's own session on
  // a landlord's or an agent's signed-in turn (rpc screening_chat_gate). Closed until the answer says otherwise.
  let screeningFacts: ChatGateFacts = CLOSED_GATE
  if (!anonymous && sbAuth && turnUserId) {
    try {
      const [ctx, modelRow, profileRow, foldedRes, repOpen, gateFacts] = await Promise.all([
        buildUserContextDetailed(sbAuth, role, turnUserId),
        sbAuth
          .from('user_memories')
          .select('value,updated_at')
          .eq('user_id', turnUserId)
          .eq('role', 'self') // one profile per account (2026-09-25)
          .eq('key', USER_MODEL_KEY)
          .maybeSingle(),
        sbAuth.from('assistant_profiles').select('vibe, persona').maybeSingle(),
        buildFoldedSources(sbAuth, role, turnUserId).catch(() => ({ text: '', items: [] as FoldedSource[] })),
        role === 'agent' ? Promise.resolve(sbAuth.rpc('agent_listings_open')).then((r) => r.data === true, () => false) : Promise.resolve(false),
        role === 'landlord' || role === 'agent' ? readChatGate(sbAuth) : Promise.resolve(CLOSED_GATE),
      ])
      folded = foldedRes
      agentListings = repOpen
      screeningFacts = gateFacts
      userModelRow = (modelRow?.data as UserModelRow | null) ?? null
      const prof = profileRow?.data as { vibe?: string | null; persona?: string | null } | null
      vibe = sanitizeVibe(prof?.vibe)
      persona = sanitizePersona(prof?.persona)
      ctxRead = ctx.read
      userContextAddendum = ctx.text + userModelToPromptBlock(userModelRow?.value) + folded.text
    } catch (e) {
      console.warn('[agent/turn] user context failed', (e as Error).message)
    }
  }

  // 「导入已签租约」 (2026-11-24): a signed-in person asking to bring a signed lease in gets the lease
  // import card under the reply, and the model is told so (lib/agent/leaseImportIntent.ts). Read from the
  // person's own words, never from the model's output; never on an anonymous turn — an import needs an account.
  // What the person said themselves: a mail handed over from the assistant's mailbox sits in the message between
  // two rule lines and is somebody else's writing — it must not be what asks for a card (lib/assistantMail/handoff.ts).
  const own = ownWords(message)
  const leaseImportOffer = !anonymous && !!turnUserId && wantsLeaseImport(own)
  // 「记租金」 (2026-11-24): the same kind of card for a landlord or a tenant who says rent was received or paid
  // (lib/agent/rentRecordIntent.ts). One card a turn — a sentence that asks for both gets the import first,
  // since there is nothing to record against until the tenancy exists. An agent's conversation records no rent.
  const rentRecordOffer = !anonymous && !!turnUserId && !leaseImportOffer && (role === 'landlord' || role === 'tenant') && wantsRentRecord(own)
  // 「找人」 (2026-11-24): asking for an agent, a tradesperson or a professional gets the directory card —
  // the directory's own rows in its fixed order, read in the browser under the person's own session
  // (lib/agent/directoryIntent.ts). The model still sees nobody: nothing about the directory is put in its prompt.
  const directoryOffer = !anonymous && !!turnUserId && !leaseImportOffer && !rentRecordOffer ? directoryAsk(own, role) : null
  // 「准备申请包」 (2026-11-25): a tenant's own pack — the card reads the pay stub or employment letter they
  // send, lists what the pack still lacks, and writes only what they confirm (lib/agent/packFillIntent.ts).
  const packFillOffer = !anonymous && !!turnUserId && role === 'tenant' && !leaseImportOffer && !rentRecordOffer && !directoryOffer && wantsPackFill(own)
  // 「租客筛查」 (2026-12-08): a landlord or a verified agent who says 「帮我查一查这个租客」 gets the screening
  // card under the reply (lib/agent/screeningIntent.ts) — if the account passes the gate (lib/screening/chatGate.ts:
  // the switch, a registered account, and KYC: a live RECO registration or a listing of their own that passed
  // the manual check). This is the one card whose turn hands the model somebody else's documents, by the
  // owner's decision, so everything that follows from that is decided here, before the model is called:
  //   · passes the gate   → the card, the files stay on the turn, and the turn is marked `applicantContent`
  //   · open but refused  → no card, the files are taken off the turn, and the model is told why
  //   · switch closed     → nothing changes: the conversation behaves as it did before this existed
  // Never on an anonymous turn, so never on a connected personal agent's turn either.
  const screeningGate: ChatGate = !anonymous && !!turnUserId ? chatGateFor(role, screeningFacts) : NO_GATE
  // …and not on the turn the card itself starts when scoring ends, nor — while a finished report is riding
  // along and nothing new was attached — for a question that reads as being about that report.
  const hasScreeningRef = isScreeningId(body.screening_ref)
  // 第二期 · 「到 AI 对话里继续」: the turn that opens one finished screening in the conversation. It is about
  // that screening, so it never also starts a new one.
  const openAsk = body.screening_open === true && hasScreeningRef && body.screening_result !== true
  const screeningAsk = !anonymous && !!turnUserId && (role === 'landlord' || role === 'agent') && !leaseImportOffer && !rentRecordOffer && !directoryOffer &&
    body.screening_result !== true && !openAsk && wantsScreening(own, role) &&
    (!hasScreeningRef || imgs.length + docs.length > 0 || Number(body.carry_files) > 0 || wantsAnotherScreening(own))
  const screeningOffer = screeningAsk && screeningGate.eligible
  // The signed-out preview has no account to pass the gate with. While the switch is on for the test
  // audience only it behaves as it always did; once this is open to everybody, the same ask there is
  // refused the way an account without KYC is (lib/screening/chatSwitch.ts). Not a connected personal
  // agent's turn: that one carries no files and has its own instructions.
  const previewRefused = anonymous && !linked && (role === 'landlord' || role === 'agent') && wantsScreening(own, role) && (await screeningChatOpenToAll())
  const screeningRefused = (screeningAsk && screeningGate.open && !screeningGate.eligible) || previewRefused
  // Refused: the files that came with the message are not handed to the model, and neither are their names.
  const withheldFiles = screeningRefused ? Math.max(imgs.length + docs.length, attachmentNames.length) : 0
  if (screeningRefused) { imgs = []; docs = [] }
  // A forwarded e-mail's attachments are never taken into a screening (转来的邮件不进筛查): the card asks for the files.
  const mailTurn = carriesForwardedMail(message)
  const carriedFiles = Math.max(imgs.length + docs.length, Math.min(Math.max(Math.round(Number(body.carry_files) || 0), 0), 20))
  // A finished screening this conversation is about: its report, read with the caller's own session — row-level
  // security decides whether they may see the row at all. Only for an account that passes the gate.
  let screeningReport = ''
  let screeningRowScored = false
  if (screeningGate.eligible && sbAuth && hasScreeningRef) {
    try {
      const { data: reportRow } = await sbAuth.from('screenings').select(REPORT_FACT_COLUMNS).eq('id', body.screening_ref).maybeSingle()
      if (reportRow) {
        screeningReport = reportPromptBlock(reportRow as unknown as ReportRow, uiLang !== 'en')
        screeningRowScored = (reportRow as unknown as ReportRow).status === 'scored'
      }
    } catch (e) {
      console.warn('[agent/turn] screening report read failed', (e as Error).message)
    }
  }
  const screeningResultTurn = !!screeningReport && body.screening_result === true
  // Opened from the screening page: a card for that screening goes under the reply only when this account
  // passes the gate, its `tools` door is open, and the row — read as the caller — is a finished report.
  const screeningOpened = openAsk && screeningGate.tools && screeningRowScored
  const screeningOpenMissed = openAsk && screeningGate.eligible && !screeningOpened
  // This turn hands the model an applicant's documents or a report. From here on: the model is one of the
  // providers the screening pipeline uses (lib/screening/applicantModel.ts), nothing the model wants to
  // remember is kept, and the reply is marked so it stays out of the reflection profile and out of the
  // history sent with later, unrelated turns. Set again below if a lookup brings a report in.
  let applicantContent = (screeningOffer && imgs.length + docs.length > 0) || !!screeningReport

  // 外站房源 (2026-12-08): the sites this caller's search may read — the model is told the same thing the
  // search will do. Never for a connected personal agent's turn: that surface gets the public catalogue only.
  const extCfg = (role === 'tenant' || role === 'agent') && !linked ? await loadExternalListingsConfig() : null
  const extSources: ExternalSource[] = extCfg ? externalSourcesFor(extCfg, { userId: anonymous ? null : turnUserId, anonymous }) : []

  // `let`: the PDF attachments are read inside runTurn (behind the heartbeat); a lease from
  // another province appends that province's fact block before the model is called.
  let system =
    buildSystemPrompt(role, agentName, memories, workflow, typeof body.stageLabel === 'string' ? body.stageLabel.slice(0, 80) : undefined, uiLang, vibe, persona, { message, leaseDocuments: docs.length > 0, agentListings, externalSources: extSources }) +
    renewalAddendum +
    (landlordRenewalCtx ? landlordRenewalFacts() : '') +
    landlordAddendum +
    userContextAddendum +
    (leaseImportOffer ? LEASE_IMPORT_TURN_NOTE : '') +
    (rentRecordOffer ? RENT_RECORD_TURN_NOTE : '') +
    (directoryOffer ? directoryTurnNote(directoryOffer.kind) : '') +
    (packFillOffer ? PACK_FILL_TURN_NOTE : '') +
    (screeningGate.eligible ? SCREENING_IN_CHAT_RULE : '') +
    (screeningGate.tools ? screeningCardToolsRule(role) : '') +
    (screeningReport || screeningOffer ? APPLICANT_MATERIAL_RULE : '') +
    screeningReport +
    (screeningOffer ? (mailTurn ? screeningTurnNote(0, 0) + SCREENING_MAIL_NOTE : screeningTurnNote(carriedFiles, imgs.length + docs.length)) : '') +
    (screeningRefused ? screeningGateNote(screeningGate.why, role, previewRefused) : '') +
    (screeningResultTurn ? screeningResultTurnNote(screeningGate.tools) : '') +
    (screeningOpened ? SCREENING_OPEN_TURN_NOTE : screeningOpenMissed ? SCREENING_OPEN_MISSED_NOTE : '') +
    (linked ? linkedAgentAddendum(linked) : anonymous ? ANON_PROMPT_ADDENDUM : '')

  // ---- Heartbeat-streamed response ------------------------------------------
  // URL fetching (Jina render of Airbnb/Realtor pages) plus Claude generation
  // can exceed the gateway's first-byte window — observed as a 504 at ~21s on
  // Airbnb imports, which the client then masks with the canned fallback.
  // Fix: respond IMMEDIATELY with a whitespace heartbeat (legal JSON leading
  // whitespace) every 3s while the turn runs, then emit the final JSON.
  // The client's res.json() parses the whole body unchanged.
  //
  // Stream mode (2026-11-17, body.stream === true): the same heartbeat, plus the reply text as the model
  // writes it. `streamEmit` is set once the response stream is open; runTurn writes draft events through it.
  const wantStream = body.stream === true
  let streamEmit: ((e: TurnStreamEvent) => void) | null = null
  const turnStartedAt = Date.now()
  let firstDraftMs: number | null = null
  const runTurn = async (): Promise<Record<string, unknown>> => {

  // Fetch any URLs the user pasted so the agent can see the content.
  let urlContext = ''
  let urlImages: string[] = []
  // Each pasted URL costs a server-side fetch (Jina render) — anonymous
  // preview turns get 1, authed turns keep 3.
  let urlPagesRead = 0
  const urls = (message.match(URL_RE) || []).slice(0, linked ? 0 : anonymous ? 1 : 3)
  if (urls.length) {
    const results = await Promise.all(urls.map((u) => fetchUrlContent(u).then((r) => ({ url: u, ...r }))))
    const fetched = results.filter((r) => r.content)
    urlPagesRead = fetched.length
    const failed = results.filter((r) => !r.content)
    urlImages = results.flatMap((r) => r.images)
    if (fetched.length) {
      urlContext = '\n\n[用户分享的链接内容]\n' +
        fetched.map((r) => `--- ${r.url} ---\n${r.content}`).join('\n\n')
    }
    if (failed.length) {
      urlContext += '\n\n[链接读取失败]\n' +
        failed.map((r) => `${r.url}${r.reason ? `（原因: ${r.reason}）` : ''}`).join('\n') +
        '\n(告诉用户这个链接暂时读不到——如原因是超时,让他直接重发一次即可;否则建议截图或复制文字发给你)'
    }
  }

  // ── Knowledge base (RAG, 2026-10-27): law / procedure / rights questions get the official text ──
  // Deterministic trigger (lib/kb/trigger.ts), hybrid search in Postgres (kb_search, service role),
  // passages appended to the system prompt as numbered [K] blocks. A failed lookup is an empty list —
  // the turn goes on with the rules table alone. Province = the owned-listing province the message named
  // (unknown → Ontario); other provinces have no corpus yet, so they get nothing rather than RTA text.
  let kbHits: KbHit[] = []
  let kbMs = 0
  if (shouldRetrieve(message)) {
    const kbCfg = await loadKbConfig()
    if (kbEnabledFor(kbCfg, { userId: anonymous ? null : turnUserId, anonymous })) {
      const kr = await kbSearch(message, kbCfg, { province: messageProvince || 'ON', userId: anonymous ? null : turnUserId, signal: AbortSignal.timeout(8000) })
      kbHits = kr.hits
      kbMs = kr.ms
      if (kbHits.length) system += kbPromptBlock(kbHits, uiLang, kbCfg.maxChars)
    }
    // 「规则待核对」(design §7.3): a statute a rule rests on changed and nobody has reviewed the rule yet —
    // the model says so instead of answering from a table that may lag. Independent of the retrieval switch.
    system += noticePromptBlock(await loadPendingNotices(), uiLang)
  }

  // PDF attachments → text layer (乙 #9). Each file's block says plainly when it is a scan
  // (no text layer) so the model asks for screenshots instead of imagining the clauses.
  let docContext = ''
  const docNames = new Set<string>()
  if (docs.length) {
    const docResults = await extractAttachmentTexts(docs, { anonymous })
    for (const r of docResults) docNames.add(r.name)
    docContext = renderDocumentBlocks(docResults)
    // 外省租约按该省规则（2026-10-02 的 lib/provinces 接法）：文件地址指向安省以外时注入该省
    // 事实块，并让 guardrail 按该省评估（messageProvince 只在没有别的来源时由文件决定）。
    const docProvince = detectDocumentProvince(docResults.map((r) => r.text).join('\n'))
    if (docProvince && docProvince !== 'ON') {
      if (!messageProvince) messageProvince = docProvince
      const block = aiFactsBlock(docProvince)
      if (block) {
        system += `\n\n${OUT_OF_PROVINCE_FACTS_HEADING}\n（用户上传的文件地址在${provinceName(docProvince, 'zh')}：解读这份文件只按下面这块，不套用 RTA / LTB / N 表 / 安省标准租约。）\n${block}`
      }
    }
  }

  // Everything that is appended after the 输出格式 section is in place (account facts, retrieved passages,
  // notices, another province's facts): the last thing the model reads is the output contract again.
  system += OUTPUT_FORMAT_TAIL

  // Build the user turn — text (+ attachment note) and any image blocks for Vision.
  // PDFs that went through extraction carry their own block above; the "not extracted" note is
  // only for the other non-image files (e.g. .docx).
  const IMAGE_NAME = /\.(png|jpe?g|webp|gif|heic|heif)$/i
  const nonImage = attachmentNames.filter((n) => !IMAGE_NAME.test(n) && !docNames.has(n))
  // A picture whose bytes did not come with the turn (the composer of an account that may screen here keeps
  // files a turn does not carry): the model has its name and nothing else. Said plainly, or it answers as
  // if it had looked at the photo.
  const unseenImages = attachmentNames.filter((n) => IMAGE_NAME.test(n) && unreadNames.has(n))
  const withCard = [...nonImage, ...unseenImages]
  // 对话里做租客筛查: a refused ask's files were withheld, not unreadable — and the files the screening card
  // took beyond what a turn reads are with the card. Neither is something to ask the person to paste in.
  const note = withheldFiles
    ? `\n\n[用户随这条消息附了 ${withheldFiles} 个文件。按规定这些文件没有交给你——不是读取失败。不要请用户截图、粘贴或转述其中的内容。]`
    : attachmentNames.length
      ? `\n\n[用户上传了文件：${attachmentNames.join('、')}]` +
        (screeningOffer
          ? withCard.length ? `\n[其中 ${withCard.join('、')} 你这一轮看不到正文:它们已经交给下面的筛查卡去读,不需要用户截图或粘贴。]` : ''
          : (nonImage.length ? `\n[注意：${nonImage.join('、')} 不是图片,系统没有提取其内容,你看不到正文——请如实说明并请用户截图或粘贴文字,不要凭想象回答其中的条款。]` : '') +
            (unseenImages.length ? `\n[注意：图片 ${unseenImages.join('、')} 这一轮没有交给你(文件超过 4 MB,或排在一轮能看的三个文件之后),你看不到它——请如实说明,可以请用户换一张小一些的图片再发,不要凭想象描述或判断图片里的内容。]` : ''))
      : ''
  // An earlier reply about an applicant's documents or report rides along only when this turn is one too —
  // and so is going to a provider the screening pipeline uses. On any other turn its place is kept, its text is not.
  const hist = (Array.isArray(body.history) ? body.history : []).slice(-6)
    .map((h) => (h && h.applicant === true && !applicantContent ? { ...h, text: APPLICANT_REPLY_PLACEHOLDER } : h))
  const histText = hist.length
    ? '[最近对话,供理解上下文]\n' +
      hist.map((h) => `${h.role === 'user' ? '用户' : agentName}: ${String(h.text || '').slice(0, 200)}`).join('\n') +
      '\n\n[当前消息]\n'
    : ''
  const userText = histText + (message.trim() || '（用户上传了文件,请查看并回应）').slice(0, 4000) + note + docContext + urlContext
  // Only what the user supplied (their own turns, files, fetched pages) — the draft-listing check (I-D1).
  const userSaid = [...hist.filter((h) => h.role === 'user').map((h) => String(h.text || '')), message, docContext, urlContext].join('\n')
  // The section numbers this turn's reply may cite: the retrieved passages, the fact packs in the
  // instructions, and the user's own words and documents (lib/kb/cite.ts). Built once: the streamed draft
  // checks it on every chunk.
  const citeAllow: CitationAllowance | undefined = kbHits.length ? citationAllowance(kbHits, `${system}\n${userSaid}`) : undefined
  const userContent: ChatMessage['content'] = imgs.length
    ? [
        { type: 'text', text: userText },
        ...imgs.map((im) => ({ type: 'image' as const, source: { type: 'base64' as const, media_type: im.media_type, data: im.data } })),
      ]
    : userText

  let raw = ''
  let modelUsed = DEFAULT_MODELS.turn
  let replyStreamer: ReturnType<typeof createReplyStreamer> | null = null
  // One model call of this turn: plain when the caller cannot read a stream; otherwise streamed, the
  // reply text passed on as it grows. Each call starts a fresh draft (fallback model, retry, lookup pass).
  const callTurnModel = async (base: Parameters<typeof llmChat>[0]): Promise<{ text: string }> => {
    try {
      return await callTurnOnce({ ...base, reasoningEffort: TURN_REASONING_EFFORT })
    } catch (e) {
      // A model that does not take the thinking setting answers 400: ask again without it rather than fail the turn.
      if (!TURN_REASONING_EFFORT || !(e instanceof LlmHttpError) || e.status !== 400) throw e
      console.warn(`[agent/turn] ${base.model.id} refused reasoning_effort=${TURN_REASONING_EFFORT}; retrying without it: ${e.body.slice(0, 160)}`)
      return callTurnOnce(base)
    }
  }
  const callTurnOnce = async (params: Parameters<typeof llmChat>[0]): Promise<{ text: string }> => {
    if (!replyStreamer) return llmChat(params)
    const streamer = replyStreamer
    streamer.reset()
    const r = await llmChatStream({ ...params, onText: (acc) => streamer.push(acc) })
    // Same typed failures as the plain call, so the capacity fallback and the client's labels still apply.
    if (r.streamError) throw new LlmHttpError(503, `stream error: ${r.streamError}`)
    if (!r.text.trim() && r.stopReason === 'max_tokens') throw new LlmTruncatedError('stream finish_reason=length')
    return { text: r.text }
  }
  // Hoisted for the lookup second pass below (def itself is try-scoped).
  let turnDef: CatalogModel | null = null
  try {
    // Admin-configurable model slot (60s edge cache) — see lib/modelConfig.ts.
    // getModels() already guards allowedSlots + provider-key availability, so
    // an openai-compat id only reaches here when its key is configured.
    // Per-user preference (/settings/models) when valid, else the system slot.
    const configuredId = await getModelForUser('turn', anonymous ? null : turnUserId)
    const catalog = await getCatalog()
    const defaultDef = findModel(DEFAULT_MODELS.turn, catalog) as CatalogModel
    let def: CatalogModel = findModel(configuredId, catalog) ?? defaultDef
    // Vision guard: text-only 国产 models can't see image attachments — fall
    // back to the Anthropic default for THIS turn only (don't break the user).
    if (imgs.length && !def.vision) {
      console.warn(`[agent/turn] model fallback: ${def.id} lacks vision, image turn routed to ${DEFAULT_MODELS.turn}`)
      def = defaultDef
    }
    // Applicant material goes only to a provider the screening pipeline uses, whatever the account picked.
    if (applicantContent) {
      const siteDef = findModel(await getModel('turn'), catalog) as CatalogModel | undefined
      const pinned = pinForApplicantData(def, siteDef, defaultDef)
      if (pinned.id !== def.id) console.warn(`[agent/turn] applicant material: ${def.id} is not served for it, turn routed to ${pinned.id}`)
      def = imgs.length && !pinned.vision ? defaultDef : pinned
    }
    modelUsed = def.id
    turnDef = def
    // Stream mode: the draft the reader sees goes through the same deterministic rewrites as the final
    // reply (citation markers and invented numbers, 「实时」 wording, markdown). The guardrail's notes
    // and the cards arrive with the finished turn.
    replyStreamer = wantStream
      ? createReplyStreamer({
          emit: (e) => { if (firstDraftMs === null && (e.t === 'd' || e.t === 'r')) firstDraftMs = Date.now() - turnStartedAt; streamEmit?.(e) },
          view: (partial, done) => {
            let t = partial
            if (kbHits.length) t = referenceList(checkCitations(t, kbHits, uiLang, citeAllow).reply, kbHits).reply
            t = plainLiveWording(t)
            return flattenMarkdown(done ? dropDoneSignOff(t) : t)
          },
        })
      : null
    // What was folded into this turn is already known: send it ahead so the draft carries the same header line.
    if (wantStream && !anonymous && folded.items.length) streamEmit?.({ t: 's', v: folded.items })
    const callTurn = (m: CatalogModel): Promise<{ text: string }> => callTurnModel({
      model: m,
      system,
      messages: [{ role: 'user', content: userContent }],
      // openai-compat reasoning models (Kimi 思考型 etc.) spend part of the
      // budget on hidden reasoning_content before visible output — give them
      // headroom so the JSON answer isn't cut. Anthropic keeps 2500.
      maxTokens: m.provider === 'openai-compat' ? 4000 : 2500,
      temperature: 0.4,
      // 国产 openai-compat 路径强制 json_object，配合下方既有的 JSON 解析
      // + prose 抢救逻辑；Anthropic 路径行为不变（prompt 契约）。
      jsonMode: m.provider === 'openai-compat',
      // 75 s: landlord listing-diagnostic answers measured at ~44 s on the
      // turn model — 45 s produced spurious 'turn failed: timeout'. The route
      // heartbeats every 3 s, so the gateway is not a constraint.
      signal: AbortSignal.timeout(75000),
      meta: { userId: linked ? linked.userId : anonymous ? null : turnUserId, slot: 'turn', source: linked ? 'agent-link/ask' : 'agent/turn' },
    })
    let text: string
    try {
      ;({ text } = await callTurn(def))
    } catch (e) {
      // Provider outage on the configured model (Gemini 3.7 Flash answered
      // 503 "high demand" for minutes on 2026-09-23 and every turn died with
      // "agent reasoning unavailable"): retry ONCE on the built-in default.
      // Only for capacity-type failures (5xx / 429 / overloaded), only when
      // the configured model is not already the default, and never on
      // timeouts (the default would just eat the remaining budget too).
      if (!isProviderCapacityError(e) || def.id === defaultDef.id || !defaultDef) throw e
      console.warn(`[agent/turn] ${def.id} capacity failure → falling back to ${defaultDef.id}: ${String((e as Error)?.message || '').slice(0, 160)}`)
      def = defaultDef
      modelUsed = def.id
      turnDef = def
      ;({ text } = await callTurn(def))
    }
    raw = text
  } catch (e) {
    // Classify LLM failures HERE, once: full detail goes to the server log,
    // the client gets a stable coarse label it can match on ('llm http N' /
    // 'llm unavailable' / 'llm truncated') — provider response bodies are
    // never forwarded to the browser.
    if (e instanceof LlmHttpError) {
      console.error(`[agent/turn] llm http ${e.status} (${modelUsed}):`, e.body)
      throw new Error(`llm http ${e.status}`)
    }
    if (e instanceof LlmKeyMissingError) {
      console.error(`[agent/turn] ${e.message}`)
      throw new Error('llm unavailable')
    }
    if (e instanceof LlmTruncatedError) {
      console.error(`[agent/turn] (${modelUsed}) ${e.message}`)
      throw new Error('llm truncated')
    }
    const msg = (e as Error).message || ''
    if ((e as Error).name === 'TimeoutError') throw new Error(`reasoning timeout: ${msg}`)
    throw new Error(`reasoning failed: ${msg}`)
  }

  let parsed = safeParseJson(raw)

  // Site test 2026-10-28 (I-D1): the repair guided card got「输出格式出错，原样再发」twice in a row — the
  // configured model (gemini-3.7-flash, jsonMode) answered with something that is not the JSON contract.
  // Log the head of what came back and retry ONCE on the built-in default before the canned line.
  if (!parsed || typeof parsed.reply !== 'string') {
    console.warn(`[agent/turn] unparseable reply from ${modelUsed} (${raw.length} chars): ${raw.slice(0, 300).replace(/\s+/g, ' ')}`)
    // 2026-12-10: a real answer written as plain prose, outside the JSON object (Gemini 4 Hydrogen: about one
    // turn in six). Ask the SAME model to put that answer into the contract — one more call on the model the
    // account is on, streamed like any other — instead of a second answer from the built-in default at several
    // times the price and twice the wait. If that does not parse either, the prose itself is the reply
    // (salvageReply, below); the built-in default is asked only when there is no prose to fall back on.
    const prose = turnDef ? salvageReply(raw) : ''
    if (prose && turnDef) {
      try {
        const { text: rawFix } = await callTurnModel({
          model: turnDef, system,
          messages: [{ role: 'user', content: userContent }, { role: 'assistant', content: raw.slice(0, 8000) }, { role: 'user', content: REFORMAT_ASK }],
          maxTokens: turnDef.provider === 'openai-compat' ? 4000 : 2500, temperature: 0.2, jsonMode: turnDef.provider === 'openai-compat',
          signal: AbortSignal.timeout(45000), meta: { userId: linked ? linked.userId : anonymous ? null : turnUserId, slot: 'turn', source: 'agent/turn-reformat' },
        })
        const fixed = safeParseJson(rawFix)
        if (fixed && typeof fixed.reply === 'string') { parsed = fixed; raw = rawFix }
        else { replyStreamer?.reset(); console.warn(`[agent/turn] reformat on ${turnDef.id} still unparseable (${rawFix.length} chars)`) }
      } catch (e) { replyStreamer?.reset(); console.warn('[agent/turn] reformat after a prose reply failed', String((e as Error)?.message || '').slice(0, 160)) }
    }
  }
  if ((!parsed || typeof parsed.reply !== 'string') && !salvageReply(raw)) {
    const catalogForRetry = await getCatalog()
    const retryDef = (turnDef && turnDef.id !== DEFAULT_MODELS.turn ? (findModel(DEFAULT_MODELS.turn, catalogForRetry) as CatalogModel | undefined) : null) ?? turnDef
    if (retryDef) {
      try {
        // What was drafted came from an answer that did not parse; the retry is not streamed.
        replyStreamer?.reset()
        const { text: raw2 } = await llmChat({
          model: retryDef, system, messages: [{ role: 'user', content: userContent }],
          maxTokens: retryDef.provider === 'openai-compat' ? 4000 : 2500, temperature: 0.2, jsonMode: retryDef.provider === 'openai-compat',
          signal: AbortSignal.timeout(60000), meta: { userId: linked ? linked.userId : anonymous ? null : turnUserId, slot: 'turn', source: 'agent/turn-retry' },
        })
        const p2 = safeParseJson(raw2)
        if (p2 && typeof p2.reply === 'string') { parsed = p2; raw = raw2; modelUsed = retryDef.id; turnDef = retryDef }
        else console.warn(`[agent/turn] retry on ${retryDef.id} still unparseable (${raw2.length} chars)`)
      } catch (e) { console.warn('[agent/turn] retry after unparseable reply failed', String((e as Error)?.message || '').slice(0, 160)) }
    }
  }

  // On-demand lookup (second pass): the model asked for user data the
  // snapshot didn't carry — run ONE whitelisted RLS query and re-ask with
  // the real rows. Authed turns only; at most one lookup per turn.
  const lookupReq = !anonymous && sbAuth && turnUserId && turnDef ? parseLookup(parsed?.lookup) : null
  if (lookupReq && sbAuth && turnUserId && turnDef) {
    try {
      let lookupResult = await runLookup(sbAuth, role, turnUserId, lookupReq)
      let lookupDef: CatalogModel = turnDef
      let lookupSystem = system
      // 对话里做租客筛查: asked about a screening by the applicant's name, an account that passes the gate
      // gets that report itself — and with it everything an applicant-material turn carries: a provider the
      // screening pipeline uses for this second pass, the rule for that material, and no memory kept.
      if (lookupReq.entity === 'screenings' && lookupReq.query && screeningGate.eligible) {
        const detail = await screeningReportLookup(sbAuth, lookupReq.query, uiLang !== 'en')
        if (detail) {
          lookupResult += detail
          if (!applicantContent) lookupSystem = system + APPLICANT_MATERIAL_RULE
          applicantContent = true
          const cat = await getCatalog()
          const builtin = findModel(DEFAULT_MODELS.turn, cat) as CatalogModel
          lookupDef = pinForApplicantData(turnDef, findModel(await getModel('turn'), cat) as CatalogModel | undefined, builtin)
          if (lookupDef.id !== turnDef.id) { modelUsed = lookupDef.id; turnDef = lookupDef }
        }
      }
      const { text: raw2 } = await callTurnModel({
        model: lookupDef,
        system: lookupSystem,
        messages: [
          { role: 'user', content: userContent },
          { role: 'assistant', content: raw },
          { role: 'user', content: `--- 数据库查询结果（${lookupReq.entity}${lookupReq.query ? ` · "${lookupReq.query}"` : ''}，RLS 范围内的真实数据）---\n${lookupResult}\n\n请基于以上真实数据直接回答用户刚才的问题，输出格式不变；本轮 lookup 必须填 null；查询结果为空就如实说没有。` },
        ],
        maxTokens: lookupDef.provider === 'openai-compat' ? 4000 : 2500,
        temperature: 0.4,
        jsonMode: lookupDef.provider === 'openai-compat',
        signal: AbortSignal.timeout(75000),
        meta: { userId: turnUserId, slot: 'turn', source: 'agent/turn-lookup' },
      })
      const parsed2 = safeParseJson(raw2)
      if (parsed2 && typeof parsed2.reply === 'string') {
        parsed = parsed2
        raw = raw2
      }
    } catch (e) {
      console.warn('[agent/turn] lookup pass failed', (e as Error).message)
    }
  }
  // The model occasionally answers a factual question in plain prose despite
  // the JSON contract. Salvage that text as the reply — losing a real answer
  // behind a canned "我记下了" (which falsely implies success) is worse.
  // (JSON-fragment protection lives in salvageReply — lib/agent/turnHelpers.ts.)
  const salvage = parsed ? '' : salvageReply(raw)
  const fallbackReply = salvage
    ? salvage.slice(0, 2000)
    : uiLang === 'zh'
      ? '这条我没生成出有效回复（输出格式出错了）。请把消息原样再发一次 —— 不用换措辞。'
      : "I couldn't produce a valid reply for that one (the output format broke). Please send the message again exactly as it was — no need to rephrase."
  const normalized = normalizeOutput(parsed, fallbackReply, uiLang)

  // The province of the property this turn is about (2026-10-02): the drafted listing (its
  // owned row, else its address / city), otherwise the owned listing the message names.
  // Unknown → Ontario: the guardrail's Ontario notes stay as they were.
  const dlRaw = role === 'landlord' ? (parsed?.draft_listing as Record<string, unknown> | null | undefined) : null
  const turnProvince: ProvinceCode | null =
    dlRaw && typeof dlRaw === 'object' && typeof dlRaw.address === 'string'
      ? provinceOfDraft({ address: dlRaw.address, unit: typeof dlRaw.unit === 'string' ? dlRaw.unit : null, city: typeof dlRaw.city === 'string' ? dlRaw.city : null }, ownedRows)
      : messageProvince
  const otherProvince = nonOntarioProvince(turnProvince)

  // Compliance Guardrail — the deterministic backstop on every AI output.
  const { out, flags } = applyGuardrail(role, normalized, uiLang, turnProvince)
  // Knowledge base: a section / guideline number the reply cites must be in the passages it was given;
  // an invented one is rewritten to「以官方页面为准」and flagged. [K3] markers become [3] + a source list.
  let kbRefs: KbReference[] = []
  if (kbHits.length) {
    const cc = checkCitations(out.reply, kbHits, uiLang, citeAllow)
    if (cc.invented.length) { flags.push('kb_uncited'); console.warn('[kb] invented citations rewritten', cc.invented.slice(0, 5)) }
    const rl = referenceList(cc.reply, kbHits)
    out.reply = rl.reply
    kbRefs = rl.refs
  }
  // Unfilled quick-action template: the assistant may only ask for the
  // missing details — never propose an action from example wording.
  if (hasUnfilledTemplate(message) && out.proposedAction) {
    out.proposedAction = null
    flags.push('template_unfilled')
  }
  // ROI metric "合规拦截" (lifecycle plan §2.6): every guardrail hit is a
  // compliance event. Service role, fire-and-forget; anonymous turns count
  // without a user id.
  if (flags.length && process.env.SUPABASE_SERVICE_ROLE_KEY) {
    try {
      const svcC = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false, autoRefreshToken: false } })
      // Ontario rule ids only for Ontario properties; elsewhere the raw flag + the province.
      // A PostgREST builder sends nothing until it is awaited or .then()'d: the bare `void` here
      // never left the Worker (0 guardrail rows in production; code review 2026-11-15, S2-17).
      afterResponse(Promise.resolve(svcC.from('compliance_events').insert(flags.slice(0, 10).map((f) => ({ user_id: anonymous ? null : turnUserId, role, source: 'guardrail', rule_id: otherProvince ? `guardrail:${f}`.slice(0, 80) : /ohrc|protected|discrimin/i.test(f) ? 'OHRC-protected-grounds' : /pet/i.test(f) ? 'RTA-14-no-pet-clause' : /fee|deposit/i.test(f) ? 'RTA-134-no-fees' : `guardrail:${f}`.slice(0, 80), severity: 'block', metadata: otherProvince ? { flag: f, province: otherProvince } : { flag: f } })))).then(({ error }) => { if (error) console.warn('[turn] compliance_events insert failed:', error.message) }))
    } catch { /* telemetry only */ }
  }
  // Only cards an executor can carry out from a chat turn survive (sweep
  // 2026-10-01). Runs after the guardrail so a discriminatory rejection still
  // gets its OHRC correction before the card is dropped; the note says plainly
  // that nothing was created or sent, and where the step is done.
  const gate = gateProposedAction(role, out.proposedAction)
  if (gate.dropped) {
    out.proposedAction = null
    out.reply += droppedProposalNote(role, gate.dropped, uiLang !== 'en' || /[\u4e00-\u9fff]/.test(message))
  }
  // The executor sends a tenant's card to their CURRENT landlord, whoever the model named
  // ("1001 Bay St 的房东" would reach the landlord of the home they live in): the card says so.
  if (out.proposedAction) {
    const fixed = tenantCardRecipient(role, out.proposedAction.action_type, (out.proposedAction as { metadata?: Record<string, unknown> | null }).metadata, uiLang !== 'en')
    if (fixed) out.proposedAction.recipient_label = fixed
  }

  // Listing search (tenant): when the model flags intent, search Stayloop's own listings, topped up
  // from the other sites when app_config.external_listings allows it for this caller (2026-12-08).
  let listings: ListingCard[] | undefined
  let listingsSource: 'stayloop' | 'realtor' | 'external' | undefined
  let listingsNotice: string | undefined
  // Deep links to Realtor.ca / Rentals.ca / Kijiji with the person's criteria.
  let externalLinks: ExternalLink[] | undefined
  let market: Record<string, unknown> | undefined
  let followups: { question: string; options: string[] }[] | undefined
  const search = parsed?.search as Record<string, unknown> | null | undefined
  // Renewal/negotiation lane — second safeguard: EITHER the deterministic
  // keyword hit on the CURRENT message OR the model's own intent field
  // suppresses listing cards. History-only keyword hits deliberately don't
  // suppress on their own (a renewal thread can pivot back to a real search;
  // the model's intent=null is the tiebreaker there).
  // The playbook tells the model that an explicit find-a-home request inside a
  // renewal thread ("我不想续约了,帮我找两居室") should fall back to the normal
  // search flow — but a keyword hit alone used to suppress listings anyway, so
  // that documented exception never fired and the tenant got market cards
  // instead of the homes they asked for. The playbook also says NOT to fill
  // max_price / count on a renewal turn, so those fields are the model's own
  // deterministic signal that it treated this as a real search.
  const searchObj = (search && typeof search === 'object' ? search : {}) as Record<string, unknown>
  const modelSignalsRealSearch =
    parsed?.intent !== 'renewal' &&
    (typeof searchObj.max_price === 'number' || typeof searchObj.count === 'number')
  const renewalTurn =
    role === 'tenant' &&
    !modelSignalsRealSearch &&
    (RENEWAL_INTENT_RE.test(message) || parsed?.intent === 'renewal')
  if (renewalTurn) {
    // Market evidence ONLY: median asking price + the CMHC / StatCan benchmark
    // for the tenant's area — never listing cards, never followup chips.
    // Area preference: model's search object → lease address → nothing
    // (searchListings then falls back to a Toronto-wide sample).
    const s = (search && typeof search === 'object' ? search : {}) as Record<string, unknown>
    const modelCandidates = Array.isArray(s.area_candidates)
      ? (s.area_candidates as unknown[]).filter((x): x is string => typeof x === 'string' && !!x.trim()).slice(0, 3)
      : []
    try {
      const result = await searchListings({
        area: typeof s.area === 'string' && s.area.trim() ? s.area : leaseArea,
        area_candidates: modelCandidates.length ? modelCandidates : leaseNeighborhood ? [leaseNeighborhood] : null,
        max_price: null,
        min_beds: typeof s.min_beds === 'number' ? s.min_beds : leaseBeds,
        pets: null,
        property_type: typeof s.property_type === 'string' ? s.property_type : null,
        keywords: null,
        count: null,
      })
      if (result.market) market = result.market as unknown as Record<string, unknown>
    } catch (e) {
      console.warn('[agent] renewal market lookup failed', (e as Error).message)
    }
  } else if ((role === 'tenant' || role === 'agent') && search && typeof search === 'object') {
    // Agent: "挂牌定价" — comparables for a landlord client's unit. Same
    // real-data pipeline (Stayloop → the other sites when allowed → CMHC / StatCan benchmark); the
    // model is told to write no prices itself (lib/agent/prompts.ts).
    try {
      // Commercial asks fan out over up to 8 named cities; residential keeps 3.
      const commercialAsk = !!commercialKind({
        property_type: typeof search.property_type === 'string' ? search.property_type : null,
        keywords: typeof search.keywords === 'string' ? search.keywords : null,
        min_beds: typeof search.min_beds === 'number' ? search.min_beds : null,
      })
      // Hard constraints (节点 1 · 可信, 2026-09-26): what the person said in THIS
      // message wins, a remembered budget / bedrooms / pets applies when the
      // model left the field empty, and the model can only tighten — a $13,800
      // house never sits in a $2,800 search because the model forgot the cap.
      // Only this hat's memories (plus this turn's writes) can cap the search — an
      // agent's client budget or a landlord unit's bedrooms are not the tenant's own.
      const hc = role === 'tenant' && !commercialAsk
        ? applyHardConstraints(message, memories, {
            max_price: typeof search.max_price === 'number' ? search.max_price : null,
            min_beds: typeof search.min_beds === 'number' ? search.min_beds : null,
            pets: typeof search.pets === 'boolean' ? search.pets : null,
          }, { role, fresh: out.memoryWrites })
        : null
      // Reading other sites spends the reader balance: a cost limit per caller and site-wide, fail-open (lib/rateLimit.ts).
      const extLimited = extSources.length > 0 && !!extCfg && !(await underCostLimits('external-listings', turnUserId ? `u:${turnUserId}` : `a:${anonCaller ?? 'unknown'}`, extCfg.perCallerPerHour, extCfg.siteWidePerHour))
      if (hc) Object.assign(searchObj, { max_price: hc.search.max_price, min_beds: hc.search.min_beds ?? null, pets: hc.search.pets, hard_constraints: hc.constraints })
      const result = await searchListings({
        area: typeof search.area === 'string' ? search.area.slice(0, 200) : null,
        area_candidates: Array.isArray(search.area_candidates)
          ? (search.area_candidates as unknown[]).filter((s): s is string => typeof s === 'string' && !!s.trim()).map((s) => s.slice(0, 80)).slice(0, commercialAsk ? 8 : 3)
          : null,
        max_price: hc ? hc.search.max_price ?? null : typeof search.max_price === 'number' ? search.max_price : null,
        min_beds: hc ? hc.search.min_beds ?? null : typeof search.min_beds === 'number' ? search.min_beds : null,
        pets: hc ? hc.search.pets ?? null : typeof search.pets === 'boolean' ? search.pets : null,
        property_type: typeof search.property_type === 'string' ? search.property_type : null,
        keywords: typeof search.keywords === 'string' ? search.keywords : null,
        count: typeof search.count === 'number' ? search.count : null,
        min_sqft: typeof search.min_sqft === 'number' && search.min_sqft > 0 ? search.min_sqft : null,
        max_sqft: typeof search.max_sqft === 'number' && search.max_sqft > 0 ? search.max_sqft : null,
        min_clear_ft: typeof search.min_clear_ft === 'number' && search.min_clear_ft > 0 ? search.min_clear_ft : null,
        use: typeof search.use === 'string' && search.use.trim() ? search.use.trim().slice(0, 120) : null,
      }, Array.isArray(body.exclude) ? body.exclude.slice(0, 200).map((x) => String(x).slice(0, 160)) : [], { anonymous, sources: extSources, photos: extCfg?.photos !== false, limited: extLimited })
      if (result.links?.length) externalLinks = result.links
      const zhReply = uiLang !== 'en' || /[\u4e00-\u9fff]/.test(message)
      // Which sites this search tried, and how the reply says they were not read. Written by the system, not the model.
      const triedNow = result.external.tried?.length ? result.external.tried : extSources
      const extNames = { zh: sourceNames(triedNow, true) || '外站', en: sourceNames(triedNow, false) || 'the other sites' }
      // A site that was tried and did not answer (a bot check, an error) is never one whose page "had nothing":
      // 「没有符合条件的」is said only of the sites that were read, the rest are named as not read.
      const readNow = result.external.ok ?? []
      const missedNow = (result.external.tried ?? []).filter((s) => !readNow.includes(s))
      const readNames = { zh: sourceNames(readNow, true) || extNames.zh, en: sourceNames(readNow, false) || extNames.en }
      const missedNote = missedNow.length
        ? { zh: `${sourceNames(missedNow, true)} 这次没读到`, en: `${sourceNames(missedNow, false)} could not be read this time` }
        : null
      // No site has a page we know for this place (a city outside the ones we read): nothing was tried, so it
      // is neither 「这次没读到」 nor something that asking again later would change.
      const noPage = result.external.status === 'unavailable' && result.external.reason === NO_EXTERNAL_PAGE
      const seeLinks = result.links?.length ? { zh: '可以点下方链接直接去看。', en: ' Open the links below to look there.' } : { zh: '', en: '' }
      const extMiss = result.external.reason === 'limit'
        ? { zh: '读外站房源的次数这一小时用完了', en: 'the hourly allowance for reading other sites is used up' }
        : { zh: `${extNames.zh} 这次没读到`, en: `${extNames.en} could not be read this time` }
      if (result.listings.length) {
        listings = result.listings
        // Street/building queries with no exact-address hit carry an honest
        // "same area, not that building" notice — surface it with the cards.
        listingsNotice = (uiLang === 'en' && !/[\u4e00-\u9fff]/.test(message) && result.noticeEn) || result.notice
        // Stayloop-first results may be topped up with external — derive the
        // banner from what actually came back.
        const hasStay = result.listings.some((l) => l.source === 'stayloop')
        const hasExt = result.listings.some((l) => isExternalSource(l.source))
        listingsSource = hasStay && !hasExt ? 'stayloop' : !hasStay && hasExt ? (result.listings.every((l) => l.source === 'realtor') ? 'realtor' : 'external') : undefined
        // The user asked for N and we found fewer — say so instead of letting
        // the reply's "马上给你 N 套" stand uncorrected.
        // Commercial shortlist: deterministic digest of what the search
        // actually found (size band / clear heights / all-in cost / exclusions)
        // — the model wrote its reply before the search ran.
        // Digest language follows the conversation, not the UI chrome: a
        // Chinese question on the English UI still gets the Chinese digest.
        if (result.summary) {
          out.reply += uiLang !== 'en' || /[\u4e00-\u9fff]/.test(message) ? result.summary : summarizeCommercial(result.listings, {
            min_sqft: typeof search.min_sqft === 'number' ? search.min_sqft : null,
            max_sqft: typeof search.max_sqft === 'number' ? search.max_sqft : null,
            min_clear_ft: typeof search.min_clear_ft === 'number' ? search.min_clear_ft : null,
            max_price: typeof search.max_price === 'number' ? search.max_price : null,
            use: typeof search.use === 'string' ? search.use : null,
            keywords: typeof search.keywords === 'string' ? search.keywords : null,
          }, false, result.checked)
        }
        const wanted = typeof search.count === 'number' ? Math.min(Math.max(search.count, 1), 6) : null
        if (wanted && !result.summary && result.listings.length < wanted) {
          const zhMsg = uiLang !== 'en'
          // A dead live source is not thin inventory — say which it was.
          if (result.external.status === 'disabled') {
            out.reply += zhMsg
              ? `\n\n（Stayloop 库里符合条件的只有 ${result.listings.length} 套。${EXTERNAL_LINKS_NOTE.zh}见下方链接。）`
              : `\n\n(Only ${result.listings.length} in Stayloop's own inventory match. ${EXTERNAL_LINKS_NOTE.en} see the links below.)`
          } else if (noPage) {
            out.reply += zhMsg
              ? `\n\n（Stayloop 库里符合条件的只有 ${result.listings.length} 套；这个地区在外站没有我们能读的页面。${seeLinks.zh}）`
              : `\n\n(Only ${result.listings.length} in Stayloop's own inventory match; the other sites have no page we can read for this area.${seeLinks.en})`
          } else if (result.external.status === 'unavailable') {
            out.reply += zhMsg
              ? `\n\n（这次只有 ${result.listings.length} 套；${extMiss.zh}，所以不是该区域真的只有这些。稍后再问我一次，或点下方链接直接去看。）`
              : `\n\n(Only ${result.listings.length} here; ${extMiss.en}, so this is not the area's full picture. Ask again a little later, or open the links below.)`
          } else if (missedNote) {
            // some sites answered, others did not: thin results are not the area's whole picture
            out.reply += zhMsg
              ? `\n\n（这次只有 ${result.listings.length} 套；${missedNote.zh}，所以不是该区域真的只有这些。稍后再问我一次，或点下方链接直接去看。）`
              : `\n\n(Only ${result.listings.length} here; ${missedNote.en}, so this is not the area's full picture. Ask again a little later, or open the links below.)`
          } else {
            out.reply += zhMsg
              ? `\n\n（符合条件且没给你看过的这次只找到 ${result.listings.length} 套 —— 该区域预算内的新房源有限。想看更多可以放宽预算/扩大区域，或过两天再来，我会盯着新上的。）`
              : `\n\n(Only ${result.listings.length} new matches this time — inventory in this area within budget is thin. Widen the budget/area for more, or check back soon; I'll keep watching new listings.)`
          }
        }
      } else {
        // Zero real matches (nothing in Stayloop, nothing usable from the other sites).
        // The model's reply usually promises cards — correct it honestly
        // instead of fabricating inventory.
        const zhMsg = uiLang !== 'en'
        out.reply += result.external.status === 'disabled'
          ? (zhReply
            ? `\n\nStayloop 库里没有符合条件的房源。${EXTERNAL_LINKS_NOTE.zh}见下方链接。`
            : `\n\nNothing in Stayloop's own inventory matches. ${EXTERNAL_LINKS_NOTE.en} see the links below.`)
          : noPage
          ? (zhMsg
            ? `\n\n这次没有找到符合条件的房源：Stayloop 库里没有匹配，这个地区在外站也没有我们能读的页面。${seeLinks.zh}我不会拿编造的房源充数。`
            : `\n\nNothing matched this time: no Stayloop listing fits, and the other sites have no page we can read for this area.${seeLinks.en} I won't pad the results with made-up listings.`)
          : result.external.status === 'unavailable' || result.external.status === 'no_key'
          ? (zhMsg
            ? `\n\n这次没能拿到房源：Stayloop 库里没有匹配，${extMiss.zh}。请稍后再问我一次，或点下方链接直接去看 —— 我不会拿编造的房源充数。`
            : `\n\nNo listings this time: nothing matched in Stayloop's inventory and ${extMiss.en}. Ask again a little later, or open the links below — I won't pad the results with made-up listings.`)
          : (zhMsg
            ? `\n\n这次没有找到符合条件的房源：Stayloop 库里没有匹配，${readNames.zh} 的页面上也没有符合条件的${missedNote ? `；${missedNote.zh}` : ''}。你可以放宽预算或区域再让我搜一次，或点下方链接直接去看 —— 我不会拿编造的房源充数。`
            : `\n\nNothing matched this time: no Stayloop listing fits, and nothing on ${readNames.en} did either${missedNote ? `; ${missedNote.en}` : ''}. Try widening the budget or the area, or open the links below — I won't pad the results with made-up listings.`)
      }
      // The system, not the model, says what was filtered and how many the cap removed.
      if (hc && (result.listings.length || (result.overBudget ?? 0) > 0)) out.reply += constraintsNote(hc.constraints, uiLang !== 'en' || /[\u4e00-\u9fff]/.test(message), result.overBudget ?? 0)
      // Proactive market context — real prices from the area sample, computed
      // server-side (never by the model).
      if (result.market) market = result.market as unknown as Record<string, unknown>

      // Proactive clarifying questions with tap-to-answer chips, derived from
      // whichever key criteria the user hasn't given yet (max 2 per turn).
      const cjk = uiLang !== 'en'
      const fq: { question: string; options: string[] }[] = []
      // Commercial lease (hidden skill): ask about area and use, never about
      // bedrooms / pets / condo-vs-house.
      const isCommercial = commercialAsk
      if (isCommercial) {
        if (search.min_sqft == null)
          fq.push(
            cjk
              ? { question: '需要多大面积?', options: ['5,000 sqft 以内', '5,000–15,000 sqft', '15,000–30,000 sqft', '30,000 sqft 以上'] }
              : { question: 'How much space?', options: ['Under 5,000 sqft', '5,000–15,000 sqft', '15,000–30,000 sqft', '30,000+ sqft'] }
          )
        if (search.property_type == null || search.property_type === 'commercial')
          fq.push(
            cjk
              ? { question: '哪类空间?', options: ['仓库 / 厂房', '零售店面', '办公室', '都可以'] }
              : { question: 'What kind of space?', options: ['Warehouse / industrial', 'Retail storefront', 'Office', 'Any'] }
          )
      }
      if (!isCommercial && (hc ? hc.search.max_price == null : search.max_price == null))
        fq.push(
          cjk
            ? { question: '预算大概多少?', options: ['预算 $2,000 以内', '预算 $2,500 以内', '预算 $3,000 以内', '预算不限'] }
            : { question: "What's your budget?", options: ['Under $2,000', 'Under $2,500', 'Under $3,000', 'No limit'] }
        )
      if (!isCommercial && (hc ? hc.search.min_beds == null : search.min_beds == null))
        fq.push(
          cjk
            ? { question: '想要几居室?', options: ['Studio 就行', '一居室', '两居室', '三居以上'] }
            : { question: 'How many bedrooms?', options: ['Studio is fine', '1 bedroom', '2 bedrooms', '3+'] }
        )
      if (!isCommercial && (hc ? hc.search.pets == null : search.pets == null))
        fq.push(
          cjk
            ? { question: '有宠物吗?', options: ['要养宠物', '不养宠物'] }
            : { question: 'Any pets?', options: ['I have a pet', 'No pets'] }
        )
      if (!isCommercial && search.property_type == null)
        fq.push(
          cjk
            ? { question: '公寓还是整套房子?', options: ['要公寓', '要整套 House', '都可以'] }
            : { question: 'Condo or a whole house?', options: ['Condo/apartment', 'Whole house', 'Either'] }
        )
      // Agent pricing turns get no "what's your budget" chips — the agent is
      // pricing a client's unit, not shopping for one.
      if (fq.length && role !== 'agent') followups = fq.slice(0, 2)
    } catch (e) {
      console.warn('[agent] listing search failed', (e as Error).message)
    }
  }

  // Draft listing (landlord): when the model returns a draft_listing object,
  // pass it through so the client can render a preview card in the chat.
  let draftListing: DraftListing | undefined
  const dl = parsed?.draft_listing as Record<string, unknown> | null | undefined
  // A rewrite of an owned listing may leave out the rent (the prompt says "only the fields you change");
  // it is filled from the stored listing below, and a draft that matches nothing still needs one.
  if (role === 'landlord' && dl && typeof dl === 'object' && typeof dl.address === 'string' && (typeof dl.monthly_rent === 'number' || dl.monthly_rent == null)) {
    const dlImages = Array.isArray(dl.images) ? (dl.images as unknown[]).map(String).filter((u: string) => u.startsWith('http')) : []
    const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined)
    const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)
    const strArr = (v: unknown) => (Array.isArray(v) && v.length ? (v as unknown[]).map(String) : undefined)
    draftListing = {
      address: String(dl.address),
      monthly_rent: typeof dl.monthly_rent === 'number' ? dl.monthly_rent : 0,
      title: typeof dl.title === 'string' ? dl.title : undefined,
      unit: typeof dl.unit === 'string' ? dl.unit : undefined,
      city: typeof dl.city === 'string' ? dl.city : 'Toronto',
      neighborhood: typeof dl.neighborhood === 'string' ? dl.neighborhood : undefined,
      bedrooms: typeof dl.bedrooms === 'number' ? dl.bedrooms : undefined,
      bathrooms: typeof dl.bathrooms === 'number' ? dl.bathrooms : undefined,
      sqft: typeof dl.sqft === 'number' ? dl.sqft : undefined,
      available_date: typeof dl.available_date === 'string' ? dl.available_date : undefined,
      description: typeof dl.description === 'string' ? dl.description : undefined,
      parking: typeof dl.parking === 'string' ? dl.parking : undefined,
      pet_policy: typeof dl.pet_policy === 'string' ? dl.pet_policy : undefined,
      amenities: Array.isArray(dl.amenities) ? (dl.amenities as unknown[]).map(String) : undefined,
      has_den: typeof dl.has_den === 'boolean' ? dl.has_den : undefined,
      property_type:
        typeof dl.property_type === 'string' &&
        ['apartment', 'condo', 'house', 'townhouse', 'basement', 'duplex'].includes(dl.property_type)
          ? dl.property_type
          : 'condo',
      // Realtor.ca / CREA DDF-aligned fields — extracted when the source
      // content mentions them, otherwise left empty.
      ownership_title: ['condominium', 'freehold'].includes(String(dl.ownership_title)) ? String(dl.ownership_title) : undefined,
      year_built: num(dl.year_built),
      storeys: num(dl.storeys),
      sqft_max: num(dl.sqft_max),
      bedrooms_above_grade: num(dl.bedrooms_above_grade),
      bedrooms_below_grade: num(dl.bedrooms_below_grade),
      bathrooms_half: num(dl.bathrooms_half),
      furnished: typeof dl.furnished === 'boolean' ? dl.furnished : undefined,
      pets_allowed: ['yes', 'no', 'restricted'].includes(String(dl.pets_allowed)) ? String(dl.pets_allowed) : undefined,
      heating_type: str(dl.heating_type),
      heating_fuel: str(dl.heating_fuel),
      cooling: str(dl.cooling),
      basement_type: str(dl.basement_type),
      exterior_finish: str(dl.exterior_finish),
      land_size: str(dl.land_size),
      appliances: strArr(dl.appliances),
      building_features: strArr(dl.building_features),
      parking_spaces: num(dl.parking_spaces),
      maintenance_fee: num(dl.maintenance_fee),
      management_company: str(dl.management_company),
      cross_streets: str(dl.cross_streets),
      deposit: num(dl.deposit),
      lease_term: str(dl.lease_term),
      smoking_policy: ['no', 'yes', 'outdoor_only'].includes(String(dl.smoking_policy)) ? String(dl.smoking_policy) : undefined,
      utilities_included: strArr(dl.utilities_included)?.map(u => u.toLowerCase().trim()).filter(u => ['hydro', 'water', 'heat', 'gas', 'internet', 'cable'].includes(u)),
      virtual_tour_url: str(dl.virtual_tour_url)?.startsWith('http') ? str(dl.virtual_tour_url) : undefined,
      mls_number: str(dl.mls_number),
      source_url: urls[0] || undefined,
      images: urlImages.length ? urlImages : dlImages.length ? dlImages : undefined,
    }
    // A rewrite of a listing the landlord already owns (2026-09-30): link the draft
    // to it — the stored listing is the base, its photos stay, and the card
    // updates it in place instead of publishing a duplicate.
    let ownedMatch = false
    // The draft's province: the owned row it matches below (its postal code / province) wins.
    let draftProvince: ProvinceCode | null = turnProvince
    if (draftListing && sbAuth && turnUserId) {
      try {
        const { data: lp } = await sbAuth.from('landlords').select('id').or(`id.eq.${turnUserId},auth_id.eq.${turnUserId}`)
        const ids = Array.from(new Set([...(lp ?? []).map((r: { id: string }) => r.id), turnUserId]))
        // Deleted (archived) listings are gone from the dashboard: never turn a rewrite into an
        // update of one (it would go public again while staying hidden from its owner).
        const { data: rows } = await sbAuth.from('listings').select('*').in('landlord_id', ids).or('status.is.null,status.neq.archived').limit(60)
        const hit = matchOwnedListing(draftListing, (rows ?? []) as OwnedListingRow[])
        if (hit) {
          draftListing = mergeWithExisting(hit, draftListing, message, urlImages)
          ownedMatch = true
          draftProvince = effectiveProvince(hit as ProvinceRow)
        }
        // Not an owned listing and no rent: nothing publishable (as before).
        if (!ownedMatch && !(draftListing.monthly_rent > 0)) draftListing = undefined
      } catch (e) {
        console.warn('[agent/turn] owned-listing match failed', (e as Error).message)
      }
    }

    // The draft card renders with an edit/publish CTA — it must pass the
    // same OHRC/RTA compliance filters as the reply text.
    // Runs on the merged draft, so an owned listing's stored terms (pets, utilities …) count as confirmed.
    // A new card keeps only the bathrooms / neighbourhood the user gave (or the photos show) — N-2.
    if (!ownedMatch && draftListing) {
      const unsaid = dropUnsaidDraftFacts(draftListing, userSaid, imgs.length > 0 || urlImages.length > 0)
      draftListing = unsaid.draft
      flags.push(...unsaid.flags)
    }
    if (draftListing) {
      const sanitized = sanitizeDraftListing(draftListing, uiLang, draftProvince, userSaid)
      draftListing = sanitized.draft
      if (sanitized.flags.length) {
        flags.push(...sanitized.flags)
        if (sanitized.note) out.reply += `\n\n${sanitized.note}`
      }
    }

    // Grounding backstop: the address must actually come from something the
    // user provided (this message, recent history, or fetched link content).
    // The model is instructed never to invent one, but a deterministic check
    // is the guarantee — a hallucinated address on a publish-ready card is
    // worse than no card. Heuristic: the street NUMBER (the least ambiguous
    // token) must appear in the user-provided text.
    // (An owned listing is grounded by the landlord's own record.)
    if (draftListing && !ownedMatch) {
      const groundText = [
        message,
        ...(Array.isArray(body.history) ? body.history.map((h) => h?.text || '') : []),
        urlContext,
      ].join(' ').toLowerCase()
      const streetNum = draftListing.address.match(/\d{1,6}/)?.[0]
      if (streetNum && !groundText.includes(streetNum)) {
        flags.push('draft_listing_ungrounded_address')
        draftListing = undefined
        out.reply += uiLang === 'zh'
          ? '\n\n⚠️ 我刚才差点用了一个不是你提供的地址，已经拦下。请把房源地址（含门牌号和单元号）发给我，我再生成预览卡片。'
          : "\n\n⚠️ I almost used an address you didn't provide — I stopped it. Send me the listing address (with street number and unit) and I'll generate the preview card."
      }
    }
  }

  // ── Turn receipt (第一批 ①, 2026-10-25): what this turn actually read and did, as short lines.
  // Built from the real loads / calls above — never from the model's prose.
  const receipt: TurnReceipt = { read: [], did: [] }
  {
    const r = ctxRead
    const groups: string[] = []
    const groupsEn: string[] = []
    if (r.applications) { groups.push(`申请 ${r.applications}`); groupsEn.push(`${r.applications} applications`) }
    if (r.screenings) { groups.push(`筛查 ${r.screenings}`); groupsEn.push(`${r.screenings} screenings`) }
    if (r.leases) { groups.push(`租约 ${r.leases}${r.activeLeases ? `（生效 ${r.activeLeases}）` : ''}`); groupsEn.push(`${r.leases} leases${r.activeLeases ? ` (${r.activeLeases} in force)` : ''}`) }
    if (r.intents) { groups.push(`看房意向 ${r.intents}`); groupsEn.push(`${r.intents} viewing requests`) }
    if (r.tickets) { groups.push(`未关闭报修 ${r.tickets}`); groupsEn.push(`${r.tickets} open repairs`) }
    if (groups.length) receipt.read.push({ kind: 'snapshot', zh: `读了你的数据：${groups.join(' · ')}`, en: `Read your data: ${groupsEn.join(' · ')}` })
    if (memories.length) receipt.read.push({ kind: 'memories', zh: `记忆 ${memories.length} 条`, en: `${memories.length} memories` })
    if (userModelRow?.value) receipt.read.push({ kind: 'user_model', zh: '学习画像', en: 'your profile' })
    if (renewalCtx && leaseArea) receipt.read.push({ kind: 'lease', zh: '在管租约（续约计算用）', en: 'your lease (for the renewal maths)' })
    if (docs.length) receipt.read.push({ kind: 'documents', zh: `附件 ${docs.length} 份`, en: `${docs.length} attached document${docs.length === 1 ? '' : 's'}` })
    if (urlPagesRead) receipt.read.push({ kind: 'links', zh: `链接页面 ${urlPagesRead} 个`, en: `${urlPagesRead} linked page${urlPagesRead === 1 ? '' : 's'}` })
    if (folded.items.length) receipt.read.push({ kind: 'folded', zh: `折进来的 ${folded.items.length} 项`, en: `${folded.items.length} folded-in item${folded.items.length === 1 ? '' : 's'}` })
    if (kbHits.length) receipt.read.push({ kind: 'knowledge', ...kbReceiptLine(kbHits, kbRefs, uiLang) })
    if (lookupReq) receipt.read.push({ kind: 'lookup', zh: `查了库：${lookupReq.entity}${lookupReq.query ? `「${lookupReq.query}」` : ''}`, en: `Looked up: ${lookupReq.entity}${lookupReq.query ? ` “${lookupReq.query}”` : ''}` })
    const extShown = (listings ?? []).filter((l) => isExternalSource(l.source))
    const stayShown = (listings ?? []).length - extShown.length
    if (stayShown) receipt.did.push({ kind: 'listings', zh: `搜了 Stayloop 房源 ${stayShown} 套`, en: `Searched ${stayShown} Stayloop listing${stayShown === 1 ? '' : 's'}` })
    if (extShown.length) { const from = Array.from(new Set(extShown.map((l) => l.source))) as ExternalSource[]; receipt.did.push({ kind: 'listings', zh: `读了 ${sourceNames(from, true)} 的房源页：附了 ${extShown.length} 张外部房源卡（未经核验）`, en: `Read ${sourceNames(from, false)} list pages: added ${extShown.length} external card${extShown.length === 1 ? '' : 's'} (unverified)` }) }
    if (!(listings && listings.length) && search && typeof search === 'object' && listings) receipt.did.push({ kind: 'listings', zh: '搜了 Stayloop 房源：没有匹配', en: 'Searched Stayloop listings: no match' })
    if (externalLinks && externalLinks.length) receipt.did.push({ kind: 'links', zh: `附了外部找房链接 ${externalLinks.length} 个`, en: `Added ${externalLinks.length} external search link${externalLinks.length === 1 ? '' : 's'}` })
    if (market) { const area = String((market as { area?: unknown }).area ?? '').trim(); receipt.did.push({ kind: 'market', zh: `查了 CMHC / 统计局租金基准${area ? `（${area}）` : ''}`, en: `Checked the CMHC / StatCan rent benchmark${area ? ` (${area})` : ''}` }) }
    if (draftListing) receipt.did.push({ kind: 'draft', zh: '准备了房源草稿卡', en: 'Prepared a listing draft card' })
    if (leaseImportOffer) receipt.did.push({ kind: 'draft', zh: '放了一张导入租约的卡，等你核对确认', en: 'Added a lease import card for you to check and confirm' })
    if (rentRecordOffer) receipt.did.push({ kind: 'draft', zh: '放了一张记租金的卡，等你勾选确认', en: 'Added a rent record card for you to tick and confirm' })
    if (directoryOffer) receipt.did.push({ kind: 'draft', zh: '放了一张目录卡：按目录的固定顺序列出，助理看不到上面是谁', en: 'Added a directory card: listed in the directory’s fixed order; the AI Agent does not see who is on it' })
    if (packFillOffer) receipt.did.push({ kind: 'draft', zh: '放了一张申请包卡，等你核对确认', en: 'Added an application pack card for you to check and confirm' })
    if (screeningOffer) receipt.did.push({ kind: 'draft', zh: '放了一张租客筛查卡，等你确认后开始', en: 'Added a tenant screening card: it starts when you confirm' })
    if (screeningOpened) receipt.did.push({ kind: 'draft', zh: '放了这份筛查的卡片', en: 'Added this screening’s card' })
    if (screeningReport) receipt.read.push({ kind: 'screening', zh: '读了这份筛查报告', en: 'Read this screening report' })
    if (screeningResultTurn) receipt.did.push({ kind: 'screening', zh: '解读了一份筛查报告', en: 'Went through a screening report' })
    if (!anonymous && out.proposedAction) receipt.did.push({ kind: 'card', zh: `出了待批卡：${String(out.proposedAction.title || '').slice(0, 40)}`, en: `Proposed a card for your approval: ${String(out.proposedAction.title || '').slice(0, 40)}` })
    receipt.read = receipt.read.slice(0, RECEIPT_MAX_LINES); receipt.did = receipt.did.slice(0, RECEIPT_MAX_LINES)
  }

  return {
    // The chat renders plain text; the prompt says so, and the model still
    // writes "### 1. What the report checks" / "**Document forensics**" on
    // some turns (seen on the anonymous landlord preview, 2026-09-22).
    reply: flattenMarkdown(out.reply),
    // Anonymous preview is ZERO-persistence by contract — the model is told
    // not to emit these, but the server strip (post-guardrail) is the
    // guarantee, not the instruction.
    // …and a turn that carried an applicant's documents or a report keeps nothing either: what the model
    // would remember from it is about somebody who is not the account holder.
    memory_writes: anonymous || applicantContent ? [] : out.memoryWrites,
    proposed_action: anonymous || applicantContent ? null : out.proposedAction,
    next_stage: out.nextStage,
    listings,
    listings_source: listingsSource,
    listings_notice: listingsNotice,
    external_links: externalLinks,
    listings_page: listings ? (typeof searchObj.count === 'number' ? Math.min(Math.max(Math.round(searchObj.count), 1), 6) : 6) : undefined,
    // The criteria the listing search ran with — the only way to tell, from
    // outside, whether an empty result came from the model's fields or the
    // retrieval (2026-09-18: a zero-result pickleball query was undiagnosable).
    search_used: search && typeof search === 'object' ? searchObj : undefined,
    market,
    followups,
    // the lease import card's id is its own: the browser remembers under it that this import was finished
    lease_import: leaseImportOffer ? { id: crypto.randomUUID() } : undefined,
    rent_record: rentRecordOffer ? { id: crypto.randomUUID() } : undefined,
    directory: directoryOffer ? { id: crypto.randomUUID(), ...directoryOffer } : undefined,
    pack_fill: packFillOffer ? { id: crypto.randomUUID() } : undefined,
    screening: screeningOffer || screeningOpened ? { id: crypto.randomUUID() } : undefined,
    // the reply rests on an applicant's documents or report: the browser keeps it out of what it sends with
    // later turns that are not about that screening, and the turn's audit row carries no reply text
    applicant_content: applicantContent || undefined,
    draft_listing: draftListing,
    receipt,
    knowledge: kbRefs.length ? kbRefs : undefined,
    kb_ms: kbHits.length ? kbMs : undefined,
    // Stream mode: when the first reply text left the server, and when the turn finished (ms from the request).
    stream_ms: wantStream ? { first: firstDraftMs, total: Date.now() - turnStartedAt } : undefined,
    sources: anonymous ? undefined : folded.items,
    url_images: urlImages.length ? urlImages : undefined,
    // Non-sensitive: the model id string that actually served this turn
    // (post vision-fallback) — for verification and back-office debugging.
    model_used: modelUsed,
    guardrail: { flagged: flags.length > 0, notes: flags },
  }
  }

  const encoder = new TextEncoder()
  // Stream mode puts one JSON object per line: draft events, then { t: 'final', payload }. An error rides
  // as the final payload too, so the client reads `{ error }` the same way in both modes.
  const finalChunk = (payload: Record<string, unknown>) => encoder.encode(wantStream ? `${JSON.stringify({ t: 'final', payload })}\n` : JSON.stringify(payload))
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode(' '))
      const hb = setInterval(() => {
        try { controller.enqueue(encoder.encode(' ')) } catch { clearInterval(hb) }
      }, 3000)
      if (wantStream) streamEmit = (e) => { try { controller.enqueue(encoder.encode(`\n${JSON.stringify(e)}\n`)) } catch { streamEmit = null } }
      runTurn()
        .then((payload) => {
          clearInterval(hb)
          streamEmit = null
          controller.enqueue(finalChunk(payload))
          controller.close()
          // Self-learning trigger: after the reply is on the wire, refresh this
          // user's long-term model in the background — at most ~once a day per
          // user (needsReflection gate; one profile across every hat). Runs on
          // the caller's own RLS client, so it can only ever read/write what the user can.
          if (!anonymous && sbAuth && turnUserId && needsReflection(userModelRow)) {
            const p = reflectUser(sbAuth, turnUserId).catch((e) =>
              console.warn('[agent/turn] background reflection failed', (e as Error).message),
            )
            try {
              // Cloudflare cancels post-response work unless it rides waitUntil;
              // in `next dev` getCloudflareContext throws — the floating promise
              // is enough there (node keeps the event loop alive).
              getCloudflareContext().ctx.waitUntil(p)
            } catch {
              void p
            }
          }
        })
        .catch((e) => {
          clearInterval(hb)
          // The status line is already on the wire by the time runTurn can
          // fail, so an error here has to ride inside a 200 — the client reads
          // `{ error }` out of the body. What it must NOT carry is the raw
          // message: that is whatever the upstream model provider, Supabase or
          // fetch produced, and it goes straight to the browser. Classify to a
          // safe string (keeping the 'timeout' token useAgentSession matches on)
          // and keep the detail in the server log.
          const raw = (e as Error)?.message || ''
          console.error('agent turn failed', raw)
          const safe = /timeout|abort/i.test(raw)
            ? 'turn failed: timeout'
            : /rate.?limit|429/i.test(raw)
              ? 'Rate limit exceeded — retry later'
              : 'agent reasoning unavailable'
          streamEmit = null
          try {
            controller.enqueue(finalChunk({ error: safe }))
            controller.close()
          } catch { /* stream already dead */ }
        })
    },
  })
  // no-transform: a proxy that compresses would hold small chunks back until it has a block to compress.
  return new Response(stream, { headers: wantStream
    ? { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store, no-transform', 'X-Accel-Buffering': 'no' }
    : { 'Content-Type': 'application/json; charset=utf-8' } })
}
