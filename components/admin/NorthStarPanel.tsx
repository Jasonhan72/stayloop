'use client'

// /admin · the four numbers over real accounts (V0.9, 2026-11-22) — lib/admin/northStar.ts.
//
// 2026-12-12: this is the top band of /admin's one data panel, not a card of its own (the page
// draws the frame and puts the all-accounts strip under it). The four tiles and the eight-week
// chart sit side by side from `lg`; the two full cards this replaced filled the first screen.
import { useEffect, useState } from 'react'
import { supabase } from '@/lib/supabase'
import { normalizeNorthStar, northStarTiles, screeningBreakdown, type NorthStar } from '@/lib/admin/northStar'

export default function NorthStarPanel({ zh, enabled }: { zh: boolean; enabled: boolean }) {
  const [data, setData] = useState<NorthStar | 'error' | null>(null)

  useEffect(() => {
    if (!enabled) return
    let on = true
    supabase.rpc('admin_north_star').then(({ data: raw, error }) => {
      if (!on) return
      const s = error ? null : normalizeNorthStar(raw)
      setData(s ?? 'error')
    })
    return () => { on = false }
  }, [enabled])

  const peak = data && data !== 'error' ? Math.max(1, ...data.signupsByWeek.map((w) => w.n)) : 1

  return (
    <div className="px-4 py-4 sm:px-5" data-testid="north-star">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
        <div className="font-mono text-[10px] font-bold uppercase tracking-wider text-brand-strong">
          {zh ? '四个数 · 只算真实账号' : 'Four numbers · real accounts only'}
        </div>
        <p className="text-[11.5px] leading-snug text-body-3">
          {zh
            ? '不含管理员、测试号、@stayloop.ai 邮箱和匿名会话。这四个数涨，才说明有外面的人在用。'
            : 'Admins, test accounts, @stayloop.ai addresses and anonymous sessions are left out. These four going up is what outside use looks like.'}
        </p>
      </div>
      {data === 'error' ? (
        <p className="mt-3 text-[13px] text-red-600" data-testid="north-star-error">{zh ? '指标加载失败' : 'Stats failed to load'}</p>
      ) : data == null ? (
        <p className="mt-3 text-[13px] text-body-3 lg:min-h-[96px]">…</p>
      ) : (
        <>
          <div className="mt-3 grid gap-x-6 gap-y-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,300px)]">
            <div className="grid grid-cols-2 content-start gap-x-5 gap-y-3 sm:grid-cols-4">
              {northStarTiles(data, zh).map((t) => (
                <div key={t.key} className="min-w-0" data-testid={`north-star-${t.key}`}>
                  <div className="font-mono text-[22px] font-extrabold leading-none">{t.value}</div>
                  <div className="mt-1 text-[12px] font-semibold leading-snug text-body-2">{t.label}</div>
                  <div className="text-[11px] leading-snug text-body-3">{t.sub}</div>
                </div>
              ))}
            </div>

            <div className="min-w-0 border-t border-line-divider pt-3 lg:border-l lg:border-t-0 lg:pl-6 lg:pt-0">
              <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
                <div className="text-[12px] font-semibold text-body-2">{zh ? '每周新增 · 近 8 周' : 'New per week · last 8 weeks'}</div>
                <div className="text-[11px] text-body-3" data-testid="north-star-accounts">
                  {zh ? `真实账号共 ${data.realAccounts} 个 · 近 30 天 +${data.realAccounts30d}` : `${data.realAccounts} real accounts · +${data.realAccounts30d} in 30 days`}
                </div>
              </div>
              <div className="mt-2 flex items-end gap-1.5" data-testid="north-star-weeks">
                {data.signupsByWeek.map((w) => (
                  <div key={w.week} className="min-w-0 flex-1 text-center" title={zh ? `${w.week} 起的一周：${w.n} 个` : `Week of ${w.week}: ${w.n}`}>
                    <div className={`font-mono text-[10.5px] font-bold leading-none ${w.n ? 'text-body-2' : 'text-body-4'}`}>{w.n}</div>
                    <div className="mx-auto mt-1 flex h-6 w-full max-w-[30px] items-end rounded-sm bg-surface-chip">
                      <div className="w-full rounded-sm bg-brand" style={{ height: `${Math.round((w.n / peak) * 100)}%` }} />
                    </div>
                    <div className="mt-1 truncate font-mono text-[9.5px] leading-none text-body-4">{w.week.slice(5)}</div>
                  </div>
                ))}
              </div>
            </div>
          </div>
          <p className="mt-3 text-[11.5px] leading-snug text-body-3" data-testid="north-star-breakdown">{screeningBreakdown(data, zh)}</p>
        </>
      )}
    </div>
  )
}
