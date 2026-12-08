'use client'
// 代客发布 on the two publish pages (2026-12-08): whose home is this, and — for a landlord client's —
// the two declarations before it goes out. Rules and wording of the refusals: lib/agentListings/represent.ts;
// the database decides (20261208_represented_listings.sql).
//
// An agent with a current registration, on an account the switch is open for, sees one extra card:
// 「我自己的房 / 房东客户的房」. Their own home keeps the TRESA s.32 registrant disclosure the pages
// already ask for. A client's home asks instead for a landlord client from the client book and, at
// publish, the two statements; the public attribution shown in that dialog is read from the agent's
// registration and cannot be edited here.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { supabase } from '@/lib/supabase'
import { categoryLabel, isRegistrationLive, type AgentProfile } from '@/lib/agentProfile'
import {
  agentListingsOpen, clientProblem, declareRepresentation, loadLandlordClients, repProblemText, torontoToday, type LandlordClient,
} from '@/lib/agentListings/represent'

export type Representing = {
  /** the extra card is shown at all */
  offered: boolean
  forClient: boolean
  setForClient: (v: boolean) => void
  clients: LandlordClient[]
  clientsLoaded: boolean
  clientId: string
  setClientId: (id: string) => void
  client: LandlordClient | null
  /** why publishing for the chosen client cannot go ahead right now, in the reader's language; null when it can */
  blocked: string | null
  /** the declaration recorded for this publish, once made */
  declaredId: string | null
  /** the same, read at call time (a publish that resumes right after the dialog has not re-rendered yet) */
  currentDeclaration: () => string | null
  /** publish should stop and open the dialog first */
  needsDeclaration: () => boolean
  dialogOpen: boolean
  openDialog: () => void
  closeDialog: () => void
  /** called by the dialog after the insert */
  declared: (id: string) => void
  profile: AgentProfile | null
}

export function useRepresenting(opts: { profile: AgentProfile | null; province: string; zh: boolean }): Representing {
  const { profile, province, zh } = opts
  const live = !!profile && isRegistrationLive(profile.status)
  const [open, setOpen] = useState(false)
  const [forClient, setForClientState] = useState(false)
  const [clients, setClients] = useState<LandlordClient[]>([])
  const [clientsLoaded, setClientsLoaded] = useState(false)
  const [clientId, setClientIdState] = useState('')
  const [dialogOpen, setDialogOpen] = useState(false)
  const [declaredId, setDeclaredId] = useState<string | null>(null)
  const declaredRef = useRef<string | null>(null)

  useEffect(() => {
    if (!live) return
    let dead = false
    agentListingsOpen(supabase).then((ok) => { if (!dead) setOpen(ok) }).catch(() => { /* stays closed */ })
    return () => { dead = true }
  }, [live])
  useEffect(() => {
    if (!open || !forClient || clientsLoaded) return
    let dead = false
    loadLandlordClients(supabase).then((rows) => { if (!dead) { setClients(rows); setClientsLoaded(true) } })
    return () => { dead = true }
  }, [open, forClient, clientsLoaded])

  // A declaration is for one client: changing either answer forgets it.
  const forget = useCallback(() => { declaredRef.current = null; setDeclaredId(null) }, [])
  const setForClient = useCallback((v: boolean) => { forget(); setForClientState(v) }, [forget])
  const setClientId = useCallback((id: string) => { forget(); setClientIdState(id) }, [forget])

  const client = useMemo(() => clients.find((c) => c.id === clientId) ?? null, [clients, clientId])
  const blocked = useMemo(() => {
    if (!forClient) return null
    if (province !== 'ON') return repProblemText('represented_ontario_only', zh)
    if (!clientsLoaded) return zh ? '正在读取你的客户簿，稍等一下再试。' : 'Loading your client book — try again in a moment.'
    if (!client) return zh ? '先选这套房是哪位房东客户的。' : 'Choose which landlord client this home belongs to.'
    const p = clientProblem(client, torontoToday())
    return p ? repProblemText(p, zh) : null
  }, [forClient, province, clientsLoaded, client, zh])

  return {
    offered: live && open, forClient: live && open && forClient, setForClient,
    clients, clientsLoaded, clientId, setClientId, client, blocked, declaredId,
    currentDeclaration: () => (live && open && forClient ? declaredRef.current : null),
    needsDeclaration: () => live && open && forClient && !declaredRef.current,
    dialogOpen, openDialog: () => setDialogOpen(true), closeDialog: () => setDialogOpen(false),
    declared: (id: string) => { declaredRef.current = id; setDeclaredId(id); setDialogOpen(false) },
    profile,
  }
}

