'use client'

// /landlord/become — the one place the landlord hat is granted on purpose
// (three-role test report 2026-09-24). Before, any landlord page called
// claim_landlord on load, so a tenant who opened the screening page or an
// agent who typed /landlord/agent silently became a landlord. Now the
// workspace sends signed-in accounts without the hat here, and this page
// says what the hat is, what it is not, and grants it only on a click.
import { Suspense, useState } from 'react'
import { useAgentListingsOpen } from '@/lib/agentListings/useOpen'
import Link from 'next/link'
import { useRouter, useSearchParams } from 'next/navigation'
import RailFrame from '@/components/workspace/RailFrame'
import { supabase } from '@/lib/supabase'
import { useAuth } from '@/lib/useAuth'
import { useHats, invalidateHats } from '@/lib/useHats'
import { useI18n } from '@/lib/i18n'
import { safeNext } from '@/lib/landlordHat'

function Become() {
  const { lang } = useI18n()
  const zh = lang === 'zh'
  const auth = useAuth()
  const hats = useHats()
  const router = useRouter()
  const params = useSearchParams()
  const next = safeNext(params?.get('next') ?? null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const signedIn = !!auth.user && !(auth.user as { is_anonymous?: boolean }).is_anonymous
  const myHome = hats.agent ? '/agent/agent' : '/tenant/agent'
  // 代客发布: open for this account? (false until the database answers — the page says the older, narrower thing first)
  const repOpen = useAgentListingsOpen(!!hats.agent)

  async function become() {
    setBusy(true); setErr(null)
    const { error } = await supabase.rpc('claim_landlord')
    if (error) { setErr(error.message); setBusy(false); return }
    invalidateHats()
    router.replace(next)
  }

  return (
    // 2026-12-13: the agent's rail entry 「自己的房源」 lands here until the hat is on, so the rail stays (RailFrame).
    <RailFrame>
      <main className="min-h-[calc(100vh-66px)] px-5 py-12" style={{ background: '#F3F8FC' }}>
        <div data-testid="become-landlord" className="sl-card mx-auto max-w-xl p-6 sm:p-9">
          <div className="font-mono text-[11px] font-bold uppercase tracking-eyebrowLg text-body-3">{zh ? '房东身份' : 'LANDLORD HAT'}</div>
          <h1 className="mt-2 text-[26px] font-bold tracking-tight">{hats.landlord ? (zh ? '你已经是房东' : 'You are already a landlord') : (zh ? '这里是房东工作台' : 'This is the landlord workspace')}</h1>
          {!signedIn ? (
            <>
              <p className="mt-3 text-[14px] leading-relaxed text-body-2">{zh ? '请先登录，再开通房东身份。' : 'Sign in first, then turn on the landlord hat.'}</p>
              <Link href={`/login?redirect=${encodeURIComponent('/landlord/become?next=' + next)}`} className="sl-btn-primary mt-6 inline-block">{zh ? '登录' : 'Sign in'}</Link>
            </>
          ) : hats.landlord ? (
            <Link href={next} className="sl-btn-primary mt-6 inline-block">{zh ? '进入房东工作台 →' : 'Go to the landlord workspace →'}</Link>
          ) : (
            <>
              <p className="mt-3 text-[14px] leading-relaxed text-body-2">
                {zh
                  ? '房源、申请人、筛查、租约、维修和财务都属于房东身份。你的账号目前是' + (hats.agent ? '经纪' : '租客') + '身份，所以没有直接打开。'
                  : 'Listings, applicants, screening, leases, repairs and finance belong to the landlord hat. Your account is currently a ' + (hats.agent ? 'agent' : 'tenant') + ', so the page did not open.'}
              </p>
              <ul className="mt-4 space-y-2 text-[13.5px] leading-relaxed text-body">
                <li>✓ {zh ? '如果你自己有房出租，可以在同一个账号上开通房东身份；租客与经纪身份不受影响，右上角菜单随时切换。' : 'If you rent out your own unit, turn on the landlord hat on this same account; your other hats stay, switch in the top-right menu.'}</li>
                {hats.agent && (repOpen
                  // 代客发布 (2026-12-08), where it is open for this account: a client's home is published from here too.
                  ? <li data-testid="become-represent">ⓘ {zh ? '代房东客户发布房源也在这里做：开通后，发布页上选「房东客户的房」，从客户簿里选这位房东。房源挂在你的账号下，房源页上写的是你的注册名和经纪公司（挂牌经纪），不是「房东」。申请、筛查、回复申请人和起草租约由你来做；租约由房东本人签字。为客户做租客筛查不需要这个身份。' : 'Publishing a landlord client’s home happens here too: once the hat is on, choose “A landlord client’s” on the publish page and pick the landlord from your client book. The listing sits on your account and the listing page names you — registered name and brokerage, as the listing agent — not “the landlord”. Applications, screening, replies and the lease draft are yours to do; the landlord signs the lease. Screening for a client does not need this hat.'}</li>
                  : <li>ⓘ {zh ? '经纪不能代替房东使用房东工作台：Stayloop 目前没有「代管房东账户」，替房东办事请由房东本人账号完成。经纪为客户做租客筛查不需要房东身份：RECO 注册核验通过后即可直接筛查——打开「租客筛查」，或从「客户」表里房东客户那一行点「发起筛查」。' : 'Agents cannot use the landlord workspace on a landlord’s behalf — Stayloop has no delegated landlord accounts; acting for a landlord happens in the landlord’s own account. Screening for a client needs no landlord hat: once your RECO registration is verified you screen directly — open Tenant screening, or use “Screen” on a landlord client’s row in Clients.'}</li>)}
                {hats.agent && <li>ⓘ {zh ? '你自己作为房东出租时，发布房源和提交申请前会提示你送达 TRESA s.32 注册人披露。' : 'When you rent out your own unit, you will be prompted to deliver the TRESA s.32 registrant disclosure before publishing or applying.'}</li>}
              </ul>
              {err && <p className="mt-4 text-[13px] text-red-700">{err}</p>}
              <div className="mt-6 flex flex-col gap-2 sm:flex-row">
                <button onClick={become} disabled={busy || hats.loading} className="sl-btn-primary flex-1">{busy ? '…' : hats.agent && repOpen ? (zh ? '开通（发布自己的或客户的房）' : 'Turn it on (my own unit or a client’s)') : (zh ? '开通房东身份（我有房出租）' : 'Turn on the landlord hat (I rent out a unit)')}</button>
                <Link href={myHome} className="sl-btn-secondary flex-1 text-center">{zh ? '回到我的工作台' : 'Back to my workspace'}</Link>
              </div>
            </>
          )}
        </div>
      </main>
    </RailFrame>
  )
}

export default function BecomeLandlordPage() {
  return <Suspense fallback={null}><Become /></Suspense>
}
