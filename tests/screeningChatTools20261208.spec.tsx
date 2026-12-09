// @vitest-environment jsdom
// V0.9 (2026-12-08 夜里) · 对话里做租客筛查 · 第二期. The owner: 「接着做第二期」 — the plan's phase two:
// the applicant-verification link on the result card, the one-time unlock when the account has no Pro
// access, an agent's 「也记在客户名下」, the assistant's wording about where the link is made, and one
// line on the screening page's result view (「到 AI 对话里继续」).
//
// What this file holds in place:
//   · a door of its own     app_config.screening_chat.tools — only on an eligible gate, only a literal true
//   · nothing new server-side  the link is /api/verify/create, the unlock /api/stripe/unlock (its return is
//                              in screeningChatUnlockReturn20261208), the delegation the database's guard
//   · the person's clicks   create, copy, e-mail, unlock, which client — never the model's, never preselected
//   · what the model hears  where the link can be made, that it cannot make or send one, that it does not
//                           choose the client — and nothing about stamps
//   · the screening page    two added lines, nothing else
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import React from 'react'
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { all, only, textOf } from './helpers/dom'

const read = (p: string) => readFileSync(p, 'utf8')

type Row = Record<string, unknown>
const db = vi.hoisted(() => ({
  user: { id: 'u-1' } as null | { id: string },
  row: null as Row | null,
  started: [] as Row[],
  run: null as Row | null,
  listeners: [] as Array<(s: Row) => void>,
  // the verification panel's world
  state: null as Row | null,
  reads: 0,
  creates: [] as Row[],
  createOutcome: { ok: true, emailed: true, via: 'plan' } as Row,
  afterCreate: null as Row | null,
  unlocks: [] as Row[],
  unlockOutcome: { ok: false, code: 'error' } as Row | Promise<Row>,
  paid: true as boolean | Promise<boolean>,
  waits: 0,
  // an agent's delegations
  delegations: [] as Row[],
  delegationReads: 0,
  gate: { open: true, eligible: true, why: null, tools: true } as Row,
}))
vi.mock('next/link', () => ({ default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => React.createElement('a', { href, ...rest }, children) }))
vi.mock('@/lib/useAuth', () => ({ useAuth: () => ({ loading: false, user: db.user, role: null }) }))
vi.mock('@/components/screening/ConsumerAlertBanner', () => ({ default: () => null }))
vi.mock('@/components/screening/CorrectionsNotice', () => ({ default: () => null }))
vi.mock('@/lib/supabase', () => {
  const q = { select: () => q, eq: () => q, maybeSingle: async () => ({ data: db.row, error: null }) }
  const client = { from: () => q, auth: { getSession: async () => ({ data: { session: null } }) }, rpc: async () => ({ data: null, error: null }) }
  return { getSupabaseBrowser: () => client, supabase: client }
})
vi.mock('@/lib/screening/chatRun', async (orig) => {
  const real = await orig<typeof import('../lib/screening/chatRun')>()
  return {
    ...real,
    prepareForChat: async (incoming: File[]) => ({ files: incoming, prepared: incoming.map((file) => ({ file })), rejected: [], compressed: 0, dropped: 0 }),
    classifyForChat: async () => ({ kinds: {}, applicantName: 'Test Applicant', monthlyRent: 2400, failedBatches: 0, batches: 1, refused: null }),
    startChatRun: (key: string, input: Row, onRow?: (id: string) => void) => {
      db.started.push({ key, ...input })
      db.run = { phase: 'uploading', screeningId: 'scr-1', stage: 'uploading', pct: 2, detail: null, startedAt: Date.now(), skipped: [], error: null, code: null }
      onRow?.('scr-1')
      return Promise.resolve(db.run)
    },
    chatRunState: () => db.run,
    watchChatRun: (_key: string, fn: (s: Row) => void) => { db.listeners.push(fn); if (db.run) fn(db.run); return () => { db.listeners = db.listeners.filter((l) => l !== fn) } },
  }
})
vi.mock('@/lib/screening/chatVerify', async (orig) => {
  const real = await orig<typeof import('../lib/screening/chatVerify')>()
  return {
    ...real,
    readVerifyState: async () => { db.reads++; return db.state },
    createVerifyLink: async (input: Row) => { db.creates.push(input); if (db.afterCreate) db.state = db.afterCreate; return db.createOutcome },
    startUnlock: (input: Row) => { db.unlocks.push(input); return Promise.resolve(db.unlockOutcome) },
    waitForUnlock: async () => { db.waits++; return db.paid },
  }
})
vi.mock('@/lib/screening/chatDelegation', async (orig) => {
  const real = await orig<typeof import('../lib/screening/chatDelegation')>()
  return { ...real, readScreenDelegations: async () => { db.delegationReads++; return db.delegations } }
})
vi.mock('@/lib/screening/useChatGate', () => ({ useScreeningChatGate: (role: string | null) => (role ? db.gate : { open: false, eligible: false, why: 'closed', tools: false }) }))

import { I18nProvider } from '../lib/i18n'
import ScreeningChatCard, { forgetScreeningCards, screeningCardKey } from '../components/agent/ScreeningChatCard'
import ScreeningChatContinue, { screeningContinueHref } from '../components/screening/ChatContinue'
import { CLOSED_GATE, NO_GATE, chatGateFor, parseChatGateFacts, type ChatGateFacts } from '../lib/screening/chatGate'
import {
  SCREENING_CONTINUE_ASK, SCREENING_IN_CHAT_RULE, SCREENING_OPEN_MISSED_NOTE, SCREENING_OPEN_TURN_NOTE, SCREENING_RESULT_TURN_NOTE,
  screeningCardToolsRule, screeningResultTurnNote, wantsAnotherScreening, wantsScreening,
} from '../lib/agent/screeningIntent'
import { VERIFICATION_LINK_WHERE } from '../lib/agent/prompts'
import { PATH_RE } from '../lib/agent/replyPaths'
import { usePromptDeepLink } from '../lib/agent/usePromptDeepLink'
import { REPORT_FACT_COLUMNS, reportPromptBlock, type ReportRow } from '../lib/screening/reportFacts'
import { screenableDelegations } from '../lib/screening/chatDelegation'
import type { ChatAttachment } from '../lib/agent/types'

const realVerify = await vi.importActual<typeof import('../lib/screening/chatVerify')>('../lib/screening/chatVerify')
const realRun = await vi.importActual<typeof import('../lib/screening/chatRun')>('../lib/screening/chatRun')

const SID = '11111111-2222-4333-8444-555555555555'
const SCORED: ReportRow = {
  id: SID, tenant_name: '[TEST] Test Applicant', status: 'scored', ai_score: 71, v3_tier: 'conditional', monthly_rent: 2400,
  scored_at: '2026-12-08T15:00:00Z', files: [{}, {}], ai_summary_zh: '申请人收入稳定。',
  ai_dimension_notes: { _v3: { tier: 'conditional', evidence_coverage: 0.5, scores: { ability_to_pay: 78, credit_health: 50, rental_history: 70, verification: 40 }, rubric: { dimensions: { ability_to_pay: 78, credit_health: 50, rental_history: 70, verification: 40 }, unknown: [], hits: [] }, red_flags: [], hard_gates_triggered: [] } },
} as unknown as ReportRow

