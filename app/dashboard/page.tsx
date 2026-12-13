'use client'

import { LANDLORD_GO, LANDLORD_PRO, LANDLORD_PRO_PRICE } from '@/lib/billing/landlordPlans'
import { useCallback, useEffect, useState } from 'react'
import { useStoredChoice } from '@/lib/ui/useStoredChoice'
import { useOnChange } from '@/lib/ui/useOnChange'
import { proTrialActive, trialUntilLabel } from '@/lib/billing/entitlement'
import { pickLandlordRow } from '@/lib/billing/subscriptionState'
import { stripUrlParams } from '@/lib/ui/stripUrlParams'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import AIProactive from '@/components/AIProactive'
import { VerificationBadge } from '@/components/ListingBadges'
import MlsHandoff from '@/components/listings/MlsHandoff'
import SharePostPanel from '@/components/listings/SharePostPanel'
import TakedownNotice from '@/components/listings/TakedownNotice'
import { latestMls, type HandoffItem, type SyndicationRow } from '@/lib/listings/syndication'
import WorkspaceShell from '@/components/WorkspaceShell'
import { supabase } from '@/lib/supabase'
import { useLandlord } from '@/lib/useLandlord'
import { useT } from '@/lib/i18n'
import { Application, Listing, Plan } from '@/types'
import { loadRepresentationsOf, repProblemText } from '@/lib/agentListings/represent'

