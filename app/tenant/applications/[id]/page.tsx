'use client'


// /tenant/applications/[id] — one application's own page (节点 2 · 清楚,
// 2026-09-26). The list had a tracker but nowhere to open; the applicant
// could not see what they had submitted, what the landlord had done, or
// what happens next (external review: 申请缺后续入口). Everything here comes
// from the tenant facts (the score-free applicant view); the score is never
// shown to the applicant.
import { use } from 'react'
import Link from 'next/link'
import WorkspaceShell from '@/components/WorkspaceShell'
import { useFacts } from '@/lib/facts/useFacts'
import { useT } from '@/lib/i18n'
import { applicationTrack, trackSummary, type TrackStep } from '@/lib/lifecycle/applicationTrack'
import { leaseStateDetail } from '@/lib/matters/states'
import ThreadPanel from '@/components/threads/ThreadPanel'
import MessageButton from '@/components/messages/MessageButton'
import { useRealtorListings } from '@/lib/messages/realtorListings'
import { effectiveProvince, rulesFor } from '@/lib/provinces'
import { useListedBy } from '@/lib/listings/useListedBy'
import { listerWord, representsLandlordNote } from '@/lib/listings/listedBy'

const OWNER: Record<string, { zh: string; en: string }> = {
  viewed: { zh: '房东', en: 'the landlord' },
  screened: { zh: '房东', en: 'the landlord' },
  decision: { zh: '房东', en: 'the landlord' },
  lease: { zh: '你', en: 'you' },
  tenancy: { zh: '你', en: 'you' },
}
const NEXT: Record<string, { zh: string; en: string }> = {
  viewed: { zh: '等房东打开你的申请。', en: 'Waiting for the landlord to open your application.' },
  screened: { zh: '房东已查看，通常接下来会发起筛查（你不会看到分数，只会看到进度）。', en: 'The landlord opened it; a screening usually follows (you see progress, never a score).' },
  decision: { zh: '筛查已发起，等房东做决定；决定会以邮件通知你。', en: 'Screening started; the decision arrives by e-mail.' },
  lease: { zh: '已录取。房东会把安省标准租约发到你的邮箱，凭链接签署。', en: 'Approved. The landlord sends the Ontario standard lease to your e-mail; sign by link.' },
  tenancy: { zh: '租约已签。接受邮件里的在管租约邀请，租金记录与报修就在站内。', en: 'Lease signed. Accept the emailed tenancy invitation to get the ledger and repairs in the app.' },
}

