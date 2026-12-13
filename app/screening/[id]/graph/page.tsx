'use client'


// V5.3 · Relationship Graph / Dimension Visualization — loads real data from Supabase.
// Route: /screening/[id]/graph

import { useParams, useRouter } from 'next/navigation'
import { useState, useEffect } from 'react'
import Link from 'next/link'
import RailFrame from '@/components/workspace/RailFrame'
import Footer from '@/components/Footer'
import { useAuth } from '@/lib/useAuth'
import { supabase } from '@/lib/supabase'
import { useT } from '@/lib/i18n'

// scores_v3 lives in ai_dimension_notes._v3.scores (the scoring route never
// writes a scores_v3 column) — per-column values are the fallback for old
// rows. Mirrors reconstructResult in ../report.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function dimsOf(row: any): Record<string, number> {
  // `communication` is not a scored dimension: the rubric excludes it
  // (lib/screening/rubric.ts RUBRIC_WEIGHTS) — nothing in a pile of PDFs
  // measures it. Older rows and some models still store the key; showing it
  // as a fifth dimension implied it moved the score (review 2026-09-19).
  const scored = (o: Record<string, number>): Record<string, number> =>
    Object.fromEntries(Object.entries(o).filter(([k]) => k !== 'communication'))
  const v3 = (row?.ai_dimension_notes && row.ai_dimension_notes._v3) || {}
  if (v3.scores && typeof v3.scores === 'object') return scored(v3.scores)
  if (row?.scores_v3 && typeof row.scores_v3 === 'object') return scored(row.scores_v3)
  if (row?.ability_to_pay_score != null) {
    return {
      ability_to_pay: row.ability_to_pay_score ?? 0,
      credit_health: row.credit_health_score ?? 0,
      rental_history: row.rental_history_score ?? 0,
      verification: row.verification_score ?? 0,
    }
  }
  return {}
}

/* ── Helpers ──────────────────────────────────────────────────────── */

function dimColor(score: number): string {
  if (score >= 80) return '#047857'
  if (score >= 65) return '#16A34A'
  if (score >= 50) return '#D97706'
  return '#DC2626'
}

const DIMENSION_META_EN: Record<string, { label: string; fullLabel: string }> = {
  ability_to_pay: { label: 'Pay', fullLabel: 'Ability to Pay' },
  credit_health:  { label: 'Credit', fullLabel: 'Credit Health' },
  rental_history: { label: 'History', fullLabel: 'Rental History' },
  verification:   { label: 'ID', fullLabel: 'Verification' },
}
const DIMENSION_META_ZH: Record<string, { label: string; fullLabel: string }> = {
  ability_to_pay: { label: '付款', fullLabel: '付款能力' },
  credit_health:  { label: '信用', fullLabel: '信用状况' },
  rental_history: { label: '租住', fullLabel: '租住记录' },
  verification:   { label: '核验', fullLabel: '核验' },
}

/* ── Loading / Error ───────────────────────────────────────────── */

function LoadingShell({ zh }: { zh: boolean }) {
  return (
    <div style={{ background: '#FFFFFF', minHeight: '100vh' }} className="flex flex-col">
      <RailFrame header="transparent" fill>
      <div className="flex flex-1 items-center justify-center">
        <div className="text-center">
          <div className="inline-block h-10 w-10 animate-spin rounded-full border-2 border-[#00ACE4] border-t-transparent" />
          <p className="mt-4 font-mono text-[13px] text-[#999]">{zh ? '正在加载…' : 'Loading graph...'}</p>
        </div>
      </div>
      <Footer />
      </RailFrame>
    </div>
  )
}