/** The card on the form: whose home is this. Renders nothing for anyone the feature is not offered to. */
export function ForWhomCard({ rep, zh }: { rep: Representing; zh: boolean }) {
  if (!rep.offered) return null
  const opt = (on: boolean) => 'flex cursor-pointer items-start gap-2.5 rounded-xl border p-3 text-left ' + (on ? 'border-brand bg-[#F0FAFE]' : 'border-line-divider bg-white')
  return (
    <section className="rounded-2xl border border-line-divider bg-white p-4" data-testid="listing-for-whom">
      <h2 className="text-[14px] font-bold">{zh ? '这套房是谁的？' : 'Whose home is this?'}</h2>
      <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
        <label className={opt(!rep.forClient)}>
          <input type="radio" name="listing-for-whom" className="mt-[3px]" checked={!rep.forClient} onChange={() => rep.setForClient(false)} data-testid="for-whom-own" />
          <span>
            <b className="block text-[13.5px]">{zh ? '我自己的房' : 'My own'}</b>
            <span className="mt-0.5 block text-[12px] leading-relaxed text-body-3">{zh ? '以自己的利益出租。安省的房源发布前要做 TRESA 第 32 条的注册人披露。' : 'You are renting it out in your own interest. In Ontario you make the TRESA s.32 registrant disclosure before publishing.'}</span>
          </span>
        </label>
        <label className={opt(rep.forClient)}>
          <input type="radio" name="listing-for-whom" className="mt-[3px]" checked={rep.forClient} onChange={() => rep.setForClient(true)} data-testid="for-whom-client" />
          <span>
            <b className="block text-[13.5px]">{zh ? '房东客户的房' : 'A landlord client’s'}</b>
            <span className="mt-0.5 block text-[12px] leading-relaxed text-body-3">{zh ? '你代表房东出租。房源挂在你的账号下，公开页署你的注册名和经纪公司，提问和申请由你接收。' : 'You act for the landlord. The listing sits on your account, shows your registered name and brokerage, and questions and applications come to you.'}</span>
          </span>
        </label>
      </div>
      {rep.forClient && (
        <div className="mt-3" data-testid="for-whom-client-pick">
          {rep.clientsLoaded && rep.clients.length === 0 ? (
            <p className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-[12.5px] leading-relaxed text-amber-900">
              {zh ? '客户簿里还没有房东客户。先到' : 'There is no landlord client in your client book yet. Add one under '}
              <Link href="/agent/clients" className="font-semibold underline">{zh ? '「客户」' : 'Clients'}</Link>
              {zh ? '里添加，填上代理协议的签署日和到期日，再回来发布。' : ', with the representation agreement’s signing and expiry dates, then come back.'}
            </p>
          ) : (
            <>
              <label className="block text-[12.5px] font-semibold text-body-2" htmlFor="for-whom-client-select">{zh ? '哪位房东客户' : 'Which landlord client'}</label>
              <select id="for-whom-client-select" className="sl-input mt-1 w-full" value={rep.clientId} onChange={(e) => rep.setClientId(e.target.value)} data-testid="for-whom-client-select">
                <option value="">{rep.clientsLoaded ? (zh ? '请选择' : 'Choose') : '…'}</option>
                {rep.clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
              <p className="mt-1.5 text-[12px] leading-relaxed text-body-3">{zh ? '客户的名字不会公开，只有你和 Stayloop 的审核人员看得到。' : 'The client’s name is not shown publicly; only you and Stayloop’s reviewers see it.'}</p>
            </>
          )}
          {rep.blocked && rep.clientsLoaded && (rep.clientId || rep.blocked === repProblemText('represented_ontario_only', zh)) && (
            <p className="mt-2 rounded-xl border border-amber-300 bg-amber-50 p-3 text-[12.5px] leading-relaxed text-amber-900" data-testid="for-whom-blocked">
              {rep.blocked}{' '}
              {rep.client && <Link href="/agent/clients" className="font-semibold underline">{zh ? '打开「客户」' : 'Open Clients'}</Link>}
            </p>
          )}
        </div>
      )}
    </section>
  )
}

/** The dialog at publish: what the public will be told, and the two statements. */
export function RepresentationDialog({ rep, address, unit, zh, onDone }: { rep: Representing; address: string; unit?: string | null; zh: boolean; onDone: (id: string) => void }) {
  const [agreement, setAgreement] = useState(false)
  const [consent, setConsent] = useState(false)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const p = rep.profile
  const c = rep.client
  if (!rep.dialogOpen || !p || !c) return null
  const where = [address.trim(), (unit ?? '').trim() ? (zh ? `单元 ${(unit ?? '').trim()}` : `unit ${(unit ?? '').trim()}`) : ''].filter(Boolean).join(zh ? '，' : ', ')
  async function confirm() {
    if (!c) return
    setBusy(true); setErr(null)
    const res = await declareRepresentation(supabase, { clientId: c.id, address, unit })
    setBusy(false)
    if (res.error || !res.id) { setErr(repProblemText(res.error, zh) ?? res.error ?? (zh ? '没能记录，请再试一次。' : 'Could not record it. Please try again.')); return }
    rep.declared(res.id)
    onDone(res.id)
  }
  return (
    <div role="dialog" aria-modal="true" className="fixed inset-0 z-[95] flex items-center justify-center overflow-y-auto bg-black/50 p-3" onClick={rep.closeDialog} data-testid="representation-dialog">
      <div className="max-h-full w-full max-w-[560px] overflow-y-auto rounded-2xl bg-white p-5" onClick={(e) => e.stopPropagation()}>
        <div className="font-mono text-[10.5px] font-bold uppercase tracking-eyebrowLg text-[#2563EB]">{zh ? '代客发布' : 'Publishing for a client'}</div>
        <h3 className="mt-1 text-[18px] font-bold tracking-tight">{zh ? '发布前确认两件事' : 'Two things to confirm before publishing'}</h3>
        <p className="mt-2 text-[12.5px] leading-relaxed text-body-2">{zh ? '这套房会以下面的署名公开。署名来自你的 RECO 注册资料，不能在这里改：' : 'The home will be shown publicly under the name below. It comes from your RECO registration and cannot be changed here:'}</p>
        <div className="mt-2 rounded-xl border border-line-divider bg-surface-chip p-3" data-testid="representation-attribution">
          <div className="text-[14px] font-bold">{p.legal_name}{zh ? '，' : ', '}{categoryLabel(p.category, zh ? 'zh' : 'en')}</div>
          <div className="mt-0.5 text-[13.5px] font-semibold">{p.brokerage_name}</div>
          <div className="mt-0.5 text-[12px] text-body-3">{zh ? `RECO 注册号 ${p.reco_number}` : `RECO registration ${p.reco_number}`}</div>
        </div>
        <p className="mt-3 text-[12.5px] leading-relaxed text-body-2">
          {zh ? '房东客户：' : 'Landlord client: '}<b>{c.name}</b>{zh ? '（不公开）' : ' (not shown publicly)'}
          {c.representation_agreement_at && c.representation_agreement_expires_at ? (zh ? ` · 代理协议 ${c.representation_agreement_at} 至 ${c.representation_agreement_expires_at}` : ` · agreement ${c.representation_agreement_at} to ${c.representation_agreement_expires_at}`) : ''}
        </p>
        <label className="mt-3 flex items-start gap-2 text-[13px] leading-relaxed"><input type="checkbox" className="mt-[4px]" checked={agreement} onChange={(e) => setAgreement(e.target.checked)} data-testid="representation-agreement" /><span>{zh ? '我的经纪公司与这位房东签有书面代理协议，现在有效。' : 'My brokerage has a written representation agreement with this landlord, and it is in force.'}</span></label>
        <label className="mt-2 flex items-start gap-2 text-[13px] leading-relaxed"><input type="checkbox" className="mt-[4px]" checked={consent} onChange={(e) => setConsent(e.target.checked)} data-testid="representation-consent" /><span>{zh ? `业主已书面同意刊登这套房（${where}）的地址、租金和照片。` : `The owner has consented in writing to advertising this home (${where}): its address, rent and photos.`}</span></label>
        <p className="mt-3 text-[12px] leading-relaxed text-body-3">
          {zh
            ? 'Stayloop 记录你的这两项声明和当时的注册资料，不替你保管协议原件。注册失效或协议到期时，这套房会自动下架。租约可以在这里起草，签字只能由房东本人完成。'
            : 'Stayloop records these two statements and your registration as it stood; it does not keep the agreement itself. If the registration lapses or the agreement expires, the home comes off the market automatically. You can draft the lease here; only the landlord signs it.'}
        </p>
        {err && <div className="mt-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-[12.5px] text-red-800" data-testid="representation-error">{err}</div>}
        <div className="mt-4 flex flex-wrap gap-2">
          <button onClick={confirm} disabled={busy || !agreement || !consent} className="sl-btn-primary !py-[10px] disabled:opacity-50" data-testid="representation-confirm">{busy ? '…' : (zh ? '确认并发布' : 'Confirm and publish')}</button>
          <button onClick={rep.closeDialog} className="rounded-xl border border-line-divider px-4 py-[10px] text-[13px] text-body-3">{zh ? '取消' : 'Cancel'}</button>
        </div>
      </div>
    </div>
  )
}
