'use client'

// Stayloop back-office · listing verification queue.
// Access: members of admin_users only. The client-side gate is UX — the real
// enforcement is RLS (listings_admin_read / listings_admin_update policies).
import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import Header from '@/components/Header'
import { VerificationBadge } from '@/components/ListingBadges'
import { supabase } from '@/lib/supabase'
import { useAuth } from '@/lib/useAuth'
import { useT } from '@/lib/i18n'
import { notifyAdminPendingChanged } from '@/lib/admin/useAdminPending'
import { hasUsablePhotos } from '@/lib/listingVisibility'
import RealtorFreshnessCard from '@/components/admin/RealtorFreshnessCard'

type Row = {
  id: string
  slug: string | null
  address: string
  unit: string | null
  city: string | null
  neighborhood: string | null
  monthly_rent: number | null
  bedrooms: number | null
  property_type: string | null
  source: string | null
  verification_status: string | null
  images: string[] | null
  mls_number: string | null
  created_at: string
  landlord_id: string
  /** 代客发布: the agent's declaration behind this listing, when an agent published it for a landlord client */
  representation_id: string | null
}

/** 代客发布 (2026-12-08): what the agent declared — shown to the reviewer next to the listing it is attached to. */
type Declaration = { id: string; address: string; unit: string | null; client_name: string; agreement_at: string; agreement_expires_at: string; agent_legal_name: string; reco_number: string | null; brokerage_name: string; created_at: string }
const sameAddress = (a: string, b: string) => a.trim().toLowerCase().replace(/\s+/g, ' ') === b.trim().toLowerCase().replace(/\s+/g, ' ')