export default function TenantApplicationPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params)
  const { lang } = useT()
  const zh = lang === 'zh'
  const { facts, loading } = useFacts('tenant')
  const app = facts?.applications.find((a) => a.id === id) ?? null
  // A Realtor.ca import has no Stayloop landlord: no conversation offered on it (找得到人 2026-09-30).
  const realtor = useRealtorListings(app?.listing_id ? [app.listing_id] : [])
  const noLandlordAccount = !!app?.listing_id && (!realtor || realtor.has(app.listing_id))
  const lease = facts && app ? facts.leases.find((l) => l.application_id === app.id) ?? null : null
  const hh = facts && lease ? facts.households.find((h) => h.current_lease_id === lease.id) ?? null : null
  const joined = !!hh && !!facts && facts.members.includes(hh.id)
  const steps: TrackStep[] = app ? applicationTrack({ ...app, lease: lease ? { status: lease.status, sent_at: lease.sent_at ?? null, signed_at: lease.signed_at ?? null } : null, household: hh ? { id: hh.id, joined } : null }) : []
  const current = steps.find((s) => s.state === 'current') ?? null
  const summary = app ? trackSummary(steps, zh) : null
  const declined = app?.status === 'declined' || app?.status === 'rejected'
  // The listing's province, read from its address (the applicant view carries no province column).
  // Outside Ontario the page names no Ontario lease or statute (2026-10-02 · 「外省的要查外省的法规，
  // 不要用安省的法规和说法」): the province's own adverse-decision right, else its privacy-law access right.
  const rules = app ? rulesFor(effectiveProvince({ address: app.listing_address })) : null
  // 代客发布 (2026-12-08): a registered agent listed this home for the landlord. The applicant deals with
  // that agent, and the lease does not arrive as a Stayloop signing link — said here as on the listing page.
  const listers = useListedBy(app?.listing_id ? [app.listing_id] : [])
  const listedBy = app?.listing_id ? listers.get(app.listing_id) ?? null : null
  const who = listerWord(listedBy, zh)
  const REP_NEXT: Record<string, { zh: string; en: string }> = {
    viewed: { zh: '等挂牌经纪打开你的申请。', en: 'Waiting for the listing agent to open your application.' },
    screened: { zh: '挂牌经纪已查看，通常接下来会发起筛查（你不会看到分数，只会看到进度）。', en: 'The listing agent opened it; a screening usually follows (you see progress, never a score).' },
    lease: { zh: '已录取。挂牌经纪会和你联系签订租约；租约由房东本人签字，不在 Stayloop 上在线签署。', en: 'Approved. The listing agent will be in touch about the lease; the landlord signs it in person, not online on Stayloop.' },
  }
  const next = (key: string) => listedBy && REP_NEXT[key]
    ? (zh ? REP_NEXT[key].zh : REP_NEXT[key].en)
    : rules && key === 'lease'
    ? (zh ? '已录取。房东会和你联系签订租约。' : 'Approved. The landlord will be in touch about signing the lease.')
    : (zh ? NEXT[key].zh : NEXT[key].en)
  const ownerOf = (key: string) => listedBy && (key === 'viewed' || key === 'screened') ? { zh: '挂牌经纪', en: 'the listing agent' } : OWNER[key]
  const stepLabel = (st: TrackStep) => listedBy && st.key === 'viewed' ? { zh: '挂牌经纪已查看', en: 'Listing agent opened it' } : st.label
  return (
    <WorkspaceShell role="tenant" hideAside>
      <div className="mx-auto max-w-[760px]">
        <Link href="/tenant/applications" className="text-[13px] text-body-3 hover:underline">{zh ? '← 我的申请' : '← My applications'}</Link>
        {loading && !facts ? (
          <div className="mt-6 h-40 animate-pulse rounded-2xl bg-surface-muted" />
        ) : !app ? (
          <div className="mt-6 rounded-2xl border border-line-divider bg-white p-6 text-[14px]">{zh ? '没有找到这份申请，或它不是用你现在登录的邮箱提交的。' : 'This application was not found, or it was not submitted with the e-mail you are signed in with.'}</div>
        ) : (
          <>
            <div className="mt-3 font-mono text-[11px] font-bold uppercase tracking-eyebrowLg text-body-3">{zh ? '申请 · 详情' : 'APPLICATION'}</div>
            <h1 className="mt-1 text-[24px] font-extrabold tracking-tight">
              {app.listing_address ? `${app.listing_address}${app.listing_unit ? ` #${app.listing_unit}` : ''}` : (zh ? '申请' : 'Application')}
            </h1>
            <div className="mt-1 flex flex-wrap items-center gap-2 text-[12.5px] text-body-3">
              <span>{zh ? '提交 ' : 'Submitted '}{app.created_at.slice(0, 10)}</span>
              {app.move_in_date && <span>· {zh ? '期望入住 ' : 'move-in '}{app.move_in_date}</span>}
              {app.listing_active === false && <span className="rounded-full bg-surface-chip px-1.5 py-[1px] text-[10.5px] font-semibold">{zh ? '房源已下架' : 'Listing off market'}</span>}
              {app.listing_active !== false && app.listing_slug && <Link href={`/listings/${app.listing_slug}`} className="underline underline-offset-2">{zh ? '看房源 →' : 'Listing →'}</Link>}
              {summary && <span className={'ml-auto rounded-full px-2.5 py-[3px] text-[11px] font-bold ' + (summary.tone === 'ok' ? 'bg-success/10 text-success' : summary.tone === 'bad' ? 'bg-danger/10 text-danger' : 'bg-surface-chip text-body-3')}>{summary.text}</span>}
            </div>
            {/* 找得到人 2026-09-30: the way to reach this landlord, up front. Two-party
                conversation (applicant ↔ the listing's landlord), in the message centre. */}
            {listedBy && (
              <p className="mt-3 rounded-xl border border-line-divider bg-white px-4 py-2.5 text-[12.5px] leading-relaxed text-body-2" data-testid="application-represented-note">{representsLandlordNote(listedBy, zh)}</p>
            )}
            {!noLandlordAccount && <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2">
              <MessageButton target={{ kind: 'application', ref: app.id }} label={zh ? `发消息给${who}` : `Message ${who}`} zh={zh} variant="primary" testId="application-message-landlord" />
              <a href="#application-thread" className="text-[12.5px] font-semibold text-brand underline-offset-2 hover:underline">{zh ? '或在本页下方的对话里回复 ↓' : 'or reply in the conversation below ↓'}</a>
            </div>}

            <section className="mt-6 rounded-2xl border border-line-divider bg-white p-5" data-testid="application-detail-steps">
              <div className="font-mono text-[10.5px] font-bold uppercase tracking-eyebrowLg text-body-3">{zh ? '进度 · 谁在处理' : 'PROGRESS · WHO HAS IT'}</div>
              <ol className="mt-3 space-y-2">
                {steps.map((s) => (
                  <li key={s.key} className="flex items-start gap-3 text-[13.5px]">
                    <span className={'mt-[3px] flex h-4 w-4 flex-none items-center justify-center rounded-full text-[10px] ' + (s.state === 'done' ? 'bg-success text-white' : s.state === 'current' ? 'bg-brand text-white' : s.state === 'bad' ? 'bg-danger text-white' : 'border border-line-strong text-transparent')}>{s.state === 'done' ? '✓' : s.state === 'bad' ? '✕' : '·'}</span>
                    <span className={s.state === 'current' ? 'font-bold' : s.state === 'todo' ? 'text-body-3' : ''}>
                      {zh ? stepLabel(s).zh : stepLabel(s).en}
                      {s.when && <span className="ml-2 font-mono text-[11px] text-body-3">{s.when}</span>}
                      {s.state === 'current' && ownerOf(s.key) && <span className="ml-2 rounded-full bg-brand/10 px-2 py-[1px] text-[11px] font-bold text-brand">{zh ? `轮到${ownerOf(s.key).zh}` : `with ${ownerOf(s.key).en}`}</span>}
                    </span>
                  </li>
                ))}
              </ol>
              {current && NEXT[current.key] && (
                <p className="mt-3 rounded-xl bg-surface-chip px-3 py-2 text-[13px] text-body-2" data-testid="application-next-step">
                  <b>{zh ? '下一步：' : 'Next: '}</b>{next(current.key)}
                </p>
              )}
              {declined && (
                <p className="mt-3 rounded-xl bg-danger/5 px-3 py-2 text-[13px] text-body-2">
                  {zh ? '这份申请未被录取。' : 'This application was not accepted.'}{app.decision_reason ? ` ${zh ? '房东给出的说明：' : 'The landlord’s note: '}“${app.decision_reason}”` : ''}
                  {' '}{rules
                    ? (zh ? (rules.adverseDecision ?? rules.privacyLaw.access).zh : (rules.adverseDecision ?? rules.privacyLaw.access).en)
                    : zh ? '你有权在 60 天内索取所依据信息的性质与来源（《消费者报告法》s.10(7)）；申请时提供的材料不会被用于其他目的。' : 'Within 60 days you may ask for the nature and source of the information relied on (Consumer Reporting Act s.10(7)).'}
                </p>
              )}
            </section>

            <section className="mt-4 grid gap-4 sm:grid-cols-2">
              <div className="rounded-2xl border border-line-divider bg-white p-5">
                <div className="font-mono text-[10.5px] font-bold uppercase tracking-eyebrowLg text-body-3">{zh ? '材料' : 'MATERIALS'}</div>
                <div className="mt-2 text-[22px] font-extrabold">{app.files_count ?? 0}<span className="ml-1 text-[13px] font-semibold text-body-3">{zh ? '份已提交' : 'submitted'}</span></div>
                <p className="mt-1 text-[12.5px] text-body-3">{listedBy
                  ? (zh ? '材料只有这套房的挂牌经纪能在 Stayloop 上查看，每次查看都留痕。要补充材料，在下方与挂牌经纪的对话里说明并附上文件。' : 'Only this home’s listing agent can open them on Stayloop, and every view is logged. To add documents, attach them in the conversation with the listing agent below.')
                  : zh ? '材料只有该房源的房东能查看，每次查看都留痕。要补充材料，在下方与房东的对话里说明并附上文件。' : 'Only this listing’s landlord can open them, and every view is logged. To add documents, attach them in the conversation with the landlord below.'}</p>
              </div>
              <div className="rounded-2xl border border-line-divider bg-white p-5">
                <div className="font-mono text-[10.5px] font-bold uppercase tracking-eyebrowLg text-body-3">{zh ? '租约与在管租约' : 'LEASE & TENANCY'}</div>
                {lease ? (
                  <>
                    <div className="mt-2 text-[14px] font-semibold">{leaseStateDetail(lease, zh)}</div>
                    <div className="mt-2 flex flex-wrap gap-3 text-[12.5px]">
                      {lease.status === 'sent' && <Link href="/tenant/lease" className="font-semibold text-brand underline underline-offset-2">{zh ? '去签署 →' : 'Sign →'}</Link>}
                      {hh && <Link href={`/h/${hh.id}`} className="font-semibold text-brand underline underline-offset-2">{joined ? (zh ? '打开在管租约 →' : 'Open the tenancy →') : (zh ? '接受在管租约邀请 →' : 'Accept the invitation →')}</Link>}
                    </div>
                  </>
                ) : (
                  <p className="mt-2 text-[12.5px] text-body-3">{listedBy
                    ? (zh ? '录取后挂牌经纪会和你联系签订租约。这份租约由房东本人签字，不在 Stayloop 上在线签署。' : 'After approval the listing agent will be in touch about the lease. The landlord signs it in person; it is not signed online on Stayloop.')
                    : zh ? '录取后房东会从这份申请起草租约，进度会显示在这里。' : 'After approval the landlord drafts the lease from this application; it shows up here.'}</p>
                )}
              </div>
            </section>
            {noLandlordAccount ? (
              <p className="mt-4 rounded-2xl border border-line-divider bg-white p-5 text-[12.5px] text-body-3" data-testid="application-realtor-note">{zh ? '这套房源来自 Realtor.ca，在 Stayloop 上没有房东账号，所以这里没有对话；请联系房源页上的挂牌经纪。' : 'This listing comes from Realtor.ca and has no landlord account on Stayloop, so there is no conversation here; contact the listing brokerage shown on the listing page.'}</p>
            ) : <section id="application-thread" className="mt-4 scroll-mt-24 rounded-2xl border border-line-divider bg-white p-5" data-testid="application-thread">
              <div className="font-mono text-[10.5px] font-bold uppercase tracking-eyebrowLg text-body-3">{listedBy ? (zh ? '与挂牌经纪的对话' : 'THREAD WITH THE LISTING AGENT') : zh ? '与房东的对话' : 'THREAD WITH THE LANDLORD'}</div>
              <p className="mt-1 text-[12.5px] text-body-3">{listedBy ? (zh ? '补充材料、问进度都在这里；决定通知会留一份副本（正式通知以邮件为准）。' : 'Ask about progress or add context here; a copy of any decision notice lands here (the email is the notice).') : zh ? '补充材料、问进度都在这里；房东发出的决定通知会留一份副本（正式通知以邮件为准）。' : 'Ask about progress or add context here; a copy of any decision notice lands here (the email is the notice).'}</p>
              <div className="mt-3"><ThreadPanel kind="application" refId={app.id} viewer="tenant" zh={zh} title={zh ? '申请对话' : 'Application thread'} landlordIsAgent={!!listedBy} /></div>
            </section>}
            <p className="mt-4 text-[11.5px] text-body-3">{listedBy ? (zh ? '「挂牌经纪已查看」「筛查已发起」来自挂牌经纪的真实操作；筛查结果由挂牌经纪交给房东，你不会看到分数，决定以邮件通知为准。' : '"Listing agent opened it" and "screening started" reflect the listing agent’s real actions; the agent passes the screening result to the landlord, you never see a score, and the decision arrives by e-mail.') : zh ? '「房东已查看」「筛查已发起」来自房东的真实操作；筛查结果只有房东能看到，决定以邮件通知为准。' : '"Landlord opened it" and "screening started" reflect the landlord’s real actions; only the landlord sees the screening result; the decision arrives by e-mail.'}</p>
          </>
        )}
      </div>
    </WorkspaceShell>
  )
}