const NO = { can: false, via: null, credits: 0, landlord: true }
const PRO = { can: true, via: 'plan', credits: 0, landlord: true }
const steps = (over: Row = {}) => ({ id: { status: null, sandbox: false }, bank: { status: null, sandbox: false }, credit: { status: null, sandbox: false }, ...over })
const LINK = { token: 'tok-abc', status: 'pending', steps: steps(), tenantEmail: null, expiresAt: '2026-12-15T12:00:00Z', spent: null }
const st = (over: Row = {}) => ({ access: PRO, link: null, email: null, delegatedTo: null, ...over })

const STUB: ChatAttachment = { name: 'paystub.pdf', mediaType: 'application/pdf', dataUrl: `data:application/pdf;base64,${btoa('%PDF-1.4 synthetic pay stub')}`, isImage: false, isPdf: true }

beforeEach(() => {
  localStorage.setItem('stayloop_lang', 'zh')
  db.user = { id: 'u-1' }; db.row = null; db.started.length = 0; db.run = null; db.listeners = []
  db.state = st(); db.reads = 0; db.creates.length = 0; db.createOutcome = { ok: true, emailed: true, via: 'plan' }; db.afterCreate = null
  db.unlocks.length = 0; db.unlockOutcome = { ok: false, code: 'error' }; db.paid = true; db.waits = 0
  db.delegations = []; db.delegationReads = 0
  db.gate = { open: true, eligible: true, why: null, tools: true }
  forgetScreeningCards(); realVerify.forgetUnlockReturns()
  process.env.NEXT_PUBLIC_SITE_URL = 'https://www.stayloop.ai'
})
afterEach(() => { cleanup(); localStorage.clear(); window.history.replaceState({}, '', '/') })

const mount = (props: Partial<React.ComponentProps<typeof ScreeningChatCard>> = {}) => render(<I18nProvider><ScreeningChatCard offer={{ id: 'offer-1' }} role="landlord" attachments={[STUB]} tools {...props} /></I18nProvider>)
const card = (c: ParentNode) => only<HTMLElement>(c, '[data-testid="screening-chat-card"]')
const at = async (c: ParentNode, step: string) => { await waitFor(() => expect(card(c).dataset.step).toBe(step)) }
const panel = (c: ParentNode) => only<HTMLElement>(c, '[data-testid="screening-chat-verify"]')
const panelAt = async (c: ParentNode, state: string) => { await waitFor(() => expect(panel(c).dataset.state).toBe(state)) }
/** a card that comes back to a finished screening: the result, with the panel */
const scored = (props: Partial<React.ComponentProps<typeof ScreeningChatCard>> = {}) => {
  db.row = SCORED as unknown as Row
  return mount({ resultRef: SID, ...props })
}

