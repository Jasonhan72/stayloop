'use client'

// 「已连接的 agent」 — the account holder's view of the personal agents connected to this account
// (design/personal-agent-connect-plan-2026-12-03.md). Nothing is set up here: a connection is made
// from the agent's side (/oauth/authorize). This card only shows what is connected, what each one
// last asked for, what it asked the AI Agent and what it did after a confirmation — and cuts one off.
// Nothing is confirmed or approved here: a connected agent's actions are confirmed in the agent. An account that never connected an agent does not see it.
//
// Disconnecting is two steps on the page (no native confirm), and takes effect with the
// connection's next request.
import { useCallback, useEffect, useState } from 'react'
import { supabase } from '@/lib/supabase'
import { executionReasonText } from '@/lib/agent/chatCopy'

type Recent = { tool: string; role: string | null; ok: boolean; at: string }
type Turn = { id: number; conversationId: string; role: string; question: string; reply: string; at: string }
type Act = { id: string; action: string; role: string; title: string; text: string; at: string; ok: boolean; reason: string | null }
type LinkView = { id: string; name: string; host: string; verified: boolean; canAct?: boolean; canAct2?: boolean; canAct3?: boolean; createdAt: string; lastUsedAt: string | null; recent: Recent[] }

/** What each tool reads, in the account holder's words. */
export const TOOL_LABELS: Record<string, { zh: string; en: string }> = {
  whoami: { zh: '这是谁的账号', en: 'Whose account this is' },
  list_tenancies: { zh: '在管租约', en: 'Tenancies' },
  rent_status: { zh: '租金记录', en: 'Rent records' },
  list_maintenance: { zh: '报修', en: 'Maintenance' },
  get_repair: { zh: '一张报修和它的维修工单', en: 'One repair and the work on it' },
  list_repair_providers: { zh: '可以派单的服务商', en: 'Repair providers' },
  list_threads: { zh: '消息列表', en: 'Conversations' },
  get_thread: { zh: '一段对话的内容', en: 'One conversation' },
  list_pending: { zh: '等你处理的事', en: 'What is waiting on you' },
  search_listings: { zh: '搜公开房源', en: 'Public listing search' },
  list_listings: { zh: '你自己的房源', en: 'Your own listings' },
  list_landlord_clients: { zh: '你客户簿里的房东客户', en: 'Your landlord clients' },
  list_applications: { zh: '申请进度', en: 'Applications' },
  whats_new: { zh: '有什么新情况', en: 'What changed' },
  ask_assistant: { zh: '问了 AI 助理', en: 'Asked your AI Agent' },
  send_message: { zh: '准备确认单 · 发消息', en: 'Prepared a sheet · message' },
  report_repair: { zh: '准备确认单 · 报修', en: 'Prepared a sheet · repair request' },
  record_rent_payment: { zh: '准备确认单 · 记租金', en: 'Prepared a sheet · rent payment' },
  send_rent_reminder: { zh: '准备确认单 · 租金提醒', en: 'Prepared a sheet · rent reminder' },
  dispatch_repair: { zh: '准备确认单 · 派单给服务商', en: 'Prepared a sheet · repair offer' },
  approve_repair_quote: { zh: '准备确认单 · 批准维修报价', en: 'Prepared a sheet · quote approval' },
  accept_repair_completion: { zh: '准备确认单 · 确认维修完工', en: 'Prepared a sheet · work acceptance' },
  confirm_rent_record: { zh: '准备确认单 · 确认租金记录', en: 'Prepared a sheet · rent confirmation' },
  publish_listing_for_client: { zh: '准备确认单 · 代客发布房源', en: 'Prepared a sheet · listing for a client' },
  set_listing_on_shelf: { zh: '准备确认单 · 房源上架或下架', en: 'Prepared a sheet · listing on or off the market' },
  confirm_action: { zh: '带着你的确认来执行', en: 'Came back with your confirmation' },
  cancel_action: { zh: '放弃了一份确认单', en: 'Dropped a sheet' },
}

async function authHeaders(): Promise<Record<string, string>> {
  const { data: { session } } = await supabase.auth.getSession()
  return { 'Content-Type': 'application/json', Authorization: `Bearer ${session?.access_token ?? ''}` }
}