export default function AdminVerifyPage() {
  const { lang } = useT()
  const zh = lang === 'zh'
  const auth = useAuth()
  const [adminRole, setAdminRole] = useState<string | null | 'loading'>('loading')
  const [rows, setRows] = useState<Row[]>([])
  const [tab, setTab] = useState<'pending' | 'all'>('pending')
  const [busy, setBusy] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    if (auth.loading) return
    if (!auth.user) { setAdminRole(null); return }
    supabase
      .from('admin_users')
      .select('role')
      .eq('user_id', auth.user.id)
      .maybeSingle()
      .then(({ data }) => setAdminRole(data?.role ?? null))
  }, [auth.loading, auth.user])

  const [decls, setDecls] = useState<Map<string, Declaration>>(new Map())
  const load = useCallback(async () => {
    setLoading(true)
    let q = supabase
      .from('listings')
      .select('id,slug,address,unit,city,neighborhood,monthly_rent,bedrooms,property_type,source,verification_status,images,mls_number,created_at,landlord_id,representation_id')
      .order('created_at', { ascending: false })
      .limit(100)
    if (tab === 'pending') q = q.eq('verification_status', 'pending')
    const { data } = await q
    setRows((data || []) as Row[])
    // The declarations behind represented listings (admins may read them all: RLS on listing_representations).
    const repIds = ((data || []) as Row[]).map((r) => r.representation_id).filter((x): x is string => !!x)
    if (repIds.length) {
      const { data: reps } = await supabase.from('listing_representations')
        .select('id, address, unit, client_name, agreement_at, agreement_expires_at, agent_legal_name, reco_number, brokerage_name, created_at').in('id', repIds)
      setDecls(new Map(((reps ?? []) as Declaration[]).map((d) => [d.id, d])))
    } else setDecls(new Map())
    setLoading(false)
  }, [tab])

  useEffect(() => {
    if (adminRole && adminRole !== 'loading') load()
  }, [adminRole, load])

  const decide = async (id: string, status: 'verified' | 'rejected') => {
    setBusy(id)
    // Approve what was reviewed: pin the facts shown in this row, so an edit
    // made after the queue loaded is not verified unseen (review 2026-09-19).
    const row = rows.find((r) => r.id === id)
    let q = supabase
      .from('listings')
      .update({ verification_status: status, verified_at: status === 'verified' ? new Date().toISOString() : null })
      .eq('id', id)
    if (row && status === 'verified') {
      q = q.eq('address', row.address).eq('monthly_rent', row.monthly_rent)
    }
    const { data: hit, error } = await q.select('id')
    if (!error && !(hit ?? []).length) alert('该房源在你打开页面后被修改过，已重新加载。/ This listing changed after you loaded it — reloaded.')
    if (!error) { await load(); notifyAdminPendingChanged() }
    setBusy(null)
  }

  if (auth.loading || adminRole === 'loading') {
    return (
      <Shell>
        <div className="flex min-h-[50vh] items-center justify-center text-body-3">{zh ? '加载中…' : 'Loading…'}</div>
      </Shell>
    )
  }

  if (!auth.user || !adminRole) {
    return (
      <Shell>
        <div className="mx-auto max-w-[520px] py-24 text-center">
          <div className="font-mono text-[11px] font-bold uppercase tracking-eyebrowLg text-body-3">STAYLOOP ADMIN</div>
          <h1 className="mt-3 text-[26px] font-extrabold tracking-tight">{zh ? '无访问权限' : 'No access'}</h1>
          <p className="mt-3 text-[14px] text-body-2">
            {!auth.user
              ? (zh ? '请先登录,并使用属于 Stayloop 管理组的账号。' : 'Sign in with a Stayloop admin-group account first.')
              : (zh ? '这个账号不在 Stayloop 后台管理组里。' : 'This account is not in the Stayloop admin group.')}
          </p>
          <Link href={auth.user ? '/' : '/login?redirect=/admin/verify'} className="sl-btn-primary mt-6">
            {auth.user ? (zh ? '返回首页' : 'Back home') : (zh ? '去登录' : 'Sign in')}
          </Link>
        </div>
      </Shell>
    )
  }


  return (
    <Shell>
      <div className="mx-auto max-w-[1100px] px-5 py-10 sm:px-7">
        <Link href="/admin" className="font-mono text-[11px] font-bold uppercase tracking-eyebrow text-body-3 hover:text-brand">
          ← STAYLOOP ADMIN
        </Link>
        <div className="mt-2 font-mono text-[11px] font-bold uppercase tracking-eyebrowLg text-brand">
          {adminRole === 'superadmin' ? 'SUPERADMIN' : 'ADMIN'}
        </div>
        <h1 className="mt-2 text-[30px] font-extrabold tracking-tight">{zh ? '房源验证' : 'Listing verification'}</h1>
        <p className="mt-2 text-[13.5px] text-body-2">
          {zh
            ? '房东发布的房源需人工验证后才公开展示并获得 VERIFIED 标。此前导入的 Realtor.ca 房源已于 2026-10-13 归档,不再读取 Realtor.ca。'
            : 'Landlord-published listings go public with a VERIFIED badge only after review. Imported Realtor.ca rows were archived on 2026-10-13; Realtor.ca is no longer read.'}
        </p>

        <RealtorFreshnessCard zh={zh} />

        <div className="mt-6 flex gap-2">
          {(['pending', 'all'] as const).map((k) => (
            <button
              key={k}
              onClick={() => setTab(k)}
              className={`rounded-lg px-4 py-2 text-[13px] font-bold transition ${
                tab === k ? 'bg-ink text-white' : 'border border-line-strong bg-white text-body-2'
              }`}
            >
              {k === 'pending' ? (zh ? `待审核${tab === 'pending' ? ` · ${rows.length}` : ''}` : 'Pending') : (zh ? '全部' : 'All')}
            </button>
          ))}
        </div>

        {loading ? (
          <div className="py-16 text-center text-body-3">{zh ? '加载中…' : 'Loading…'}</div>
        ) : rows.length === 0 ? (
          <div className="sl-card mt-6 p-10 text-center text-[14px] text-body-3">
            {tab === 'pending' ? (zh ? '没有待审核的房源 🎉' : 'Queue is clear 🎉') : (zh ? '暂无房源' : 'No listings')}
          </div>
        ) : (
          <div className="mt-6 space-y-3">
            {rows.map((r) => (
              <div key={r.id} className="sl-card flex flex-wrap items-center gap-4 p-4">
                <div
                  className="h-16 w-24 flex-shrink-0 rounded-lg bg-surface-chip"
                  style={
                    Array.isArray(r.images) && r.images[0]
                      ? { backgroundImage: `url(${r.images[0]})`, backgroundSize: 'cover', backgroundPosition: 'center' }
                      : undefined
                  }
                />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[14.5px] font-bold">{r.address}{r.unit ? ` · ${r.unit}` : ''}</span>
                    <VerificationBadge listing={r} variant="admin-row" />
                    {!hasUsablePhotos(r.images) && (
                      <span className="rounded px-1.5 py-0.5 font-mono text-[9.5px] font-bold text-white" style={{ background: '#DC2626' }}>{zh ? '无照片 · 不可通过' : 'NO PHOTOS · CANNOT APPROVE'}</span>
                    )}
                    <span
                      className="rounded px-1.5 py-0.5 font-mono text-[9.5px] font-bold text-white"
                      style={{ background: r.verification_status === 'verified' ? '#047857' : r.verification_status === 'rejected' ? '#DC2626' : '#A16207' }}
                    >
                      {(r.verification_status || 'pending').toUpperCase()}
                    </span>
                  </div>
                  <div className="mt-0.5 font-mono text-[11.5px] text-body-3">
                    ${r.monthly_rent?.toLocaleString() ?? '—'}/mo · {r.bedrooms ?? '—'}B · {r.property_type || '—'} · {[r.neighborhood, r.city].filter(Boolean).join(', ')}
                    {r.mls_number ? ` · MLS ${r.mls_number}` : ''} · {new Date(r.created_at).toLocaleDateString()}
                  </div>
                  {r.representation_id && (() => {
                    const d = decls.get(r.representation_id)
                    return (
                      <div className="mt-1.5 rounded-lg border border-agent/30 bg-white px-3 py-2 text-[12px] leading-relaxed text-body-2" data-testid="verify-representation">
                        <span className="mr-1.5 rounded-full bg-agent/10 px-2 py-[2px] text-[11px] font-semibold text-agent">{zh ? '代客发布' : 'Listed for a client'}</span>
                        {d ? (
                          <>
                            {zh ? '经纪 ' : 'Agent '}<b>{d.agent_legal_name}</b>{d.reco_number ? ` · RECO ${d.reco_number}` : ''} · <b>{d.brokerage_name}</b>
                            {' · '}{zh ? '房东客户 ' : 'landlord client '}{d.client_name}
                            {' · '}{zh ? '代理协议 ' : 'agreement '}{d.agreement_at} – {d.agreement_expires_at}
                            {' · '}{zh ? '声明的地址 ' : 'declared address '}{d.address}{d.unit ? ` · ${d.unit}` : ''}
                            {!sameAddress(d.address, r.address) && <span className="ml-1.5 font-semibold text-danger" data-testid="verify-representation-mismatch">{zh ? '与房源现在的地址不一致' : 'differs from the listing’s address now'}</span>}
                            <div className="mt-0.5 text-[11.5px] text-body-3">{zh ? '经纪自己声明：与这位房东签有有效的书面代理协议、业主已书面同意刊登。Stayloop 没有看过这两份文件。' : 'The agent’s own declaration: a written representation agreement in force, and the owner’s written consent to advertise. Stayloop has not seen either document.'}</div>
                          </>
                        ) : (zh ? '声明没有读到' : 'the declaration could not be read')}
                      </div>
                    )
                  })()}
                </div>
                <div className="flex items-center gap-2">
                  {r.slug && (
                    <Link href={`/listings/${r.slug}`} target="_blank" className="rounded-lg border border-line-strong bg-white px-3 py-2 text-[12.5px] font-semibold text-body-2 hover:border-brand hover:text-brand">
                      {zh ? '查看' : 'View'}
                    </Link>
                  )}
                  {r.verification_status !== 'verified' && (
                    <button
                      onClick={() => decide(r.id, 'verified')}
                      disabled={busy === r.id || !hasUsablePhotos(r.images)}
                      className="rounded-lg px-4 py-2 text-[12.5px] font-bold text-white disabled:opacity-50"
                      style={{ background: '#047857' }}
                    >
                      {busy === r.id ? '…' : (zh ? '通过 ✓' : 'Approve ✓')}
                    </button>
                  )}
                  {r.verification_status !== 'rejected' && (
                    <button
                      onClick={() => decide(r.id, 'rejected')}
                      disabled={busy === r.id}
                      className="rounded-lg border px-4 py-2 text-[12.5px] font-bold disabled:opacity-50"
                      style={{ borderColor: '#DC2626', color: '#DC2626' }}
                    >
                      {busy === r.id ? '…' : (zh ? '驳回' : 'Reject')}
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </Shell>
  )
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-screen bg-surface-nav text-body">
      <Header />
      {children}
    </div>
  )
}