export default function Dashboard() {
  const { lang } = useT()
  const router = useRouter()
  const { landlord, loading: authLoading } = useLandlord()
  const [applications, setApplications] = useState<Application[]>([])
  const [listings, setListings] = useState<Listing[]>([])
  // 代客发布 (2026-12-08): which of these homes the agent listed for a landlord client, and whose.
  const [reps, setReps] = useState<Map<string, { client_name: string; agreement_expires_at: string; client_id: string }>>(new Map())
  // MLS® hand-offs + the manual share line (V0.8 第二项 · 第 3 / 4 步, 2026-10-22).
  const [handoffs, setHandoffs] = useState<HandoffItem[]>([])
  // Hand-posted ads recorded from the share pack (回流闭环 2026-10-26): one read for every listing on the page.
  const [manualAds, setManualAds] = useState<SyndicationRow[]>([])
  // "Now" for the insight cards: taken at mount and whenever the rows reload (no Date.now() in render).
  const [nowMs, setNowMs] = useState(() => Date.now())
  useOnChange(listings, () => setNowMs(Date.now()))
  const [sharing, setSharing] = useState<Listing | null>(null)
  const loadHandoffs = useCallback(async () => {
    const { data: { session } } = await supabase.auth.getSession()
    if (!session?.access_token) return
    const h = { Authorization: `Bearer ${session.access_token}` }
    const [r, m] = await Promise.all([
      fetch('/api/listings/mls-handoff', { headers: h }).catch(() => null),
      fetch('/api/listings/syndications', { headers: h }).catch(() => null),
    ])
    if (r?.ok) {
      const j = (await r.json().catch(() => ({}))) as { items?: HandoffItem[] }
      setHandoffs((j.items ?? []).filter((i) => i.channel === 'mls'))
    }
    if (m?.ok) {
      const j = (await m.json().catch(() => ({}))) as { items?: SyndicationRow[] }
      setManualAds(j.items ?? [])
    }
  }, [])
  const [plan, setPlan] = useState<Plan>('free')
  // A Pro granted directly (no Stripe customer) has nothing to manage in the billing portal — the button used to
  // open it anyway and alert「Billing portal error」(external audit 2026-10-12 on the comped founder account).
  const [hasStripeCustomer, setHasStripeCustomer] = useState(false)
  const [trialUntil, setTrialUntil] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [copiedSlug, setCopiedSlug] = useState<string | null>(null)
  const [deletingListing, setDeletingListing] = useState<Listing | null>(null)
  // Deleted (archived) listings stay on the account with their photos and price history;
  // they used to vanish from every page while still blocking a re-list of the same unit.
  const [archivedListings, setArchivedListings] = useState<Listing[]>([])
  const [showArchived, setShowArchived] = useState(false)
  const [deleteReason, setDeleteReason] = useState('')
  const [deleteLoading, setDeleteLoading] = useState(false)
  const [origin, setOrigin] = useState('')
  const [showUpgrade, setShowUpgrade] = useState(false)
  // Listing display mode — persisted so the choice sticks across visits.
  const [listingView, switchView] = useStoredChoice<'grid' | 'list'>('sl-listing-view', 'grid', ['grid', 'list'])
  const [checkoutLoading, setCheckoutLoading] = useState(false)
  const [portalLoading, setPortalLoading] = useState(false)
  const [checkoutBanner, setCheckoutBanner] = useState<null | 'pending' | 'success' | 'cancel'>(null)
  // In-page status line instead of window.alert (code review 2026-11-15 S3-24). It renders inside whichever
  // layer is on top — the delete dialog, the upgrade dialog, or the page under the heading.
  const [notice, setNotice] = useState<null | { tone: 'error' | 'info'; text: string }>(null)
  const zh = lang === 'zh'
  const fail = (zhLead: string, enLead: string, detail?: string | null) => {
    // The routes' generic fallbacks say nothing the lead-in has not said; anything else is shown as the detail.
    const d = detail === 'not signed in'
      ? (zh ? '登录已过期，请重新登录' : 'your session expired — sign in again')
      : detail === 'checkout failed' || detail === 'portal failed' ? '' : (detail || '').trim()
    setNotice({ tone: 'error', text: d ? `${zh ? zhLead : enLead}${zh ? '：' : ': '}${d}` : `${zh ? zhLead : enLead}${zh ? '，请重试。' : '. Please try again.'}` })
  }

  const fetchAll = useCallback(async () => {
    if (!landlord) return
    setLoading(true)
    const [appsRes, listingsRes, planRes, archivedRes] = await Promise.all([
      supabase.from('applications').select('*, listing:listings(*)').order('created_at', { ascending: false }),
      supabase.from('listings').select('*').eq('landlord_id', landlord.landlordId).neq('status', 'archived').order('created_at', { ascending: false }),
      // Dual-ID rule: the row useLandlord resolved (by its id) or the one carrying this auth id, then pickLandlordRow.
      supabase.from('landlords').select('id, auth_id, plan, stripe_customer_id, pro_trial_until').or(`id.eq.${landlord.landlordId},auth_id.eq.${landlord.authId}`),
      supabase.from('listings').select('id, slug, address, unit, city, monthly_rent, status, is_active').eq('landlord_id', landlord.landlordId).eq('status', 'archived').order('created_at', { ascending: false }).limit(50),
    ])
    void loadHandoffs()
    if (appsRes.data) setApplications(appsRes.data as Application[])
    if (listingsRes.data) setListings(listingsRes.data as Listing[])
    {
      const repIds = ((listingsRes.data ?? []) as Listing[]).map((l) => l.representation_id).filter((x): x is string => !!x)
      if (repIds.length) void loadRepresentationsOf(supabase, repIds).then(setReps)
      else setReps(new Map())
    }
    if (archivedRes.data) setArchivedListings(archivedRes.data as unknown as Listing[])
    const planRow = pickLandlordRow((planRes.data ?? []) as { id: string; auth_id: string | null; plan: string | null; stripe_customer_id: string | null; pro_trial_until: string | null }[], landlord.authId)
    if (planRow?.plan) setPlan(planRow.plan as Plan)
    setHasStripeCustomer(!!planRow?.stripe_customer_id)
    setTrialUntil(planRow?.pro_trial_until ?? null)
    setLoading(false)
  }, [landlord, loadHandoffs])

  useEffect(() => {
    if (typeof window !== 'undefined') {
      setOrigin(window.location.origin)
      const qp = new URL(window.location.href).searchParams
      if (qp.get('upgrade') === '1') setShowUpgrade(true)
      const checkout = qp.get('checkout')
      if (checkout === 'success') setCheckoutBanner('pending')
      if (checkout === 'cancel') setCheckoutBanner('cancel')
    }
    if (landlord) fetchAll()
  }, [landlord, fetchAll])

  // Poll landlords.plan after returning from Stripe Checkout
  useEffect(() => {
    if (checkoutBanner !== 'pending' || !landlord) return
    if (plan === 'pro' || plan === 'team') {
      setCheckoutBanner('success')
      setShowUpgrade(false)
      stripUrlParams(['checkout', 'session_id'])
      return
    }
    let cancelled = false
    let tries = 0
    const tick = async () => {
      if (cancelled) return
      tries += 1
      const { data: rows } = await supabase
        .from('landlords')
        .select('id, auth_id, plan')
        .or(`id.eq.${landlord.landlordId},auth_id.eq.${landlord.authId}`)
      if (cancelled) return
      const data = pickLandlordRow((rows ?? []) as { id: string; auth_id: string | null; plan: string | null }[], landlord.authId)
      if (data?.plan && data.plan !== plan) {
        setPlan(data.plan as Plan)
        return
      }
      if (tries >= 20) return
      setTimeout(tick, 1000)
    }
    tick()
    return () => {
      cancelled = true
    }
  }, [checkoutBanner, landlord, plan])

  async function startCheckout() {
    if (plan === 'pro' || plan === 'team') return
    setCheckoutLoading(true)
    setNotice(null)
    try {
      const { data: { session } } = await supabase.auth.getSession()
      if (!session?.access_token) throw new Error('not signed in')
      const res = await fetch('/api/stripe/checkout', {
        method: 'POST',
        headers: { Authorization: `Bearer ${session.access_token}` },
      })
      const data = await res.json()
      if (res.status === 403 && data.error === 'landlord_required') { router.push(`/landlord/become?next=${encodeURIComponent(window.location.pathname)}`); return }
      if (!res.ok || !data.url) throw new Error(data.error || 'checkout failed')
      window.location.href = data.url
    } catch (err: any) {
      fail('没能打开付款页', 'Could not open checkout', err?.message)
      setCheckoutLoading(false)
    }
  }

  async function openBillingPortal() {
    setPortalLoading(true)
    setNotice(null)
    try {
      const { data: { session } } = await supabase.auth.getSession()
      if (!session?.access_token) throw new Error('not signed in')
      const res = await fetch('/api/stripe/portal', {
        method: 'POST',
        headers: { Authorization: `Bearer ${session.access_token}` },
      })
      const data = await res.json()
      if (!res.ok || !data.url) throw new Error(data.error || 'portal failed')
      window.location.href = data.url
    } catch (err: any) {
      const msg = String(err?.message || '')
      if (msg.includes('no stripe customer')) {
        // Comped / directly-granted Pro — there is no Stripe subscription to
        // manage, and that is not an error worth alarming anyone about.
        setNotice({ tone: 'info', text: lang === 'zh'
          ? '你的 Pro 由 Stayloop 直接开通，没有需要管理的 Stripe 订阅。'
          : 'Your Pro plan was granted directly by Stayloop — there is no Stripe subscription to manage.' })
      } else {
        fail('没能打开订阅管理', 'Could not open the billing portal', msg)
      }
      setPortalLoading(false)
    }
  }


  async function copyLink(slug: string) {
    const url = `${origin}/apply/${slug}`
    await navigator.clipboard.writeText(url)
    setCopiedSlug(slug)
    setTimeout(() => setCopiedSlug(null), 1500)
  }

  const DELETE_REASONS = lang === 'zh'
    ? ['已找到租客', '房源已出售', '信息有误 / 重复发布', '暂时下架', '其他原因']
    : ['Tenant found', 'Property sold', 'Incorrect / duplicate listing', 'Temporarily delisting', 'Other']

  async function handleDeleteListing() {
    if (!deletingListing || !deleteReason) return
    setDeleteLoading(true)
    setNotice(null)
    try {
      const { error } = await supabase
        .from('listings')
        // Soft delete. listings.status is CHECKed to draft|active|closed|archived —
        // 'deleted' violated it and the dialog showed the raw Postgres error
        // (user report 2026-09-22). Archived rows stay for audit/history and
        // are excluded from the dashboard query below.
        .update({ is_active: false, status: 'archived' })
        .eq('id', deletingListing.id)
      if (error) throw error
      setListings((prev) => prev.filter((l) => l.id !== deletingListing.id))
      setArchivedListings((prev) => [{ ...deletingListing, is_active: false }, ...prev])
      setDeletingListing(null)
      setDeleteReason('')
    } catch (e: any) {
      fail('删除失败', 'Delete failed', e?.message)
    } finally {
      setDeleteLoading(false)
    }
  }

  // Back into the list, still off market — the landlord relists it with the 上架 toggle or the editor.
  async function restoreArchived(l: Listing) {
    setNotice(null)
    const { error } = await supabase.from('listings').update({ status: 'active', is_active: false }).eq('id', l.id)
    if (error) { fail('恢复失败', 'Restore failed', error.message); return }
    setArchivedListings((prev) => prev.filter((x) => x.id !== l.id))
    void fetchAll()
  }

  async function toggleListingActive(id: string, currentlyActive: boolean) {
    const next = !currentlyActive
    // Re-listing restarts the clock: days-on-market must not include the time it was off market.
    const patch = next ? { is_active: true, published_at: new Date().toISOString() } : { is_active: false }
    setNotice(null)
    const { error } = await supabase.from('listings').update(patch).eq('id', id)
    // 代客发布: relisting a client's home re-checks the registration and the agreement in the database — say which one in words.
    if (error) { fail(next ? '上架失败' : '下架失败', next ? 'Could not put the listing on the market' : 'Could not take the listing off the market', repProblemText(error.message, zh) ?? error.message); return }
    setListings((prev) => prev.map((l) => l.id === id ? { ...l, ...patch } : l))
    if (!next) void loadHandoffs()
  }

  const stats = {
    total: applications.length,
    approved: applications.filter((a) => a.status === 'approved').length,
    pending: applications.filter((a) => a.status === 'new' || a.status === 'reviewing').length,
    flags: applications.filter((a) => (a.ltb_records_found || a.court_search_count || 0) > 0).length,
  }

  const scoreColor = (s?: number | null) => {
    if (!s) return { bg: 'bg-line-divider', fg: 'text-body-3' }
    if (s >= 85) return { bg: 'bg-success/15', fg: 'text-success' }
    if (s >= 70) return { bg: 'bg-brand/15', fg: 'text-brand' }
    if (s >= 50) return { bg: 'bg-warning/15', fg: 'text-warning' }
    return { bg: 'bg-danger/15', fg: 'text-danger' }
  }

  const noticeLine = notice && (
    <div
      role={notice.tone === 'error' ? 'alert' : 'status'}
      data-testid="dashboard-notice"
      className={'flex items-start justify-between gap-3 rounded-lg border bg-white px-4 py-2.5 text-[13px] shadow-sm ' + (notice.tone === 'error' ? 'border-danger/40 text-danger' : 'border-line-strong text-body-2')}
    >
      <span className="min-w-0 break-words">{notice.text}</span>
      <button type="button" onClick={() => setNotice(null)} aria-label={zh ? '关闭提示' : 'Dismiss'} className="flex-shrink-0 font-mono text-[11px] text-body-3 hover:text-body">✕</button>
    </div>
  )

  if (authLoading || !landlord) {
    return (
      <WorkspaceShell role="landlord" hideAside>
        <div className="flex min-h-[60vh] items-center justify-center">
          <span className="orb landlord pulse h-12 w-12" style={{ color: '#047857' }} />
        </div>
      </WorkspaceShell>
    )
  }

  return (
    <WorkspaceShell role="landlord" hideAside>
      {sharing && (
        <SharePostPanel
          zh={lang === 'zh'}
          listing={sharing as never}
          listingId={sharing.id}
          images={Array.isArray(sharing.images) ? (sharing.images as string[]) : []}
          url={`${origin || 'https://www.stayloop.ai'}/listings/${sharing.slug}`}
          onClose={() => setSharing(null)}
        />
      )}
      <div className="mx-auto max-w-[1320px]">
          {/* Heading. The top of this page is kept short (2026-12-12; user: the front part took too
              much room): a 26px title, one strip of four numbers, the assistant's notice on one row —
              so the listings start in the first third of the screen instead of halfway down. */}
          <div className="mb-5 flex flex-wrap items-end justify-between gap-3" data-testid="dashboard-head">
            <div className="min-w-0">
              <div className="font-mono text-[11px] font-bold uppercase tracking-eyebrowLg text-brand">
                LANDLORD · OVERVIEW
              </div>
              <h1 className="mt-1.5 text-[24px] font-bold tracking-tight sm:text-[26px]">
                {lang === 'zh' ? '工作台' : 'Workspace'} · {landlord.fullName || landlord.email.split('@')[0]}
              </h1>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <span
                className={
                  'rounded-md px-2 py-[4px] font-mono text-[10.5px] font-bold uppercase ' +
                  (plan === 'free'
                    ? 'bg-line-divider text-body-2'
                    : 'bg-brand/15 text-brand')
                }
              >
                {plan}
              </span>
              {plan === 'free' && proTrialActive({ pro_trial_until: trialUntil }) && (
                <span className="rounded-full bg-emerald-50 px-3 py-[6px] text-[12px] font-semibold text-emerald-800" data-testid="plan-trial">{lang === 'zh' ? `Pro 试用中 · 至 ${trialUntilLabel({ pro_trial_until: trialUntil }, true)}` : `Pro trial · until ${trialUntilLabel({ pro_trial_until: trialUntil }, false)}`}</span>
              )}
              {plan === 'free' && (
                <button onClick={() => setShowUpgrade(true)} className="sl-btn-primary !py-2 !px-4 !text-[13.5px]">
                  {lang === 'zh' ? '升级到 Pro' : 'Upgrade to Pro'}
                </button>
              )}
              {(plan === 'pro' || plan === 'team') && hasStripeCustomer && (
                <button
                  onClick={openBillingPortal}
                  disabled={portalLoading}
                  className="sl-btn-secondary !py-2 !px-4 !text-[13.5px]"
                >
                  {portalLoading ? (lang === 'zh' ? '打开中…' : 'Opening…') : (lang === 'zh' ? '管理订阅' : 'Manage subscription')}
                </button>
              )}
              {(plan === 'pro' || plan === 'team') && !hasStripeCustomer && (
                <span className="rounded-full bg-emerald-50 px-3 py-[6px] text-[12px] font-semibold text-emerald-800" data-testid="plan-comped">
                  {lang === 'zh' ? '由 Stayloop 开通 · 免费使用中' : 'Granted by Stayloop · no charge'}
                </span>
              )}
              <Link href="/dashboard/listings/quick" className="sl-btn-primary !py-2 !px-4 !text-[13.5px]" data-testid="quick-publish-link">
                {lang === 'zh' ? '⚡ 快速发布' : '⚡ Quick publish'}
              </Link>
              <Link href="/dashboard/listings/new" className="sl-btn-secondary !py-2 !px-4 !text-[13.5px]">
                {lang === 'zh' ? '+ 五步向导' : '+ 5-step wizard'}
              </Link>
            </div>
          </div>

          {noticeLine && !deletingListing && !showUpgrade && <div className="sticky top-20 z-30 mb-4">{noticeLine}</div>}

          <AIProactive
            role="landlord"
            variant="strip"
            insights={(() => {
              // Real, not the design sample: the oldest live listing with no
              // application after a week (the card used to name another
              // landlord's Estelle Avenue listing with invented numbers — 2026-09-25).
              const now = nowMs
              // Only listings the public can actually see: a pending (unverified) one has
              // zero applications because nobody can find it, not because of its price.
              const stale = listings
                .filter((l) => l.is_active && (l as { verification_status?: string | null }).verification_status === 'verified')
                .map((l) => ({
                  l,
                  days: Math.floor((now - new Date((l as { published_at?: string | null }).published_at || l.created_at || nowMs).getTime()) / 86_400_000),
                  apps: applications.filter((a) => (a as { listing_id?: string | null }).listing_id === l.id || (a as { listing?: { id?: string } | null }).listing?.id === l.id).length,
                }))
                .filter((x) => x.days >= 7 && x.apps === 0)
                .sort((a, b) => b.days - a.days)[0]
              if (!stale) return []
              const label = `${stale.l.address}${stale.l.unit ? ` #${stale.l.unit}` : ''}`
              return [{
                text: {
                  zh: `「${label}」上架 ${stale.days} 天还没有申请。{ai} 可以从定价、文案、照片三方面诊断并给出调整建议。`,
                  en: `"${label}" has been live for ${stale.days} days with no application yet. {ai} can diagnose pricing, copy and photos and suggest fixes.`,
                },
                action: {
                  label: { zh: '诊断这套房源', en: 'Diagnose this listing' },
                  prompt: {
                    zh: `帮我诊断 ${label} 为什么还没有申请：定价、文案、照片，给出具体调整建议。`,
                    en: `Diagnose why ${label} has no applications yet — pricing, copy, photos — with concrete fixes.`,
                  },
                },
              }]
            })()}
          />

          {/* Stats — one strip: the number, then what it counts, on a line. Two across on a phone,
              four from sm; the cell borders below draw the dividers for both. */}
          <div className="mb-6 grid grid-cols-2 overflow-hidden rounded-2xl border border-line-divider bg-white sm:grid-cols-4" data-testid="dashboard-stats">
            {[
              { k: 'total', l: { zh: '总申请数', en: 'Total applications' }, v: stats.total },
              { k: 'approved', l: { zh: '已批准', en: 'Approved' }, v: stats.approved },
              { k: 'pending', l: { zh: '待处理', en: 'Pending' }, v: stats.pending },
              { k: 'flags', l: { zh: 'LTB / 法庭标记', en: 'LTB / court flags' }, v: stats.flags, warn: stats.flags > 0 },
            ].map((s, i) => (
              <div
                key={s.k}
                className={
                  'flex min-w-0 flex-wrap items-baseline gap-x-2 border-line-divider px-4 py-3 ' +
                  ['', 'border-l', 'border-t sm:border-l sm:border-t-0', 'border-l border-t sm:border-t-0'][i]
                }
                data-testid={`dashboard-stat-${s.k}`}
              >
                <span className={'text-[22px] font-bold leading-none tracking-tight ' + (s.warn ? 'text-warning' : 'text-body')}>
                  {s.v}
                </span>
                <span className="text-[12.5px] text-body-2">{s.l[lang]}</span>
              </div>
            ))}
          </div>

          {/* Listings */}
          <div className="mb-8">
            <div className="mb-4 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <span className="h-1.5 w-1.5 rounded-full bg-brand" />
                <h2 className="text-[16px] font-bold tracking-tight">{lang === 'zh' ? '你的房源' : 'Your listings'}</h2>
                <span className="font-mono text-[11px] text-body-3">{listings.length} {lang === 'zh' ? '套' : 'total'}</span>
              </div>
              {/* Grid / list view switch */}
              <div className="flex overflow-hidden rounded-lg border border-line-strong bg-white">
                {(['grid', 'list'] as const).map((v) => (
                  <button
                    key={v}
                    onClick={() => switchView(v)}
                    title={v === 'grid' ? (lang === 'zh' ? '卡片视图' : 'Card view') : (lang === 'zh' ? '列表视图' : 'List view')}
                    className="flex items-center gap-1.5 px-3 py-1.5 text-[12px] font-semibold transition"
                    style={listingView === v ? { background: '#171717', color: '#fff' } : { color: '#71717A' }}
                  >
                    {v === 'grid' ? (
                      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><rect x="3" y="3" width="7" height="7" rx="1" /><rect x="14" y="3" width="7" height="7" rx="1" /><rect x="3" y="14" width="7" height="7" rx="1" /><rect x="14" y="14" width="7" height="7" rx="1" /></svg>
                    ) : (
                      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01" /></svg>
                    )}
                    {v === 'grid' ? (lang === 'zh' ? '卡片' : 'Cards') : (lang === 'zh' ? '列表' : 'List')}
                  </button>
                ))}
              </div>
            </div>
            {loading ? (
              <div className="p-10 text-center font-mono text-[12px] text-body-3">{lang === 'zh' ? '加载中…' : 'Loading…'}</div>
            ) : listings.length === 0 ? (
              <div className="sl-card p-12 text-center">
                <div className="text-[36px] opacity-30">▱</div>
                <div className="mt-3 text-[14px] text-body-2">{lang === 'zh' ? '还没有房源。' : 'No listings yet.'}</div>
                <Link
                  href="/dashboard/listings/new"
                  className="mt-2 inline-flex font-semibold text-brand hover:underline"
                >
                  {lang === 'zh' ? '创建你的第一个房源 →' : 'Create your first listing →'}
                </Link>
              </div>
            ) : listingView === 'list' ? (
              <div className="space-y-2.5">
                {listings.map((l) => {
                  const images: string[] = Array.isArray(l.images) ? l.images : []
                  const specs = [
                    l.bedrooms != null ? `${l.bedrooms}${lang === 'zh' ? ' 卧' : ' bd'}` : null,
                    l.bathrooms != null ? `${l.bathrooms}${lang === 'zh' ? ' 浴' : ' ba'}` : null,
                    l.sqft ? `${l.sqft} sqft` : null,
                  ].filter(Boolean).join(' · ')
                  return (
                    <div key={l.id} className="sl-card flex flex-wrap items-center gap-4 p-3.5">
                      <Link href={`/listings/${l.slug}`} className="h-14 w-20 flex-shrink-0 overflow-hidden rounded-lg bg-surface-chip">
                        {images[0] && (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img src={images[0]} alt="" className="h-full w-full object-cover" />
                        )}
                      </Link>
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-baseline gap-x-2.5">
                          <span className="text-[16px] font-bold tracking-tight">${l.monthly_rent?.toLocaleString()}<span className="text-[11px] font-medium text-body-3">{lang === 'zh' ? '/月' : '/mo'}</span></span>
                          {specs && <span className="text-[12.5px] font-semibold text-body-2">{specs}</span>}
                        </div>
                        <div className="truncate text-[13px] font-semibold">{l.address}{l.unit ? ` · ${l.unit}` : ''}</div>
                        <div className="truncate text-[11.5px] text-body-3">{[l.neighborhood, l.city].filter(Boolean).join(' · ') || 'Toronto'}</div>
                        <div className="mt-1.5 flex flex-wrap items-center gap-2">
                          {l.representation_id && (
                            <span data-testid="listing-represented-tag" className="whitespace-nowrap rounded-full bg-agent/10 px-2.5 py-[3px] text-[12px] font-semibold text-agent">
                              {lang === 'zh' ? `代客${reps.get(l.representation_id)?.client_name ? ` · ${reps.get(l.representation_id)!.client_name}` : ''}` : `For a client${reps.get(l.representation_id)?.client_name ? ` · ${reps.get(l.representation_id)!.client_name}` : ''}`}
                            </span>
                          )}
                          {!l.representation_id && <MlsHandoff zh={lang === 'zh'} compact listing={{ id: l.id, address: l.address, unit: l.unit }} item={latestMls(handoffs, l.id) as HandoffItem | null} onChanged={loadHandoffs} />}
                          <button type="button" data-testid="share-post-open" onClick={() => setSharing(l)} className="whitespace-nowrap rounded-full border border-line-divider px-2.5 py-[3px] text-[12px] font-semibold text-body-2 hover:border-brand hover:text-brand">
                            {lang === 'zh' ? '分享包 · 照片' : 'Share pack · photos'}
                          </button>
                          <TakedownNotice zh={lang === 'zh'} listingId={l.id} active={l.is_active !== false} rows={manualAds} onChanged={loadHandoffs} />
                        </div>
                      </div>
                      {/* Phones: the status + actions row drops under the thumbnail / facts row instead of squeezing the address. */}
                      <div className="flex w-full flex-shrink-0 flex-wrap items-center gap-1.5 sm:w-auto">
                        <span className="rounded px-1.5 py-0.5 font-mono text-[9.5px] font-bold uppercase text-white" style={{ background: l.is_active !== false ? '#047857' : '#6B7280' }}>
                          {l.is_active !== false ? (lang === 'zh' ? '上架中' : 'ACTIVE') : (lang === 'zh' ? '已下架' : 'OFF')}
                        </span>
                        <VerificationBadge listing={l as any} variant="dashboard-list" zh={lang === 'zh'} />
                      </div>
                      <div className="flex flex-shrink-0 items-center gap-1 text-[12px] font-semibold">
                        <Link href={`/dashboard/listings/${l.id}/edit`} className="rounded-md px-2.5 py-1.5 text-body transition hover:bg-surface-chip">{lang === 'zh' ? '编辑' : 'Edit'}</Link>
                        <button onClick={() => copyLink(l.slug)} className="rounded-md px-2.5 py-1.5 text-body transition hover:bg-surface-chip">{copiedSlug === l.slug ? '✓' : (lang === 'zh' ? '链接' : 'Link')}</button>
                        <a href={`/listings/${l.slug}`} target="_blank" rel="noreferrer" className="rounded-md px-2.5 py-1.5 text-body transition hover:bg-surface-chip">{lang === 'zh' ? '查看' : 'View'} ↗</a>
                        <button onClick={() => toggleListingActive(l.id, l.is_active !== false)} className="rounded-md px-2.5 py-1.5 transition hover:bg-surface-chip" style={{ color: l.is_active !== false ? '#D97706' : '#047857' }}>
                          {l.is_active !== false ? (lang === 'zh' ? '下架' : 'Off') : (lang === 'zh' ? '上架' : 'On')}
                        </button>
                        <button onClick={() => { setDeletingListing(l); setDeleteReason(''); setNotice(null) }} className="rounded-md px-2.5 py-1.5 text-body-3 transition hover:bg-danger/5 hover:text-danger">{lang === 'zh' ? '删除' : 'Del'}</button>
                      </div>
                    </div>
                  )
                })}
              </div>
            ) : (
              <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
                {listings.map((l) => {
                  const images: string[] = Array.isArray(l.images) ? l.images : []
                  const hasPhoto = images.length > 0
                  const specs = [
                    l.bedrooms != null ? `${l.bedrooms} ${lang === 'zh' ? '卧' : 'bd'}` : null,
                    l.bathrooms != null ? `${l.bathrooms} ${lang === 'zh' ? '浴' : 'ba'}` : null,
                    l.sqft ? `${l.sqft} sqft` : null,
                  ].filter(Boolean)
                  const amenities: string[] = Array.isArray(l.amenities) ? l.amenities.slice(0, 3) : []
                  return (
                    <div key={l.id} className="sl-card flex flex-col overflow-hidden transition hover:shadow-md">
                      {/* Photo */}
                      <Link href={`/listings/${l.slug}`} className="relative aspect-[1.5/1] w-full bg-surface-chip">
                        {hasPhoto ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img src={images[0]} alt="" className="h-full w-full object-cover" />
                        ) : (
                          <div className="flex h-full items-center justify-center">
                            <svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="#D1D5DB" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round">
                              <rect x="3" y="3" width="18" height="18" rx="2" />
                              <circle cx="8.5" cy="8.5" r="1.5" />
                              <path d="m21 15-5-5L5 21" />
                            </svg>
                          </div>
                        )}
                        {/* Status badge */}
                        <span
                          className="absolute left-3 top-3 rounded-md px-2 py-1 font-mono text-[10px] font-bold uppercase tracking-wider text-white"
                          style={{ background: l.is_active !== false ? '#047857' : '#6B7280' }}
                        >
                          {l.is_active !== false ? (lang === 'zh' ? '上架中' : 'ACTIVE') : (lang === 'zh' ? '已下架' : 'INACTIVE')}
                        </span>
                        {/* Verification / source badge */}
                        <VerificationBadge listing={l as any} variant="dashboard-grid" zh={lang === 'zh'} />
                        {/* Photo count */}
                        {images.length > 1 && (
                          <span className="absolute bottom-3 right-3 rounded-md bg-black/50 px-2 py-0.5 font-mono text-[11px] font-semibold text-white backdrop-blur">
                            1 / {images.length}
                          </span>
                        )}
                      </Link>

                      {/* Body */}
                      <div className="flex flex-1 flex-col p-4">
                        <div className="text-[20px] font-bold tracking-tight">
                          ${l.monthly_rent?.toLocaleString()}
                          <span className="ml-1 text-[12px] font-medium text-body-3">{lang === 'zh' ? '/月' : '/mo'}</span>
                        </div>
                        {specs.length > 0 && (
                          <div className="mt-1 flex items-center gap-2 text-[13px] font-bold text-body">
                            {specs.map((s, i) => (
                              <span key={s} className="flex items-center gap-2">
                                {i > 0 && <span className="h-[3px] w-[3px] rounded-full bg-line-strong" />}
                                {s}
                              </span>
                            ))}
                          </div>
                        )}
                        <div className="mt-2 text-[14px] font-bold leading-snug">{l.address}{l.unit ? ` · ${l.unit}` : ''}</div>
                        <div className="text-[12.5px] text-body-3">{[l.neighborhood, l.city].filter(Boolean).join(' · ') || 'Toronto'}</div>
                        {amenities.length > 0 && (
                          <div className="mt-3 flex flex-wrap gap-1.5">
                            {amenities.map((a) => (
                              <span key={a} className="rounded-md px-2 py-1 font-mono text-[10.5px] text-success" style={{ background: 'rgba(4,120,87,0.08)' }}>
                                {a}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>

                      {/* MLS® hand-off + share elsewhere */}
                      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line-divider px-4 py-2.5">
                        {l.representation_id && (
                            <span data-testid="listing-represented-tag" className="whitespace-nowrap rounded-full bg-agent/10 px-2.5 py-[3px] text-[12px] font-semibold text-agent">
                              {lang === 'zh' ? `代客${reps.get(l.representation_id)?.client_name ? ` · ${reps.get(l.representation_id)!.client_name}` : ''}` : `For a client${reps.get(l.representation_id)?.client_name ? ` · ${reps.get(l.representation_id)!.client_name}` : ''}`}
                            </span>
                          )}
                          {!l.representation_id && <MlsHandoff zh={lang === 'zh'} compact listing={{ id: l.id, address: l.address, unit: l.unit }} item={latestMls(handoffs, l.id) as HandoffItem | null} onChanged={loadHandoffs} />}
                        <button type="button" data-testid="share-post-open" onClick={() => setSharing(l)} className="whitespace-nowrap rounded-full border border-line-divider px-2.5 py-[3px] text-[12px] font-semibold text-body-2 hover:border-brand hover:text-brand">
                          {lang === 'zh' ? '分享包 · 照片' : 'Share pack · photos'}
                        </button>
                        <TakedownNotice zh={lang === 'zh'} listingId={l.id} active={l.is_active !== false} rows={manualAds} onChanged={loadHandoffs} />
                      </div>
                      {/* Action bar */}
                      <div className="flex border-t border-line-divider">
                        <Link
                          href={`/dashboard/listings/${l.id}/edit`}
                          className="flex flex-1 items-center justify-center gap-1.5 border-r border-line-divider py-2.5 text-[12px] font-semibold text-body transition hover:bg-surface-chip"
                        >
                          <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z" /></svg>
                          {lang === 'zh' ? '编辑' : 'Edit'}
                        </Link>
                        <button
                          onClick={() => copyLink(l.slug)}
                          className="flex flex-1 items-center justify-center gap-1.5 border-r border-line-divider py-2.5 text-[12px] font-semibold text-body transition hover:bg-surface-chip"
                        >
                          {copiedSlug === l.slug ? '✓' : (lang === 'zh' ? '链接' : 'Link')}
                        </button>
                        <a
                          href={`/listings/${l.slug}`}
                          target="_blank"
                          rel="noreferrer"
                          className="flex flex-1 items-center justify-center gap-1.5 border-r border-line-divider py-2.5 text-[12px] font-semibold text-body transition hover:bg-surface-chip"
                        >
                          {lang === 'zh' ? '查看' : 'View'} ↗
                        </a>
                        <button
                          onClick={() => toggleListingActive(l.id, l.is_active !== false)}
                          className="flex flex-1 items-center justify-center gap-1 border-r border-line-divider py-2.5 text-[12px] font-semibold transition hover:bg-surface-chip"
                          style={{ color: l.is_active !== false ? '#D97706' : '#047857' }}
                        >
                          {l.is_active !== false ? (lang === 'zh' ? '下架' : 'Off') : (lang === 'zh' ? '上架' : 'On')}
                        </button>
                        <button
                          onClick={() => { setDeletingListing(l); setDeleteReason(''); setNotice(null) }}
                          className="flex flex-1 items-center justify-center py-2.5 text-[12px] font-semibold text-body-3 transition hover:bg-danger/5 hover:text-danger"
                        >
                          {lang === 'zh' ? '删除' : 'Del'}
                        </button>
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
          </div>

          {archivedListings.length > 0 && (
            <div className="-mt-4 mb-8" data-testid="archived-listings">
              <button onClick={() => setShowArchived((v) => !v)} className="text-[12.5px] font-semibold text-body-2 underline underline-offset-2 hover:text-body">
                {lang === 'zh' ? `已删除的房源（${archivedListings.length}）${showArchived ? ' ▴' : ' ▾'}` : `Deleted listings (${archivedListings.length})${showArchived ? ' ▴' : ' ▾'}`}
              </button>
              {showArchived && (
                <div className="mt-2 space-y-2">
                  <p className="text-[12px] text-body-3">{lang === 'zh' ? '删除只是从工作台隐藏，照片和价格记录都还在。同一套房再出租时，恢复它就行，不用重新发布。' : 'Deleting only hides a listing from the workspace; its photos and price history are kept. When the unit is for rent again, restore it instead of publishing it again.'}</p>
                  {archivedListings.map((l) => (
                    <div key={l.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line-divider bg-white px-4 py-2.5 text-[13px]">
                      <div className="min-w-0">
                        <div className="truncate font-semibold">{l.address}{l.unit ? `, ${l.unit}` : ''}</div>
                        <div className="font-mono text-[11px] text-body-3">${l.monthly_rent?.toLocaleString()}/mo · {l.city}</div>
                      </div>
                      <div className="flex gap-2 text-[12px] font-semibold">
                        <button onClick={() => void restoreArchived(l)} className="rounded-md border border-line-strong px-2.5 py-1.5 text-body transition hover:border-brand hover:text-brand">{lang === 'zh' ? '恢复到列表（下架）' : 'Restore (off market)'}</button>
                        <Link href={`/dashboard/listings/${l.id}/edit?relist=1`} className="rounded-md border border-line-strong px-2.5 py-1.5 text-brand transition hover:border-brand">{lang === 'zh' ? '核对后重新上架 →' : 'Review & relist →'}</Link>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Applications */}
          <div className="sl-card overflow-hidden">
            <div className="flex items-center justify-between border-b border-line-divider px-6 py-4">
              <div className="flex items-center gap-2">
                <span className="h-1.5 w-1.5 rounded-full bg-tenant" />
                <h2 className="text-[16px] font-bold tracking-tight">{lang === 'zh' ? '最新申请' : 'Latest applications'}</h2>
              </div>
              <Link
                href="/landlord/applicants"
                className="text-[12.5px] font-semibold text-brand hover:underline"
              >
                {lang === 'zh' ? '查看全部 →' : 'View all →'}
              </Link>
            </div>
            {loading ? (
              <div className="p-10 text-center font-mono text-[12px] text-body-3">{lang === 'zh' ? '加载中…' : 'Loading…'}</div>
            ) : applications.length === 0 ? (
              <div className="p-12 text-center">
                <div className="text-[36px] opacity-30">⌖</div>
                <div className="mt-3 text-[14px] text-body-2">
                  {lang === 'zh'
                    ? '还没收到申请。复制房源链接给租客即可开始。'
                    : 'No applications yet. Copy a listing link and share it with tenants to get started.'}
                </div>
              </div>
            ) : (
              <div className="overflow-x-auto">
              <table className="w-full min-w-[680px] text-[13.5px]">
                <thead className="bg-surface-chip">
                  <tr>
                    <th className="px-6 py-3 text-left font-mono text-[10.5px] font-bold uppercase tracking-eyebrow text-body-3">{lang === 'zh' ? '申请人' : 'Applicant'}</th>
                    <th className="px-6 py-3 text-left font-mono text-[10.5px] font-bold uppercase tracking-eyebrow text-body-3">{lang === 'zh' ? '房源' : 'Listing'}</th>
                    <th className="px-6 py-3 text-left font-mono text-[10.5px] font-bold uppercase tracking-eyebrow text-body-3">{lang === 'zh' ? '月收入' : 'Monthly income'}</th>
                    <th className="px-6 py-3 text-left font-mono text-[10.5px] font-bold uppercase tracking-eyebrow text-body-3">{lang === 'zh' ? 'AI 分' : 'AI score'}</th>
                    <th className="px-6 py-3 text-left font-mono text-[10.5px] font-bold uppercase tracking-eyebrow text-body-3">LTB</th>
                    <th className="px-6 py-3 text-left font-mono text-[10.5px] font-bold uppercase tracking-eyebrow text-body-3">{lang === 'zh' ? '状态' : 'Status'}</th>
                  </tr>
                </thead>
                <tbody>
                  {applications.map((app) => {
                    const s = app.ai_overall_score ?? app.ai_score ?? null
                    const sc = scoreColor(s)
                    const fullName =
                      app.full_name ||
                      [app.first_name, app.last_name].filter(Boolean).join(' ') ||
                      app.email
                    const flags = app.ltb_records_found ?? app.court_search_count ?? 0
                    return (
                      <tr
                        key={app.id}
                        className="cursor-pointer border-t border-line-divider transition hover:bg-surface-chip"
                        onClick={() => {
                          router.push(`/landlord/applicants/${app.id}`)
                        }}
                      >
                        <td className="px-6 py-4">
                          <div className="font-bold">{fullName}</div>
                          <div className="font-mono text-[11px] text-body-3">
                            {new Date(app.created_at).toLocaleDateString()}
                          </div>
                        </td>
                        <td className="px-6 py-4 text-body-2">{app.listing?.address}</td>
                        <td className="px-6 py-4 font-mono">
                          {app.monthly_income ? `$${app.monthly_income.toLocaleString()}` : '—'}
                        </td>
                        <td className="px-6 py-4">
                          {s ? (
                            <span
                              className={`rounded-md px-2.5 py-1 font-mono text-[12px] font-bold ${sc.bg} ${sc.fg}`}
                            >
                              {s}
                            </span>
                          ) : (
                            <span className="font-mono text-[11px] text-body-4">pending</span>
                          )}
                        </td>
                        <td className="px-6 py-4">
                          {flags > 0 ? (
                            <span className="font-mono text-[12px] text-danger">⚠ {flags}</span>
                          ) : (
                            <span className="font-mono text-[12px] text-success">{lang === 'zh' ? '✓ 无' : '✓ None'}</span>
                          )}
                        </td>
                        <td className="px-6 py-4">
                          <span
                            className={
                              'rounded-md px-2.5 py-1 font-mono text-[10.5px] font-bold uppercase ' +
                              (app.status === 'approved'
                                ? 'bg-success/10 text-success'
                                : app.status === 'declined'
                                  ? 'bg-danger/10 text-danger'
                                  : 'bg-info/10 text-info')
                            }
                          >
                            {app.status || 'new'}
                          </span>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
              </div>
            )}
          </div>
        </div>

      {/* Upgrade modal */}
      {showUpgrade && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-ink/40 p-4 backdrop-blur"
          onClick={() => setShowUpgrade(false)}
        >
          <div
            className="sl-card relative w-full max-w-2xl p-6 sm:p-8"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              onClick={() => setShowUpgrade(false)}
              className="absolute right-4 top-4 font-mono text-[12px] text-body-3 hover:text-body"
            >
              ✕
            </button>
            <div className="font-mono text-[11px] font-bold uppercase tracking-eyebrowLg text-brand">
              UPGRADE
            </div>
            <h2 className="mt-2 text-[24px] font-bold tracking-tight">{lang === 'zh' ? '选择你的方案' : 'Choose your plan'}</h2>
            <div className="mt-6 grid gap-4 sm:grid-cols-2">
              <div
                className={
                  'rounded-2xl p-5 ' +
                  (plan === 'free' ? 'border border-brand/40 bg-brand/5' : 'border border-line-divider bg-white')
                }
              >
                <div className="font-mono text-[11px] font-bold uppercase tracking-eyebrow text-body-3">
                  {LANDLORD_GO.name[lang]}
                </div>
                <div className="mt-1 text-[32px] font-bold tracking-tight">
                  $0<span className="text-[14px] font-medium text-body-3">{lang === 'zh' ? '/月' : '/mo'}</span>
                </div>
                {/* Same list as /pricing (lib/billing/landlordPlans.ts) — this dialog used to sell features that never existed. */}
                <ul className="mt-4 space-y-1.5 text-[12.5px] text-body-2">
                  {LANDLORD_GO.features.map((f) => <li key={f.en}>✓ {f[lang]}</li>)}
                </ul>
              </div>
              <div className="relative rounded-2xl border-2 border-brand bg-brand/5 p-5">
                <div className="absolute -top-3 left-1/2 -translate-x-1/2 rounded-md bg-brand px-2 py-0.5 font-mono text-[10px] font-bold uppercase tracking-wider text-white">
                  {(plan === 'pro' || plan === 'team')
                    ? (lang === 'zh' ? '✓ 当前方案' : '✓ CURRENT PLAN')
                    : (lang === 'zh' ? '推荐' : 'RECOMMENDED')}
                </div>
                <div className="font-mono text-[11px] font-bold uppercase tracking-eyebrow text-brand">
                  {LANDLORD_PRO.name[lang]}
                </div>
                <div className="mt-1 text-[32px] font-bold tracking-tight">
                  ${LANDLORD_PRO_PRICE}<span className="text-[14px] font-medium text-body-3">{lang === 'zh' ? '/月' : '/mo'}</span>
                </div>
                <ul className="mt-4 space-y-1.5 text-[12.5px] text-body">
                  <li>{lang === 'zh' ? `✓ ${LANDLORD_GO.name.zh}的全部` : `✓ Everything in ${LANDLORD_GO.name.en}`}</li>
                  {LANDLORD_PRO.features.map((f) => <li key={f.en}>✓ {f[lang]}</li>)}
                </ul>
                {(plan === 'pro' || plan === 'team') ? (
                  <div className="mt-5 space-y-2">
                    <div className="w-full rounded-xl border border-brand/40 bg-white py-[12px] text-center text-[14px] font-bold text-brand">
                      {lang === 'zh' ? '✓ 你已在使用 Pro' : '✓ You are on Pro'}
                    </div>
                    <button
                      onClick={openBillingPortal}
                      disabled={portalLoading}
                      className="w-full rounded-xl border border-line-divider bg-white py-[10px] text-[13px] font-semibold text-body-2 hover:border-brand"
                    >
                      {portalLoading
                        ? (lang === 'zh' ? '打开中…' : 'Opening…')
                        : (lang === 'zh' ? '管理订阅 / 发票 / 取消' : 'Manage subscription / invoices / cancel')}
                    </button>
                  </div>
                ) : (
                  <button
                    onClick={startCheckout}
                    disabled={checkoutLoading}
                    className="sl-btn-primary mt-5 w-full !py-[12px]"
                  >
                    {checkoutLoading ? (lang === 'zh' ? '跳转 Stripe…' : 'Redirecting to Stripe…') : (lang === 'zh' ? '升级到 Pro →' : 'Upgrade to Pro →')}
                  </button>
                )}
              </div>
            </div>
            {noticeLine && !deletingListing && <div className="mt-4">{noticeLine}</div>}
            <p className="mt-4 text-center font-mono text-[10px] text-body-3">
              {lang === 'zh' ? 'Stripe 安全支付 · 随时在 “管理订阅” 取消' : 'Secure Stripe payment · cancel anytime under "Manage subscription"'}
            </p>
          </div>
        </div>
      )}

      {/* Delete confirmation modal */}
      {deletingListing && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-ink/40 p-4 backdrop-blur"
          onClick={() => { if (!deleteLoading) { setDeletingListing(null); setDeleteReason(''); setNotice(null) } }}
        >
          <div className="sl-card w-full max-w-md p-6" onClick={(e) => e.stopPropagation()}>
            <h3 className="text-[18px] font-bold tracking-tight text-danger">
              {lang === 'zh' ? '确认删除房源' : 'Delete listing'}
            </h3>
            <div className="mt-2 rounded-lg bg-surface-chip px-4 py-3">
              <div className="text-[14px] font-bold">{deletingListing.address}{deletingListing.unit ? `, ${deletingListing.unit}` : ''}</div>
              <div className="mt-0.5 font-mono text-[11.5px] text-body-3">${deletingListing.monthly_rent?.toLocaleString()}/mo · {deletingListing.city}</div>
            </div>
            <p className="mt-4 text-[13px] font-medium text-body-2">
              {lang === 'zh' ? '请选择删除原因：' : 'Please select a reason:'}
            </p>
            <div className="mt-2 space-y-1.5">
              {DELETE_REASONS.map((r) => (
                <label key={r} className="flex cursor-pointer items-center gap-2.5 rounded-lg border border-line-divider px-3.5 py-2.5 text-[13px] transition hover:border-brand has-[:checked]:border-brand has-[:checked]:bg-brand/5">
                  <input type="radio" name="delete-reason" value={r} checked={deleteReason === r} onChange={() => setDeleteReason(r)} className="h-3.5 w-3.5 accent-brand" />
                  {r}
                </label>
              ))}
            </div>
            {noticeLine && <div className="mt-4">{noticeLine}</div>}
            <div className="mt-5 flex gap-3">
              <button
                onClick={() => { setDeletingListing(null); setDeleteReason(''); setNotice(null) }}
                disabled={deleteLoading}
                className="sl-btn-secondary flex-1 !py-2.5"
              >
                {lang === 'zh' ? '取消' : 'Cancel'}
              </button>
              <button
                onClick={handleDeleteListing}
                disabled={!deleteReason || deleteLoading}
                className="flex-1 rounded-xl bg-danger py-2.5 text-[13.5px] font-semibold text-white transition hover:opacity-90 disabled:opacity-40"
              >
                {deleteLoading ? '…' : lang === 'zh' ? '确认删除' : 'Confirm delete'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Checkout banner */}
      {checkoutBanner && (
        <div className="fixed top-20 left-1/2 z-40 max-w-[calc(100vw-2rem)] -translate-x-1/2">
          <div
            className={
              'sl-card flex items-center gap-3 px-5 py-3 ' +
              (checkoutBanner === 'success'
                ? 'border-success/40'
                : checkoutBanner === 'cancel'
                  ? 'border-line-strong'
                  : 'border-warning/40')
            }
          >
            {checkoutBanner === 'pending' && (
              <>
                <div className="h-4 w-4 animate-spin rounded-full border-2 border-warning/40 border-t-warning" />
                <span className="text-[12.5px] text-body">{lang === 'zh' ? '收到付款 · 正在解锁 Pro…' : 'Payment received · unlocking Pro…'}</span>
              </>
            )}
            {checkoutBanner === 'success' && (
              <>
                <span className="text-success">✓</span>
                <span className="text-[12.5px] text-body">{lang === 'zh' ? '欢迎加入 Pro!' : 'Welcome to Pro!'}</span>
                <button onClick={() => setCheckoutBanner(null)} className="ml-2 font-mono text-[10px] text-body-3">
                  {lang === 'zh' ? '关闭' : 'Close'}
                </button>
              </>
            )}
            {checkoutBanner === 'cancel' && (
              <>
                <span className="text-body-3">✕</span>
                <span className="text-[12.5px] text-body">{lang === 'zh' ? '已取消支付 · 没有产生扣款' : 'Payment cancelled · no charge made'}</span>
                <button onClick={() => setCheckoutBanner(null)} className="ml-2 font-mono text-[10px] text-body-3">
                  {lang === 'zh' ? '关闭' : 'Close'}
                </button>
              </>
            )}
          </div>
        </div>
      )}
    </WorkspaceShell>
  )
}
