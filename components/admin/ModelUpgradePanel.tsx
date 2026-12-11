'use client'
// 「每周自动升级」on /admin/models (2026-12-09). The rules live in lib/models/upgradePlan.ts and the job in
// lib/models/autoUpgrade.ts; this panel shows the switch, each slot's mode, the proposals waiting for a
// decision and the recent moves, and sends the admin's decisions to /api/admin/model-upgrade.
//
// Nothing here changes a default by itself: the mode selects write the switch row (app_config.model_upgrade,
// admins may write it), every other button is a request the server checks again.
import { useCallback, useEffect, useState } from 'react'
import { supabase } from '@/lib/supabase'
import { MODEL_SLOTS, type CatalogModel, type ModelSlot } from '@/lib/modelConfig'
import {
  SLOT_NAMES, UPGRADE_CONFIG_KEY, basisText, outcomeText, parseUpgradeConfig, usd,
  type Basis, type SlotMode, type UpgradeConfig, type UpgradeReport,
} from '@/lib/models/upgradePlan'

type Row = {
  id: string; created_at: string; slot: ModelSlot; from_model: string; to_model: string; basis: Basis
  status: 'proposed' | 'applied' | 'dismissed' | 'reverted' | 'superseded'; applied_by: 'auto' | 'admin' | null
  detail: { to_price?: { input: number; output: number } | null; from_price?: { input: number; output: number } | null; trial_ms?: number | null; price_source?: string | null } | null
  decided_at: string | null; reverted_at: string | null; revert_reason: string | null
}
const COLUMNS = 'id, created_at, slot, from_model, to_model, basis, status, applied_by, detail, decided_at, reverted_at, revert_reason'

const MODES: { value: SlotMode; zh: string; en: string }[] = [
  { value: 'auto', zh: '自动换', en: 'Switch automatically' },
  { value: 'propose', zh: '只提议，我来点', en: 'Propose only' },
  { value: 'off', zh: '不动', en: 'Leave alone' },
]

const ERRORS: Record<string, { zh: string; en: string }> = {
  not_found: { zh: '这条记录不在了。', en: 'That record is gone.' },
  not_open: { zh: '这条已经处理过了。', en: 'That one has already been decided.' },
  edited_meanwhile: { zh: '这一格现在用的已经不是当时那个模型了，没有改动。', en: 'The slot no longer holds the model this was about; nothing changed.' },
  not_usable: { zh: '要换去的模型现在不可用（已停用，或没有配置 API Key）。', en: 'The target model is not usable now (disabled, or no API key).' },
  write_failed: { zh: '没有写成功，请再试一次。', en: 'The write failed — try again.' },
}