function NotFoundShell({ zh }: { zh: boolean }) {
  return (
    <div style={{ background: '#FFFFFF', minHeight: '100vh' }} className="flex flex-col">
      <RailFrame header="transparent" fill>
      <div className="flex flex-1 items-center justify-center">
        <div className="text-center">
          <div className="text-[48px]">&#128269;</div>
          <h2 className="mt-4 text-[22px] font-extrabold">{zh ? '找不到这份筛查' : 'Screening not found'}</h2>
          <p className="mt-2 text-[14px] text-[#999]">{zh ? '这份筛查不存在，或你没有查看权限。' : 'This screening does not exist or you do not have access.'}</p>
          <Link href="/screening/app" className="mt-6 inline-block rounded-lg px-5 py-2.5 text-[13px] font-bold text-white" style={{ background: '#047857' }}>
            {zh ? '回到筛查' : 'Back to Screenings'}
          </Link>
        </div>
      </div>
      <Footer />
      </RailFrame>
    </div>
  )
}

/* ── Radar Chart SVG ──────────────────────────────────────────── */

function RadarChart({ dims, zh }: { dims: Record<string, number>; zh: boolean }) {
  const DIMENSION_META = zh ? DIMENSION_META_ZH : DIMENSION_META_EN
  const entries = Object.entries(dims)
  const count = entries.length
  if (count < 3) return null

  const size = 300
  const cx = size / 2
  const cy = size / 2
  const maxR = 120

  // Generate polygon points for a given radius multiplier
  const polygonPoints = (radiusFn: (i: number) => number) =>
    entries
      .map(([, ], i) => {
        const angle = (Math.PI * 2 * i) / count - Math.PI / 2
        const r = radiusFn(i)
        return `${cx + r * Math.cos(angle)},${cy + r * Math.sin(angle)}`
      })
      .join(' ')

  // Grid rings
  const gridLevels = [0.25, 0.5, 0.75, 1.0]

  return (
    <svg
      width={size}
      height={size}
      viewBox={`0 0 ${size} ${size}`}
      className="mx-auto block h-auto w-full"
      style={{ maxWidth: size }}
    >
      {/* Grid rings */}
      {gridLevels.map((level) => (
        <polygon
          key={level}
          points={polygonPoints(() => maxR * level)}
          fill="none"
          stroke="#E4EEF6"
          strokeWidth={1}
          opacity={0.6}
        />
      ))}

      {/* Axis lines */}
      {entries.map(([, ], i) => {
        const angle = (Math.PI * 2 * i) / count - Math.PI / 2
        return (
          <line
            key={i}
            x1={cx}
            y1={cy}
            x2={cx + maxR * Math.cos(angle)}
            y2={cy + maxR * Math.sin(angle)}
            stroke="#E4EEF6"
            strokeWidth={1}
            opacity={0.4}
          />
        )
      })}

      {/* Data polygon */}
      <polygon
        points={polygonPoints((i) => (entries[i][1] / 100) * maxR)}
        fill="#04785720"
        stroke="#047857"
        strokeWidth={2}
      />

      {/* Data points + labels */}
      {entries.map(([key, val], i) => {
        const angle = (Math.PI * 2 * i) / count - Math.PI / 2
        const r = (val / 100) * maxR
        const labelR = maxR + 20
        const meta = DIMENSION_META[key] || { label: key.slice(0, 5), fullLabel: key }
        return (
          <g key={key}>
            <circle
              cx={cx + r * Math.cos(angle)}
              cy={cy + r * Math.sin(angle)}
              r={4}
              fill="#047857"
            />
            <text
              x={cx + labelR * Math.cos(angle)}
              y={cy + labelR * Math.sin(angle)}
              textAnchor="middle"
              dominantBaseline="middle"
              fontSize={10}
              fontWeight={700}
              fill="#444"
              style={{ fontFamily: 'ui-monospace, SFMono-Regular, monospace' }}
            >
              {meta.label}
            </text>
            <text
              x={cx + (labelR + 12) * Math.cos(angle)}
              y={cy + (labelR + 12) * Math.sin(angle)}
              textAnchor="middle"
              dominantBaseline="middle"
              fontSize={10}
              fontWeight={800}
              fill={dimColor(val)}
              style={{ fontFamily: 'ui-monospace, SFMono-Regular, monospace' }}
            >
              {val}
            </text>
          </g>
        )
      })}
    </svg>
  )
}

