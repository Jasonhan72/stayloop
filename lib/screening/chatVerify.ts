// 对话里做租客筛查 · 第二期 (2026-12-08): what the screening card offers once a report is out —
// the applicant-verification link and, when the account has no Pro access, the one-time unlock.
//
// Nothing here is a new capability. The link is made by the screening page's own endpoint
// (/api/verify/create: the caller must be able to read the screening, may screen, and has Pro, a trial,
// an unlocked screening or a prepaid credit; ten e-mails an hour per account), the unlock by the page's
// own endpoint (/api/stripe/unlock: the landlord pays, never the applicant — RTA s.134). The card asks
// as the signed-in person and shows what the server answered; what it reads beforehand (plan, credits,
// unlocked_at) only decides which button to draw.
//
// The conversation model takes no part: it cannot create a link, cannot send one and never sees the
// link or the e-mail address (the card's state stays in the browser).
import { getSupabaseBrowser } from '@/lib/supabase'
import { pickLandlordRow } from '@/lib/billing/subscriptionState'
import { proTrialActive } from '@/lib/billing/entitlement'
import { LANDLORD_PRO_PRICE } from '@/lib/billing/landlordPlans'

/** The one-time unlock's price as the screening page states it (app/screening/app/page.tsx, UnlockModal). */
export const UNLOCK_PRICE_LABEL = '$14.99'
export const PRO_PRICE_LABEL = `$${LANDLORD_PRO_PRICE}`

export const VERIFY_STEP_KEYS = ['id', 'bank', 'credit'] as const
export type VerifyStepKey = (typeof VERIFY_STEP_KEYS)[number]

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
/** The server's own test for an address it will write to (app/api/verify/create/route.ts). */
export const isMailAddress = (v: string) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v.trim())

export type VerifyAccess = {
  /** Pro, a running trial, this screening unlocked, or a prepaid credit to spend on it */
  can: boolean
  via: 'plan' | 'trial' | 'unlocked' | 'credit' | null
  credits: number
  /** the account has a landlord record: the one-time unlock is paid from it (an agent-only account has none) */
  landlord: boolean
}

export type VerifyLink = {
  token: string
  status: string
  /** per step: its status and whether it ran on a provider's sandbox — never the result itself */
  steps: Record<VerifyStepKey, { status: string | null; sandbox: boolean }>
  tenantEmail: string | null
  expiresAt: string
  /** past its seven days, or the applicant declined: the endpoint mints a new one on the next ask */
  spent: 'expired' | 'declined' | null
}

export type VerifyState = {
  access: VerifyAccess
  link: VerifyLink | null
  /** an address to start the e-mail field from: the link's own, else the application's (never one read off a document) */
  email: string | null
  /** the client this screening is also recorded under (an agent's delegation), by name */
  delegatedTo: string | null
}

export const NO_ACCESS: VerifyAccess = { can: false, via: null, credits: 0, landlord: false }

/** What the access rule (lib/billing/access.ts hasProAccess) will answer, from the rows the person can read. */
export function accessFrom(
  landlord: { plan?: string | null; pro_trial_until?: string | null; unlock_credits?: number | null } | null | undefined,
  unlockedAt: string | null | undefined,
  now: number = Date.now(),
): VerifyAccess {
  const credits = typeof landlord?.unlock_credits === 'number' && landlord.unlock_credits > 0 ? landlord.unlock_credits : 0
  const plan = landlord?.plan || 'free'
  if (plan === 'pro' || plan === 'team') return { can: true, via: 'plan', credits, landlord: true }
  if (landlord && proTrialActive(landlord, now)) return { can: true, via: 'trial', credits, landlord: true }
  if (unlockedAt) return { can: true, via: 'unlocked', credits, landlord: !!landlord }
  if (credits > 0) return { can: true, via: 'credit', credits, landlord: true }
  return { can: false, via: null, credits: 0, landlord: !!landlord }
}