export default function ModelUpgradePanel({ zh, catalog, values, onChanged }: { zh: boolean; catalog: CatalogModel[]; values: Record<ModelSlot, string>; onChanged: () => void }) {
  const lang = zh ? 'zh' : 'en'
  const [cfg, setCfg] = useState<UpgradeConfig | null>(null)
  const [rows, setRows] = useState<Row[]>([])
  const [busy, setBusy] = useState<string | null>(null)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [report, setReport] = useState<UpgradeReport | null>(null)

  const label = useCallback((id: string) => catalog.find((m) => m.id === id)?.label || id, [catalog])

  const load = useCallback(async () => {
    const [c, r] = await Promise.all([
      supabase.from('app_config').select('value').eq('key', UPGRADE_CONFIG_KEY).maybeSingle(),
      supabase.from('model_default_changes').select(COLUMNS).order('created_at', { ascending: false }).limit(30),
    ])
    setCfg(parseUpgradeConfig(c.error ? null : c.data?.value))
    setRows(r.error ? [] : ((r.data || []) as Row[]))
  }, [])
  useEffect(() => { load() }, [load])

  const saveCfg = async (next: UpgradeConfig) => {
    setBusy('cfg'); setMsg(null)
    const { data: sess } = await supabase.auth.getSession()
    const { error } = await supabase.from('app_config').upsert(
      { key: UPGRADE_CONFIG_KEY, value: { enabled: next.enabled, slots: next.slots, max_price_ratio: next.maxPriceRatio }, updated_at: new Date().toISOString(), updated_by: sess.session?.user?.id ?? null },
      { onConflict: 'key' },
    )
    if (error) setMsg({ ok: false, text: error.message })
    else { setCfg(next); setMsg({ ok: true, text: zh ? '已保存，下一次检查起生效。' : 'Saved — applies from the next check.' }) }
    setBusy(null)
  }

  const act = async (action: 'check' | 'run' | 'apply' | 'dismiss' | 'revert', id?: string) => {
    setBusy(id ? `${action}:${id}` : action); setMsg(null)
    if (action === 'check' || action === 'run') setReport(null)
    try {
      const { data: sess } = await supabase.auth.getSession()
      const res = await fetch('/api/admin/model-upgrade', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sess.session?.access_token || ''}` }, body: JSON.stringify({ action, id }) })
      const json = (await res.json().catch(() => ({}))) as UpgradeReport & { ok?: boolean; error?: string }
      if (action === 'check' || action === 'run') {
        if (!res.ok) setMsg({ ok: false, text: json.error || `HTTP ${res.status}` })
        else setReport(json)
      } else if (!json.ok) {
        const e = ERRORS[json.error || '']
        setMsg({ ok: false, text: e ? (zh ? e.zh : e.en) : (json.error || `HTTP ${res.status}`) })
      } else {
        setMsg({ ok: true, text: action === 'dismiss' ? (zh ? '已记下：这个型号不会再提议给这一格。' : 'Noted — this model will not be proposed for this slot again.') : (zh ? '已改，边缘节点最多 60 秒后生效。' : 'Changed — edge nodes pick it up within 60 seconds.') })
      }
      await load()
      if (action !== 'check' && action !== 'dismiss') onChanged()
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : 'failed' })
    }
    setBusy(null)
  }

  if (!cfg) return null
  const proposals = rows.filter((r) => r.status === 'proposed')
  const history = rows.filter((r) => r.status === 'applied' || r.status === 'reverted' || r.status === 'dismissed').slice(0, 8)
  // Only the move a slot is standing on can be taken back.
  const canRevert = (r: Row) => r.status === 'applied' && values[r.slot] === r.to_model
  const day = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString() : '')
  const statusText = (r: Row) =>
    r.status === 'applied' ? (r.applied_by === 'auto' ? (zh ? '自动换的' : 'switched automatically') : (zh ? '管理员接受的建议' : 'proposal accepted'))
    : r.status === 'reverted' ? (r.revert_reason?.startsWith('auto') ? (zh ? '出错变多，已自动换回' : 'rolled back automatically') : (zh ? '已换回' : 'taken back'))
    : (zh ? '没有采纳' : 'declined')

  return (
    <section className="mt-10" data-testid="model-upgrade">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-[18px] font-extrabold tracking-tight">{zh ? '每周自动升级' : 'Weekly upgrade'}</h2>
        <label className="flex items-center gap-2 text-[13px] font-semibold">
          <input type="checkbox" data-testid="model-upgrade-enabled" checked={cfg.enabled} disabled={busy === 'cfg'} onChange={(e) => saveCfg({ ...cfg, enabled: e.target.checked })} />
          {cfg.enabled ? (zh ? '开着' : 'On') : (zh ? '关着' : 'Off')}
        </label>
      </div>
      <p className="mt-1 text-[12.5px] leading-relaxed text-body-3" data-testid="model-upgrade-rules">
        {zh
          ? '每周一在「发现新模型」之后检查一次。只在同一家厂商、同一条型号线上换更新的版本（例如 Gemini 3.7 Flash → 3.8 Flash）；单价查不到、或比现用的贵 15% 以上的不换，也不会换进更高一档的费用档；换之前先让现用的和候选的各做一遍这一格的验收（按这一格真实的参数读一张工资单图片和一页 PDF，或答一道算术题）。厂商换了型号线名字的，只提议、不自动换。自动换上去的，七天内出错明显变多会自动换回。用户自己在「设置 → AI 模型」里选的不受影响。'
          : 'Checked every Monday after model discovery. A slot only moves to a newer version on the same vendor line (e.g. Gemini 3.7 Flash → 3.8 Flash); a model with no known price, one more than 15% dearer than the current, or one whose price is in the next cost tier up, is not taken; the current model and the candidate both do the slot\'s trial first (a pay-stub image and a one-page PDF read with the slot\'s real parameters, or a small sum). A model on a line the vendor renamed is only proposed. An automatic switch is rolled back if it fails clearly more often within seven days. Users\' own picks in Settings → AI models are untouched.'}
      </p>
      {msg && <div className="mt-3 rounded-lg px-3 py-2 text-[12.5px] font-semibold" style={msg.ok ? { background: 'rgba(4,120,87,0.08)', color: '#047857' } : { background: 'rgba(220,38,38,0.08)', color: '#B91C1C' }}>{msg.text}</div>}

      <div className={`sl-card mt-3 divide-y divide-black/5 ${cfg.enabled ? '' : 'opacity-60'}`}>
        {MODEL_SLOTS.map((slot) => (
          <div key={slot} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3">
            <div className="min-w-0 flex-1 basis-[220px]">
              <span className="text-[13.5px] font-bold">{zh ? SLOT_NAMES[slot].zh : SLOT_NAMES[slot].en}</span>
              <span className="ml-2 text-[12px] text-body-3">{label(values[slot])}</span>
              {slot === 'screening' && (
                <div className="mt-0.5 text-[11.5px] text-body-3">
                  {zh ? '建议留在「只提议」：验收能确认新模型读得对材料、给得出结构化结果，确认不了它打出来的分和原来的一样。' : 'Best left on "propose": the trial can confirm a model reads documents and returns the structure, not that it scores the way the old one did.'}
                </div>
              )}
            </div>
            <select className="sl-input w-full sm:w-auto sm:min-w-[200px]" aria-label={zh ? `${SLOT_NAMES[slot].zh}的升级方式` : `${SLOT_NAMES[slot].en} upgrade mode`} data-testid={`model-upgrade-mode-${slot}`}
              value={cfg.slots[slot]} disabled={!cfg.enabled || busy === 'cfg'} onChange={(e) => saveCfg({ ...cfg, slots: { ...cfg.slots, [slot]: e.target.value as SlotMode } })}>
              {MODES.map((m) => <option key={m.value} value={m.value}>{zh ? m.zh : m.en}</option>)}
            </select>
          </div>
        ))}
      </div>

      {proposals.length > 0 && (
        <div className="mt-4 space-y-2" data-testid="model-upgrade-proposals">
          <div className="text-[13px] font-bold">{zh ? '等你定的建议' : 'Proposals waiting for you'}</div>
          {proposals.map((r) => (
            <div key={r.id} className="sl-card flex flex-wrap items-center gap-x-4 gap-y-2 p-4" style={{ borderColor: 'rgba(0,172,228,0.35)' }}>
              <div className="min-w-0 flex-1 basis-[280px] text-[13px]">
                <div><b>{zh ? SLOT_NAMES[r.slot].zh : SLOT_NAMES[r.slot].en}</b>{zh ? '：' : ': '}{label(r.from_model)} → <b>{label(r.to_model)}</b></div>
                <div className="mt-0.5 text-[12px] text-body-3">
                  {basisText(r.basis, lang)} · {usd(r.detail?.to_price || undefined)}{zh ? '（现用 ' : ' (current '}{usd(r.detail?.from_price || undefined)}{zh ? '，每百万 token 输入 / 输出）' : ', per million tokens in / out)'}
                  {r.detail?.trial_ms != null && <> · {zh ? `验收通过 ${r.detail.trial_ms} ms` : `trial passed in ${r.detail.trial_ms} ms`}</>}
                  {r.detail?.price_source && <> · {zh ? '单价来自公开价目表，待核对' : 'price from a public table — verify'}</>}
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <button className="sl-btn-primary whitespace-nowrap disabled:opacity-50" disabled={!!busy} onClick={() => act('apply', r.id)}>{zh ? '换成它' : 'Switch to it'}</button>
                <button className="sl-btn-secondary whitespace-nowrap disabled:opacity-50" disabled={!!busy} title={zh ? '这个型号以后不再提议给这一格' : 'This model will not be proposed for this slot again'} onClick={() => act('dismiss', r.id)}>{zh ? '不换' : 'Decline'}</button>
              </div>
            </div>
          ))}
        </div>
      )}

      {history.length > 0 && (
        <div className="mt-4" data-testid="model-upgrade-history">
          <div className="text-[13px] font-bold">{zh ? '最近的变动' : 'Recent moves'}</div>
          <ul className="mt-1.5 space-y-1 text-[12.5px]">
            {history.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <span className="font-mono text-[11px] text-body-3">{day(r.reverted_at || r.decided_at || r.created_at)}</span>
                <span className="min-w-0 flex-1 basis-[260px]">{zh ? SLOT_NAMES[r.slot].zh : SLOT_NAMES[r.slot].en}{zh ? '：' : ': '}{label(r.from_model)} → {label(r.to_model)} · <span className="text-body-3">{statusText(r)}</span></span>
                {canRevert(r) && <button className="font-semibold text-brand hover:underline disabled:opacity-40" disabled={!!busy} onClick={() => act('revert', r.id)}>{zh ? '换回去' : 'Take it back'}</button>}
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="mt-4 flex flex-wrap items-center gap-2">
        <button className="sl-btn-secondary whitespace-nowrap disabled:opacity-50" disabled={!!busy || !cfg.enabled} data-testid="model-upgrade-check" onClick={() => act('check')}>
          {busy === 'check' ? (zh ? '正在检查，约一两分钟…' : 'Checking — a minute or two…') : (zh ? '现在检查一次（只看不换）' : 'Check now (changes nothing)')}
        </button>
        <button className="sl-btn-secondary whitespace-nowrap disabled:opacity-50" disabled={!!busy || !cfg.enabled} data-testid="model-upgrade-run" onClick={() => act('run')}>
          {busy === 'run' ? (zh ? '正在跑，约一两分钟…' : 'Running — a minute or two…') : (zh ? '不等周一，现在按规则跑一次' : 'Run it now instead of waiting for Monday')}
        </button>
        <span className="text-[11.5px] text-body-3">{zh ? '两个按钮都会真的调用模型做验收，各花几美分。' : 'Both make real trial calls — a few cents each.'}</span>
      </div>

      {report && (
        <div className="sl-card mt-3 p-4 text-[12.5px]" data-testid="model-upgrade-report">
          <div className="font-bold">{report.dry_run ? (zh ? '检查结果（没有改动任何东西）' : 'Check result (nothing was changed)') : (zh ? '这一次的结果' : 'Result of this run')}</div>
          {!report.enabled ? <div className="mt-1 text-body-3">{zh ? '开关关着，没有检查。' : 'The switch is off; nothing was checked.'}</div> : (
            <>
              <ul className="mt-1.5 space-y-1.5">
                {report.slots.map((s) => <li key={s.slot}><b>{zh ? SLOT_NAMES[s.slot].zh : SLOT_NAMES[s.slot].en}</b>{zh ? '：' : ': '}{outcomeText(s, lang, report.dry_run)}</li>)}
              </ul>
              <div className="mt-2 text-body-3">
                {report.prices.read
                  ? (zh ? `公开价目表${report.dry_run ? '能补' : '补了'} ${report.prices.filled.length} 个模型的单价${report.prices.filled.length ? `（${report.prices.filled.join('、')}）` : ''}。` : `The public price table ${report.dry_run ? 'can fill' : 'filled'} ${report.prices.filled.length} model price(s)${report.prices.filled.length ? ` (${report.prices.filled.join(', ')})` : ''}.`) +
                    ((report.prices.updated || []).length
                      ? (zh ? `有 ${report.prices.updated.length} 个模型的单价${report.dry_run ? '会' : '已经'}跟着价目表更新：${report.prices.updated.join('；')}。` : ` ${report.prices.updated.length} price(s) ${report.dry_run ? 'would follow' : 'followed'} the table: ${report.prices.updated.join('; ')}.`)
                      : '')
                  : (zh ? '这次没读到公开价目表：没有单价的模型不参与比较。' : 'The public price table could not be read: unpriced models were not compared.')}
              </div>
            </>
          )}
        </div>
      )}
    </section>
  )
}