// ── the door ────────────────────────────────────────────────────────────────────────────────────
describe('phase two has a door of its own, inside the gate', () => {
  const F = (over: Partial<ChatGateFacts>): ChatGateFacts => ({ open: true, registered: true, landlord: false, agent_live: false, verified_listing: false, tools: true, ...over })
  it('only an account that may screen in the conversation gets it, and only when the fact is a literal true', () => {
    expect(chatGateFor('landlord', F({ landlord: true, verified_listing: true })).tools).toBe(true)
    expect(chatGateFor('agent', F({ agent_live: true })).tools).toBe(true)
    expect(chatGateFor('landlord', F({ landlord: true, verified_listing: true, tools: false })).tools).toBe(false)
    // refused accounts, tenants, a closed switch: never, whatever the fact says
    expect(chatGateFor('landlord', F({ landlord: true }))).toMatchObject({ eligible: false, tools: false })
    expect(chatGateFor('agent', F({ landlord: true, verified_listing: true }))).toMatchObject({ eligible: false, tools: false })
    expect(chatGateFor('tenant', F({ landlord: true, verified_listing: true, agent_live: true })).tools).toBe(false)
    expect(chatGateFor('landlord', F({ landlord: true, verified_listing: true, registered: false })).tools).toBe(false)
    expect(chatGateFor('landlord', F({ landlord: true, verified_listing: true, open: false }))).toEqual(NO_GATE)
    expect(NO_GATE.tools).toBe(false)
    expect(CLOSED_GATE.tools).toBe(false)
    for (const v of ['true', 1, 'yes', null, undefined, {}]) expect(parseChatGateFacts({ open: true, tools: v }).tools, String(v)).toBe(false)
    expect(parseChatGateFacts({ tools: true }).tools).toBe(true)
  })
  it('the fact comes from the same database answer; the migration adds it and changes nothing else', () => {
    const g = read('supabase/migrations/20261208g_screening_chat_tools.sql')
    const f = read('supabase/migrations/20261208f_screening_chat.sql')
    expect(g).toMatch(/'tools', coalesce\(\(\s*select c\.value->'tools' = 'true'::jsonb from public\.app_config c where c\.key = 'screening_chat'\s*\), false\)/)
    // the switch row keeps whatever it holds (the audience was opened by hand): the key is added only when missing
    expect(g).toMatch(/set value = value \|\| jsonb_build_object\('tools', true\)\s*\n\s*where key = 'screening_chat'\s*\n\s*and not \(value \? 'tools'\)/)
    expect(g).not.toMatch(/audience'\s*,|"audience"|jsonb_set\(value, '\{audience\}'/)
    expect(g).not.toMatch(/insert into public\.app_config/)
    // every other fact is the first migration's, word for word
    const body = (sql: string) => sql.slice(sql.indexOf('create or replace function public.screening_chat_gate_for'), sql.indexOf('$$;', sql.indexOf('create or replace function public.screening_chat_gate_for')))
    const was = body(f).replace(/\s+/g, ' ')
    const now = body(g).replace(/\s+/g, ' ')
    expect(now.replace(/, 'tools', coalesce\(\( select c\.value->'tools' = 'true'::jsonb from public\.app_config c where c\.key = 'screening_chat' \), false\)/, '')).toBe(was)
    expect(g).toMatch(/revoke execute on function public\.screening_chat_gate_for\(uuid\) from public, anon, authenticated;\s*\ngrant execute on function public\.screening_chat_gate_for\(uuid\) to service_role;/)
    // closing it is one statement, written where the next person will look
    expect(g).toContain("update public.app_config set value = jsonb_set(value, '{tools}', 'false') where key = 'screening_chat';")
  })
  it('the conversation route and the browser both read it off the gate — there is no second switch to drift', () => {
    const route = read('app/api/agent/turn/route.ts')
    expect(route).toMatch(/\(screeningGate\.tools \? screeningCardToolsRule\(role\) : ''\)/)
    expect(route).toMatch(/const screeningOpened = openAsk && screeningGate\.tools && screeningRowScored/)
    expect(route).toMatch(/screeningResultTurnNote\(screeningGate\.tools\)/)
    expect(read('components/agent/AgentChat.tsx')).toMatch(/tools=\{screenGate\.tools\}/)
    expect(read('components/screening/ChatContinue.tsx')).toMatch(/if \(!side \|\| !gate\.tools \|\| !isScreeningId\(screeningId\)\) return null/)
  })
})

// ── the verification link: what the card may draw ──────────────────────────────────────────────────
describe('access and the link, as the card reads them', () => {
  const { accessFrom, linkFrom, isMailAddress, verifyStatusText, verifyUrl, unlockReturnIn, noteUnlockReturn, cameBackFromUnlock, settleUnlockReturn } = realVerify
  it('the same four ways in as the server’s rule: a plan, a running trial, this screening unlocked, a prepaid credit', () => {
    const now = Date.parse('2026-12-08T12:00:00Z')
    expect(accessFrom({ plan: 'pro' }, null, now)).toMatchObject({ can: true, via: 'plan' })
    expect(accessFrom({ plan: 'team' }, null, now)).toMatchObject({ can: true, via: 'plan' })
    expect(accessFrom({ plan: 'free', pro_trial_until: '2026-12-20T00:00:00Z' }, null, now)).toMatchObject({ can: true, via: 'trial' })
    expect(accessFrom({ plan: 'free', pro_trial_until: '2026-12-01T00:00:00Z' }, null, now)).toMatchObject({ can: false, via: null, landlord: true })
    expect(accessFrom({ plan: 'free' }, '2026-12-08T10:00:00Z', now)).toMatchObject({ can: true, via: 'unlocked' })
    expect(accessFrom({ plan: 'free', unlock_credits: 2 }, null, now)).toEqual({ can: true, via: 'credit', credits: 2, landlord: true })
    expect(accessFrom({ plan: 'free', unlock_credits: 0 }, null, now)).toEqual({ can: false, via: null, credits: 0, landlord: true })
    // an agent-only account has no landlord record: nothing to pay from, but an unlocked screening still counts
    expect(accessFrom(null, null, now)).toEqual({ can: false, via: null, credits: 0, landlord: false })
    expect(accessFrom(null, '2026-12-08T10:00:00Z', now)).toMatchObject({ can: true, via: 'unlocked', landlord: false })
    // the order is the server's (lib/billing/access.ts): plan, trial, unlocked, then a credit is spent
    const access = read('lib/billing/access.ts')
    expect(access.indexOf("via: 'plan'")).toBeLessThan(access.indexOf("via: 'trial'"))
    expect(access.indexOf("via: 'trial'")).toBeLessThan(access.indexOf("via: 'unlocked'"))
    expect(access.indexOf("via: 'unlocked'")).toBeLessThan(access.indexOf("via: 'credit'"))
  })
  it('a link is its token, its steps’ status and its dates — never what a step found', () => {
    const now = Date.parse('2026-12-08T12:00:00Z')
    const l = linkFrom({ token: 't1', status: 'consented', tenant_email: 'a@example.org', expires_at: '2026-12-15T12:00:00Z', steps: { id: { status: 'verified', sandbox: true, result: { name: 'Somebody', dob: '1990-01-01' } }, bank: { status: 'started', result: { accounts: [1, 2] } } } }, now)
    expect(l).toEqual({ token: 't1', status: 'consented', steps: { id: { status: 'verified', sandbox: true }, bank: { status: 'started', sandbox: false }, credit: { status: null, sandbox: false } }, tenantEmail: 'a@example.org', expiresAt: '2026-12-15T12:00:00Z', spent: null })
    expect(JSON.stringify(l)).not.toMatch(/Somebody|1990|accounts/)
    expect(linkFrom({ token: 't1', status: 'pending', expires_at: '2026-12-01T00:00:00Z' }, now)?.spent).toBe('expired')
    expect(linkFrom({ token: 't1', status: 'declined', expires_at: '2026-12-15T12:00:00Z' }, now)?.spent).toBe('declined')
    for (const junk of [null, undefined, 'x', {}, { token: '' }, { token: 't' }]) expect(linkFrom(junk, now)).toBeNull()
  })
  it('a status is always words, a link is always ours, an address is tested the way the server tests it', () => {
    for (const s of ['verified', 'failed', 'submitted', 'started', 'skipped', 'not_configured']) { expect(verifyStatusText(s, true)).not.toBe(s); expect(verifyStatusText(s, true)).not.toMatch(/[a-z_]{4,}/) }
    expect(verifyStatusText('some_new_code', true)).toBe('未开始')
    expect(verifyStatusText(null, false)).toBe('not started')
    expect(verifyUrl('tok-1')).toBe('https://www.stayloop.ai/verify/tok-1')
    expect(isMailAddress('a@b.co')).toBe(true)
    for (const bad of ['', 'a@b', 'a b@c.d', '@c.d', 'abc']) expect(isMailAddress(bad), bad).toBe(false)
    expect(read('app/api/verify/create/route.ts')).toContain('/^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$/')
  })
  it('a checkout return is the exact pair of parameters, for one screening, until it is settled', () => {
    expect(unlockReturnIn(`?unlocked=1&screening=${SID}`)).toBe(SID)
    for (const bad of [`?screening=${SID}`, '?unlocked=1', '?unlocked=1&screening=abc', `?unlocked=true&screening=${SID}`, `?unlocked=1&screening=${SID}%27`, '']) expect(unlockReturnIn(bad), bad).toBeNull()
    expect(cameBackFromUnlock(SID)).toBe(false)
    noteUnlockReturn(SID)
    expect(cameBackFromUnlock(SID)).toBe(true)
    expect(cameBackFromUnlock('22222222-2222-4333-8444-555555555555')).toBe(false)
    settleUnlockReturn(SID)
    expect(cameBackFromUnlock(SID)).toBe(false)
    const page = read('components/agent/AgentWorkspacePage.tsx')
    expect(page).toMatch(/const paid = unlockReturnIn\(window\.location\.search\)\s*\n\s*if \(!paid\) return\s*\n\s*noteUnlockReturn\(paid\)\s*\n\s*stripUrlParams\(\['unlocked', 'screening'\]\)/)
  })
  it('the card asks the page’s own endpoints, as the person — it has none of its own', () => {
    const src = read('lib/screening/chatVerify.ts')
    expect(src).toMatch(/fetch\('\/api\/verify\/create', \{\s*\n\s*method: 'POST',\s*\n\s*headers: \{ 'Content-Type': 'application\/json', Authorization: `Bearer \$\{token\}` \}/)
    expect(src).toMatch(/fetch\('\/api\/stripe\/unlock', \{/)
    expect(src).toMatch(/payer: 'landlord', return_to: input\.role === 'agent' \? 'agent_chat' : 'landlord_chat'/)
    // reads are the person's own rows, by explicit columns, with the dual-id rule for the landlord row
    expect(src).toMatch(/from\('landlords'\)\.select\('id, auth_id, plan, unlock_credits, pro_trial_until'\)\.or\(`id\.eq\.\$\{uid\},auth_id\.eq\.\$\{uid\}`\)/)
    expect(src).toMatch(/pickLandlordRow\(/)
    expect(src).toMatch(/from\('verification_requests'\)\.select\('token, status, steps, tenant_email, expires_at'\)\.eq\('screening_id', screeningId\)/)
    // the address the field starts from is the link's own or the application's — never one read off a document
    expect(src).toMatch(/from\('applications'\)\.select\('email'\)\.eq\('id', row\.application_id\)/)
    expect(src).not.toMatch(/ai_extracted|classify/)
    // no new route, no service role, no model call
    for (const f of ['lib/screening/chatVerify.ts', 'components/agent/ScreeningVerifyPanel.tsx', 'lib/screening/chatDelegation.ts']) {
      expect(read(f), f).not.toMatch(/service_role|SERVICE_ROLE|llmChat|\/api\/agent\/turn/)
    }
    // the server's gate on the link is where it was
    const create = read('app/api/verify/create/route.ts')
    expect(create).toMatch(/const access = await hasProAccess\(rls, user\.id, screeningId\)/)
    expect(create).toMatch(/underHourlyLimit\(`mail:verify-create:\$\{user\.id\}`, 10, false\)/)
    expect(create).toMatch(/mayScreen\(await callerHats\(rls\), !!screening\.delegation_id\)/)
  })
})

// ── the panel on the result ─────────────────────────────────────────────────────────────────────────
describe('「申请人本人核验」 on the result card', () => {
  it('without the door the card is phase one’s: the result, and a pointer to the full report', async () => {
    const { container } = scored({ tools: false })
    await at(container, 'scored')
    expect(all(container, '[data-testid="screening-chat-verify"]').length).toBe(0)
    expect(textOf(card(container))).toMatch(/深度核查、给申请人发核验链接、导出 PDF 都在完整报告里/)
    expect(db.reads).toBe(0)
  })
  it('with it: the panel says what the link is — the applicant’s own consent, step by step, nothing promised', async () => {
    const { container } = scored()
    await at(container, 'scored')
    await panelAt(container, 'create')
    const t = textOf(panel(container))
    expect(t).toMatch(/由他本人打开、逐项授权（身份 \/ 银行流水 \/ 信用），每一项都可以跳过/)
    expect(t).toMatch(/开通了哪几项，以核验页上显示的为准/)
    expect(t).not.toMatch(/盖章|枚章|已核验的租客|保证/)
    expect(textOf(card(container))).toMatch(/深度核查、导出 PDF 在完整报告里/)
    expect(textOf(card(container))).not.toMatch(/给申请人发核验链接、导出 PDF 都在完整报告里/)
  })
  it('Pro or unlocked: one button creates the link — and creating it sends nothing', async () => {
    db.afterCreate = st({ link: LINK })
    const { container } = scored()
    await panelAt(container, 'create')
    expect(textOf(panel(container))).toMatch(/生成之后不会自动发给任何人/)
    expect(all(container, '[data-testid="screening-chat-verify-credit"]').length).toBe(0)
    fireEvent.click(only(container, '[data-testid="screening-chat-verify-make"]'))
    await panelAt(container, 'link')
    expect(db.creates).toEqual([{ screeningId: SID, tenantName: '[TEST] Test Applicant', email: null, send: false }])
    expect(textOf(only(container, '[data-testid="screening-chat-verify-url"]'))).toBe('https://www.stayloop.ai/verify/tok-abc')
  })
  it('a prepaid credit: the card says one will be spent before the click, and that it was after', async () => {
    db.state = st({ access: { can: true, via: 'credit', credits: 2, landlord: true } })
    db.afterCreate = st({ access: { can: true, via: 'unlocked', credits: 1, landlord: true }, link: LINK })
    db.createOutcome = { ok: true, emailed: false, via: 'credit' }
    const { container } = scored()
    await panelAt(container, 'create')
    expect(textOf(only(container, '[data-testid="screening-chat-verify-credit"]'))).toBe('会用掉 1 个预付的解锁额度（你还有 2 个），这份筛查随之解锁。')
    fireEvent.click(only(container, '[data-testid="screening-chat-verify-make"]'))
    await panelAt(container, 'link')
    expect(textOf(only(container, '[data-testid="screening-chat-verify-notice"]'))).toMatch(/用掉了 1 个预付的解锁额度/)
  })
  it('a link from before, on a screening that is not unlocked: e-mailing it would spend a credit, and the card says so first', async () => {
    db.state = st({ access: { can: true, via: 'credit', credits: 1, landlord: true }, link: LINK, email: 'tenant-test@stayloop.ai' })
    db.createOutcome = { ok: true, emailed: true, via: 'credit' }
    const { container } = scored()
    await panelAt(container, 'link')
    expect(textOf(only(container, '[data-testid="screening-chat-verify-credit"]'))).toBe('这份筛查还没有解锁：用邮件发会用掉 1 个预付的解锁额度（你还有 1 个），这份筛查随之解锁。复制链接自己发不用。')
    fireEvent.click(only(container, '[data-testid="screening-chat-verify-send"]'))
    await waitFor(() => expect(textOf(only(container, '[data-testid="screening-chat-verify-notice"]'))).toBe('已发到 tenant-test@stayloop.ai。请提醒申请人看收件箱和垃圾邮件。用掉了 1 个预付的解锁额度，这份筛查已解锁。'))
    // the endpoint's order: access first — a credit is spent there, before the link is looked up or reused
    const create = read('app/api/verify/create/route.ts')
    expect(create.indexOf('const access = await hasProAccess(rls, user.id, screeningId)')).toBeLessThan(create.indexOf('const { data: existing } = await admin'))
  })
  it('the link: three steps in words, a sandbox step marked as not counted, copy, refresh', async () => {
    db.state = st({ link: { ...LINK, status: 'consented', steps: steps({ id: { status: 'verified', sandbox: true }, bank: { status: 'started', sandbox: false }, credit: { status: 'not_configured', sandbox: false } }) } })
    const { container } = scored()
    await panelAt(container, 'link')
    const chips = all(only(container, '[data-testid="screening-chat-verify-steps"]'), 'span[data-step]').map(textOf)
    expect(chips).toEqual(['身份 · 已核验（沙箱，不计入结论）', '银行流水 · 进行中', '信用 · 未开通'])
    expect(textOf(panel(container))).toMatch(/链接 7 天内有效（到 2026-12-15）/)
    const before = db.reads
    fireEvent.click(only(container, '[data-testid="screening-chat-verify-refresh"]'))
    await waitFor(() => expect(db.reads).toBe(before + 1))
    expect(all(container, '[data-testid="screening-chat-verify-make"]').length).toBe(0)
  })
  it('e-mail: only to the address in the field, only on the person’s click; what they typed is not replaced by what was read', async () => {
    db.state = st({ link: { ...LINK, tenantEmail: 'on-file@example.org' }, email: 'on-file@example.org' })
    const { container } = scored()
    await panelAt(container, 'link')
    const field = only<HTMLInputElement>(container, '[data-testid="screening-chat-verify-email"]')
    const send = only<HTMLButtonElement>(container, '[data-testid="screening-chat-verify-send"]')
    expect(field.value).toBe('on-file@example.org')
    expect(db.creates.length).toBe(0) // showing the link sent nothing
    fireEvent.change(field, { target: { value: 'not an address' } })
    expect(send.disabled).toBe(true)
    fireEvent.click(send)
    expect(db.creates.length).toBe(0)
    fireEvent.change(field, { target: { value: 'tenant-test@stayloop.ai' } })
    expect(send.disabled).toBe(false)
    // a refresh brings the stored address back; the field keeps what the person typed
    fireEvent.click(only(container, '[data-testid="screening-chat-verify-refresh"]'))
    await waitFor(() => expect(db.reads).toBeGreaterThan(1))
    expect(field.value).toBe('tenant-test@stayloop.ai')
    fireEvent.click(send)
    await waitFor(() => expect(db.creates.length).toBe(1))
    expect(db.creates[0]).toEqual({ screeningId: SID, tenantName: '[TEST] Test Applicant', email: 'tenant-test@stayloop.ai', send: true })
    await waitFor(() => expect(textOf(only(container, '[data-testid="screening-chat-verify-notice"]'))).toBe('已发到 tenant-test@stayloop.ai。请提醒申请人看收件箱和垃圾邮件。'))
    expect(textOf(panel(container))).toMatch(/只发到你填的这个地址/)
  })
  it('an e-mail that did not go out says so, and the link stays usable: the hourly limit, a provider failure, access that lapsed', async () => {
    db.state = st({ link: LINK, email: 'tenant-test@stayloop.ai' })
    const { container } = scored()
    await panelAt(container, 'link')
    const send = () => fireEvent.click(only(container, '[data-testid="screening-chat-verify-send"]'))
    db.createOutcome = { ok: false, code: 'rate' }
    send()
    await waitFor(() => expect(textOf(only(container, '[data-testid="screening-chat-verify-notice"]'))).toMatch(/这一小时发出的核验邮件已到上限。链接仍然有效/))
    db.createOutcome = { ok: true, emailed: false, via: 'plan' }
    send()
    await waitFor(() => expect(textOf(only(container, '[data-testid="screening-chat-verify-notice"]'))).toMatch(/邮件没有发出去。链接仍然有效/))
    db.createOutcome = { ok: false, code: 'locked' }
    send()
    await waitFor(() => expect(all(container, '[data-testid="screening-chat-verify-refused"]').length).toBe(1))
    expect(textOf(only(container, '[data-testid="screening-chat-verify-url"]'))).toContain('/verify/tok-abc')
    expect(db.creates.length).toBe(3)
  })
  it('a link that expired, or that the applicant declined, is said — a new one is the person’s to ask for', async () => {
    db.state = st({ link: { ...LINK, spent: 'expired' } })
    const first = scored()
    await panelAt(first.container, 'create')
    expect(textOf(only(first.container, '[data-testid="screening-chat-verify-spent"]'))).toMatch(/上一条链接已经过期/)
    expect(textOf(only(first.container, '[data-testid="screening-chat-verify-make"]'))).toBe('生成新的核验链接')
    expect(all(first.container, '[data-testid="screening-chat-verify-url"]').length).toBe(0)
    cleanup(); forgetScreeningCards()
    db.state = st({ link: { ...LINK, status: 'declined', spent: 'declined' } })
    const second = scored()
    await panelAt(second.container, 'create')
    expect(textOf(only(second.container, '[data-testid="screening-chat-verify-spent"]'))).toMatch(/申请人拒绝了上一次核验。要不要再发，由你和申请人商量后决定/)
    expect(db.creates.length).toBe(0)
  })
})

describe('no Pro access: the one-time unlock', () => {
  it('the price, who pays, and where the payment happens — then the checkout is asked for this screening and this conversation', async () => {
    db.state = st({ access: NO })
    db.unlockOutcome = new Promise<Row>(() => { /* the browser is on its way to Stripe */ })
    const { container } = scored({ role: 'agent' })
    await panelAt(container, 'locked')
    const t = textOf(only(container, '[data-testid="screening-chat-verify-locked"]'))
    expect(t).toMatch(/单次解锁这份筛查（\$14\.99，一次付清，只管这一份）/)
    expect(t).toMatch(/费用由你承担，不能向申请人收取（RTA s\.134）/)
    expect(t).toMatch(/付款在 Stripe 完成，付完回到这段对话/)
    expect(only<HTMLAnchorElement>(container, '[data-testid="screening-chat-verify-pro"]').getAttribute('href')).toBe('/pricing')
    expect(textOf(only(container, '[data-testid="screening-chat-verify-pro"]'))).toMatch(/\$19\/月/)
    expect(all(container, '[data-testid="screening-chat-verify-make"]').length).toBe(0)
    fireEvent.click(only(container, '[data-testid="screening-chat-verify-unlock"]'))
    await waitFor(() => expect(db.unlocks).toEqual([{ screeningId: SID, role: 'agent' }]))
    expect(textOf(only(container, '[data-testid="screening-chat-verify-unlock"]'))).toBe('正在打开付款页…')
    // the prices are the ones the screening page and the plan list state
    expect(read('app/screening/app/page.tsx')).toContain('$14.99')
    expect(realVerify.UNLOCK_PRICE_LABEL).toBe('$14.99')
    expect(realVerify.PRO_PRICE_LABEL).toBe('$19')
  })
  it('an account with no landlord record cannot pay: it is told how, and nothing is opened for it by this card', async () => {
    db.state = st({ access: { can: false, via: null, credits: 0, landlord: false } })
    const { container } = scored({ role: 'agent' })
    await panelAt(container, 'locked')
    expect(all(container, '[data-testid="screening-chat-verify-unlock"]').length).toBe(0)
    expect(textOf(only(container, '[data-testid="screening-chat-verify-locked"]'))).toMatch(/单次解锁要用房东身份付款：先在这个账号上开通房东身份（点了按钮才开通）/)
    expect(only<HTMLAnchorElement>(container, '[data-testid="screening-chat-verify-become"]').getAttribute('href')).toBe('/landlord/become?next=%2Fagent%2Fagent')
    expect(db.unlocks.length).toBe(0)
    expect(read('components/agent/ScreeningVerifyPanel.tsx')).not.toMatch(/claim_landlord/)
    cleanup(); forgetScreeningCards()
    // …and the same when only the server knew
    db.state = st({ access: NO })
    db.unlockOutcome = { ok: false, code: 'landlord_required' }
    const second = scored()
    await panelAt(second.container, 'locked')
    fireEvent.click(only(second.container, '[data-testid="screening-chat-verify-unlock"]'))
    await waitFor(() => expect(all(second.container, '[data-testid="screening-chat-verify-become"]').length).toBe(1))
  })
  it('back from the checkout: the card waits for the payment to show instead of offering the unlock again', async () => {
    realVerify.noteUnlockReturn(SID)
    db.state = st({ access: NO })
    let release: (v: boolean) => void = () => {}
    db.paid = new Promise<boolean>((r) => { release = r })
    const { container } = scored()
    await waitFor(() => expect(all(container, '[data-testid="screening-chat-verify-confirming"]').length).toBe(1))
    expect(all(container, '[data-testid="screening-chat-verify-unlock"]').length).toBe(0)
    db.state = st({ access: { can: true, via: 'unlocked', credits: 0, landlord: true } })
    release(true)
    await panelAt(container, 'create')
    expect(textOf(only(container, '[data-testid="screening-chat-verify-notice"]'))).toBe('付款已收到，这份筛查已解锁。')
    expect(realVerify.cameBackFromUnlock(SID)).toBe(false)
    expect(db.waits).toBe(1)
  })
  it('…and when it has not shown in time, the card says so without claiming either way', async () => {
    realVerify.noteUnlockReturn(SID)
    db.state = st({ access: NO })
    db.paid = false
    const { container } = scored()
    await waitFor(() => expect(textOf(only(container, '[data-testid="screening-chat-verify-notice"]'))).toMatch(/还没有确认到这笔付款。如果已经付了，通常一两分钟内到账，点「再检查一次」/))
    expect(panel(container).dataset.state).toBe('locked')
    expect(all(container, '[data-testid="screening-chat-verify-unlock"]').length).toBe(1)
    // the button the notice names is on the card — and it says which way a second look went
    const again = only<HTMLButtonElement>(container, '[data-testid="screening-chat-verify-recheck"]')
    fireEvent.click(again)
    await waitFor(() => expect(textOf(only(container, '[data-testid="screening-chat-verify-notice"]'))).toMatch(/还是没有确认到这笔付款/))
    db.state = st({ access: { can: true, via: 'unlocked', credits: 0, landlord: true } })
    fireEvent.click(again)
    await panelAt(container, 'create')
    expect(textOf(only(container, '[data-testid="screening-chat-verify-notice"]'))).toBe('付款已收到，这份筛查已解锁。')
    expect(all(container, '[data-testid="screening-chat-verify-recheck"]').length).toBe(0)
  })
})

// ── an agent: 也记在客户名下 ──────────────────────────────────────────────────────────────────────────
describe('an agent’s 「也记在客户名下」', () => {
  const D = (over: Row = {}) => ({ id: 'd-1', principal_name: '[TEST] 房东客户', principal_email: 'c@example.org', client_id: 'c-1', allowed_actions: ['screen', 'message'], status: 'active', expires_at: '2027-03-01T00:00:00Z', ...over })
  const now = new Date('2026-12-08T12:00:00Z')
  it('what is offered is what the client table offers: a landlord client’s live delegation that allows screening', () => {
    const list = (rows: Row[], roles: Record<string, string | null>) => screenableDelegations(rows as never, roles, now)
    expect(list([D()], { 'c-1': 'landlord' })).toEqual([{ id: 'd-1', who: '[TEST] 房东客户', until: '2027-03-01' }])
    // a tenant client: the agent is on the other side — a screening is never recorded under them
    expect(list([D()], { 'c-1': 'tenant' })).toEqual([])
    expect(list([D()], {})).toEqual([])
    expect(list([D({ client_id: null })], { 'c-1': 'landlord' })).toEqual([])
    expect(list([D({ status: 'pending' })], { 'c-1': 'landlord' })).toEqual([])
    expect(list([D({ status: 'revoked' })], { 'c-1': 'landlord' })).toEqual([])
    expect(list([D({ expires_at: '2026-12-01T00:00:00Z' })], { 'c-1': 'landlord' })).toEqual([])
    expect(list([D({ allowed_actions: ['message', 'view_documents'] })], { 'c-1': 'landlord' })).toEqual([])
    expect(list([D({ principal_name: null })], { 'c-1': 'landlord' })[0].who).toBe('c@example.org')
    expect(read('components/agent/ClientBook.tsx')).toMatch(/c\.client_role === 'landlord' && <Link href=\{screenHref\}/)
    const src = read('lib/screening/chatDelegation.ts')
    expect(src).toMatch(/\.eq\('delegate_auth_id', uid\)\s*\n\s*\.eq\('status', 'active'\)\s*\n\s*\.gt\('expires_at', new Date\(\)\.toISOString\(\)\)/)
    // explicit columns: the table is column-granted, and the confirm token is not among them
    expect(src).toMatch(/\.select\('id, principal_name, principal_email, client_id, allowed_actions, status, expires_at'\)/)
    expect(src).not.toMatch(/confirm_token|select\('\*'\)/)
  })
  it('offered before the start, never preselected; what the person picked is what the run is given', async () => {
    db.delegations = [{ id: 'd-1', who: '[TEST] 房东客户', until: '2027-03-01' }, { id: 'd-2', who: '[TEST] 另一位', until: '2027-01-15' }]
    const { container } = mount({ role: 'agent' })
    await at(container, 'ready')
    const select = await waitFor(() => only<HTMLSelectElement>(container, '[data-testid="screening-chat-delegation-select"]'))
    expect(select.value).toBe('')
    expect(all(select, 'option').map(textOf)).toEqual(['只记在我（经纪）名下', '也记在客户 [TEST] 房东客户 名下（委托到 2027-03-01）', '也记在客户 [TEST] 另一位 名下（委托到 2027-01-15）'])
    expect(textOf(only(container, '[data-testid="screening-chat-delegation-note"]'))).toMatch(/这一项只由你来选，开始以后不能改/)
    fireEvent.change(select, { target: { value: 'd-2' } })
    expect(textOf(only(container, '[data-testid="screening-chat-delegation-note"]'))).toBe('这位客户在自己的账号里也能看到这份报告。委托到期或被撤销之后，你就看不到它了，客户仍然看得到。开始以后不能改。')
    fireEvent.click(only(container, '[data-testid="screening-chat-notice-box"]'))
    fireEvent.click(only(container, '[data-testid="screening-chat-start"]'))
    await at(container, 'running')
    expect(db.started[0]).toMatchObject({ delegationId: 'd-2', noticeConfirmed: true })
  })
  it('left alone, the screening is the agent’s own; with nothing to choose, the card says how a client gets to see it', async () => {
    db.delegations = [{ id: 'd-1', who: '[TEST] 房东客户', until: '2027-03-01' }]
    const first = mount({ role: 'agent' })
    await at(first.container, 'ready')
    await waitFor(() => only(first.container, '[data-testid="screening-chat-delegation-select"]'))
    fireEvent.click(only(first.container, '[data-testid="screening-chat-notice-box"]'))
    fireEvent.click(only(first.container, '[data-testid="screening-chat-start"]'))
    await at(first.container, 'running')
    expect(db.started[0].delegationId).toBeNull()
    cleanup(); forgetScreeningCards(); db.run = null; db.started.length = 0
    db.delegations = []
    const second = mount({ role: 'agent', offer: { id: 'offer-2' } })
    await at(second.container, 'ready')
    const own = await waitFor(() => only(second.container, '[data-testid="screening-chat-agent-own"]'))
    expect(textOf(own)).toMatch(/这次筛查记在你（经纪）名下。想让房东客户在自己的账号里也看到报告/)
    expect(only<HTMLAnchorElement>(own, 'a').getAttribute('href')).toBe('/agent/clients')
    expect(all(second.container, '[data-testid="screening-chat-delegation"]').length).toBe(0)
  })
  it('never in a landlord’s conversation, never without the door: the list is not even read', async () => {
    db.delegations = [{ id: 'd-1', who: '[TEST] 房东客户', until: '2027-03-01' }]
    const landlord = mount({ role: 'landlord' })
    await at(landlord.container, 'ready')
    await new Promise((r) => setTimeout(r, 20))
    expect(all(landlord.container, '[data-testid="screening-chat-delegation"]').length).toBe(0)
    fireEvent.click(only(landlord.container, '[data-testid="screening-chat-notice-box"]'))
    fireEvent.click(only(landlord.container, '[data-testid="screening-chat-start"]'))
    await at(landlord.container, 'running')
    expect(db.started[0].delegationId).toBeNull()
    cleanup(); forgetScreeningCards(); db.run = null
    const closed = mount({ role: 'agent', tools: false, offer: { id: 'offer-2' } })
    await at(closed.container, 'ready')
    await new Promise((r) => setTimeout(r, 20))
    expect(all(closed.container, '[data-testid="screening-chat-delegation"]').length).toBe(0)
    expect(all(closed.container, '[data-testid="screening-chat-agent-own"]').length).toBe(0)
    expect(db.delegationReads).toBe(0)
  })
  it('the database decides: the stored delegation is checked when the row is inserted, and a refusal is put in words', () => {
    const run = read('lib/screening/chatRun.ts')
    expect(run).toMatch(/delegation_id: input\.delegationId \|\| null,/)
    expect(run).toMatch(/if \(insertErr\?\.message\?\.includes\(DELEGATION_DB_ERROR\)\) throw new Error\(`\$\{delegationEndedText\(true\)\} \/ \$\{delegationEndedText\(false\)\}`\)/)
    expect(realRun.friendlyRunError(`${'这份委托已经失效（到期，或被客户撤销），所以这次筛查没有建立。把「报告记在谁名下」改成只记在你名下，或换一位客户，再开始。'} / That delegation has ended`, true)).toMatch(/^这份委托已经失效/)
    // the card passes only an id its own list held
    expect(read('components/agent/ScreeningChatCard.tsx')).toMatch(/delegationId: tools && role === 'agent' && \(delegations \?\? \[\]\)\.some\(\(d\) => d\.id === delegationId\) \? delegationId : null,/)
    // the page writes the same column under the same rule
    expect(read('app/screening/app/page.tsx')).toMatch(/delegation_id: shellRole === 'agent' && delegation && delegation !== 'none' && delegation\.live \? delegationId : null,/)
  })
  it('the result says whose account also holds the report; the model is told that it is shared, not with whom', async () => {
    db.state = st({ delegatedTo: '[TEST] 房东客户' })
    const { container } = scored({ role: 'agent' })
    await panelAt(container, 'create')
    expect(textOf(only(container, '[data-testid="screening-chat-delegated"]'))).toBe('这份筛查同时记在客户 [TEST] 房东客户 名下：客户在自己的账号里也看得到报告。')
    expect(REPORT_FACT_COLUMNS.split(',')).toContain('delegation_id')
    const shared = reportPromptBlock({ ...SCORED, delegation_id: 'd-1' } as ReportRow, true)
    expect(shared).toMatch(/这份筛查是经纪记在一位房东客户的委托名下的:那位客户在自己的账号里也看得到这份报告/)
    expect(shared).not.toMatch(/房东客户 ·|d-1/)
    expect(reportPromptBlock(SCORED, true)).not.toMatch(/委托名下/)
  })
})

// ── what the assistant is told ──────────────────────────────────────────────────────────────────────
describe('the assistant: where the link is made, and what stays out of its hands', () => {
  it('with the door open it hears both places — and that it can neither make nor send a link', () => {
    for (const role of ['landlord', 'agent']) {
      const r = screeningCardToolsRule(role)
      expect(r, role).toMatch(/核验链接有两处可以发:筛查页那份报告里,和对话里的筛查卡上/)
      expect(r, role).toMatch(/都由他本人在卡上点/)
      expect(r, role).toMatch(/你自己【不能】生成或发送核验链接,也看不到链接和他填的邮箱/)
      expect(r, role).toMatch(/不要说「我已经发给申请人了」,不要编一条链接/)
      expect(r, role).toMatch(/Pro,或这份筛查已单次解锁/)
      expect(r, role).toMatch(/费用由他承担,不能向申请人收取/)
      expect(r, role).toMatch(/以卡上的状态和报告里「外部核验」为准,不要猜/)
      // 助理不讲「护照盖章」: nothing here brings the words back
      expect(r, role).not.toMatch(/盖章|枚章|四枚章|Tier \d|认证 \d 级/)
      for (const m of r.matchAll(/\/[a-z][\w/-]+/g)) if (!/^\/(月|s\b)/.test(m[0])) expect(m[0].replace(PATH_RE, ''), m[0]).toBe('')
    }
    // what everybody else hears is untouched, and still true for them
    expect(VERIFICATION_LINK_WHERE).toContain('筛查页 /screening/app 上那份筛查的报告里「申请人本人核验」一栏生成(需要 Pro,或这份筛查已单次解锁)')
    expect(SCREENING_IN_CHAT_RULE).toContain('给申请人发核验链接、单次解锁都在那里')
  })
  it('which client a screening is recorded under is the agent’s choice alone — said only in an agent’s conversation', () => {
    const agent = screeningCardToolsRule('agent')
    expect(agent).toMatch(/只列房东客户确认过、允许筛查、还在有效期内的委托/)
    expect(agent).toMatch(/选不选、选哪一位只由他本人定,你不替他选,也不建议选哪位;开始以后不能改/)
    expect(agent).toContain('/agent/clients')
    expect(screeningCardToolsRule('landlord')).not.toMatch(/客户名下|委托/)
  })
  it('the turn that goes through a new report names the card’s panel as the next step; without the door it is phase one’s sentence', () => {
    expect(SCREENING_RESULT_TURN_NOTE).toBe(screeningResultTurnNote(false))
    expect(screeningResultTurnNote(false)).toMatch(/深度核查、给申请人发核验链接、导出 PDF 都在完整报告里/)
    const on = screeningResultTurnNote(true)
    expect(on).toMatch(/卡片上「申请人本人核验」一栏可以生成链接,由他本人发给申请人,申请人逐项授权/)
    expect(on).not.toMatch(/给申请人发核验链接、导出 PDF 都在完整报告里/)
    for (const n of [on, screeningResultTurnNote(false)]) { expect(n).toMatch(/不要给出录取或拒绝的建议/); expect(n).toMatch(/决定是他自己的事/) }
  })
  it('the card’s state never reaches the model: no turn is started from the panel, and nothing of it rides on one', () => {
    const p = read('components/agent/ScreeningVerifyPanel.tsx')
    expect(p).not.toMatch(/onSend|sendMessage|onScored|lib\/agent\//)
    const cardSrc = read('components/agent/ScreeningChatCard.tsx')
    expect(cardSrc).toMatch(/<ScreeningVerifyPanel uid=\{uid\} screeningId=\{screeningId\} role=\{role\} applicantName=\{head\.name\} zh=\{zh\} \/>/)
    // the only thing a card hands the conversation is still the screening's id, once
    expect((cardSrc.match(/onScored\(/g) || []).length).toBe(1)
    const session = read('lib/agent/useAgentSession.ts')
    expect(session).not.toMatch(/verification_requests|tenant_email|verifyUrl/)
    expect(read('app/api/agent/turn/route.ts')).not.toMatch(/verification_requests|\/verify\/\$\{/)
  })
})

// ── 「到 AI 对话里继续」 ─────────────────────────────────────────────────────────────────────────────
describe('from a finished report into the conversation', () => {
  it('the sentence names nobody; which screening it is travels beside it', () => {
    for (const s of [SCREENING_CONTINUE_ASK.zh, SCREENING_CONTINUE_ASK.en]) {
      expect(s).not.toMatch(/【|】|\d{3,}|@/)
      for (const role of ['landlord', 'agent'] as const) { expect(wantsScreening(s, role), s).toBe(false); expect(wantsAnotherScreening(s), s).toBe(false) }
    }
    const href = screeningContinueHref('landlord', SID, true)
    const u = new URL(href, 'https://x.test')
    expect(u.pathname).toBe('/landlord/agent')
    expect(u.searchParams.get('prompt')).toBe(SCREENING_CONTINUE_ASK.zh)
    expect(u.searchParams.get('send')).toBe('1')
    expect(u.searchParams.get('screening')).toBe(SID)
    // its own conversation: the last one open may already hold a card for this screening
    expect(u.searchParams.get('new')).toBe('1')
    expect(read('lib/agent/useAgentSession.ts')).toMatch(/wantNew = params\.get\('new'\) === '1'/)
    expect(u.searchParams.get('prompt')).not.toContain(SID)
    expect(new URL(screeningContinueHref('agent', SID, false), 'https://x.test').pathname).toBe('/agent/agent')
  })
  it('the link shows only where it leads somewhere: the door open, a real screening, a landlord or an agent', () => {
    const show = (role: string, id?: string | null) => render(<I18nProvider><ScreeningChatContinue role={role} screeningId={id} /></I18nProvider>).container
    const a = only<HTMLAnchorElement>(show('agent', SID), '[data-testid="screening-chat-continue"]')
    expect(a.getAttribute('href')).toBe(screeningContinueHref('agent', SID, true))
    expect(textOf(a)).toBe('到 AI 对话里继续')
    cleanup()
    expect(all(show('landlord', null), '[data-testid="screening-chat-continue"]').length).toBe(0)
    expect(all(show('landlord', 'not-an-id'), '[data-testid="screening-chat-continue"]').length).toBe(0)
    expect(all(show('tenant', SID), '[data-testid="screening-chat-continue"]').length).toBe(0)
    cleanup()
    db.gate = { open: true, eligible: true, why: null, tools: false }
    expect(all(show('landlord', SID), '[data-testid="screening-chat-continue"]').length).toBe(0)
    cleanup()
    db.gate = { open: true, eligible: false, why: 'no_verified_listing', tools: false }
    expect(all(show('landlord', SID), '[data-testid="screening-chat-continue"]').length).toBe(0)
  })
  it('the screening page gained two lines — the import and the link — and nothing else of it moved', () => {
    const page = read('app/screening/app/page.tsx')
    expect(page).toContain("import ScreeningChatContinue from '@/components/screening/ChatContinue'")
    expect(page).toContain('<ScreeningChatContinue role={shellRole} screeningId={result.screening_id || viewingHistoryId} />')
    expect((page.match(/ScreeningChatContinue/g) || []).length).toBe(2)
    expect((page.match(/ScreeningChatEntry/g) || []).length).toBe(2)
    // it sits in the result view's button row, right after 「再筛查一位申请人」
    expect(page).toMatch(/\{lang === 'zh' \? '再筛查一位申请人' : 'Screen another applicant'\}\s*\n\s*<\/button>\s*\n\s*<ScreeningChatContinue /)
    // the page's own verification card and unlock dialog are where they were
    expect(page).toContain('function VerificationCard({ lang, screeningId, tenantName, canRun, onLocked, onUnlockedByCredit }')
    expect(page).not.toMatch(/return_to/)
  })
  it('on arrival: sent once, with the screening beside it and the URL cleaned — and never from a link that only prefills', () => {
    const Harness = ({ send, prefill }: { send: (...a: unknown[]) => void; prefill: (t: string) => void }) => { usePromptDeepLink(false, send as never, prefill); return null }
    const send = vi.fn(); const prefill = vi.fn()
    window.history.replaceState({}, '', `/landlord/agent?prompt=${encodeURIComponent(SCREENING_CONTINUE_ASK.zh)}&send=1&screening=${SID}`)
    render(<Harness send={send} prefill={prefill} />)
    expect(send).toHaveBeenCalledTimes(1)
    expect(send).toHaveBeenCalledWith(SCREENING_CONTINUE_ASK.zh, undefined, { screeningRef: SID, screeningOpen: true })
    expect(window.location.search).toBe('')
    cleanup()
    const send2 = vi.fn(); const prefill2 = vi.fn()
    window.history.replaceState({}, '', `/landlord/agent?prompt=hello&screening=${SID}`)
    render(<Harness send={send2} prefill={prefill2} />)
    expect(send2).not.toHaveBeenCalled()
    expect(prefill2).toHaveBeenCalledWith('hello')
    cleanup()
    const send3 = vi.fn()
    window.history.replaceState({}, '', '/landlord/agent?prompt=hello&send=1&screening=drop-table')
    render(<Harness send={send3} prefill={vi.fn()} />)
    expect(send3).toHaveBeenCalledWith('hello')
  })
  it('the route opens the card only for an account that passes the gate with the door open, on a finished report it could read as the caller', () => {
    const route = read('app/api/agent/turn/route.ts')
    expect(route).toMatch(/const openAsk = body\.screening_open === true && hasScreeningRef && body\.screening_result !== true/)
    // the report is read under the caller's own session, for an eligible account only — unchanged
    expect(route).toMatch(/if \(screeningGate\.eligible && sbAuth && hasScreeningRef\) \{/)
    expect(route).toMatch(/screeningRowScored = \(reportRow as unknown as ReportRow\)\.status === 'scored'/)
    expect(route).toMatch(/const screeningOpenMissed = openAsk && screeningGate\.eligible && !screeningOpened/)
    expect(route).toMatch(/\(screeningOpened \? SCREENING_OPEN_TURN_NOTE : screeningOpenMissed \? SCREENING_OPEN_MISSED_NOTE : ''\)/)
    // it is a turn about that screening: the report makes it an applicant-content turn like any other
    expect(route).toMatch(/let applicantContent = \(screeningOffer && imgs\.length \+ docs\.length > 0\) \|\| !!screeningReport/)
    expect(SCREENING_OPEN_TURN_NOTE).toMatch(/不要给出录取或拒绝的建议/)
    expect(SCREENING_OPEN_TURN_NOTE).toMatch(/给申请人发核验链接\(那一步在卡上由他本人点\)/)
    expect(SCREENING_OPEN_MISSED_NOTE).toMatch(/下面【没有】筛查卡/)
    expect(SCREENING_OPEN_MISSED_NOTE).toMatch(/不要猜报告的内容/)
    // never anonymous: the request field is only sent for a signed-in turn that carries a screening
    expect(read('lib/agent/orchestrator.ts')).toMatch(/\.\.\.\(!anonymous && args\.screeningRef \? \{ screening_ref: args\.screeningRef, \.\.\.\(args\.screeningResult \? \{ screening_result: true \} : \{\}\), \.\.\.\(args\.screeningOpen \? \{ screening_open: true \} : \{\}\) \} : \{\}\)/)
  })
  it('the card that opens on it shows the result at once and does not ask the assistant a second time', async () => {
    db.row = SCORED as unknown as Row
    const onScored = vi.fn()
    const { container } = mount({ resultRef: SID, attachments: undefined, onScored })
    await at(container, 'scored')
    await panelAt(container, 'create')
    await new Promise((r) => setTimeout(r, 20))
    expect(onScored).not.toHaveBeenCalled()
    expect(localStorage.getItem(screeningCardKey('u-1', 'offer-1'))).toBeNull()
    expect(read('components/agent/AgentChat.tsx')).toMatch(/resultRef=\{m\.screeningRef \?\? screeningResultAfter\(messages, i\)\}/)
  })
})