export function linkFrom(row: unknown, now: number = Date.now()): VerifyLink | null {
  if (!row || typeof row !== 'object') return null
  const r = row as { token?: unknown; status?: unknown; steps?: unknown; tenant_email?: unknown; expires_at?: unknown }
  if (typeof r.token !== 'string' || !r.token || typeof r.expires_at !== 'string') return null
  const raw = (r.steps && typeof r.steps === 'object' ? r.steps : {}) as Record<string, { status?: unknown; sandbox?: unknown } | null | undefined>
  const step = (k: VerifyStepKey) => ({ status: typeof raw[k]?.status === 'string' ? (raw[k]?.status as string) : null, sandbox: raw[k]?.sandbox === true })
  const status = typeof r.status === 'string' ? r.status : 'pending'
  const t = Date.parse(r.expires_at)
  return {
    token: r.token,
    status,
    steps: { id: step('id'), bank: step('bank'), credit: step('credit') },
    tenantEmail: typeof r.tenant_email === 'string' && r.tenant_email ? r.tenant_email : null,
    expiresAt: r.expires_at,
    spent: status === 'declined' ? 'declined' : Number.isFinite(t) && t <= now ? 'expired' : null,
  }
}

/** Everything the panel shows, read as the signed-in person. A row they cannot read is simply absent. */
export async function readVerifyState(uid: string, screeningId: string): Promise<VerifyState> {
  const sb = getSupabaseBrowser()
  const [landlords, screening, links] = await Promise.all([
    sb.from('landlords').select('id, auth_id, plan, unlock_credits, pro_trial_until').or(`id.eq.${uid},auth_id.eq.${uid}`),
    sb.from('screenings').select('id, unlocked_at, application_id, delegation_id').eq('id', screeningId).maybeSingle(),
    sb.from('verification_requests').select('token, status, steps, tenant_email, expires_at').eq('screening_id', screeningId).order('created_at', { ascending: false }).limit(1),
  ])
  const me = pickLandlordRow((landlords.data ?? []) as { id: string; auth_id: string | null; plan?: string | null; unlock_credits?: number | null; pro_trial_until?: string | null }[], uid)
  const row = screening.data as { unlocked_at?: string | null; application_id?: string | null; delegation_id?: string | null } | null
  const link = linkFrom((links.data ?? [])[0])
  let email = link?.tenantEmail ?? null
  if (!email && row?.application_id) {
    const { data } = await sb.from('applications').select('email').eq('id', row.application_id).maybeSingle()
    const e = (data as { email?: string | null } | null)?.email
    if (typeof e === 'string' && isMailAddress(e)) email = e.trim()
  }
  let delegatedTo: string | null = null
  if (row?.delegation_id) {
    const { data } = await sb.from('delegations').select('principal_name, principal_email').eq('id', row.delegation_id).maybeSingle()
    const d = data as { principal_name?: string | null; principal_email?: string | null } | null
    delegatedTo = (d?.principal_name || d?.principal_email || '').trim() || null
  }
  return { access: accessFrom(me, row?.unlocked_at), link, email, delegatedTo }
}

async function bearer(): Promise<string | null> {
  const { data: { session } } = await getSupabaseBrowser().auth.getSession()
  return session?.access_token ?? null
}

export type CreateOutcome =
  | { ok: true; emailed: boolean; via: string | null }
  /** locked: no Pro access for this screening · rate: this hour's e-mails are used up (the link itself stands)
   *  · role: the account may not screen · signin · error */
  | { ok: false; code: 'locked' | 'rate' | 'role' | 'signin' | 'error' }

/** Create the link, or reuse the live one; with `send`, e-mail it to `email` (the endpoint's own rate limit applies). */
export async function createVerifyLink(input: { screeningId: string; tenantName?: string | null; email?: string | null; send: boolean }): Promise<CreateOutcome> {
  const token = await bearer()
  if (!token) return { ok: false, code: 'signin' }
  const email = input.email && isMailAddress(input.email) ? input.email.trim() : undefined
  if (input.send && !email) return { ok: false, code: 'error' }
  try {
    const res = await fetch('/api/verify/create', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ screening_id: input.screeningId, tenant_name: input.tenantName || undefined, tenant_email: email, send_email: input.send }),
    })
    const data = (await res.json().catch(() => ({}))) as { code?: string; emailed?: boolean; via?: string | null }
    if (res.status === 401) return { ok: false, code: 'signin' }
    if (res.status === 429) return { ok: false, code: 'rate' }
    if (res.status === 403) return { ok: false, code: data.code === 'locked' ? 'locked' : 'role' }
    if (!res.ok) return { ok: false, code: 'error' }
    return { ok: true, emailed: data.emailed === true, via: typeof data.via === 'string' ? data.via : null }
  } catch {
    return { ok: false, code: 'error' }
  }
}

export type UnlockOutcome =
  | { ok: true; url: string }
  /** landlord_required: the account has no landlord record to pay from · already: unlocked meanwhile */
  | { ok: false; code: 'landlord_required' | 'already' | 'signin' | 'error' }