/* ── Component ───────────────────────────────────────────────────── */

export default function GraphPage() {
  const params = useParams()
  const { lang } = useT()
  const zh = lang === 'zh'
  const DIMENSION_META = zh ? DIMENSION_META_ZH : DIMENSION_META_EN
  const id = params?.id as string
  const { loading: authLoading, user } = useAuth()
  const router = useRouter()
  // A logged-out visitor (expired session, pasted URL in a fresh browser)
  // used to hang on the loading spinner forever — the fetch effect never runs
  // without a user and nothing else resolved the state.
  useEffect(() => {
    if (!authLoading && !user) {
      router.replace(`/login?next=${encodeURIComponent(window.location.pathname)}`)
    }
  }, [authLoading, user, router])
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const [screening, setScreening] = useState<any>(null)
  const [loadError, setLoadError] = useState(false)

  useEffect(() => {
    if (!user || !id) return
    supabase
      .from('screenings')
      .select('*')
      .eq('id', id)
      // Ownership enforced by RLS (accepts both legacy profileId and authId
      // landlord_id forms); explicit user.id filter broke legacy rows.
      .single()
      .then(({ data, error }) => {
        if (error || !data) setLoadError(true)
        else setScreening(data)
      })
  }, [user, id])

  if (authLoading || (!screening && !loadError)) return <LoadingShell zh={zh} />
  if (loadError) return <NotFoundShell zh={zh} />

  const applicantName = screening.ai_extracted_name || screening.tenant_name || (zh ? '申请人' : 'Applicant')
  const dims = dimsOf(screening)
  const score = screening.ai_score ?? 0
  const tier = screening.v3_tier ?? 'none'
  const coverage = screening.evidence_coverage != null ? Math.round(screening.evidence_coverage * 100) : null
  const redFlags = screening.red_flags || []
  const hardGates = screening.hard_gates_triggered || []
  const hasDims = Object.keys(dims).length > 0

  return (
    <div style={{ background: '#FFFFFF', color: '#171717', minHeight: '100vh' }}>
      <RailFrame header="transparent">

      {/* Hero */}
      <section style={{ background: 'linear-gradient(180deg,#F3F8FC 0%,#E4E8EE 100%)' }}>
        <div className="mx-auto max-w-[1320px] px-6 py-16 sm:px-8 lg:px-12">
          <Link
            href={`/screening/${id}/report`}
            className="font-mono text-[12px] text-body-3 hover:text-body"
          >
            &larr; {zh ? '回到报告' : 'Back to Report'}
          </Link>

          <div className="mt-5 flex items-center gap-2 font-mono text-[11px] font-bold uppercase tracking-[0.14em]" style={{ color: '#00ACE4' }}>
            <span className="inline-block h-[6px] w-[6px] rounded-full" style={{ background: '#00ACE4', boxShadow: '0 0 6px #00ACE4' }} />
            {zh ? '筛查可视化' : 'SCREENING VISUALIZATION'}
          </div>

          <h1 className="mt-4 text-[28px] font-extrabold leading-tight tracking-tight sm:text-[36px]">
            {applicantName} &middot; {zh ? '分项分析' : 'Dimension Analysis'}
          </h1>
          <p className="mt-3 max-w-[800px] text-[14px] leading-relaxed text-body-2">
            {zh ? '筛查结果的雷达图与关键指标。评分仅供参考，录取由房东本人决定。' : 'Radar chart and key metrics from the screening analysis. Scores are information only; the landlord decides.'}
          </p>

          <div className="mt-4 inline-flex items-center gap-2 rounded-lg px-3 py-1.5 font-mono text-[11px] font-bold uppercase" style={{ color: '#047857', background: '#04785714' }}>
            <span className="inline-block h-[6px] w-[6px] rounded-full" style={{ background: '#047857' }} />
            {zh ? '评分' : 'SCORE'}: {score} / 100
          </div>
        </div>
      </section>

      <section>
        <div className="mx-auto max-w-[1320px] px-6 py-10 sm:px-8 lg:px-12 space-y-8">

          {/* Radar Chart */}
          {hasDims && (
            <div className="rounded-2xl border border-line-divider bg-white p-6 sm:p-8">
              <h2 className="text-[18px] font-extrabold tracking-tight">{zh ? '分项雷达图' : 'Dimension Radar'}</h2>
              <div className="mt-1 font-mono text-[11px] text-body-3">
                {zh ? `${Object.keys(dims).length} 个分项` : `${Object.keys(dims).length} dimensions evaluated`}
              </div>
              <div className="mt-6">
                <RadarChart dims={dims} zh={zh} />
              </div>
            </div>
          )}

          {/* Key Metrics */}
          <div className="rounded-2xl border border-line-divider bg-white p-6 sm:p-8">
            <h2 className="text-[18px] font-extrabold tracking-tight">{zh ? '关键指标' : 'Key Metrics'}</h2>

            <div className="mt-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <div className="rounded-xl border border-line-divider bg-[#FAFAF8] p-4 text-center">
                <div className="font-mono text-[28px] font-extrabold" style={{ color: dimColor(score) }}>{score}</div>
                <div className="mt-1 text-[13px] font-bold text-body">{zh ? '总分' : 'Overall Score'}</div>
                <div className="mt-0.5 text-[11px] text-body-3">{zh ? '满分 100' : 'out of 100'}</div>
              </div>
              <div className="rounded-xl border border-line-divider bg-[#FAFAF8] p-4 text-center">
                <div className="font-mono text-[28px] font-extrabold" style={{ color: tier === 'approve' ? '#047857' : tier === 'conditional' ? '#D97706' : tier === 'decline' ? '#DC2626' : '#64748B' }}>
                  {tier === 'approve' ? (zh ? '通过' : 'PASS') : tier === 'conditional' ? (zh ? '待定' : 'COND') : tier === 'decline' ? (zh ? '拒绝' : 'FAIL') : '—'}
                </div>
                <div className="mt-1 text-[13px] font-bold text-body">{zh ? '结论' : 'Recommendation'}</div>
                <div className="mt-0.5 text-[11px] text-body-3">{tier === 'approve' ? (zh ? '优质 · 建议通过' : 'Proceed') : tier === 'conditional' ? (zh ? '待定 · 附加条件' : 'Conditional') : tier === 'decline' ? (zh ? '建议拒绝' : 'Decline') : (zh ? '仅供参考' : 'Information only')}</div>
              </div>
              <div className="rounded-xl border border-line-divider bg-[#FAFAF8] p-4 text-center">
                <div className="font-mono text-[28px] font-extrabold" style={{ color: '#047857' }}>
                  {coverage ?? (zh ? '—' : 'N/A')}{coverage != null && '%'}
                </div>
                <div className="mt-1 text-[13px] font-bold text-body">{zh ? '证据充足度' : 'Coverage'}</div>
                <div className="mt-0.5 text-[11px] text-body-3">{zh ? '材料完整程度' : 'evidence completeness'}</div>
              </div>
              <div className="rounded-xl border border-line-divider bg-[#FAFAF8] p-4 text-center">
                <div className="font-mono text-[28px] font-extrabold" style={{ color: (redFlags.length + hardGates.length) > 0 ? '#DC2626' : '#047857' }}>
                  {redFlags.length + hardGates.length}
                </div>
                <div className="mt-1 text-[13px] font-bold text-body">{zh ? '风险项' : 'Flags'}</div>
                <div className="mt-0.5 text-[11px] text-body-3">{zh ? '风险标记 + 硬门槛' : 'red flags + hard gates'}</div>
              </div>
            </div>
          </div>

          {/* Dimension Bars */}
          {hasDims && (
            <div className="rounded-2xl border border-line-divider bg-white p-6 sm:p-8">
              <h2 className="text-[18px] font-extrabold tracking-tight">{zh ? '分项明细' : 'Dimension Breakdown'}</h2>

              <div className="mt-5 space-y-4">
                {Object.entries(dims).map(([key, val]) => {
                  const dimScore = typeof val === 'number' ? val : 0
                  const meta = DIMENSION_META[key] || { label: key, fullLabel: key }
                  const color = dimColor(dimScore)
                  return (
                    <div key={key}>
                      <div className="flex items-center justify-between mb-1.5">
                        <span className="text-[13px] font-semibold text-body">{meta.fullLabel}</span>
                        <span className="font-mono text-[16px] font-extrabold" style={{ color }}>{dimScore}</span>
                      </div>
                      <div className="h-3 overflow-hidden rounded-full" style={{ background: '#F0EDE4' }}>
                        <div className="h-full rounded-full transition-all" style={{ width: `${dimScore}%`, background: color }} />
                      </div>
                    </div>
                  )
                })}
              </div>
            </div>
          )}

          {/* Income / Rent metrics if available */}
          {(screening.monthly_rent || screening.income_rent_ratio) && (
            <div className="rounded-2xl border border-line-divider bg-white p-6 sm:p-8">
              <h2 className="text-[18px] font-extrabold tracking-tight">{zh ? '财务指标' : 'Financial Metrics'}</h2>
              <div className="mt-5 grid gap-3 sm:grid-cols-3">
                {screening.monthly_rent && (
                  <div className="rounded-xl border border-line-divider bg-[#FAFAF8] p-4 text-center">
                    <div className="font-mono text-[24px] font-extrabold text-body">${screening.monthly_rent}</div>
                    <div className="mt-1 text-[12px] font-medium text-body-3">{zh ? '月租' : 'Monthly Rent'}</div>
                  </div>
                )}
                {screening.income_rent_ratio && (
                  <div className="rounded-xl border border-line-divider bg-[#FAFAF8] p-4 text-center">
                    <div className="font-mono text-[24px] font-extrabold" style={{ color: screening.income_rent_ratio >= 3 ? '#047857' : '#D97706' }}>
                      {screening.income_rent_ratio.toFixed(1)}x
                    </div>
                    <div className="mt-1 text-[12px] font-medium text-body-3">{zh ? '收入 / 租金比（仅供参考）' : 'Income / Rent Ratio (information only)'}</div>
                  </div>
                )}
                {screening.gate_cap != null && (
                  <div className="rounded-xl border border-line-divider bg-[#FAFAF8] p-4 text-center">
                    <div className="font-mono text-[24px] font-extrabold text-body">{screening.gate_cap}</div>
                    <div className="mt-1 text-[12px] font-medium text-body-3">{zh ? '门槛封顶分' : 'Gate Cap'}</div>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Bottom CTA */}
          <div className="flex justify-center gap-3 pb-4">
            <Link
              href={`/screening/${id}/report`}
              className="inline-flex items-center gap-2 rounded-xl border border-line-divider bg-white px-6 py-3 text-[13.5px] font-semibold text-body-2 transition hover:border-line-strong hover:shadow-sm"
            >
              &larr; {zh ? '完整报告' : 'Full Report'}
            </Link>
            <Link
              href={`/screening/${id}/ltb`}
              className="inline-flex items-center gap-2 rounded-xl border border-line-divider bg-white px-6 py-3 text-[13.5px] font-semibold text-body-2 transition hover:border-line-strong hover:shadow-sm"
            >
              {zh ? 'LTB / 法院记录' : 'LTB / Court'} &rarr;
            </Link>
          </div>

        </div>
      </section>

      <Footer />
      </RailFrame>
    </div>
  )
}
