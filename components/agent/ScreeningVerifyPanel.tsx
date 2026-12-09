'use client'

// 「申请人本人核验」 on the screening card (对话里做租客筛查 · 第二期, 2026-12-08).
//
// Once a report is out, the person can send the applicant ONE link; the applicant opens it, consents,
// and does each step — identity, bank statements, credit — or skips it. That is the screening page's
// VerificationCard, here on the card in the conversation, calling the same endpoint as the same person
// (lib/screening/chatVerify.ts). Three states:
//
//   no access   the account has no Pro, the screening is not unlocked and there is no prepaid credit:
//               the one-time unlock (the landlord pays, in Stripe, and comes back to this conversation),
//               or the way to Pro. An agent-only account has no landlord record to pay from and is told so
//   may create  one button. A prepaid credit is spent by creating the link, and the card says so first
//   link        the three steps' status, the link itself, copy / share / e-mail, refresh
//
// Every action is the person's own click. The conversation model cannot press anything here and is
// never given the link or the address typed into the e-mail field. The e-mail goes out from the
// endpoint, under its own limit (ten an hour per account), to the one address in the field.
import { useCallback, useEffect, useId, useRef, useState } from 'react'
import Link from 'next/link'
import {
  NO_ACCESS, PRO_PRICE_LABEL, UNLOCK_PRICE_LABEL, VERIFY_STEP_KEYS, cameBackFromUnlock, createVerifyLink, isMailAddress, readVerifyState,
  settleUnlockReturn, startUnlock, verifyStatusText, verifyStatusTone, verifyStepLabel, verifyUrl, waitForUnlock, type VerifyAccess, type VerifyLink,
} from '@/lib/screening/chatVerify'

type Busy = null | 'create' | 'mail' | 'unlock' | 'refresh'
type Notice = { tone: 'ok' | 'warn'; text: string } | null

const BTN = 'inline-flex min-h-[36px] items-center justify-center rounded-lg border border-line-divider bg-white px-3 text-[12.5px] font-semibold text-body transition hover:border-brand disabled:opacity-50'
const PRIMARY = 'inline-flex min-h-[38px] items-center justify-center rounded-lg px-3.5 text-[13px] font-bold text-white transition hover:brightness-95 disabled:opacity-50'