/** Start the one-time unlock's checkout. The landlord pays; afterwards Stripe sends them back to this conversation. */
export async function startUnlock(input: { screeningId: string; role: 'landlord' | 'agent' }): Promise<UnlockOutcome> {
  const token = await bearer()
  if (!token) return { ok: false, code: 'signin' }
  try {
    const res = await fetch('/api/stripe/unlock', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ screening_id: input.screeningId, payer: 'landlord', return_to: input.role === 'agent' ? 'agent_chat' : 'landlord_chat' }),
    })
    const data = (await res.json().catch(() => ({}))) as { url?: string; error?: string }
    if (res.status === 401) return { ok: false, code: 'signin' }
    if (res.status === 403 && data.error === 'landlord_required') return { ok: false, code: 'landlord_required' }
    if (res.status === 400 && data.error === 'already unlocked') return { ok: false, code: 'already' }
    if (!res.ok || typeof data.url !== 'string' || !data.url) return { ok: false, code: 'error' }
    return { ok: true, url: data.url }
  } catch {
    return { ok: false, code: 'error' }
  }
}

// ── coming back from the checkout ────────────────────────────────────────────
// Stripe returns the person to /<role>/agent?unlocked=1&screening=<id>. The conversation page notes which
// screening and drops the parameters; that screening's card then waits for the webhook to stamp
// unlocked_at (it usually has, but the redirect can win the race) instead of offering the unlock again.

const RETURNED = new Set<string>()

/** The screening a checkout return names, or null. Only the exact pair counts. */
export function unlockReturnIn(search: string): string | null {
  try {
    const q = new URLSearchParams(search)
    const id = q.get('screening')
    return q.get('unlocked') === '1' && id && UUID.test(id) ? id : null
  } catch { return null }
}
export function noteUnlockReturn(screeningId: string): void { RETURNED.add(screeningId) }
export function cameBackFromUnlock(screeningId: string): boolean { return RETURNED.has(screeningId) }
export function settleUnlockReturn(screeningId: string): void { RETURNED.delete(screeningId) }
/** Test seam. */
export function forgetUnlockReturns(): void { RETURNED.clear() }

/** Poll until the payment shows on the screening: true once unlocked_at is set, false when the tries run out. */
export async function waitForUnlock(screeningId: string, tries = 15, everyMs = 2000, live: () => boolean = () => true): Promise<boolean> {
  const sb = getSupabaseBrowser()
  for (let i = 0; i < tries && live(); i++) {
    const { data } = await sb.from('screenings').select('unlocked_at').eq('id', screeningId).maybeSingle()
    if ((data as { unlocked_at?: string | null } | null)?.unlocked_at) return true
    await new Promise((r) => setTimeout(r, everyMs))
  }
  return false
}

// ── words ────────────────────────────────────────────────────────────────────

export function verifyStepLabel(k: VerifyStepKey, zh: boolean): string {
  return zh ? ({ id: '身份', bank: '银行流水', credit: '信用' } as const)[k] : ({ id: 'ID', bank: 'Bank', credit: 'Credit' } as const)[k]
}

/** A step's status in words. Anything the endpoint may add later reads as 「未开始」, never as a raw code. */
export function verifyStatusText(status: string | null, zh: boolean): string {
  const zhText: Record<string, string> = { verified: '已核验', failed: '未通过', submitted: '等待结果', started: '进行中', skipped: '已跳过', not_configured: '未开通' }
  const enText: Record<string, string> = { verified: 'verified', failed: 'not verified', submitted: 'awaiting result', started: 'in progress', skipped: 'skipped', not_configured: 'not offered' }
  return (zh ? zhText : enText)[status || ''] || (zh ? '未开始' : 'not started')
}

export function verifyStatusTone(status: string | null): string {
  if (status === 'verified') return 'bg-[#ECFDF5] text-[#047857]'
  if (status === 'failed') return 'bg-[#FEF2F2] text-[#B91C1C]'
  if (status === 'submitted' || status === 'started') return 'bg-[#FFFBEB] text-[#92400E]'
  return 'bg-[#EEF3F7] text-body-3'
}

/** The link as the applicant will open it. */
export function verifyUrl(token: string): string {
  const base = (process.env.NEXT_PUBLIC_SITE_URL || (typeof window !== 'undefined' ? window.location.origin : '')).replace(/\/+$/, '')
  return `${base}/verify/${token}`
}
