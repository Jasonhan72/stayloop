'use client'

// 「已连接的 agent」 — the account holder's view of the personal agents connected to this account
// (design/personal-agent-connect-plan-2026-12-03.md). Nothing is set up here: a connection is made
// from the agent's side (/oauth/authorize). This card only shows what is connected and what each
// one last asked for, and cuts one off. An account that never connected an agent does not see it.
//
// Disconnecting is two steps on the page (no native confirm), and takes effect with the
// connection's next request.
import { useCallback, useEffect, useState } from 'react'
import { supabase } from '@/lib/supabase'

type Recent = { tool: string; role: string | null; ok: boolean; at: string }
type LinkView = { id: string; name: string; host: string; verified: boolean; createdAt: string; lastUsedAt: string | null; recent: Recent[] }

/** What each tool reads, in the account holder's words. */
export const TOOL_LABELS: Record<string, { zh: string; en: string }> = {
  whoami: { zh: '这是谁的账号', en: 'Whose account this is' },
  list_tenancies: { zh: '在管租约', en: 'Tenancies' },
  rent_status: { zh: '租金记录', en: 'Rent records' },
  list_maintenance: { zh: '报修', en: 'Maintenance' },
  list_threads: { zh: '消息列表', en: 'Conversations' },
  get_thread: { zh: '一段对话的内容', en: 'One conversation' },
  list_pending: { zh: '等你处理的事', en: 'What is waiting on you' },
  search_listings: { zh: '搜公开房源', en: 'Public listing search' },
  list_listings: { zh: '你自己的房源', en: 'Your own listings' },
  list_applications: { zh: '申请进度', en: 'Applications' },
  whats_new: { zh: '有什么新情况', en: 'What changed' },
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

  if (!links || links.length === 0) return null

  return (
    <div id="connected-agents" className="sl-card p-5" data-testid="connected-agents">
      <div className="font-mono text-[10.5px] font-bold uppercase tracking-eyebrowLg text-body-3">{zh ? '已连接的 agent' : 'CONNECTED AGENTS'}</div>
      <p className="mt-2 text-[13px] leading-relaxed text-body-2">
        {zh ? '这些是你自己连到这个账号的个人 agent。它们能看到你在 Stayloop 里看得到的内容；断开以后立刻失效。' : 'Personal agents you connected to this account. Each can read what you can see on Stayloop; a disconnected one stops working at once.'}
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
              </div>
              <div className="flex flex-none flex-wrap gap-2">
                <button type="button" onClick={() => setOpen(open === l.id ? null : l.id)} aria-expanded={open === l.id} data-testid="agent-link-toggle"
                  className="rounded-full border border-line-divider px-3 py-1.5 text-[12.5px] font-semibold">
                  {zh ? '最近取了什么' : 'Recent requests'}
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
                <p className="mt-2 text-[11.5px] leading-relaxed text-body-3">{zh ? '这里只记它取的是哪一类、什么时候，不记它问了什么、我们答了什么；30 天后删除。' : 'Only what kind of thing it read and when — not what it asked or what was answered. Deleted after 30 days.'}</p>
              </div>
            )}
          </li>
        ))}
      </ul>
      {err && <p role="alert" className="mt-3 text-[12.5px] text-danger">{zh ? '没断开成功，再试一次。' : 'That did not go through — try again.'}</p>}
    </div>
  )
}