export default function ScreeningVerifyPanel({ uid, screeningId, role, applicantName, zh }: {
  uid: string
  screeningId: string
  role: 'landlord' | 'agent'
  /** the name on the report, for the greeting line of the e-mail — the endpoint falls back to the screening's own */
  applicantName?: string | null
  zh: boolean
}) {
  const fid = useId()
  const [loaded, setLoaded] = useState(false)
  const [access, setAccess] = useState<VerifyAccess>(NO_ACCESS)
  const [link, setLink] = useState<VerifyLink | null>(null)
  const [delegatedTo, setDelegatedTo] = useState<string | null>(null)
  const [email, setEmail] = useState('')
  const typed = useRef(false)
  const [busy, setBusy] = useState<Busy>(null)
  const [notice, setNotice] = useState<Notice>(null)
  /** the server said no Pro access on an action the card thought was allowed (a trial that just ended) */
  const [refused, setRefused] = useState(false)
  /** back from the checkout: waiting for the payment to show on the screening */
  const [confirming, setConfirming] = useState(false)
  /** the wait ended without the payment showing: the card offers to look again (and the unlock, still) */
  const [unconfirmed, setUnconfirmed] = useState(false)
  const [needsLandlord, setNeedsLandlord] = useState(false)
  const [copied, setCopied] = useState(false)
  // the share sheet exists on phones; decided after mount
  const [canShare, setCanShare] = useState(false)
  const alive = useRef(true)
  const lastRead = useRef(0)

  const load = useCallback(async () => {
    lastRead.current = Date.now()
    try {
      const s = await readVerifyState(uid, screeningId)
      if (!alive.current) return s
      setAccess(s.access); setLink(s.link); setDelegatedTo(s.delegatedTo)
      // what the person typed is never replaced by what was read
      if (s.email && !typed.current) setEmail(s.email)
      setLoaded(true)
      return s
    } catch {
      if (alive.current) setLoaded(true)
      return null
    }
  }, [uid, screeningId])

  useEffect(() => {
    alive.current = true
    setCanShare(typeof navigator !== 'undefined' && typeof navigator.share === 'function')
    void (async () => {
      const s = await load()
      if (!alive.current || !cameBackFromUnlock(screeningId)) return
      // Stripe sent the person back here: the webhook stamps the screening, usually before the redirect lands
      if (s?.access.can) { settleUnlockReturn(screeningId); setNotice({ tone: 'ok', text: zh ? '付款已收到，这份筛查已解锁。' : 'Payment received: this screening is unlocked.' }); return }
      setConfirming(true)
      const paid = await waitForUnlock(screeningId, 15, 2000, () => alive.current)
      if (!alive.current) return
      settleUnlockReturn(screeningId)
      setConfirming(false)
      if (paid) { await load(); if (alive.current) setNotice({ tone: 'ok', text: zh ? '付款已收到，这份筛查已解锁。' : 'Payment received: this screening is unlocked.' }) }
      else { setUnconfirmed(true); setNotice({ tone: 'warn', text: zh ? '还没有确认到这笔付款。如果已经付了，通常一两分钟内到账，点「再检查一次」；没有付成就不会扣款。' : 'The payment has not shown up yet. If you paid, it usually arrives within a minute or two: press “Check again”. If the payment did not go through, nothing was charged.' }) }
    })()
    return () => { alive.current = false }
    // one read per screening; `zh` only words the notice
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [load, screeningId])

  // the applicant works through the link elsewhere: look again when the person comes back to this tab
  useEffect(() => {
    const onShow = () => { if (document.visibilityState === 'visible' && Date.now() - lastRead.current > 15_000) void load() }
    document.addEventListener('visibilitychange', onShow)
    return () => document.removeEventListener('visibilitychange', onShow)
  }, [load])

  const create = async (send: boolean) => {
    if (busy) return
    if (send && !isMailAddress(email)) return
    setBusy(send ? 'mail' : 'create'); setNotice(null)
    const r = await createVerifyLink({ screeningId, tenantName: applicantName, email: isMailAddress(email) ? email : null, send })
    if (!alive.current) return
    if (r.ok) {
      setRefused(false)
      await load()
      if (!alive.current) return
      if (send) {
        // the endpoint checks access on every call: with no plan and the screening not yet unlocked, this one spent a credit
        const spent = r.via === 'credit' ? (zh ? '用掉了 1 个预付的解锁额度，这份筛查已解锁。' : ' One prepaid unlock was used: this screening is now unlocked.') : ''
        setNotice(r.emailed
          ? { tone: 'ok', text: (zh ? `已发到 ${email.trim()}。请提醒申请人看收件箱和垃圾邮件。` : `Sent to ${email.trim()}. Ask the applicant to check their inbox and spam folder.`) + spent }
          : { tone: 'warn', text: (zh ? '邮件没有发出去。链接仍然有效，请复制后自己发给申请人。' : 'The e-mail could not be sent. The link is still valid: copy it and send it yourself.') + spent })
      } else if (r.via === 'credit') {
        setNotice({ tone: 'ok', text: zh ? '用掉了 1 个预付的解锁额度，这份筛查已解锁。' : 'One prepaid unlock was used: this screening is now unlocked.' })
      }
    } else if (r.code === 'locked') { setRefused(true); await load() }
    else if (r.code === 'rate') setNotice({ tone: 'warn', text: zh ? '这一小时发出的核验邮件已到上限。链接仍然有效，请复制后自己发给申请人。' : 'This hour’s verification e-mails are used up. The link is still valid: copy it and send it yourself.' })
    else if (r.code === 'role') setNotice({ tone: 'warn', text: zh ? '这个账号现在不能发核验链接：筛查只给房东，或 RECO 注册有效的经纪。' : 'This account cannot send a verification link right now: screening is for landlords and for agents whose RECO registration is live.' })
    else if (r.code === 'signin') setNotice({ tone: 'warn', text: zh ? '登录已过期，请重新登录后再试。' : 'Your session has expired. Please sign in again and retry.' })
    else setNotice({ tone: 'warn', text: zh ? '没有做成，请稍后再试；也可以到完整报告里发。' : 'That did not go through. Please try again shortly, or send it from the full report.' })
    if (alive.current) setBusy(null)
  }

  const unlock = async () => {
    if (busy) return
    setBusy('unlock'); setNotice(null)
    const r = await startUnlock({ screeningId, role })
    if (!alive.current) return
    if (r.ok) { window.location.href = r.url; return }
    if (r.code === 'landlord_required') setNeedsLandlord(true)
    else if (r.code === 'already') { setRefused(false); await load() }
    else if (r.code === 'signin') setNotice({ tone: 'warn', text: zh ? '登录已过期，请重新登录后再试。' : 'Your session has expired. Please sign in again and retry.' })
    else setNotice({ tone: 'warn', text: zh ? '没有打开付款页，请稍后再试；也可以到完整报告里解锁。' : 'The checkout did not open. Please try again shortly, or unlock from the full report.' })
    if (alive.current) setBusy(null)
  }

  const refresh = async () => {
    if (busy) return
    setBusy('refresh')
    const s = await load()
    if (!alive.current) return
    // looked again after a checkout whose payment had not shown: say which way it went
    if (unconfirmed && s) {
      if (s.access.can) { setUnconfirmed(false); setNotice({ tone: 'ok', text: zh ? '付款已收到，这份筛查已解锁。' : 'Payment received: this screening is unlocked.' }) }
      else setNotice({ tone: 'warn', text: zh ? '还是没有确认到这笔付款。没有付成就不会扣款；已经付了的话，稍后再检查一次。' : 'Still no sign of the payment. Nothing is charged for a payment that did not go through; if you did pay, check again a little later.' })
    }
    setBusy(null)
  }

  const live = link && !link.spent ? link : null
  const url = live ? verifyUrl(live.token) : null
  const locked = !live && (!access.can || refused)
  const noLandlord = needsLandlord || (locked && !access.landlord)
  const mailOk = isMailAddress(email)

  return (
    <section className="mt-3 rounded-xl border border-line-divider bg-[#F8FAFC] p-3" data-testid="screening-chat-verify" data-state={!loaded ? 'loading' : live ? 'link' : locked ? 'locked' : 'create'} aria-label={zh ? '申请人本人核验' : 'Applicant verification'}>
      <div className="text-[13px] font-bold text-ink">{zh ? '申请人本人核验' : 'Applicant verification'}</div>
      <p className="mt-1 text-[12px] leading-relaxed text-body-3">
        {zh
          ? '给申请人一条链接，由他本人打开、逐项授权（身份 / 银行流水 / 信用），每一项都可以跳过。做完的项会记到这份筛查的报告里。开通了哪几项，以核验页上显示的为准。'
          : 'Send the applicant one link. They open it themselves and authorise each step (ID / bank statements / credit), and may skip any of them. What they complete is recorded on this screening’s report. Which steps are offered is whatever the verification page shows.'}
      </p>

      {!loaded && <p className="mt-2 text-[12px] text-body-3" role="status">{zh ? '正在读取…' : 'Loading…'}</p>}

      {loaded && confirming && (
        <p className="mt-2 flex items-center gap-2 text-[12.5px] text-body-2" role="status" data-testid="screening-chat-verify-confirming">
          <span className="inline-block h-3.5 w-3.5 animate-spin rounded-full border-2 border-[#00ACE4] border-t-transparent" aria-hidden />
          {zh ? '付款页已返回，正在确认这笔付款…' : 'Back from the checkout: confirming the payment…'}
        </p>
      )}

      {loaded && !confirming && locked && (
        <div className="mt-2" data-testid="screening-chat-verify-locked">
          {noLandlord ? (
            <>
              <p className="text-[12.5px] leading-relaxed text-ink">
                {zh
                  ? '发核验链接需要 Pro，或单次解锁这份筛查。单次解锁要用房东身份付款：先在这个账号上开通房东身份（点了按钮才开通），再回到这里解锁。'
                  : 'A verification link needs Pro, or a one-time unlock of this screening. The unlock is paid from a landlord profile: open one on this account first (nothing is opened until you press the button there), then come back here to unlock.'}
              </p>
              <Link href={`/landlord/become?next=${encodeURIComponent(`/${role}/agent`)}`} className={`${BTN} mt-2`} data-testid="screening-chat-verify-become">{zh ? '看怎么开通房东身份 →' : 'See how to open a landlord profile →'}</Link>
            </>
          ) : (
            <>
              <p className="text-[12.5px] leading-relaxed text-ink">
                {zh
                  ? `发核验链接需要 Pro，或单次解锁这份筛查（${UNLOCK_PRICE_LABEL}，一次付清，只管这一份）。费用由你承担，不能向申请人收取（RTA s.134）。`
                  : `A verification link needs Pro, or a one-time unlock of this screening (${UNLOCK_PRICE_LABEL}, paid once, for this screening only). The cost is yours: it may not be charged to the applicant (RTA s.134).`}
              </p>
              <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-2">
                <button type="button" onClick={unlock} disabled={!!busy} className={PRIMARY} style={{ background: '#00ACE4' }} data-testid="screening-chat-verify-unlock">
                  {busy === 'unlock' ? (zh ? '正在打开付款页…' : 'Opening the checkout…') : (zh ? `解锁这份筛查 · ${UNLOCK_PRICE_LABEL}` : `Unlock this screening · ${UNLOCK_PRICE_LABEL}`)}
                </button>
                <Link href="/pricing" className="text-[12.5px] font-semibold text-brand underline-offset-2 hover:underline" data-testid="screening-chat-verify-pro">{zh ? `看 Pro（${PRO_PRICE_LABEL}/月，不限次数）→` : `See Pro (${PRO_PRICE_LABEL}/mo, unlimited) →`}</Link>
              </div>
              {unconfirmed && (
                <button type="button" className={`${BTN} mt-2`} onClick={refresh} disabled={!!busy} data-testid="screening-chat-verify-recheck">
                  {busy === 'refresh' ? (zh ? '正在检查…' : 'Checking…') : (zh ? '再检查一次' : 'Check again')}
                </button>
              )}
              <p className="mt-2 text-[11.5px] leading-relaxed text-body-3">{zh ? '付款在 Stripe 完成，付完回到这段对话。' : 'Payment is made on Stripe; afterwards you come back to this conversation.'}</p>
            </>
          )}
        </div>
      )}

      {loaded && !confirming && !locked && !live && (
        <div className="mt-2" data-testid="screening-chat-verify-create">
          {link?.spent && (
            <p className="mb-2 text-[12.5px] leading-relaxed text-body-2" data-testid="screening-chat-verify-spent">
              {link.spent === 'declined'
                ? (zh ? '申请人拒绝了上一次核验。要不要再发，由你和申请人商量后决定。' : 'The applicant declined the last verification. Whether to send another is for you and the applicant to settle.')
                : (zh ? '上一条链接已经过期（有效期 7 天）。' : 'The last link has expired (links last 7 days).')}
            </p>
          )}
          <button type="button" onClick={() => void create(false)} disabled={!!busy} className={PRIMARY} style={{ background: '#00ACE4' }} data-testid="screening-chat-verify-make">
            {busy === 'create' ? (zh ? '正在生成…' : 'Creating…') : link?.spent ? (zh ? '生成新的核验链接' : 'Create a new verification link') : (zh ? '生成核验链接' : 'Create the verification link')}
          </button>
          {access.via === 'credit' && (
            <p className="mt-2 text-[11.5px] leading-relaxed text-body-3" data-testid="screening-chat-verify-credit">
              {zh ? `会用掉 1 个预付的解锁额度（你还有 ${access.credits} 个），这份筛查随之解锁。` : `This uses one prepaid unlock (you have ${access.credits}); the screening is unlocked with it.`}
            </p>
          )}
          <p className="mt-2 text-[11.5px] leading-relaxed text-body-3">{zh ? '生成之后不会自动发给任何人：你来复制、分享，或填邮箱发出。' : 'Creating it sends nothing to anyone: you copy it, share it, or enter an address to e-mail it.'}</p>
        </div>
      )}

      {loaded && live && url && (
        <div className="mt-2" data-testid="screening-chat-verify-link">
          <div className="flex flex-wrap items-center gap-1.5" data-testid="screening-chat-verify-steps">
            {VERIFY_STEP_KEYS.map((k) => (
              <span key={k} className={`rounded-full px-2 py-[2px] text-[11.5px] font-semibold ${verifyStatusTone(live.steps[k].status)}`} data-step={k} data-status={live.steps[k].status || 'none'}>
                {verifyStepLabel(k, zh)} · {verifyStatusText(live.steps[k].status, zh)}{live.steps[k].sandbox ? (zh ? '（沙箱，不计入结论）' : ' (sandbox, not counted)') : ''}
              </span>
            ))}
            {live.status === 'complete' && <span className="text-[11.5px] font-semibold text-[#047857]">{zh ? '申请人已做完' : 'The applicant has finished'}</span>}
          </div>
          <div className="mt-2 break-all rounded-lg bg-white px-2.5 py-2 font-mono text-[11.5px] leading-relaxed text-body ring-1 ring-line-divider" data-testid="screening-chat-verify-url">{url}</div>
          <div className="mt-2 flex flex-wrap gap-2">
            <button type="button" className={BTN} data-testid="screening-chat-verify-copy" onClick={async () => { try { await navigator.clipboard.writeText(url); setCopied(true); setTimeout(() => { if (alive.current) setCopied(false) }, 1600) } catch { /* no clipboard: the link is on screen to select */ } }}>
              {copied ? (zh ? '已复制' : 'Copied') : (zh ? '复制链接' : 'Copy link')}
            </button>
            {canShare && (
              <button type="button" className={BTN} data-testid="screening-chat-verify-share" onClick={() => { void navigator.share({ title: 'Stayloop', text: zh ? '请打开这条链接完成租房申请核验' : 'Please open this link to complete your rental application verification', url }).catch(() => { /* dismissed */ }) }}>
                {zh ? '分享…' : 'Share…'}
              </button>
            )}
            <button type="button" className={BTN} onClick={refresh} disabled={!!busy} data-testid="screening-chat-verify-refresh">{busy === 'refresh' ? (zh ? '正在刷新…' : 'Refreshing…') : (zh ? '刷新状态' : 'Refresh')}</button>
          </div>
          <label htmlFor={`${fid}-mail`} className="mb-1 mt-3 block text-[12px] font-semibold text-body-2">{zh ? '用邮件发给申请人' : 'E-mail it to the applicant'}</label>
          <div className="flex flex-wrap gap-2">
            <input
              id={`${fid}-mail`} type="email" inputMode="email" autoComplete="off" value={email}
              onChange={(e) => { typed.current = true; setEmail(e.target.value) }}
              placeholder={zh ? '申请人的邮箱' : 'The applicant’s e-mail address'}
              className="min-w-0 flex-1 basis-[180px] rounded-lg border border-line-divider bg-white px-3 py-2 text-[14px] text-ink outline-none transition focus:border-brand"
              data-testid="screening-chat-verify-email"
            />
            <button type="button" className={BTN} onClick={() => void create(true)} disabled={!!busy || !mailOk} data-testid="screening-chat-verify-send">
              {busy === 'mail' ? (zh ? '正在发送…' : 'Sending…') : (zh ? '发送' : 'Send')}
            </button>
          </div>
          <p className="mt-2 text-[11.5px] leading-relaxed text-body-3">
            {zh
              ? `邮件由 Stayloop 发出，里面是这条链接和一段说明；只发到你填的这个地址。链接 7 天内有效（到 ${live.expiresAt.slice(0, 10)}）。`
              : `The e-mail is sent by Stayloop and holds this link and a short explanation; it goes only to the address you enter. The link is valid for 7 days (until ${live.expiresAt.slice(0, 10)}).`}
          </p>
          {access.via === 'credit' && !refused && (
            <p className="mt-2 text-[11.5px] leading-relaxed text-body-3" data-testid="screening-chat-verify-credit">
              {zh ? `这份筛查还没有解锁：用邮件发会用掉 1 个预付的解锁额度（你还有 ${access.credits} 个），这份筛查随之解锁。复制链接自己发不用。` : `This screening is not unlocked yet: e-mailing the link uses one prepaid unlock (you have ${access.credits}) and unlocks it. Copying the link and sending it yourself does not.`}
            </p>
          )}
          {refused && (
            <p className="mt-2 text-[12px] leading-relaxed text-amber-800" data-testid="screening-chat-verify-refused">
              {zh ? '这个账号现在没有 Pro 权限，邮件没有发出。链接仍然有效，可以复制后自己发；要再用邮件发，先在完整报告里解锁这份筛查。' : 'This account has no Pro access right now, so no e-mail was sent. The link is still valid and can be copied and sent by you; to e-mail it again, unlock this screening in the full report first.'}
            </p>
          )}
        </div>
      )}

      {notice && <p className={`mt-2 text-[12.5px] leading-relaxed ${notice.tone === 'ok' ? 'text-[#047857]' : 'text-amber-800'}`} role="status" style={{ overflowWrap: 'anywhere' }} data-testid="screening-chat-verify-notice">{notice.text}</p>}
      {delegatedTo && (
        <p className="mt-2 border-t border-line-divider/70 pt-2 text-[11.5px] leading-relaxed text-body-3" data-testid="screening-chat-delegated">
          {zh ? `这份筛查同时记在客户 ${delegatedTo} 名下：客户在自己的账号里也看得到报告。` : `This screening is also recorded under your client ${delegatedTo}: they can read the report in their own account.`}
        </p>
      )}
    </section>
  )
}