function when(iso: string | null, zh: boolean): string {
  if (!iso) return zh ? '还没用过' : 'never used'
  const d = new Date(iso)
  if (!Number.isFinite(d.getTime())) return ''
  return d.toLocaleString(zh ? 'zh-CN' : 'en-CA', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}

export default function ConnectedAgents({ zh }: { zh: boolean }) {
  const [links, setLinks] = useState<LinkView[] | null>(null)
  const [open, setOpen] = useState<string | null>(null)
  const [confirming, setConfirming] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [err, setErr] = useState(false)
  const [talk, setTalk] = useState<{ id: string; turns: Turn[] | null } | null>(null)
  const [acts, setActs] = useState<{ id: string; rows: Act[] | null } | null>(null)
  const [actOpen, setActOpen] = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/agent-links', { headers: await authHeaders() })
      if (!res.ok) { setLinks([]); return }
      const body = (await res.json()) as { links?: LinkView[] }
      setLinks(Array.isArray(body.links) ? body.links : [])
    } catch { setLinks([]) }
  }, [])

  useEffect(() => { void load() }, [load])

  const disconnect = async (id: string) => {
    setBusy(id); setErr(false)
    try {
      const res = await fetch('/api/agent-links', { method: 'POST', headers: await authHeaders(), body: JSON.stringify({ action: 'disconnect', id }) })
      if (!res.ok) throw new Error('failed')
      setConfirming(null)
      await load()
    } catch { setErr(true) } finally { setBusy(null) }
  }

  const showTalk = async (id: string) => {
    if (talk?.id === id) { setTalk(null); return }
    setTalk({ id, turns: null })
    try {
      const res = await fetch('/api/agent-links', { method: 'POST', headers: await authHeaders(), body: JSON.stringify({ action: 'transcript', id }) })
      const body = (await res.json()) as { turns?: Turn[] }
      setTalk({ id, turns: Array.isArray(body.turns) ? body.turns : [] })
    } catch { setTalk({ id, turns: [] }) }
  }

  const showActs = async (id: string) => {
    if (acts?.id === id) { setActs(null); return }
    setActs({ id, rows: null }); setActOpen(null)
    try {
      const res = await fetch('/api/agent-links', { method: 'POST', headers: await authHeaders(), body: JSON.stringify({ action: 'actions', id }) })
      const body = (await res.json()) as { actions?: Act[] }
      setActs({ id, rows: Array.isArray(body.actions) ? body.actions : [] })
    } catch { setActs({ id, rows: [] }) }
  }

  if (!links || links.length === 0) return null

  return (
    <div id="connected-agents" className="sl-card p-5" data-testid="connected-agents">
      <div className="font-mono text-[10.5px] font-bold uppercase tracking-eyebrowLg text-body-3">{zh ? '已连接的 agent' : 'CONNECTED AGENTS'}</div>
      <p className="mt-2 text-[13px] leading-relaxed text-body-2">
        {zh ? '这些是你自己连到这个账号的个人 agent。它们能看到你在 Stayloop 里看得到的内容，能向你的 AI 助理提问，还能在你确认之后替你办十件事：发消息、报修、记租金、发租金提醒，把报修派给服务商、批准维修报价、确认维修完工、确认对方记的租金，持牌经纪替房东客户发布房源、把自己的房源下架或重新上架。确认是在 agent 那边做的，这里不用再点什么。断开以后立刻失效。' : 'Personal agents you connected to this account. Each can read what you can see on Stayloop, ask your AI Agent questions, and — after you confirm — do ten things for you: send a message, file a repair request, record a rent payment, send a rent reminder, offer a repair to a provider, approve a repair quote, accept finished repair work, confirm a rent payment the other side recorded, publish a home for a landlord client as a registered agent, or take one of your own listings off the market or put it back. You confirm in the agent; there is nothing to approve here. A disconnected one stops working at once.'}
      </p>
      <ul className="mt-4 grid grid-cols-1 gap-3">
        {links.map((l) => (
          <li key={l.id} data-testid="agent-link" className="rounded-xl border border-line-divider bg-white p-4">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
              <div className="min-w-0 basis-[200px] flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="break-words text-[15px] font-semibold" data-testid="agent-link-name">{l.name}</span>
                  {!l.verified && <span className="rounded-full bg-[#FFF4E5] px-2 py-0.5 text-[11px] font-semibold text-[#B45309]">{zh ? '未经核实' : 'Not verified'}</span>}
                </div>
                <div className="mt-0.5 break-all font-mono text-[11.5px] text-body-3">{l.host}</div>
                <div className="mt-1 text-[12.5px] text-body-2">
                  {zh ? `连接于 ${when(l.createdAt, zh)} · 最近一次 ${when(l.lastUsedAt, zh)}` : `Connected ${when(l.createdAt, zh)} · last used ${when(l.lastUsedAt, zh)}`}
                </div>
                {l.canAct === false && (
                  <div data-testid="agent-link-readonly" className="mt-1 text-[12px] leading-relaxed text-body-3">
                    {zh ? '这条连接是「替你做事」开放之前连的，只能看和问。要让它替你做事，在 agent 那边把 Stayloop 重新连一次。' : 'Connected before acting for you was offered, so it can only read and ask. To let it act, connect Stayloop again from the agent.'}
                  </div>
                )}
                {l.canAct !== false && l.canAct2 === false && (
                  <div data-testid="agent-link-first-batch" className="mt-1 text-[12px] leading-relaxed text-body-3">
                    {zh ? '这条连接是派单、批准报价、确认完工、确认租金记录开放之前连的，这四件它还做不了。要让它做，在 agent 那边把 Stayloop 重新连一次。' : 'Connected before offering a repair, approving a quote, accepting finished work and confirming a rent record were offered, so it cannot do those four. To add them, connect Stayloop again from the agent.'}
                  </div>
                )}
                {l.canAct !== false && l.canAct3 === false && (
                  <div data-testid="agent-link-no-listings" className="mt-1 text-[12px] leading-relaxed text-body-3">
                    {zh ? '这条连接是房源那两件事（持牌经纪代客发布、房源上架或下架）开放之前连的，这两件它还做不了。要让它做，在 agent 那边把 Stayloop 重新连一次。' : 'Connected before the two listing actions were offered (a registered agent publishing for a client, taking a listing off the market or putting it back), so it cannot do those. To add them, connect Stayloop again from the agent.'}
                  </div>
                )}
              </div>
              <div className="flex flex-none flex-wrap gap-2">
                <button type="button" onClick={() => setOpen(open === l.id ? null : l.id)} aria-expanded={open === l.id} data-testid="agent-link-toggle"
                  className="rounded-full border border-line-divider px-3 py-1.5 text-[12.5px] font-semibold">
                  {zh ? '最近取了什么' : 'Recent requests'}
                </button>
                <button type="button" onClick={() => void showTalk(l.id)} aria-expanded={talk?.id === l.id} data-testid="agent-link-talk-toggle"
                  className="rounded-full border border-line-divider px-3 py-1.5 text-[12.5px] font-semibold">
                  {zh ? '它和 AI 助理的对话' : 'Its talk with your AI Agent'}
                </button>
                <button type="button" onClick={() => void showActs(l.id)} aria-expanded={acts?.id === l.id} data-testid="agent-link-acts-toggle"
                  className="rounded-full border border-line-divider px-3 py-1.5 text-[12.5px] font-semibold">
                  {zh ? '它替你做的事' : 'What it did for you'}
                </button>
                {confirming !== l.id && (
                  <button type="button" onClick={() => setConfirming(l.id)} data-testid="agent-link-disconnect"
                    className="rounded-full border border-[#F2C4C4] px-3 py-1.5 text-[12.5px] font-semibold text-danger">
                    {zh ? '断开' : 'Disconnect'}
                  </button>
                )}
              </div>
            </div>

            {confirming === l.id && (
              <div data-testid="agent-link-confirm" className="mt-3 flex flex-wrap items-center gap-2 rounded-lg bg-[#FFF5F5] px-3 py-2">
                <span className="min-w-0 basis-[180px] flex-1 text-[12.5px] text-[#7F1D1D]">{zh ? `断开 ${l.name}？它马上就用不了这个账号，要再用得重新连接。` : `Disconnect ${l.name}? It loses access at once and has to be connected again to come back.`}</span>
                <button type="button" disabled={busy === l.id} onClick={() => void disconnect(l.id)} data-testid="agent-link-confirm-yes"
                  className="flex-none rounded-full bg-danger px-3 py-1.5 text-[12.5px] font-semibold text-white disabled:opacity-60">
                  {busy === l.id ? (zh ? '正在断开…' : 'Disconnecting…') : (zh ? '确认断开' : 'Yes, disconnect')}
                </button>
                <button type="button" disabled={busy === l.id} onClick={() => setConfirming(null)}
                  className="flex-none rounded-full border border-line-divider bg-white px-3 py-1.5 text-[12.5px] font-semibold">
                  {zh ? '取消' : 'Cancel'}
                </button>
              </div>
            )}

            {acts?.id === l.id && (
              <div data-testid="agent-link-acts" className="mt-3 border-t border-line-divider pt-3">
                {acts.rows === null
                  ? <p className="text-[12.5px] text-body-3">{zh ? '正在读取…' : 'Loading…'}</p>
                  : acts.rows.length === 0
                    ? <p className="text-[12.5px] text-body-3">{zh ? '它还没有替你做过任何事。' : 'It has not done anything for you yet.'}</p>
                    : (
                      <ul className="grid grid-cols-1 gap-2">
                        {acts.rows.map((a) => (
                          <li key={a.id} data-testid="agent-link-act" data-ok={a.ok ? '1' : '0'} className="rounded-lg bg-[#F6F8FB] p-3 text-[12.5px] leading-relaxed">
                            <button type="button" onClick={() => setActOpen(actOpen === a.id ? null : a.id)} aria-expanded={actOpen === a.id}
                              className="flex w-full flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 text-left">
                              <span className="min-w-0 basis-[160px] flex-1 font-semibold text-body-1">
                                {a.title}
                                <span className={`ml-2 font-normal ${a.ok ? 'text-success' : 'text-danger'}`}>
                                  {a.ok ? (zh ? '已办' : 'Done') : (zh ? `没有办成：${executionReasonText(a.reason, true)}` : `Did not go through: ${executionReasonText(a.reason, false)}`)}
                                </span>
                              </span>
                              <span className="flex-none font-mono text-[11px] text-body-3">{when(a.at, zh)}</span>
                            </button>
                            {actOpen === a.id && <p data-testid="agent-link-act-sheet" className="mt-2 whitespace-pre-wrap break-words border-t border-line-divider pt-2 text-body-2">{a.text}</p>}
                          </li>
                        ))}
                      </ul>
                    )}
                <p className="mt-2 text-[11.5px] leading-relaxed text-body-3">{zh ? `这里是 ${l.name} 带着你的确认来办的每一件事；点开能看到当时给你看的确认单原文。有哪一件不是你确认的，马上断开这条连接。保留 90 天。` : `Everything ${l.name} came back to do with your confirmation; open one to read the sheet you were shown. If any of these was not confirmed by you, disconnect it now. Kept for 90 days.`}</p>
              </div>
            )}

            {talk?.id === l.id && (
              <div data-testid="agent-link-talk" className="mt-3 border-t border-line-divider pt-3">
                {talk.turns === null
                  ? <p className="text-[12.5px] text-body-3">{zh ? '正在读取…' : 'Loading…'}</p>
                  : talk.turns.length === 0
                    ? <p className="text-[12.5px] text-body-3">{zh ? '它还没有问过你的 AI 助理。' : 'It has not asked your AI Agent anything yet.'}</p>
                    : (
                      <ul className="grid grid-cols-1 gap-3">
                        {talk.turns.map((t) => (
                          <li key={t.id} data-testid="agent-link-turn" className="rounded-lg bg-[#F6F8FB] p-3 text-[12.5px] leading-relaxed">
                            <div className="font-mono text-[11px] text-body-3">{when(t.at, zh)}</div>
                            <div className="mt-1 font-semibold text-body-1">{l.name}{zh ? ' 问：' : ' asked:'}</div>
                            <p className="whitespace-pre-wrap break-words text-body-1">{t.question}</p>
                            <div className="mt-2 font-semibold text-body-1">{zh ? 'AI 助理答：' : 'Your AI Agent answered:'}</div>
                            <p className="whitespace-pre-wrap break-words text-body-2">{t.reply}</p>
                          </li>
                        ))}
                      </ul>
                    )}
                <p className="mt-2 text-[11.5px] leading-relaxed text-body-3">{zh ? '只读。AI 助理在这里只回答和起草，没有替它做任何事；这些对话不会进你自己和 AI 助理的对话，也不会被它记成关于你的事。保留 90 天。' : 'Read-only. Here your AI Agent only answered and drafted — it did nothing for the agent. These exchanges are kept apart from your own conversations and are never remembered as facts about you. Kept for 90 days.'}</p>
              </div>
            )}

            {open === l.id && (
              <div data-testid="agent-link-recent" className="mt-3 border-t border-line-divider pt-3">
                {l.recent.length === 0
                  ? <p className="text-[12.5px] text-body-3">{zh ? '它还没有来取过东西。' : 'It has not asked for anything yet.'}</p>
                  : (
                    <ul className="grid grid-cols-1 gap-1">
                      {l.recent.map((r, i) => (
                        <li key={`${r.at}-${i}`} className="flex flex-wrap items-baseline justify-between gap-x-3 text-[12.5px]">
                          <span className="min-w-0 text-body-1">{(TOOL_LABELS[r.tool]?.[zh ? 'zh' : 'en']) ?? r.tool}{!r.ok && <span className="ml-1 text-body-3">{zh ? '（没取到）' : '(not served)'}</span>}</span>
                          <span className="flex-none font-mono text-[11px] text-body-3">{when(r.at, zh)}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                <p className="mt-2 text-[11.5px] leading-relaxed text-body-3">{zh ? '这里只记它用的是哪一类工具、什么时候；30 天后删除。它和 AI 助理的对话、它替你做的事各记在上面的按钮里。' : 'Only which kind of tool it used and when. Deleted after 30 days. What it asked your AI Agent and what it did for you are kept separately, under the buttons above.'}</p>
              </div>
            )}
          </li>
        ))}
      </ul>
      {err && <p role="alert" className="mt-3 text-[12.5px] text-danger">{zh ? '没断开成功，再试一次。' : 'That did not go through — try again.'}</p>}
    </div>
  )
}
