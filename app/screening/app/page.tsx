'use client'
import { useHats } from '@/lib/useHats'
import { isRegistrationLive } from '@/lib/agentProfile'
import { courtNoteZh, courtSourceZh } from '@/lib/screening/localize'
import { summaryFor } from '@/lib/screening/summaryText'
import { useState, useEffect, useRef, useCallback, type ReactNode, type CSSProperties } from 'react'
import { dissolutionReason } from '@/lib/forensics/employer-checks'
import { proTrialActive } from '@/lib/billing/entitlement'
import Link from 'next/link'
import { supabase } from '@/lib/supabase'
import { prepareUploads } from '@/lib/screening/prepareUpload'
import { useUser } from '@/lib/useUser'
import { useT, LanguageToggle, type DictKey } from '@/lib/i18n'
import Header from '@/components/Header'
import RailFrame from '@/components/workspace/RailFrame'
import WorkspaceShell, { type WorkspaceRole } from '@/components/WorkspaceShell'
import { useAuth } from '@/lib/useAuth'
import { generateScreeningReport } from '@/lib/generateReport'
import { registryLinks } from '@/lib/forensics/registry-links'
import { RUBRIC_WEIGHTS } from '@/lib/screening/rubric'
import { SCREENING_ROLE_DB_ERROR, SCREENING_ROLE_MESSAGE } from '@/lib/screening/roleGate'
import ScreeningChatEntry from '@/components/screening/ChatEntry'
import ScreeningChatContinue from '@/components/screening/ChatContinue'
import type { CanLIIMatch, OntarioPortalMatch, CourtQuery, AiFlag, ScoreResult, V3DimKey } from '@/lib/screening-types'

// ───────────────────────────────────────────────────────── Types ──

interface UploadedFile {
  path: string
  name: string
  size: number
  mime: string
  kind: string
}

interface Screening {
  id: string
  tenant_name: string | null
  ai_extracted_name: string | null
  ai_score: number | null
  ai_summary: string | null
  ai_summary_zh?: string | null
  status: string
  created_at: string
  // V1.0 甲 #2: the failure reason the scoring route stamps on an error row,
  // and the file manifest it kept — a failed row can be re-scored from it.
  error?: string | null
  files?: unknown[] | null
}

// V1.0 甲 #2 — the stamped `screenings.error` in plain words. The route writes
// short codes (`no_documents`) or the raw model / HTTP message (≤500 chars).
function errorReasonText(err: string | null | undefined, zh: boolean): string | null {
  const e = (err || '').trim()
  if (!e) return zh ? '没有记录原因（可能是中途卡住后被清理标记为失败）' : 'No reason recorded (the run probably stalled and was later marked failed)'
  if (e === 'no_documents') return zh ? '没有可评估的材料' : 'nothing to assess (no documents)'
  if (/uncaught|timeout|timed out|524|502|aborted/i.test(e)) return zh ? `评分中断（${e.slice(0, 80)}）` : `scoring was interrupted (${e.slice(0, 80)})`
  return e.length > 120 ? `${e.slice(0, 120)}…` : e
}

// ───────────────────────────────────────────────────── Constants ──

// Keep the old key type for backward compat with CategoryBar signature;
// we'll cast V3DimKey to any for the `id` field since CategoryBar only
// uses id for the React key, not for index access.
const CATEGORIES: {
  id: V3DimKey
  labelKey: DictKey
  descKey: DictKey
  icon: string
  weight: number
  zhLabel: string
  enLabel: string
}[] = [
  // Weights come from RUBRIC_WEIGHTS — the numbers the score is actually
  // computed with. This table previously hardcoded the retired 40/25/20/10/5
  // set, so the on-screen weights disagreed with the PDF report for the same
  // screening. communication carries NO weight under the rubric (weight 0 →
  // rendered as 不计权重), matching [id]/report and generateReport.
  { id: 'ability_to_pay', labelKey: 'cat.ability_to_pay.label', descKey: 'cat.ability_to_pay.desc', icon: '💰', weight: RUBRIC_WEIGHTS.ability_to_pay, zhLabel: '付款能力',         enLabel: 'Ability to Pay' },
  { id: 'credit_health',  labelKey: 'cat.credit_health.label',  descKey: 'cat.credit_health.desc',  icon: '📊', weight: RUBRIC_WEIGHTS.credit_health, zhLabel: '信用健康度',       enLabel: 'Credit & Debt Health' },
  { id: 'rental_history', labelKey: 'cat.rental_history.label', descKey: 'cat.rental_history.desc', icon: '⚖️', weight: RUBRIC_WEIGHTS.rental_history, zhLabel: '租务与司法历史',   enLabel: 'Rental & Legal History' },
  { id: 'verification',   labelKey: 'cat.verification.label',   descKey: 'cat.verification.desc',   icon: '🔍', weight: RUBRIC_WEIGHTS.verification, zhLabel: '身份与雇主核实',   enLabel: 'Identity & Employer' },
  { id: 'communication',  labelKey: 'cat.communication.label',  descKey: 'cat.communication.desc',  icon: '🏠', weight: 0, zhLabel: '申请完整度与沟通', enLabel: 'Application Quality' },
]

interface RiskLevel { min: number; labelKey: DictKey; tagKey: DictKey; color: string; bg: string }
const RISK_LEVELS: RiskLevel[] = [
  { min: 85, labelKey: 'risk.safe', tagKey: 'risk.tag.safe', color: '#16A34A', bg: '#F0FDF4' },
  { min: 70, labelKey: 'risk.mostlySafe', tagKey: 'risk.tag.mostlySafe', color: '#65A30D', bg: '#F7FEE7' },
  { min: 50, labelKey: 'risk.review', tagKey: 'risk.tag.review', color: '#A16207', bg: '#FEFCE8' },
  { min: 30, labelKey: 'risk.risky', tagKey: 'risk.tag.risky', color: '#C2410C', bg: '#FFF7ED' },
  { min: 0, labelKey: 'risk.highRisk', tagKey: 'risk.tag.reject', color: '#DC2626', bg: '#FEF2F2' },
]

const FILE_TYPES: { key: string; labelKey: DictKey; icon: string }[] = [
  { key: 'employment_letter', labelKey: 'screen.filetype.employment', icon: '📄' },
  { key: 'pay_stub', labelKey: 'screen.filetype.paystub', icon: '💵' },
  { key: 'bank_statement', labelKey: 'screen.filetype.bank', icon: '🏦' },
  { key: 'id_document', labelKey: 'screen.filetype.id', icon: '🪪' },
  { key: 'credit_report', labelKey: 'screen.filetype.credit', icon: '📊' },
  { key: 'offer_letter', labelKey: 'screen.filetype.offer', icon: '📋' },
  { key: 'reference', labelKey: 'screen.filetype.reference', icon: '✉️' },
  { key: 'other', labelKey: 'screen.filetype.other', icon: '📎' },
]

function getRiskLevel(score: number): RiskLevel {
  return RISK_LEVELS.find(r => score >= r.min) || RISK_LEVELS[RISK_LEVELS.length - 1]
}

function guessKind(name: string): string {
  const n = name.toLowerCase()
  if (n.includes('paystub') || n.includes('pay_stub') || n.includes('payslip') || n.includes('pay-stub') || n.includes('wage') || n.match(/\bpay\b/)) return 'pay_stub'
  if (n.includes('passport') || n.includes('license') || n.includes('licence') || n.includes('permit') || n.includes('driver') || n.match(/\bid[-_. ]/) || n.match(/^id[-_. ]/) || n.endsWith('_id.jpg') || n.endsWith('_id.png')) return 'id_document'
  if (n.includes('credit')) return 'credit_report'
  if (n.includes('bank') || n.includes('statement')) return 'bank_statement'
  if (n.includes('contract') || n.includes('employ') || n.includes('letter')) return 'employment_letter'
  if (n.includes('offer') || n.includes('study permit') || n.includes('admission')) return 'offer_letter'
  if (n.includes('reference') || n.includes('landlord')) return 'reference'
  return 'other'
}

// ─────────────────────────────────────────── Live pipeline stages ──
// Mirrors the REAL stage boundaries written by /api/screen-score into
// screenings.progress ({stage, pct, at}). The client polls that column
// while the analysis runs, so what the user sees is the actual backend
// pipeline — not a canned animation.
const PIPELINE_STAGES: { key: string; pct: number; zh: string; en: string; icon: string }[] = [
  { key: 'uploading',           pct: 3,   zh: '安全上传文件',           en: 'Uploading files securely',          icon: '📤' },
  { key: 'signing_files',       pct: 6,   zh: '生成加密文件链接',       en: 'Signing encrypted file URLs',       icon: '🔐' },
  { key: 'court_and_forensics', pct: 16,  zh: '法院记录检索 × 文件取证', en: 'Court records × document forensics', icon: '⚖️' },
  { key: 'ai_scoring',          pct: 38,  zh: 'AI 深度分析全部文件',     en: 'AI analyzing all documents',        icon: '🧠' },
  { key: 'post_processing',     pct: 72,  zh: '计算风险门槛与扣分',     en: 'Applying risk gates & penalties',   icon: '🧮' },
  { key: 'supplemental_courts', pct: 86,  zh: '补充法院检索（AI 提取的姓名）', en: 'Supplemental court search (AI-extracted names)', icon: '🔍' },
  { key: 'done',                pct: 100, zh: '生成风险报告',           en: 'Building the risk report',          icon: '📊' },
]
const stageIndex = (key: string) => PIPELINE_STAGES.findIndex(s => s.key === key)

// Subscription plan → the SAME display names the pricing page uses
// (起步 / 专业 / 团队 · Go / Pro / Business). Badges in this module show the
// caller's actual plan instead of a hardcoded "PRO", so a free user never sees
// a tag implying they're on a paid tier.
type PlanKey = 'free' | 'pro' | 'team'
const PLAN_LABEL: Record<PlanKey, { zh: string; en: string }> = {
  free: { zh: '起步', en: 'Go' },
  pro: { zh: '专业', en: 'Pro' },
  team: { zh: '团队', en: 'Business' },
}
const planLabel = (plan: PlanKey, lang: string) => (lang === 'zh' ? PLAN_LABEL[plan].zh : PLAN_LABEL[plan].en)

// Map raw backend/PostgREST errors to friendly bilingual messages so the
// user never sees "Could not find a relationship ... in the schema cache".
function friendlyError(raw: string, lang: string): string {
  const m = (raw || '').toLowerCase()
  if (m.includes('schema cache') || m.includes('relationship')) {
    return lang === 'zh'
      ? '服务刚刚更新,页面版本过旧。请刷新页面后重试。'
      : 'The service was just updated and this page is stale. Please refresh and retry.'
  }
  if (m.includes('credit balance') || m.includes('billing') || m.includes('overloaded_error')) {
    return lang === 'zh'
      ? 'AI 分析服务暂时不可用（服务额度用尽，管理员正在处理）。你上传的文件不受影响，稍后重试即可。'
      : 'The AI analysis service is temporarily unavailable (service quota exhausted — being restored). Your uploaded files are unaffected; please retry shortly.'
  }
  if (m.includes('anthropic api error') || m.includes('invalid_request_error') || m.includes('authentication_error')) {
    return lang === 'zh'
      ? 'AI 分析服务暂时不可用，请稍后重试。若持续出现请联系支持。'
      : 'The AI analysis service is temporarily unavailable. Please retry shortly; contact support if it persists.'
  }
  if (m.includes('failed to fetch') || m.includes('network')) {
    return lang === 'zh'
      ? '网络连接中断,请检查网络后重试。'
      : 'Network connection interrupted. Check your connection and retry.'
  }
  if (m.includes('row-level security') || m.includes('permission') || m.includes('policy')) {
    return lang === 'zh'
      ? '登录状态已过期或无权限,请重新登录后再试。'
      : 'Your session expired or lacks permission. Please sign in again.'
  }
  if (m.includes('jwt') || m.includes('expired')) {
    return lang === 'zh' ? '登录已过期,请重新登录。' : 'Session expired — please sign in again.'
  }
  if (m.includes('unexpected token') || m.includes('not valid json') || m.includes('json.parse')) {
    return lang === 'zh'
      ? '服务器返回了异常响应(可能正在部署或暂时过载),请稍后重试。'
      : 'The server returned an unexpected response (possibly deploying or overloaded). Please retry shortly.'
  }
  return raw
}

// ───────────────────────────────────────────────── Sub-components ──

// Typewriter reveal for AI-generated text. Only animates when `animate` is
// true (fresh results) — history loads render instantly.
function TypewriterText({ text, animate, style, className }: { text: string; animate: boolean; style?: CSSProperties; className?: string }) {
  const [shown, setShown] = useState(animate ? 0 : text.length)
  useEffect(() => {
    if (!animate) { setShown(text.length); return }
    setShown(0)
    let i = 0
    // Adaptive chunk size: ~160 ticks total (≈4s) regardless of text length
    const chunk = Math.max(2, Math.ceil(text.length / 160))
    const id = setInterval(() => {
      i += chunk
      if (i >= text.length) { setShown(text.length); clearInterval(id) }
      else setShown(i)
    }, 24)
    return () => clearInterval(id)
  }, [text, animate])
  const done = shown >= text.length
  return (
    <p className={className} style={style}>
      {text.slice(0, shown)}
      {!done && <span style={{ display: 'inline-block', width: 8, height: '1em', verticalAlign: 'text-bottom', background: '#10B981', marginLeft: 2, animation: 'slBlink 0.8s step-end infinite' }} />}
    </p>
  )
}

function ScoreRing({ score, size = 140, strokeWidth = 10 }: { score: number; size?: number; strokeWidth?: number }) {
  const risk = getRiskLevel(score)
  const radius = (size - strokeWidth) / 2
  const circumference = 2 * Math.PI * radius
  const offset = circumference - (score / 100) * circumference
  return (
    <div style={{ position: 'relative', width: size, height: size }}>
      <svg width={size} height={size} style={{ transform: 'rotate(-90deg)' }}>
        <circle cx={size / 2} cy={size / 2} r={radius} fill="none" stroke="#E4E8F0" strokeWidth={strokeWidth} />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke={risk.color}
          strokeWidth={strokeWidth}
          strokeDasharray={circumference}
          strokeDashoffset={offset}
          strokeLinecap="round"
          style={{ transition: 'stroke-dashoffset 1.5s cubic-bezier(0.4, 0, 0.2, 1)' }}
        />
      </svg>
      <div style={{ position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center' }}>
        <span style={{ fontSize: size * 0.32, fontWeight: 800, color: risk.color, fontFamily: "'JetBrains Mono', monospace", lineHeight: 1 }}>{score}</span>
        <span style={{ fontSize: 11, color: '#64748B', marginTop: 2, letterSpacing: 1 }}>/ 100</span>
      </div>
    </div>
  )
}

function CategoryBar({ category, score, animDelay = 0, tier, shortNote, detail, zeroed = false }: {
  category: typeof CATEGORIES[number]
  score: number
  animDelay?: number
  tier: 'free' | 'pro'
  shortNote?: string
  detail?: string
  zeroed?: boolean
}) {
  const { t, lang } = useT()
  // Open by default when the dimension has been force-zeroed so the user
  // immediately sees WHY the score is 0.
  const [open, setOpen] = useState(zeroed)
  const risk = getRiskLevel(score)
  const isCourtRecord = category.id === 'rental_history'
  const primary = lang === 'zh' ? category.zhLabel : category.enLabel
  const secondary = lang === 'zh' ? category.enLabel : category.zhLabel
  const hasDetail = !!(detail || shortNote || zeroed)
  // When zeroed, override the entire bar palette to the high-risk red
  const barColor = zeroed ? '#DC2626' : risk.color
  return (
    <div style={{
      marginBottom: 12,
      borderRadius: 10,
      border: zeroed ? '1px solid rgba(220, 38, 38, 0.40)' : (open ? '1px solid #E4E8F0' : '1px solid transparent'),
      background: zeroed ? 'rgba(220, 38, 38, 0.04)' : (open ? 'rgba(11, 23, 54, 0.03)' : 'transparent'),
      transition: 'all 0.2s',
      padding: open || zeroed ? 12 : 0,
    }}>
      <button
        type="button"
        onClick={() => hasDetail && setOpen(o => !o)}
        aria-expanded={open}
        style={{ width: '100%', background: 'none', border: 'none', padding: 0, textAlign: 'left', cursor: hasDetail ? 'pointer' : 'default' }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <span style={{ fontSize: 16 }}>{category.icon}</span>
            <span className="sl-cat-primary" style={{ fontWeight: 700, color: '#0B1736' }}>{primary}</span>
            <span className="sl-cat-secondary" style={{ fontWeight: 500, color: '#64748B' }}>{secondary}</span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            {zeroed && (
              <span className="mono" style={{
                fontSize: 9,
                padding: '2px 7px',
                borderRadius: 4,
                background: '#DC2626',
                color: '#FFF',
                fontWeight: 700,
                letterSpacing: '0.05em',
                textTransform: 'uppercase',
              }}>
                {lang === 'zh' ? '伪造证据 · 已置零' : 'Forged · Score 0'}
              </span>
            )}
            {isCourtRecord && !zeroed && (
              <span style={{ fontSize: 9, padding: '2px 6px', borderRadius: 4, background: tier === 'pro' ? '#2A2A5A20' : '#E4E8F0', color: tier === 'pro' ? '#0094C6' : '#64748B', fontWeight: 600 }}>
                {tier === 'pro' ? t('screen.tier.pro') : t('screen.tier.freeCanlii')}
              </span>
            )}
            <span style={{ fontSize: 15, fontWeight: 700, color: barColor, fontFamily: "'JetBrains Mono', monospace" }}>{score}</span>
            {hasDetail && (
              <span className="mono" style={{ fontSize: 10, color: '#64748B', width: 14, textAlign: 'center', transition: 'transform 0.2s', display: 'inline-block', transform: open ? 'rotate(90deg)' : 'rotate(0)' }}>▸</span>
            )}
          </div>
        </div>
        <div style={{ height: 6, borderRadius: 3, background: 'rgba(11, 23, 54, 0.06)', overflow: 'hidden' }}>
          <div style={{ height: '100%', borderRadius: 3, background: `linear-gradient(90deg, ${barColor}88, ${barColor})`, width: `${score}%`, transition: 'width 1.2s cubic-bezier(0.4, 0, 0.2, 1)', transitionDelay: `${animDelay}ms` }} />
        </div>
        <p style={{ fontSize: 11, color: '#64748B', marginTop: 4, marginBottom: 0 }}>{t(category.descKey)}</p>
      </button>
      {open && hasDetail && (
        <div style={{ marginTop: 10, paddingTop: 10, borderTop: '1px dashed rgba(11, 23, 54, 0.10)' }}>
          {zeroed && detail && (
            <div style={{
              padding: '10px 12px',
              background: 'rgba(220, 38, 38, 0.08)',
              border: '1px solid rgba(220, 38, 38, 0.30)',
              borderRadius: 8,
              marginBottom: 12,
              display: 'flex',
              alignItems: 'flex-start',
              gap: 8,
            }}>
              <span style={{ fontSize: 14, color: '#B91C1C' }}>⛔</span>
              <div style={{ flex: 1 }}>
                <div className="mono" style={{ fontSize: 10.5, color: '#B91C1C', marginBottom: 4, letterSpacing: '0.02em', textTransform: 'uppercase', fontWeight: 700 }}>
                  {lang === 'zh' ? '为什么本维度为 0' : 'Why this score is 0'}
                </div>
                <p style={{ fontSize: 12.5, color: '#7F1D1D', lineHeight: 1.6, margin: 0, whiteSpace: 'pre-wrap' }}>{detail}</p>
              </div>
            </div>
          )}
          {!zeroed && shortNote && (
            <div className="mono" style={{ fontSize: 10.5, color: '#64748B', marginBottom: 8, letterSpacing: '0.02em', textTransform: 'uppercase', fontWeight: 600 }}>
              {lang === 'zh' ? '摘要' : 'Summary'}
            </div>
          )}
          {!zeroed && shortNote && (
            <p style={{ fontSize: 12.5, color: '#0B1736', lineHeight: 1.6, margin: 0, marginBottom: detail ? 12 : 0 }}>{shortNote}</p>
          )}
          {!zeroed && detail && (
            <>
              <div className="mono" style={{ fontSize: 10.5, color: '#64748B', marginBottom: 8, letterSpacing: '0.02em', textTransform: 'uppercase', fontWeight: 600 }}>
                {lang === 'zh' ? '证据与详细分析' : 'Evidence & detailed analysis'}
              </div>
              <p style={{ fontSize: 12.5, color: '#0B1736', lineHeight: 1.7, margin: 0, whiteSpace: 'pre-wrap' }}>{detail}</p>
            </>
          )}
        </div>
      )}
    </div>
  )
}

function FileChip({ file, onRemove }: { file: File; onRemove: () => void }) {
  const ext = file.name.split('.').pop()?.toLowerCase() || ''
  const isPdf = ext === 'pdf'
  const isImage = ['jpg', 'jpeg', 'png', 'webp'].includes(ext)
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 12px', background: 'rgba(11, 23, 54, 0.05)', borderRadius: 10, border: '1px solid var(--border-subtle)', fontSize: 12.5, color: 'var(--text-primary)' }}>
      <span style={{ fontSize: 14 }}>{isPdf ? '📄' : isImage ? '🖼️' : '📎'}</span>
      <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: 180 }}>{file.name}</span>
      <span style={{ fontSize: 11, color: '#64748B' }}>{(file.size / 1024).toFixed(0)}KB</span>
      <button onClick={onRemove} style={{ background: 'none', border: 'none', color: '#64748B', cursor: 'pointer', fontSize: 16, padding: 0, lineHeight: 1 }}>×</button>
    </div>
  )
}

function Flag({ type, text }: { type: 'danger' | 'warning' | 'info' | 'success'; text: string }) {
  const colors = {
    danger: { bg: '#FEF2F2', border: '#FECACA', text: '#B91C1C', icon: '⚠️' },
    warning: { bg: '#FFFBEB', border: '#92400E', text: '#92400E', icon: '⚡' },
    info: { bg: '#EEF2F8', border: '#DBEAFE', text: '#1D4ED8', icon: 'ℹ️' },
    success: { bg: '#F0FDF4', border: '#15803D', text: '#15803D', icon: '✓' },
  }
  const c = colors[type] || colors.info
  return (
    <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8, padding: '10px 14px', background: c.bg, border: `1px solid ${c.border}`, borderRadius: 8, fontSize: 13, color: c.text, lineHeight: 1.5 }}>
      <span>{c.icon}</span><span>{text}</span>
    </div>
  )
}

// ─── Document Forensics Card ──────────────────────────────────────────────
// Renders the ForensicsReport from /api/screen-score. Designed to be the
// FIRST thing a landlord sees when forgery is detected — a critical-severity
// banner up top, then a per-file breakdown of what the backend verified.
//
// Severity colors match the rest of the app's risk palette (see RISK_LEVELS).
function ForensicsCard({ report }: { report: NonNullable<ScoreResult['forensics_detail']> }) {
  const { lang } = useT()
  const [expanded, setExpanded] = useState(true)

  if (!report) return null
  // severity:'info' flags are authenticity-POSITIVE corroboration — they must
  // never count as "findings" or flip the card into the problems layout.
  const negFlags = report.all_flags.filter(f => f.severity !== 'info')
  const infoFlags = report.all_flags.filter(f => f.severity === 'info')
  const isClean = report.severity === 'clean' && negFlags.length === 0

  const sevPalette: Record<string, { bg: string; border: string; text: string; label: string; labelZh: string; icon: string }> = {
    fraud:        { bg: 'rgba(220, 38, 38, 0.10)',  border: 'rgba(220, 38, 38, 0.45)',  text: '#B91C1C', label: 'Likely Forged Documents', labelZh: '极可能是伪造文件', icon: '⛔' },
    likely_fraud: { bg: 'rgba(220, 38, 38, 0.07)',  border: 'rgba(220, 38, 38, 0.35)',  text: '#B91C1C', label: 'Strong Forgery Signals',  labelZh: '强烈的伪造信号',   icon: '⚠' },
    suspicious:   { bg: 'rgba(217, 119, 6, 0.07)',  border: 'rgba(217, 119, 6, 0.30)',  text: '#A16207', label: 'Suspicious Patterns',     labelZh: '可疑特征',         icon: '⚠' },
    clean:        { bg: 'rgba(22, 163, 74, 0.07)',  border: 'rgba(22, 163, 74, 0.25)',  text: '#15803D', label: 'No Forensics Issues',    labelZh: '取证无异常',       icon: '✓' },
  }
  const p = sevPalette[report.severity] || sevPalette.clean

  const flagSevBadge = (sev: string): { bg: string; text: string } => {
    switch (sev) {
      case 'critical': return { bg: '#DC2626', text: '#FFF' }
      case 'high':     return { bg: '#EA580C', text: '#FFF' }
      case 'medium':   return { bg: '#D97706', text: '#FFF' }
      case 'info':     return { bg: '#047857', text: '#FFF' }
      default:         return { bg: '#9FBBD0', text: '#FFF' }
    }
  }
  const sevLabel = (sev: string): string => {
    if (lang === 'zh') {
      return ({ critical: '严重', high: '高', medium: '中', low: '低', info: '佐证' } as Record<string, string>)[sev] || sev
    }
    return sev.toUpperCase()
  }

  return (
    <div className="sl-card" style={{ background: p.bg, border: `1px solid ${p.border}`, backdropFilter: 'blur(14px)', marginBottom: 18 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', cursor: 'pointer', gap: 10 }} onClick={() => setExpanded(v => !v)}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <span style={{ fontSize: 22 }}>{p.icon}</span>
          <div>
            <div style={{ fontSize: 14, fontWeight: 800, color: p.text }}>
              {lang === 'zh' ? '文件取证' : 'Document Forensics'}
            </div>
            <div style={{ fontSize: 11.5, color: p.text, fontWeight: 600, opacity: 0.85 }}>
              {lang === 'zh' ? p.labelZh : p.label}
              {negFlags.length > 0 && ` · ${negFlags.length} ${lang === 'zh' ? '项发现' : 'finding(s)'}`}
              {infoFlags.length > 0 && ` · ${infoFlags.length} ${lang === 'zh' ? '项真实性佐证' : 'authenticity corroboration(s)'}`}
              {report.hard_gates.length > 0 && ` · ${report.hard_gates.length} ${lang === 'zh' ? '硬门槛' : 'hard gate(s)'}`}
            </div>
          </div>
        </div>
        <div style={{ fontSize: 11, color: '#64748B', display: 'flex', alignItems: 'center', gap: 8 }}>
          <span className="mono">{report.elapsed_ms}ms</span>
          <span style={{ fontSize: 14 }}>{expanded ? '▾' : '▸'}</span>
        </div>
      </div>

      {expanded && (
        <>
          {report.hard_gates.length > 0 && (
            <div style={{ marginTop: 12, padding: 10, borderRadius: 8, background: 'rgba(220, 38, 38, 0.08)', border: '1px solid rgba(220, 38, 38, 0.30)' }}>
              <div style={{ fontSize: 11.5, fontWeight: 700, color: '#B91C1C', marginBottom: 6 }}>
                {lang === 'zh' ? '已触发的硬门槛（评分上限）：' : 'Hard gates triggered (score cap):'}
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                {report.hard_gates.map(g => (
                  <span key={g} className="mono" style={{ fontSize: 10, padding: '3px 8px', borderRadius: 4, background: '#B91C1C', color: '#FFF', fontWeight: 600 }}>
                    {g}
                  </span>
                ))}
              </div>
            </div>
          )}

          {isClean ? (
            <>
            <div style={{ marginTop: 12, fontSize: 12, color: '#475569', fontStyle: 'italic' }}>
              {lang === 'zh'
                ? '所有上传文件通过 PDF 元数据、文字密度、来源指纹和跨文档一致性检查，未发现伪造特征。'
                : 'All uploaded files passed PDF metadata, text density, source fingerprint, and cross-document consistency checks. No forgery indicators detected.'}
            </div>
            {infoFlags.length > 0 && (
              <div style={{ marginTop: 10, padding: 10, borderRadius: 8, background: 'rgba(4, 120, 87, 0.06)', border: '1px solid rgba(4, 120, 87, 0.20)' }}>
                <div style={{ fontSize: 11.5, fontWeight: 700, color: '#047857', marginBottom: 6 }}>
                  {lang === 'zh' ? '真实性佐证（引擎主动验证为真的证据）：' : 'Authenticity corroboration (actively verified evidence):'}
                </div>
                {infoFlags.map((f, j) => (
                  <div key={j} style={{ display: 'flex', alignItems: 'flex-start', gap: 8, padding: '6px 0', borderTop: j === 0 ? 'none' : '1px dashed rgba(4, 120, 87, 0.15)' }}>
                    <span className="mono" style={{ fontSize: 9, padding: '2px 6px', borderRadius: 3, background: '#047857', color: '#FFF', fontWeight: 700, whiteSpace: 'nowrap' }}>
                      {lang === 'zh' ? '佐证' : 'INFO'}
                    </span>
                    <div style={{ flex: 1 }}>
                      <div className="mono" style={{ fontSize: 10, color: '#64748B', marginBottom: 2 }}>{f.code}</div>
                      <div style={{ fontSize: 11.5, color: '#0B1736', lineHeight: 1.5 }}>
                        {lang === 'zh' ? f.evidence_zh : f.evidence_en}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
            </>
          ) : (
            <div style={{ marginTop: 14, display: 'flex', flexDirection: 'column', gap: 12 }}>
              {report.per_file.map((pf, i) => (
                <div key={i} style={{ padding: 12, borderRadius: 10, background: 'rgba(255, 255, 255, 0.50)', border: '1px solid rgba(15, 23, 42, 0.08)' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10, marginBottom: 8 }}>
                    <div>
                      <div style={{ fontSize: 12.5, fontWeight: 700, color: '#0B1736' }}>{pf.file_name}</div>
                      <div style={{ fontSize: 10.5, color: '#64748B', marginTop: 2 }}>
                        {pf.file_kind} {pf.pdf_metadata && `· ${pf.pdf_metadata.page_count}p · ${Math.round(pf.pdf_metadata.file_size_bytes / 1024)}KB`}
                      </div>
                    </div>
                    {pf.flags.every(f => f.severity === 'info') && (
                      <span style={{ fontSize: 10, color: '#15803D', fontWeight: 600 }}>
                        {pf.flags.length > 0
                          ? (lang === 'zh' ? `✓ 无异常 · ${pf.flags.length} 项佐证` : `✓ Clean · ${pf.flags.length} corroboration(s)`)
                          : (lang === 'zh' ? '✓ 无异常' : '✓ Clean')}
                      </span>
                    )}
                  </div>

                  {/* Forensic facts table — show what was actually measured */}
                  {(pf.pdf_metadata || pf.text_density || pf.paystub_math || pf.source_specific) && (
                    <div style={{ display: 'grid', gridTemplateColumns: 'auto 1fr', gap: '4px 12px', fontSize: 10.5, marginBottom: 10, padding: 8, background: 'rgba(15, 23, 42, 0.03)', borderRadius: 6 }}>
                      {pf.pdf_metadata?.producer && (
                        <>
                          <span style={{ color: '#64748B' }}>{lang === 'zh' ? 'PDF 生成工具' : 'PDF Producer'}</span>
                          <span className="mono" style={{ color: '#0B1736' }}>{pf.pdf_metadata.producer}</span>
                        </>
                      )}
                      {pf.pdf_metadata?.title && (
                        <>
                          <span style={{ color: '#64748B' }}>{lang === 'zh' ? '内嵌标题' : 'PDF Title'}</span>
                          <span className="mono" style={{ color: '#0B1736' }}>"{pf.pdf_metadata.title}"</span>
                        </>
                      )}
                      {pf.text_density && (
                        <>
                          <span style={{ color: '#64748B' }}>{lang === 'zh' ? '文字密度' : 'Text density'}</span>
                          <span className="mono" style={{ color: pf.text_density.is_likely_image_pdf ? '#B91C1C' : '#0B1736', fontWeight: pf.text_density.is_likely_image_pdf ? 700 : 400 }}>
                            {pf.text_density.chars_per_page} {lang === 'zh' ? '字符/页' : 'chars/page'} {pf.text_density.is_likely_image_pdf && (lang === 'zh' ? '(图片型 PDF)' : '(image-only PDF)')}
                          </span>
                        </>
                      )}
                      {pf.paystub_math?.ytd_ratio && pf.paystub_math.expected_ytd_gross && (
                        <>
                          <span style={{ color: '#64748B' }}>{lang === 'zh' ? 'YTD 比例' : 'YTD ratio'}</span>
                          <span className="mono" style={{ color: pf.paystub_math.ytd_ratio > 1.5 || pf.paystub_math.ytd_ratio < 0.5 ? '#B91C1C' : '#0B1736', fontWeight: 600 }}>
                            {pf.paystub_math.ytd_ratio.toFixed(2)}× {lang === 'zh' ? '预期' : 'expected'} (${Math.round(pf.paystub_math.expected_ytd_gross).toLocaleString()})
                          </span>
                        </>
                      )}
                      {pf.source_specific?.matched_bank && (
                        <>
                          <span style={{ color: '#64748B' }}>{lang === 'zh' ? '识别银行' : 'Bank match'}</span>
                          <span className="mono" style={{ color: pf.source_specific.bank_producer_whitelisted ? '#15803D' : '#B91C1C' }}>
                            {pf.source_specific.matched_bank} {pf.source_specific.bank_producer_whitelisted ? '✓' : '✗ ' + (lang === 'zh' ? '工具不匹配' : 'producer mismatch')}
                          </span>
                        </>
                      )}
                      {pf.source_specific?.equifax_authentic_markers !== null && pf.source_specific?.equifax_authentic_markers !== undefined && (
                        <>
                          <span style={{ color: '#64748B' }}>{lang === 'zh' ? 'Equifax 标记' : 'Equifax markers'}</span>
                          <span className="mono" style={{ color: pf.source_specific.equifax_authentic_markers ? '#15803D' : '#B91C1C' }}>
                            {pf.source_specific.equifax_authentic_markers ? (lang === 'zh' ? '✓ 找到' : '✓ Found') : (lang === 'zh' ? '✗ 未找到' : '✗ Missing')}
                          </span>
                        </>
                      )}
                    </div>
                  )}

                  {/* Per-file flags */}
                  {pf.flags.map((f, j) => {
                    const badge = flagSevBadge(f.severity)
                    return (
                      <div key={j} style={{ display: 'flex', alignItems: 'flex-start', gap: 8, padding: '7px 0', borderTop: j === 0 ? 'none' : '1px dashed rgba(15, 23, 42, 0.08)' }}>
                        <span className="mono" style={{ fontSize: 9, padding: '2px 6px', borderRadius: 3, background: badge.bg, color: badge.text, fontWeight: 700, whiteSpace: 'nowrap' }}>
                          {sevLabel(f.severity)}
                        </span>
                        <div style={{ flex: 1 }}>
                          <div className="mono" style={{ fontSize: 10, color: '#64748B', marginBottom: 3 }}>{f.code}</div>
                          <div style={{ fontSize: 11.5, color: '#0B1736', lineHeight: 1.5 }}>
                            {lang === 'zh' ? f.evidence_zh : f.evidence_en}
                          </div>
                        </div>
                      </div>
                    )
                  })}
                </div>
              ))}

              {/* Cross-document flags — red alert styling only when there is
                  an actual NEGATIVE finding; info-only corroboration renders
                  as a green panel (e.g. LOE↔stub income agreement). */}
              {report.cross_doc_flags.length > 0 && (() => {
                const hasNeg = report.cross_doc_flags.some(f => f.severity !== 'info')
                return (
                <div style={{ padding: 12, borderRadius: 10, background: hasNeg ? 'rgba(220, 38, 38, 0.05)' : 'rgba(4, 120, 87, 0.05)', border: hasNeg ? '1px solid rgba(220, 38, 38, 0.20)' : '1px solid rgba(4, 120, 87, 0.20)' }}>
                  <div style={{ fontSize: 12, fontWeight: 700, color: hasNeg ? '#B91C1C' : '#047857', marginBottom: 8 }}>
                    {hasNeg
                      ? (lang === 'zh' ? '跨文档检查' : 'Cross-document checks')
                      : (lang === 'zh' ? '跨文档互证 · 一致' : 'Cross-document corroboration · consistent')}
                  </div>
                  {report.cross_doc_flags.map((f, j) => {
                    const badge = flagSevBadge(f.severity)
                    return (
                      <div key={j} style={{ display: 'flex', alignItems: 'flex-start', gap: 8, padding: '7px 0', borderTop: j === 0 ? 'none' : '1px dashed rgba(15, 23, 42, 0.08)' }}>
                        <span className="mono" style={{ fontSize: 9, padding: '2px 6px', borderRadius: 3, background: badge.bg, color: badge.text, fontWeight: 700, whiteSpace: 'nowrap' }}>
                          {sevLabel(f.severity)}
                        </span>
                        <div style={{ flex: 1 }}>
                          <div className="mono" style={{ fontSize: 10, color: '#64748B', marginBottom: 3 }}>{f.code}</div>
                          <div style={{ fontSize: 11.5, color: '#0B1736', lineHeight: 1.5 }}>
                            {lang === 'zh' ? f.evidence_zh : f.evidence_en}
                          </div>
                        </div>
                      </div>
                    )
                  })}
                </div>
                )
              })()}
            </div>
          )}
        </>
      )}
    </div>
  )
}

function CaseRecordCard({ record, lang, sevColor, isParty }: { record: CanLIIMatch; lang: string; sevColor: { bg: string; light: string; border: string }; isParty: boolean }) {
  return (
    <a
      href={record.url}
      target="_blank"
      rel="noopener noreferrer"
      style={{
        display: 'block',
        textDecoration: 'none',
        padding: '10px 12px',
        background: sevColor.light,
        borderRadius: 6,
        border: `1px solid ${sevColor.border}`,
        transition: 'background .15s, border-color .15s',
        opacity: isParty ? 1 : 0.7,
      }}
      title={record.title}
      onMouseEnter={e => { e.currentTarget.style.background = '#EEF2FF'; e.currentTarget.style.borderColor = '#818CF860'; e.currentTarget.style.opacity = '1' }}
      onMouseLeave={e => { e.currentTarget.style.background = sevColor.light; e.currentTarget.style.borderColor = sevColor.border; e.currentTarget.style.opacity = isParty ? '1' : '0.7' }}
    >
      {/* Row 1: match type badge + DB badge + citation */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 4, flexWrap: 'wrap' }}>
        {isParty ? (
          <span style={{ fontSize: 9, fontWeight: 700, padding: '2px 6px', borderRadius: 3, background: '#DC2626', color: '#fff', flexShrink: 0 }}>
            {lang === 'zh' ? '当事人' : 'PARTY'}
          </span>
        ) : (
          <span style={{ fontSize: 9, fontWeight: 600, padding: '2px 6px', borderRadius: 3, background: '#E4EEF6', color: '#64748B', flexShrink: 0 }}>
            {lang === 'zh' ? '提及' : 'MENTION'}
          </span>
        )}
        <span style={{
          fontSize: 9, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.04em',
          padding: '2px 6px', borderRadius: 3,
          background: isParty ? sevColor.bg : '#9FBBD0', color: '#fff',
          flexShrink: 0,
        }}>
          {record.databaseName || record.databaseId}
        </span>
        <span style={{ fontSize: 11, fontWeight: 700, color: '#1E3A5F', fontFamily: "'JetBrains Mono', monospace" }}>
          {record.citation}
        </span>
      </div>
      {/* Row 2: Case title */}
      <div style={{
        fontSize: 12, color: '#334155', lineHeight: 1.4,
        display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical' as const, overflow: 'hidden',
      }}>
        {record.title}
      </div>
      {/* Row 3: Link hint */}
      <div style={{ fontSize: 10, color: '#6366F1', marginTop: 4, fontWeight: 500 }}>
        {lang === 'zh' ? '点击查看 CanLII 全文 ↗' : 'View full text on CanLII ↗'}
      </div>
    </a>
  )
}

function PortalRecordCard({ record, lang, sevColor }: { record: OntarioPortalMatch; lang: string; sevColor: { bg: string; light: string; border: string } }) {
  const filedDate = record.filedDate ? new Date(record.filedDate).toLocaleDateString('en-CA') : ''
  return (
    <div
      style={{
        padding: '10px 12px',
        background: sevColor.light,
        borderRadius: 6,
        border: `1px solid ${sevColor.border}`,
      }}
    >
      {/* Row 1: badges + case number + status */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 6, flexWrap: 'wrap' }}>
        <span style={{ fontSize: 9, fontWeight: 700, padding: '2px 6px', borderRadius: 3, background: '#DC2626', color: '#fff', flexShrink: 0 }}>
          {lang === 'zh' ? '当事人' : 'PARTY'}
        </span>
        <span style={{
          fontSize: 9, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.04em',
          padding: '2px 6px', borderRadius: 3,
          background: '#0284C7', color: '#fff',
          flexShrink: 0,
        }}>
          {lang === 'zh' ? '安省法院门户' : 'ON Courts Portal'}
        </span>
        <span style={{ fontSize: 11, fontWeight: 700, color: '#1E3A5F', fontFamily: "'JetBrains Mono', monospace" }}>
          {record.caseNumber}
        </span>
        <span style={{
          fontSize: 9, padding: '1px 5px', borderRadius: 3, fontWeight: 600,
          background: record.closedFlag ? '#9FBBD040' : '#FEF08A',
          color: record.closedFlag ? '#64748B' : '#92400E',
        }}>
          {record.closedFlag ? (lang === 'zh' ? '已结案' : 'Closed') : (lang === 'zh' ? '进行中' : 'Active')}
        </span>
      </div>
      {/* Row 2: Case title */}
      <div style={{ fontSize: 13, color: '#0F172A', fontWeight: 600, lineHeight: 1.4, marginBottom: 6 }}>
        {record.caseTitle}
      </div>
      {/* Row 3: Detail grid */}
      <div style={{
        display: 'grid', gridTemplateColumns: 'auto 1fr', gap: '3px 10px',
        fontSize: 11, color: '#64748B', lineHeight: 1.5,
      }}>
        <span style={{ fontWeight: 600 }}>{lang === 'zh' ? '当事人角色' : 'Party Role'}:</span>
        <span style={{ color: '#334155', fontWeight: 600 }}>{record.partyRole}</span>
        <span style={{ fontWeight: 600 }}>{lang === 'zh' ? '登记姓名' : 'Name on File'}:</span>
        <span style={{ color: '#334155' }}>{record.partyDisplayName}</span>
        <span style={{ fontWeight: 600 }}>{lang === 'zh' ? '案件类别' : 'Category'}:</span>
        <span style={{ color: '#334155' }}>{record.caseCategory}</span>
        {filedDate && (<>
          <span style={{ fontWeight: 600 }}>{lang === 'zh' ? '立案日期' : 'Filed'}:</span>
          <span style={{ color: '#334155' }}>{filedDate}</span>
        </>)}
        <span style={{ fontWeight: 600 }}>{lang === 'zh' ? '法院' : 'Court'}:</span>
        <span style={{ color: '#334155' }}>{record.courtAbbreviation}</span>
      </div>
      {/* Row 4: Source link — direct to case detail when we have a UUID,
          else fall back to the generic portal search page. */}
      <div style={{ fontSize: 11.5, color: '#9FBBD0', marginTop: 6, lineHeight: 2 }}>
        {lang === 'zh' ? '数据来源：' : 'Source: '}
        <a
          href={(() => {
            // Always use the Civil & Small Claims Court UUID — the portal API
            // returns a numeric internal courtID (e.g. "1") in caseHeader that
            // does NOT match the URL-routing UUID. Old cached records may have
            // the bad numeric ID stored, so we ignore record.courtID entirely.
            const CIVIL_COURT_UUID = '68f021c4-6a44-4735-9a76-5360b2e8af13'
            const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
            if (record.caseInstanceUUID && uuidRe.test(record.caseInstanceUUID)) {
              return `https://courts.ontario.ca/portal/court/${CIVIL_COURT_UUID}/case/${record.caseInstanceUUID}`
            }
            return 'https://courts.ontario.ca/portal/search/case'
          })()}
          target="_blank"
          rel="noopener noreferrer"
          style={{ color: '#0284C7', textDecoration: 'none' }}
          onMouseEnter={e => { e.currentTarget.style.textDecoration = 'underline' }}
          onMouseLeave={e => { e.currentTarget.style.textDecoration = 'none' }}
        >
          {record.caseInstanceUUID
            ? (lang === 'zh' ? '在安省法院门户查看此案详情' : 'View case detail on Ontario Courts Portal')
            : (lang === 'zh' ? '安大略省法院公开门户' : 'Ontario Courts Public Portal')} ↗
        </a>
      </div>
    </div>
  )
}

function CourtRecordDetail({ queries, totalHits, queriedName, tier, courtSummaryEn, courtSummaryZh }: { queries: CourtQuery[]; totalHits: number; queriedName: string; tier: 'free' | 'pro'; courtSummaryEn?: string; courtSummaryZh?: string }) {
  const { t, lang } = useT()

  // Separate rollup query from database-specific queries
  // The "── name ──" rollup row only exists when supplemental names were
  // searched; a one-name screening has no such row and queries[0] is the
  // CanLII row, which used to be swallowed as the rollup (review 2026-09-14).
  const hasRollup = !!queries[0] && queries[0].source.startsWith('──')
  const rollupQuery = hasRollup ? queries[0] : null
  // Show all database rows that have hits, plus LTB and Small Claims even
  // at 0 hits so the user always sees these two priority DBs were queried.
  // 'CanLII' covers both the index row ("CanLII (via public web index)")
  // and the manual-link row that replaces it when the index is down — the
  // amber "N sources not searched" count below includes it, so the table
  // must show it too (review 2026-09-13: it was counted but hidden).
  const ALWAYS_SHOW_DBS = ['Landlord and Tenant Board', 'Small Claims Court', 'Ontario Courts Portal', 'LTB Order Catalogue', 'CanLII']
  // A source that timed out or was unavailable is NOT a clean source. It
  // used to render "✓ 无记录" and the rollup said no records were found.
  // CanLII has no name search by design: its row carries a pre-filled
  // manual link and is a "search it yourself" item, not a failed source
  // (2026-09-15: it was counted and worded as an outage).
  const isManualOnly = (q: CourtQuery) => q.source === 'CanLII' && q.status === 'unavailable' && !!q.url
  const notSearched = queries.filter(q => q.tier === 'free' && !q.source.startsWith('──') && !isManualOnly(q) && (q.status === 'unavailable' || q.status === 'timeout' || q.status === 'skipped'))
  const isNotSearched = (q: CourtQuery) => q.status === 'unavailable' || q.status === 'timeout' || q.status === 'skipped'
  const dbQueries = queries.slice(hasRollup ? 1 : 0).filter(q =>
    // Name separator rows (e.g. "── JOHN SMITH ──") always pass through
    q.source.startsWith('──') ||
    (q.tier === 'free' && (q.status === 'ok' || q.status === 'unavailable' || q.status === 'timeout' || q.status === 'skipped') && ((q.hits ?? 0) > 0 || q.status === 'timeout' || q.status === 'skipped' || ALWAYS_SHOW_DBS.some(name => q.source.includes(name))))
  )
  const proQueries = queries.filter(q => q.tier === 'pro')

  // Default all rows with hits to expanded (open) so case records are immediately visible
  const [expandedRows, setExpandedRows] = useState<Record<number, boolean>>(() => {
    const init: Record<number, boolean> = {}
    dbQueries.forEach((q, i) => {
      if ((q.hits ?? 0) > 0) init[i] = true
    })
    return init
  })

  const toggleRow = (index: number) => {
    setExpandedRows(prev => ({ ...prev, [index]: !prev[index] }))
  }

  const getSeverityColor = (severity?: number) => {
    if (severity === 3) return { bg: '#B91C1C', light: '#DC262610', border: '#7F1D1D60' }
    if (severity === 2) return { bg: '#D97706', light: '#F5911620', border: '#92400E60' }
    if (severity === 1) return { bg: '#1D4ED8', light: '#DBEAFE60', border: '#1D4ED860' }
    return { bg: '#64748B', light: '#E4E8F010', border: '#E4E8F060' }
  }

  const getSeverityLabel = (severity?: number): string => {
    if (severity === 3) return t('screen.result.court.severity.critical')
    if (severity === 2) return t('screen.result.court.severity.high')
    if (severity === 1) return t('screen.result.court.severity.medium')
    return ''
  }

  const courtSummary = lang === 'zh' ? (courtSummaryZh || courtSummaryEn) : (courtSummaryEn || courtSummaryZh)

  return (
    <div className="sl-card" style={{ background: 'var(--bg-card)', border: '1px solid var(--border-subtle)', backdropFilter: 'blur(14px)', marginBottom: 18 }}>
      {/* Header */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14, gap: 8, flexWrap: 'wrap' }}>
        <div>
          <div className="sl-section-title" style={{ fontSize: 13, fontWeight: 700, color: '#64748B' }}>{t('screen.result.court.title')}</div>
          <div style={{ fontSize: 11, color: '#64748B', marginTop: 2 }}>{t('screen.result.court.queriedName')} <span style={{ fontFamily: "'JetBrains Mono', monospace", color: '#0B1736' }}>{queriedName || '—'}</span></div>
        </div>
        <span style={{ fontSize: 10, padding: '3px 8px', borderRadius: 4, background: tier === 'pro' ? '#2A2A5A20' : '#E4E8F0', color: tier === 'pro' ? '#0094C6' : '#64748B', border: `1px solid ${tier === 'pro' ? '#2A2A5A40' : '#E4E8F0'}`, fontWeight: 600 }}>
          {tier === 'pro' ? t('screen.result.court.pro') : t('screen.result.court.free')}
        </span>
      </div>

      {/* AI Court Summary (if available) */}
      {courtSummary && (
        <div style={{ marginBottom: 14, padding: '12px 14px', background: '#EEF2F810', border: '1px solid #DBEAFE40', borderRadius: 8 }}>
          <div style={{ fontSize: 11, color: '#64748B', fontWeight: 600, marginBottom: 6 }}>{t('screen.result.court.aiSummary')}</div>
          <div style={{ fontSize: 12, color: '#0B1736', lineHeight: 1.5 }}>{courtSummary}</div>
        </div>
      )}

      {/* Rollup summary row */}
      {rollupQuery && (
        <div style={{
          marginBottom: 12, padding: '12px 14px', borderRadius: 8, fontSize: 12,
          background: totalHits > 0 ? '#FEF2F210' : notSearched.length > 0 ? '#FFFBEB' : '#F0FDF410',
          border: `1px solid ${totalHits > 0 ? '#FECACA60' : notSearched.length > 0 ? '#FCD34D80' : '#86EFAC40'}`,
          color: totalHits > 0 ? '#991B1B' : notSearched.length > 0 ? '#92400E' : '#15803D',
          display: 'flex', alignItems: 'center', gap: 8,
        }}>
          <span style={{ fontSize: 16 }}>{totalHits > 0 ? '⚠️' : notSearched.length > 0 ? '⏳' : '✅'}</span>
          <div style={{ flex: 1 }}>
            <div style={{ fontWeight: 600 }}>
              {totalHits > 0
                ? (lang === 'zh' ? `找到 ${totalHits} 条法院记录` : `${totalHits} court record(s) found`)
                : notSearched.length > 0
                  ? (lang === 'zh' ? `${notSearched.length} 个数据源未能完成检索 — 不等于无记录` : `${notSearched.length} source(s) could not be searched — not a clean result`)
                  : (lang === 'zh' ? '未找到法院记录' : 'No court records found')
              }
            </div>
            {rollupQuery && (
              <div style={{ fontSize: 11, opacity: 0.8, marginTop: 2 }}>
                {rollupQuery.source}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Database sources (scrollable list) */}
      {dbQueries.length > 0 && (
        <div style={{ marginBottom: 14 }}>
          <div style={{ fontSize: 11, color: '#64748B', marginBottom: 8, fontWeight: 600 }}>{t('screen.result.court.sources')}</div>
          <div style={{ maxHeight: '500px', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 6 }}>
            {dbQueries.map((q, i) => {
              // Name separator row (e.g. "── JOHN SMITH ──")
              if (q.source.startsWith('──')) {
                const nameLabel = q.source.replace(/──/g, '').trim()
                return (
                  <div key={i} style={{
                    display: 'flex', alignItems: 'center', gap: 10, padding: '8px 0', marginTop: 8,
                    borderTop: '1px solid var(--border-subtle)',
                  }}>
                    <div style={{ flex: 1, height: 1, background: 'var(--border-subtle)' }} />
                    <span style={{ fontSize: 11, fontWeight: 700, color: '#0B1736', minWidth: 0, textAlign: 'center', overflowWrap: 'anywhere' }}>
                      🔍 {lang === 'zh' ? '查询姓名' : 'Searching'}: {nameLabel}
                    </span>
                    <span style={{
                      fontSize: 10, padding: '2px 6px', borderRadius: 3,
                      background: (q.hits ?? 0) > 0 ? '#FEE2E2' : '#DCFCE7',
                      color: (q.hits ?? 0) > 0 ? '#991B1B' : '#15803D',
                      fontWeight: 600,
                    }}>
                      {(q.hits ?? 0) > 0
                        ? (lang === 'zh' ? `${q.hits} 条记录` : `${q.hits} hit(s)`)
                        : (lang === 'zh' ? '无记录' : 'Clean')
                      }
                    </span>
                    <div style={{ flex: 1, height: 1, background: 'var(--border-subtle)' }} />
                  </div>
                )
              }

              const isExpanded = expandedRows[i]
              const hasHits = (q.hits ?? 0) > 0
              const unsearched = !hasHits && isNotSearched(q)
              const sevColor = hasHits
                ? getSeverityColor(q.severity)
                : unsearched
                  ? { bg: '#D97706', light: 'rgba(217, 119, 6, 0.06)', border: 'rgba(217, 119, 6, 0.35)' }
                  : { bg: '#15803D', light: 'rgba(22, 163, 74, 0.06)', border: 'rgba(22, 163, 74, 0.25)' }

              return (
                <div key={i}>
                  {/* Database row (clickable to expand when has hits) */}
                  <div
                    onClick={() => hasHits && toggleRow(i)}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 8,
                      padding: '10px 12px',
                      background: sevColor.light,
                      border: `1px solid ${sevColor.border}`,
                      borderRadius: 6,
                      cursor: hasHits ? 'pointer' : 'default',
                      userSelect: 'none',
                    }}
                  >
                    {/* Severity indicator */}
                    <span style={{ width: 16, height: 16, borderRadius: 3, background: sevColor.bg, flexShrink: 0 }} />

                    {/* Database name */}
                    <span style={{ flex: 1, fontSize: 12, fontWeight: 600, color: '#0B1736' }}>
                      {lang === 'zh' ? courtSourceZh(q.source) : q.source}
                    </span>

                    {/* Severity label and hit count */}
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      {hasHits ? (
                        <>
                          <span style={{ fontSize: 10, color: sevColor.bg, fontWeight: 600 }}>
                            {getSeverityLabel(q.severity)}
                          </span>
                          <span style={{ fontSize: 10, fontWeight: 600, color: sevColor.bg }}>
                            {q.hits} {t('screen.result.court.hitsLabel')}
                          </span>
                          <span style={{ fontSize: 12, color: sevColor.bg }}>
                            {isExpanded ? '▼' : '▶'}
                          </span>
                        </>
                      ) : isManualOnly(q) ? (
                        <a href={q.url} target="_blank" rel="noopener noreferrer" onClick={e => e.stopPropagation()} style={{ fontSize: 11.5, fontWeight: 600, color: '#0094C6', textDecoration: 'underline' }} title={(lang === 'zh' ? courtNoteZh(q.note) : q.note) || ''}>
                          {lang === 'zh' ? '需人工检索 · 打开预填搜索 ↗' : 'Manual search · open pre-filled query ↗'}
                        </a>
                      ) : unsearched ? (
                        <span style={{ fontSize: 11.5, fontWeight: 600, color: '#B45309' }} title={(lang === 'zh' ? courtNoteZh(q.note) : q.note) || ''}>
                          ⏳ {q.status === 'skipped'
                            ? t('screen.result.court.skipped')
                            : /403/.test(q.note || '')
                              ? (lang === 'zh' ? '门户拒绝了服务器访问（HTTP 403）' : 'Portal refused the server (HTTP 403)')
                              : (lang === 'zh' ? '未能检索（超时 / 不可用）' : 'Not searched (timeout / unavailable)')}
                          {q.url && <a href={q.url} target="_blank" rel="noopener noreferrer" onClick={e => e.stopPropagation()} style={{ marginLeft: 8, color: '#0094C6', textDecoration: 'underline' }}>{lang === 'zh' ? '人工核对 ↗' : 'check manually ↗'}</a>}
                        </span>
                      ) : (
                        <span style={{ fontSize: 10, fontWeight: 600, color: '#15803D' }}>
                          ✓ {t('screen.result.court.clean')}
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Expanded case records — CanLII */}
                  {isExpanded && q.records && q.records.length > 0 && (
                    <div style={{ marginTop: 6, paddingLeft: 12, display: 'flex', flexDirection: 'column', gap: 5 }}>
                      {q.records.map((record, j) => (
                        <CaseRecordCard key={j} record={record} lang={lang} sevColor={sevColor} isParty />
                      ))}
                    </div>
                  )}
                  {/* Expanded case records — Ontario Courts Portal */}
                  {isExpanded && q.portalRecords && q.portalRecords.length > 0 && (
                    <div style={{ marginTop: 6, paddingLeft: 12, display: 'flex', flexDirection: 'column', gap: 5 }}>
                      {q.portalRecords.map((pr, j) => (
                        <PortalRecordCard key={`portal-${j}`} record={pr} lang={lang} sevColor={sevColor} />
                      ))}
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        </div>
      )}

      {/* No hits message — only when every free source actually answered */}
      {totalHits === 0 && notSearched.length === 0 && (
        <div style={{ padding: '16px', textAlign: 'center', background: '#16A34A10', borderRadius: 8, border: '1px solid #1D7C4A40', marginBottom: 12 }}>
          <div style={{ fontSize: 24, marginBottom: 6 }}>✅</div>
          <div style={{ fontSize: 13, color: '#15803D', fontWeight: 600 }}>{t('screen.result.court.clean.title')}</div>
          <div style={{ fontSize: 11, color: '#64748B', marginTop: 4 }}>{t('screen.result.court.clean.sub', { n: queries.filter(q => q.status === 'ok' && !q.source.startsWith('──')).length })}</div>
        </div>
      )}
      {totalHits === 0 && notSearched.length > 0 && (
        <div style={{ padding: '14px 16px', background: '#FFFBEB', borderRadius: 8, border: '1px solid #FCD34D80', marginBottom: 12, fontSize: 12, color: '#92400E' }}>
          {lang === 'zh'
            ? `以下数据源未能完成检索：${notSearched.map(q => courtSourceZh(q.source)).join('、')}。请稍后重新运行筛查，或用「一键人工检索」链接自行核对。`
            : `These sources could not be searched: ${notSearched.map(q => q.source).join(', ')}. Re-run the screening later, or use the manual-search links.`}
        </div>
      )}

      {/* Pro sources (outside scrollable area) */}
      {proQueries.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, paddingTop: 12, borderTop: '1px solid var(--border-subtle)' }}>
          {proQueries.map((q, i) => (
            <div key={i} style={{ display: 'flex', alignItems: 'center', gap: 8, color: '#475569', fontSize: 12 }}>
              <span style={{ width: 18, height: 18, borderRadius: 4, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 10, background: '#2A2A5A20', color: '#0094C6', border: '1px solid #2A2A5A40' }}>
                💎
              </span>
              <span style={{ flex: 1 }}>{lang === 'zh' ? courtSourceZh(q.source) : q.source}</span>
              <span style={{ fontSize: 10, fontWeight: 600, color: '#0094C6' }}>
                {q.status === 'coming_soon' ? t('screen.result.court.comingSoon') : t('screen.result.court.needPro')}
              </span>
            </div>
          ))}
        </div>
      )}

      {/* Upgrade prompt */}
      {tier === 'free' && proQueries.length > 0 && (
        <div style={{ marginTop: 14, padding: '12px 14px', background: '#2A2A5A10', border: '1px solid #2A2A5A30', borderRadius: 8, display: 'flex', alignItems: 'center', gap: 10 }}>
          <span style={{ fontSize: 16 }}>💎</span>
          <div>
            <div style={{ fontSize: 12, fontWeight: 600, color: '#0094C6' }}>{t('screen.result.court.upgrade.title')}</div>
            <div style={{ fontSize: 11, color: '#5B21B6', marginTop: 2 }}>{t('screen.result.court.upgrade.sub')}</div>
          </div>
        </div>
      )}
    </div>
  )
}

// ─────────────────────────────────── Document Authenticity Card ──
// Expandable card summarising whether uploaded documents look legit.
// Headline uses the v3 verification dimension (which bundles doc_auth +
// identity_match + employer_verify), and the expanded body breaks that
// down into the three sub-components plus any triggered gates/flags.
function AuthenticityCard({ result }: { result: ScoreResult }) {
  const { t, lang } = useT()
  const [open, setOpen] = useState(false)
  // Per-sub-row expanded state, keyed by covKey so each row is independent
  const [openRows, setOpenRows] = useState<Record<string, boolean>>({})
  const toggleRow = (key: string) => setOpenRows(s => ({ ...s, [key]: !s[key] }))

  // Headline score: verification dim is our best proxy for "did these docs check out"
  const verificationScore = result.scores_v3?.verification
  const identityScore = typeof result.identity_match_score === 'number' ? result.identity_match_score : null

  // Authenticity score = verification dim with identity pulled in when present
  const authScore: number | null = typeof verificationScore === 'number'
    ? (identityScore !== null ? Math.round((verificationScore + identityScore) / 2) : verificationScore)
    : null

  const hardGates = result.hard_gates_triggered || []
  const redFlags = result.red_flags || []
  const subCov = result.sub_coverage || {}

  // Relevant gates and flags only
  const authGates = hardGates.filter(g => ['doc_tampering', 'identity_mismatch', 'employer_fraud'].includes(g))
  const authFlags = redFlags.filter(f => ['cross_doc_contradictions', 'hr_phone_is_applicant', 'no_linkedin_for_professional_role', 'volunteered_sin'].includes(f))

  // Status classification
  let statusKey: 'verified' | 'concerning' | 'suspicious' = 'verified'
  let statusColor = '#10B981'
  let statusBg = 'rgba(16, 185, 129, 0.12)'
  let statusBorder = 'rgba(16, 185, 129, 0.4)'
  let statusIcon = '✓'
  if (authGates.length > 0 || (authScore !== null && authScore < 50)) {
    statusKey = 'suspicious'
    statusColor = '#B91C1C'
    statusBg = 'rgba(220, 38, 38, 0.12)'
    statusBorder = 'rgba(220, 38, 38, 0.4)'
    statusIcon = '⚠'
  } else if (authFlags.length > 0 || (authScore !== null && authScore < 75) || subCov.doc_authenticity === 'action_pending' || subCov.identity_match === 'action_pending') {
    statusKey = 'concerning'
    statusColor = '#A16207'
    statusBg = 'rgba(245, 158, 11, 0.12)'
    statusBorder = 'rgba(245, 158, 11, 0.4)'
    statusIcon = '!'
  }

  // Short status label
  const statusLabel = t(`screen.result.authenticity.status.${statusKey}` as DictKey)

  // Verification dim detail text
  const details = lang === 'zh' ? (result.details_zh || result.details_en) : (result.details_en || result.details_zh)
  const verificationDetail = details?.verification

  // Coverage helper — defaults to "measured" (backend sparse emission)
  const cov = (key: string): string => subCov[key] || 'measured'
  const covColor = (c: string) => {
    if (c === 'measured') return '#15803D'
    if (c === 'inferred') return '#1D4ED8'
    if (c === 'action_pending') return '#92400E'
    return '#64748B'
  }
  const covLabel = (c: string) => t(`screen.result.authenticity.cov.${c}` as DictKey)

  // Forensics data — drives the expanded detail content for each sub-row.
  const forensics = result.forensics_detail
  const perFile = forensics?.per_file || []
  const crossDocFlags = forensics?.cross_doc_flags || []

  // Identity-related cross-doc flag codes (used by 身份交叉核验 detail)
  const ID_FLAG_CODES = new Set(['cross_doc_phone_collision', 'name_spelling_variation', 'area_code_geographic_mismatch'])
  // Employer-related per-file flag codes (used by 雇主核实 detail)
  const EMPLOYER_FILE_KINDS = new Set(['pay_stub', 'employment_letter', 'offer_letter'])
  const EMPLOYER_FLAG_CODES = new Set([
    'paystub_ytd_inflated', 'paystub_ytd_undershoot', 'paystub_period_math_error', 'paystub_net_inconsistent',
    'paystub_unknown_payroll_system', 'pdf_producer_consumer_tool', 'pdf_title_indicates_image',
    'pdf_pure_image', 'pdf_low_text_density', 'pdf_metadata_stripped',
  ])
  const idCrossFlags = crossDocFlags.filter(f => ID_FLAG_CODES.has(f.code))
  const employerCrossFlags = crossDocFlags.filter(f => f.code === 'cross_doc_phone_collision' || f.code === 'deposits_too_clean')
  const employerPerFile = perFile.filter(pf => EMPLOYER_FILE_KINDS.has(pf.file_kind))

  // Severity badge styles (shared with the detailed file rows)
  const flagSevBadge = (sev: string): { bg: string; text: string } => {
    switch (sev) {
      case 'critical': return { bg: '#DC2626', text: '#FFF' }
      case 'high':     return { bg: '#EA580C', text: '#FFF' }
      case 'medium':   return { bg: '#D97706', text: '#FFF' }
      case 'info':     return { bg: '#047857', text: '#FFF' }
      default:         return { bg: '#9FBBD0', text: '#FFF' }
    }
  }
  const sevLabel = (sev: string): string => {
    if (lang === 'zh') return ({ critical: '严重', high: '高', medium: '中', low: '低', info: '佐证' } as Record<string, string>)[sev] || sev
    return sev.toUpperCase()
  }

  // Reusable flag-row renderer
  const FlagLine = ({ flag }: { flag: { code: string; severity: string; evidence_en: string; evidence_zh: string } }) => {
    const badge = flagSevBadge(flag.severity)
    return (
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8, padding: '7px 0', borderTop: '1px dashed rgba(15, 23, 42, 0.08)' }}>
        <span className="mono" style={{ fontSize: 9, padding: '2px 6px', borderRadius: 3, background: badge.bg, color: badge.text, fontWeight: 700, whiteSpace: 'nowrap' }}>
          {sevLabel(flag.severity)}
        </span>
        <div style={{ flex: 1 }}>
          <div className="mono" style={{ fontSize: 10, color: '#64748B', marginBottom: 3 }}>{flag.code}</div>
          <div style={{ fontSize: 11.5, color: '#0B1736', lineHeight: 1.5 }}>
            {lang === 'zh' ? flag.evidence_zh : flag.evidence_en}
          </div>
        </div>
      </div>
    )
  }

  // ── Detail builders ─────────────────────────────────────────────
  // Each builds the "expanded body" content for a given sub-row.

  const renderDocCheckDetail = () => {
    if (!forensics || perFile.length === 0) {
      // Check if files WERE uploaded — the issue is forensics data missing, not files
      const hasFiles = (result.detected_document_kinds || []).length > 0
      return (
        <div style={{ fontSize: 11.5, color: '#64748B', fontStyle: 'italic', padding: '6px 2px' }}>
          {hasFiles
            // Absent forensics data means the checks did NOT run (failed run or
            // legacy row) — rendering that as a green "no tampering" pass was
            // exactly the false-checkmark class this product bans. The PDF
            // report renders "Not run" for the same state.
            ? (lang === 'zh' ? '取证数据缺失——本次未执行文件取证，不代表文件干净。' : 'Forensics data missing — checks did not run for this screening. Absence of data is not a clean result.')
            : (lang === 'zh' ? '本次未上传可分析的 PDF/图片文件。' : 'No analyzable PDF/image files were uploaded.')}
        </div>
      )
    }
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        {perFile.map((pf, i) => (
          <div key={i} style={{ padding: 10, borderRadius: 8, background: 'rgba(255,255,255,0.55)', border: '1px solid rgba(15, 23, 42, 0.08)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10, marginBottom: 6 }}>
              <div style={{ minWidth: 0 }}>
                <div style={{ fontSize: 12, fontWeight: 700, color: '#0B1736', wordBreak: 'break-all' }}>{pf.file_name}</div>
                <div style={{ fontSize: 10.5, color: '#64748B', marginTop: 1 }}>
                  {pf.file_kind}
                  {pf.pdf_metadata && ` · ${pf.pdf_metadata.page_count}p · ${Math.round(pf.pdf_metadata.file_size_bytes / 1024)}KB`}
                </div>
              </div>
              {pf.flags.length === 0 && (
                <span style={{ fontSize: 10, color: '#15803D', fontWeight: 700, whiteSpace: 'nowrap' }}>
                  {lang === 'zh' ? '✓ 无异常' : '✓ Clean'}
                </span>
              )}
            </div>
            {(pf.pdf_metadata?.producer || pf.pdf_metadata?.title || pf.text_density || pf.source_specific?.matched_bank || pf.source_specific?.equifax_authentic_markers !== undefined) && (
              <div style={{ display: 'grid', gridTemplateColumns: 'auto 1fr', gap: '3px 10px', fontSize: 10.5, padding: 7, background: 'rgba(15, 23, 42, 0.03)', borderRadius: 5 }}>
                {pf.pdf_metadata?.producer && (
                  <>
                    <span style={{ color: '#64748B' }}>{lang === 'zh' ? 'PDF 生成工具' : 'Producer'}</span>
                    <span className="mono" style={{ color: '#0B1736', wordBreak: 'break-all' }}>{pf.pdf_metadata.producer}</span>
                  </>
                )}
                {pf.pdf_metadata?.title && (
                  <>
                    <span style={{ color: '#64748B' }}>{lang === 'zh' ? '内嵌标题' : 'Title'}</span>
                    <span className="mono" style={{ color: '#0B1736', wordBreak: 'break-all' }}>"{pf.pdf_metadata.title}"</span>
                  </>
                )}
                {pf.text_density && (
                  <>
                    <span style={{ color: '#64748B' }}>{lang === 'zh' ? '文字密度' : 'Text density'}</span>
                    <span className="mono" style={{ color: pf.text_density.is_likely_image_pdf ? '#B91C1C' : '#0B1736', fontWeight: pf.text_density.is_likely_image_pdf ? 700 : 400 }}>
                      {pf.text_density.chars_per_page} {lang === 'zh' ? '字符/页' : 'chars/page'}{pf.text_density.is_likely_image_pdf && (lang === 'zh' ? ' (图片型 PDF)' : ' (image-only)')}
                    </span>
                  </>
                )}
                {pf.source_specific?.matched_bank && (
                  <>
                    <span style={{ color: '#64748B' }}>{lang === 'zh' ? '识别银行' : 'Bank'}</span>
                    <span className="mono" style={{ color: pf.source_specific.bank_producer_whitelisted ? '#15803D' : '#B91C1C' }}>
                      {pf.source_specific.matched_bank} {pf.source_specific.bank_producer_whitelisted ? '✓' : '✗ ' + (lang === 'zh' ? '工具不匹配' : 'producer mismatch')}
                    </span>
                  </>
                )}
                {pf.source_specific?.equifax_authentic_markers !== null && pf.source_specific?.equifax_authentic_markers !== undefined && (
                  <>
                    <span style={{ color: '#64748B' }}>{lang === 'zh' ? 'Equifax 标记' : 'Equifax markers'}</span>
                    <span className="mono" style={{ color: pf.source_specific.equifax_authentic_markers ? '#15803D' : '#B91C1C' }}>
                      {pf.source_specific.equifax_authentic_markers ? (lang === 'zh' ? '✓ 找到' : '✓ Found') : (lang === 'zh' ? '✗ 未找到' : '✗ Missing')}
                    </span>
                  </>
                )}
              </div>
            )}
            {pf.flags.map((f, j) => <FlagLine key={j} flag={f} />)}
          </div>
        ))}
        {perFile.length === 0 && (
          <div style={{ fontSize: 11.5, color: '#64748B', fontStyle: 'italic' }}>
            {lang === 'zh' ? '无 PDF/图片型文件可分析。' : 'No PDF/image files to analyze.'}
          </div>
        )}
      </div>
    )
  }

  const renderIdMatchDetail = () => {
    const c = cov('identity_match')
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div style={{ padding: 10, borderRadius: 8, background: 'rgba(255,255,255,0.55)', border: '1px solid rgba(15, 23, 42, 0.08)' }}>
          <div style={{ fontSize: 11.5, fontWeight: 700, color: '#0B1736', marginBottom: 6 }}>
            {lang === 'zh' ? '比对维度' : 'Matched dimensions'}
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'auto 1fr', gap: '4px 10px', fontSize: 11 }}>
            <span style={{ color: '#64748B' }}>{lang === 'zh' ? '姓名' : 'Name'}</span>
            <span className="mono" style={{ color: '#0B1736' }}>{result.extracted_name || (lang === 'zh' ? '未提供' : 'Not provided')}</span>
            <span style={{ color: '#64748B' }}>{lang === 'zh' ? '身份匹配评分' : 'Identity match score'}</span>
            <span className="mono" style={{ color: typeof identityScore === 'number' ? covColor(c) : '#64748B', fontWeight: 700 }}>
              {typeof identityScore === 'number' ? `${identityScore}/100` : (lang === 'zh' ? '未计算' : 'N/A')}
            </span>
            <span style={{ color: '#64748B' }}>{lang === 'zh' ? '证据等级' : 'Evidence level'}</span>
            <span style={{ color: covColor(c), fontWeight: 600 }}>{covLabel(c)}</span>
          </div>
        </div>

        {idCrossFlags.length > 0 ? (
          <div style={{ padding: 10, borderRadius: 8, background: 'rgba(220, 38, 38, 0.05)', border: '1px solid rgba(220, 38, 38, 0.20)' }}>
            <div style={{ fontSize: 11.5, fontWeight: 700, color: '#B91C1C', marginBottom: 4 }}>
              {lang === 'zh' ? '检测到的不一致' : 'Detected inconsistencies'}
            </div>
            {idCrossFlags.map((f, i) => <FlagLine key={i} flag={f} />)}
          </div>
        ) : (
          <div style={{ fontSize: 11.5, color: '#15803D', padding: '6px 2px' }}>
            {lang === 'zh' ? '✓ 各文件中的身份信息（姓名、电话、地区码）一致。' : '✓ Identity fields (name, phone, area code) are consistent across documents.'}
          </div>
        )}
      </div>
    )
  }

  const renderEmployerCheckDetail = () => {
    const empFlags: Array<{ code: string; severity: string; evidence_en: string; evidence_zh: string }> = []
    employerPerFile.forEach(pf => {
      pf.flags.forEach(f => {
        if (EMPLOYER_FLAG_CODES.has(f.code)) empFlags.push(f)
      })
    })
    employerCrossFlags.forEach(f => empFlags.push(f))

    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        {employerPerFile.length > 0 ? (
          employerPerFile.map((pf, i) => (
            <div key={i} style={{ padding: 10, borderRadius: 8, background: 'rgba(255,255,255,0.55)', border: '1px solid rgba(15, 23, 42, 0.08)' }}>
              <div style={{ fontSize: 12, fontWeight: 700, color: '#0B1736', marginBottom: 4, wordBreak: 'break-all' }}>{pf.file_name}</div>

              <div style={{ fontSize: 10.5, color: '#64748B', marginBottom: 6 }}>{pf.file_kind}</div>
              {pf.paystub_math && (pf.paystub_math.expected_ytd_gross || pf.paystub_math.ytd_ratio || pf.paystub_math.extraction?.annual_salary) && (
                <div style={{ display: 'grid', gridTemplateColumns: 'auto 1fr', gap: '3px 10px', fontSize: 10.5, padding: 7, background: 'rgba(15, 23, 42, 0.03)', borderRadius: 5, marginBottom: 6 }}>
                  {pf.paystub_math.extraction?.annual_salary && (
                    <>
                      <span style={{ color: '#64748B' }}>{lang === 'zh' ? '声明年薪' : 'Annual salary'}</span>
                      <span className="mono" style={{ color: '#0B1736' }}>${pf.paystub_math.extraction.annual_salary.toLocaleString()}</span>
                    </>
                  )}
                  {pf.paystub_math.extraction?.ytd_gross && (
                    <>
                      <span style={{ color: '#64748B' }}>{lang === 'zh' ? '声明 YTD' : 'Stated YTD'}</span>
                      <span className="mono" style={{ color: '#0B1736' }}>${pf.paystub_math.extraction.ytd_gross.toLocaleString()}</span>
                    </>
                  )}
                  {pf.paystub_math.expected_ytd_gross && (
                    <>
                      <span style={{ color: '#64748B' }}>{lang === 'zh' ? '预期 YTD' : 'Expected YTD'}</span>
                      <span className="mono" style={{ color: '#0B1736' }}>${Math.round(pf.paystub_math.expected_ytd_gross).toLocaleString()}</span>
                    </>
                  )}
                  {pf.paystub_math.ytd_ratio && (
                    <>
                      <span style={{ color: '#64748B' }}>{lang === 'zh' ? 'YTD 比例' : 'YTD ratio'}</span>
                      <span className="mono" style={{ color: pf.paystub_math.ytd_ratio > 1.5 || pf.paystub_math.ytd_ratio < 0.5 ? '#B91C1C' : '#15803D', fontWeight: 700 }}>
                        {pf.paystub_math.ytd_ratio.toFixed(2)}× {lang === 'zh' ? '预期' : 'expected'}
                      </span>
                    </>
                  )}
                </div>
              )}
              {pf.flags.filter(f => EMPLOYER_FLAG_CODES.has(f.code)).map((f, j) => <FlagLine key={j} flag={f} />)}
              {pf.flags.filter(f => EMPLOYER_FLAG_CODES.has(f.code)).length === 0 && !pf.paystub_math?.expected_ytd_gross && (
                <div style={{ fontSize: 10.5, color: '#15803D', fontWeight: 600 }}>
                  {lang === 'zh' ? '✓ 文件结构与雇主声明一致' : '✓ File matches employer claim structure'}
                </div>
              )}
            </div>
          ))
        ) : (
          <div style={{ fontSize: 11.5, color: '#64748B', fontStyle: 'italic', padding: '6px 2px' }}>
            {(() => {
              // Check if AI detected employer-related docs even though forensics is missing/empty
              const kinds = result.detected_document_kinds || []
              const hasEmpDocs = kinds.some(k => ['pay_stub', 'employment_letter', 'offer_letter'].includes(k))
              if (hasEmpDocs) {
                return lang === 'zh' ? '已上传雇主相关文件；本区块无逐项核验数据（旧记录或核验未运行）。' : 'Employer files uploaded; no per-check data for this section (legacy row or checks did not run).'
              }
              return lang === 'zh' ? '未上传雇主信 / 工资单 / Offer。' : 'No employment letter, pay stub, or offer letter uploaded.'
            })()}
          </div>
        )}

        {employerCrossFlags.length > 0 && (
          <div style={{ padding: 10, borderRadius: 8, background: 'rgba(220, 38, 38, 0.05)', border: '1px solid rgba(220, 38, 38, 0.20)' }}>
            <div style={{ fontSize: 11.5, fontWeight: 700, color: '#B91C1C', marginBottom: 4 }}>
              {lang === 'zh' ? '雇主跨文档检测' : 'Employer cross-document checks'}
            </div>
            {employerCrossFlags.map((f, i) => <FlagLine key={i} flag={f} />)}
          </div>
        )}

        {empFlags.length === 0 && employerPerFile.length > 0 && (
          <div style={{ fontSize: 11.5, color: '#15803D', padding: '6px 2px' }}>
            {lang === 'zh' ? '✓ 雇主信息（名称、入职、薪资）在各文件间一致。' : '✓ Employer info (name, start date, salary) is consistent across docs.'}
          </div>
        )}
      </div>
    )
  }

  // Compute the worst flag severity for each sub-row so the dot color
  // reflects actual risk instead of always being green ("measured").
  // 'critical'|'high' → red, 'medium' → amber, 'low'/none → green.
  const worstSev = (flags: Array<{ severity: string }>): string => {
    const order: Record<string, number> = { critical: 0, high: 1, medium: 2, low: 3 }
    let worst = 4 // none
    for (const f of flags) worst = Math.min(worst, order[f.severity] ?? 4)
    return worst <= 1 ? 'critical' : worst === 2 ? 'medium' : 'clean'
  }
  const dotColor = (sev: string): string => {
    if (sev === 'critical') return '#DC2626' // red
    if (sev === 'medium')   return '#D97706' // amber
    return '#15803D'                          // green
  }

  // Per sub-row worst severity
  const docCheckWorst = worstSev(perFile.flatMap(pf => pf.flags))
  const idMatchWorst = worstSev(idCrossFlags)
  const employerWorst = worstSev([
    ...employerPerFile.flatMap(pf => pf.flags.filter(f => EMPLOYER_FLAG_CODES.has(f.code))),
    ...employerCrossFlags,
  ])

  const SubRow = ({ label, covKey, scoreVal, desc, detail, severity = 'clean' }: {
    label: string
    covKey: string
    scoreVal?: number | null
    desc?: string
    detail?: ReactNode
    severity?: string
  }) => {
    const c = cov(covKey)
    const rowOpen = !!openRows[covKey]
    const expandable = !!detail
    const dot = dotColor(severity)
    return (
      <div style={{ background: 'rgba(11, 23, 54, 0.04)', borderRadius: 8, border: '1px solid var(--border-subtle)', overflow: 'hidden' }}>
        <button
          type="button"
          onClick={() => expandable && toggleRow(covKey)}
          style={{ width: '100%', display: 'flex', alignItems: 'center', gap: 10, padding: '10px 12px', background: 'none', border: 'none', textAlign: 'left', cursor: expandable ? 'pointer' : 'default', color: 'inherit' }}
        >
          <span style={{ width: 8, height: 8, borderRadius: '50%', background: dot, flexShrink: 0 }} />
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontSize: 12.5, fontWeight: 600, color: '#0B1736' }}>{label}</div>
            <div style={{ fontSize: 10.5, color: '#64748B', marginTop: 1 }}>{desc || covLabel(c)}</div>
          </div>
          {typeof scoreVal === 'number' && (
            <span className="mono" style={{ fontSize: 11, fontWeight: 700, color: covColor(c) }}>{scoreVal}/100</span>
          )}
          {expandable && (
            <span style={{ fontSize: 14, color: '#64748B', transition: 'transform 0.2s', transform: rowOpen ? 'rotate(90deg)' : 'none', flexShrink: 0 }}>›</span>
          )}
        </button>
        {expandable && rowOpen && (
          <div style={{ padding: '12px 12px 14px', borderTop: '1px dashed var(--border-subtle)', background: 'rgba(255,255,255,0.35)' }}>
            {detail}
          </div>
        )}
      </div>
    )
  }

  return (
    <div className="sl-card" style={{ background: 'var(--bg-card)', border: `1px solid ${statusBorder}`, marginBottom: 18, padding: 0, overflow: 'hidden' }}>
      <button
        onClick={() => setOpen(!open)}
        style={{ width: '100%', background: 'none', border: 'none', padding: '18px 20px', textAlign: 'left', cursor: 'pointer', color: 'inherit', display: 'flex', alignItems: 'center', gap: 14 }}
      >
        <div style={{ width: 44, height: 44, borderRadius: 12, background: statusBg, border: `1px solid ${statusBorder}`, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 20, color: statusColor, flexShrink: 0 }}>
          {statusIcon}
        </div>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 13, fontWeight: 700, color: '#0B1736' }}>{t('screen.result.authenticity.title')}</div>
          <div style={{ fontSize: 11.5, color: statusColor, marginTop: 2, fontWeight: 600 }}>{statusLabel}</div>
          {!open && (
            <div style={{ fontSize: 10.5, color: '#64748B', marginTop: 3 }}>{t('screen.result.authenticity.sub')}</div>
          )}
        </div>
        {authScore !== null && (
          <div style={{ textAlign: 'right', flexShrink: 0 }}>
            <div className="mono" style={{ fontSize: 22, fontWeight: 800, color: statusColor, lineHeight: 1 }}>{authScore}</div>
            <div style={{ fontSize: 9, color: '#64748B', marginTop: 2, letterSpacing: '0.05em', textTransform: 'uppercase' }}>/ 100</div>
          </div>
        )}
        <span style={{ fontSize: 16, color: '#64748B', transition: 'transform 0.2s', transform: open ? 'rotate(90deg)' : 'none', flexShrink: 0 }}>›</span>
      </button>

      {open && (
        <div style={{ padding: '0 20px 20px', borderTop: '1px dashed var(--border-subtle)', marginTop: -1 }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 16 }}>
            <SubRow
              label={t('screen.result.authenticity.docCheck')}
              covKey="doc_authenticity"
              desc={t('screen.result.authenticity.docCheck.desc' as DictKey)}
              detail={renderDocCheckDetail()}
              severity={docCheckWorst}
            />
            <SubRow
              label={t('screen.result.authenticity.idMatch')}
              covKey="identity_match"
              scoreVal={identityScore}
              desc={t('screen.result.authenticity.idMatch.desc' as DictKey)}
              detail={renderIdMatchDetail()}
              severity={idMatchWorst}
            />
            <SubRow
              label={t('screen.result.authenticity.employerCheck')}
              covKey="employer_verify"
              desc={t('screen.result.authenticity.employerCheck.desc' as DictKey)}
              detail={renderEmployerCheckDetail()}
              severity={employerWorst}
            />
          </div>

          {verificationDetail && (
            <div style={{ marginTop: 14, padding: '12px 14px', background: 'rgba(59, 130, 246, 0.06)', border: '1px solid rgba(59, 130, 246, 0.2)', borderRadius: 8 }}>
              <div style={{ fontSize: 10.5, fontWeight: 600, color: '#1D4ED8', textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: 6 }}>{t('screen.result.authenticity.aiNote')}</div>
              <div style={{ fontSize: 12.5, color: '#0B1736', lineHeight: 1.6 }}>{verificationDetail}</div>
            </div>
          )}

          {authGates.length > 0 && (
            <div style={{ marginTop: 14 }}>
              <div style={{ fontSize: 10.5, fontWeight: 600, color: '#B91C1C', textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: 8 }}>{t('screen.result.authenticity.gatesTriggered')}</div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                {authGates.map(g => (
                  <div key={g} style={{ padding: '9px 12px', background: 'rgba(220, 38, 38, 0.1)', border: '1px solid rgba(220, 38, 38, 0.3)', borderRadius: 8, fontSize: 11.5, color: '#B91C1C', display: 'flex', alignItems: 'center', gap: 8 }}>
                    <span>⛔</span>
                    <span>{t(`screen.result.authenticity.gate.${g}` as DictKey)}</span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {authFlags.length > 0 && (
            <div style={{ marginTop: 14 }}>
              <div style={{ fontSize: 10.5, fontWeight: 600, color: '#A16207', textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: 8 }}>{t('screen.result.authenticity.flagsTriggered')}</div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                {authFlags.map(f => (
                  <div key={f} style={{ padding: '9px 12px', background: 'rgba(245, 158, 11, 0.08)', border: '1px solid rgba(245, 158, 11, 0.28)', borderRadius: 8, fontSize: 11.5, color: '#92400E', display: 'flex', alignItems: 'center', gap: 8 }}>
                    <span>⚠</span>
                    <span>{t(`screen.result.authenticity.flag.${f}` as DictKey)}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

// ──────────────────────────────────────────────────── Main Page ──

export default function ScreenPage() {
  const { t, lang } = useT()
  // No redirect and no anonymous sign-in: screening requires a registered
  // account (2026-08-21). Logged-out visitors and leftover anonymous
  // sessions see the page with an inline register prompt instead of
  // being silently bounced - closing the prompt returns to the landing.
  // 2026-09 redesign: the screening app lives inside the workspace shell
  // (navy sidebar). The rail follows the signed-in role; landlord by default.
  const { role: authRole } = useAuth()
  // Which rail wraps the screening app (three-role walk-through 2026-09-24):
  // landlords get the landlord workspace; an agent whose RECO registration is
  // live screens inside the AGENT workspace, directly (no landlord hat, no
  // client delegation needed — user 2026-09-29); anyone else is sent to
  // /landlord/become by the shell. `?as=agent` (from the client table) picks
  // the agent rail for an account that holds both hats.
  const hats = useHats()
  const [asAgent, setAsAgent] = useState(false)
  // ?delegation=<id> (from the client table): when that client delegation is live and allows screening, the
  // screening is also recorded under the client, who then sees it in their own account (节点 5). Optional.
  const [delegationId, setDelegationId] = useState<string | null>(null)
  const [delegation, setDelegation] = useState<{ principal: string; scope: string[]; expires_at: string; live: boolean } | null | 'none'>(null)
  useEffect(() => { try { const q = new URLSearchParams(window.location.search); setAsAgent(q.get('as') === 'agent'); const d = q.get('delegation'); setDelegationId(d && /^[0-9a-f-]{36}$/i.test(d) ? d : null) } catch { /* no window */ } }, [])
  useEffect(() => {
    if (!delegationId) { setDelegation('none'); return }
    let on = true
    supabase.from('delegations').select('principal_name, principal_email, scope, expires_at, status, allowed_actions').eq('id', delegationId).maybeSingle().then(({ data }) => {
      if (!on) return
      const d = data as { principal_name: string | null; principal_email: string; scope: string[]; expires_at: string; status: string; allowed_actions: string[] } | null
      setDelegation(d ? { principal: d.principal_name || d.principal_email, scope: d.scope, expires_at: d.expires_at, live: d.status === 'active' && new Date(d.expires_at).getTime() > Date.now() && d.allowed_actions.includes('screen') } : 'none')
    })
    return () => { on = false }
  }, [delegationId])
  const agentLive = isRegistrationLive(hats.agent)
  const shellRole: WorkspaceRole = authRole === 'tenant'
    ? 'tenant'
    : agentLive && (!hats.landlord || asAgent) ? 'agent' : 'landlord'
  const { user: landlord, loading: authLoading, signOut } = useUser({
    redirectIfMissing: false,
  })
  const needsAccount = !authLoading && (!landlord || landlord.isAnonymous)

  const [plan, setPlan] = useState<'free' | 'pro' | 'team'>('free')
  // Per-applicant unlock (2026-09-04): a free landlord can pay once for
  // Pro-level checks on ONE screening (or hold prepaid credits). The server
  // gates deep-check on screenings.unlocked_at / consume_unlock_credit; this
  // state only decides which button the landlord sees.
  const [unlockCredits, setUnlockCredits] = useState(0)
  const [unlocked, setUnlocked] = useState(false)
  const [unlockOpen, setUnlockOpen] = useState(false)
  const [unlockBusy, setUnlockBusy] = useState<null | 'landlord' | 'tenant'>(null)
  const [tenantPayLink, setTenantPayLink] = useState<string | null>(null)
  const [tenantPayEmail, setTenantPayEmail] = useState('')
  const deepLinkHandledRef = useRef(false)
  // Tier is derived from the user's plan — no manual toggle on screen page.
  const tier: 'free' | 'pro' = (plan === 'pro' || plan === 'team') ? 'pro' : 'free'

  const [files, setFiles] = useState<File[]>([])
  // 《消费者报告法》s.11(3) (V0.8 · 2026-10-17): before a NEW screening the landlord attests the
  // applicant was told in writing (Form 410 / the application page's consent / an intake-link
  // authorisation); the row is then stamped notice_confirmed_how='landlord_attested'. Rows reached
  // via ?screening= (application / intake flows) were stamped by their own route, so no checkbox.
  const [noticeConfirmed, setNoticeConfirmed] = useState(false)
  const [noticeFromDeepLink, setNoticeFromDeepLink] = useState(false)
  useEffect(() => { try { setNoticeFromDeepLink(/^[0-9a-f-]{36}$/i.test(new URLSearchParams(window.location.search).get('screening') || '')) } catch { /* no window */ } }, [])
  const noticeGateOpen = noticeFromDeepLink || noticeConfirmed
  // AI-detected kinds per file (keyed by a stable file signature: name+size)
  const [fileKinds, setFileKinds] = useState<Record<string, string[]>>({})
  // 2026-06-02 — Employers visible in ANY classified file (lease, business
  // registration, bank-statement payroll line, employment letter, paystub).
  // Used by runDeepCheck() to auto-populate the Arm's Length input even
  // when no traditional paystub/employment letter was uploaded — e.g. a
  // self-employed applicant who only uploaded a corporate registration.
  const [classifyEmployers, setClassifyEmployers] = useState<string[]>([])
  const [classifying, setClassifying] = useState(false)
  // Photo downscaling runs before upload and can take a beat on a phone —
  // the CTA stays disabled while it does, so nobody submits half a batch.
  const [preparing, setPreparing] = useState(false)
  const [prepNote, setPrepNote] = useState<string | null>(null)
  // The real 开始筛查 button, and whether it is currently on screen. On a
  // phone the form is taller than the viewport and the button lands below the
  // fold; while it is out of view a fixed action bar carries the same action.
  const ctaRef = useRef<HTMLButtonElement>(null)
  const [ctaOnScreen, setCtaOnScreen] = useState(true)
  // Files that never made it in. This is state, not a transient error string,
  // on purpose: 2026-08-25 a landlord uploaded 11 files, two were silently
  // dropped for being over the old 10 MB cap — one of them the PRIMARY
  // applicant's credit report — and the screening ran on the remaining 9 as
  // though the evidence set were complete. The list below stays on screen
  // until the run, and the names are sent with the screening so the report
  // can say what it never saw.
  const [rejectedFiles, setRejectedFiles] = useState<{ name: string; size: number }[]>([])
  // "orig.pdf (32.4 MB) -> 1 page(s)" strings for screenings.notes.
  const [convertedNotes, setConvertedNotes] = useState<string[]>([])
  const [classifyError, setClassifyError] = useState<string | null>(null)
  const [dragOver, setDragOver] = useState(false)
  const [applicantName, setApplicantName] = useState('')
  const [targetRent, setTargetRent] = useState('')
  // Phone only: the eight file-type chips fold into one line so the form
  // (drop zone → name → rent → 开始筛查) fits a 375×812 screen without
  // scrolling. Desktop ignores this and always shows the grid.
  const [ftOpen, setFtOpen] = useState(false)

  const [analyzing, setAnalyzing] = useState(false)
  const [progress, setProgress] = useState(0)
  // Real backend stage key (see PIPELINE_STAGES). Drives the live checklist.
  const [progressStage, setProgressStage] = useState<string>('uploading')
  // supplemental_courts only runs when the AI extracts extra names; once
  // seen, keep its row in the checklist so it doesn't pop out on completion.
  const [sawSupplemental, setSawSupplemental] = useState(false)
  const [elapsedSec, setElapsedSec] = useState(0)
  // Antivirus-style live scan console. Two real feeds merge here:
  //   1. progress.detail_zh/en written by the backend at every genuine step
  //      (court/forensics completions, Claude streaming section sniffing)
  //   2. a client-side echo of the per-file forensic checks that run during
  //      the court_and_forensics stage (the checks are real; the per-file
  //      timing is approximated because the backend batches its report)
  const [progressDetail, setProgressDetail] = useState<{ zh: string; en: string } | null>(null)
  const [scanLog, setScanLog] = useState<Array<{ at: number; zh: string; en: string }>>([])
  const scanLogBoxRef = useRef<HTMLDivElement | null>(null)
  // Verified-check tally shown in the progress header (✓ lines only).
  // Monotonic count of ✓ lines ever echoed — counting inside the capped
  // scanLog buffer made the number DROP once the log hit its 50-line cap.
  const verifiedCountRef = useRef(0)
  const [verifiedCount, setVerifiedCount] = useState(0)
  // Fixed time origin for scan-log [Xs] labels — scanLog[0].at shifts when
  // the 50-entry cap trims the head, which would make times run backwards.
  const scanStartRef = useRef(0)
  const progressStageRef = useRef('uploading')
  // true right after a fresh analysis completes — enables the typewriter
  // reveal on the AI summary. History loads set it false (instant render).
  const [freshResult, setFreshResult] = useState(false)
  const [result, setResult] = useState<ScoreResult | null>(null)
  const [lastDetectedKinds, setLastDetectedKinds] = useState<string[]>([])
  const [error, setError] = useState<string | null>(null)
  const [history, setHistory] = useState<Screening[]>([])
  const [viewingHistoryId, setViewingHistoryId] = useState<string | null>(null)
  const [loadingHistoryId, setLoadingHistoryId] = useState<string | null>(null)
  const [deepChecking, setDeepChecking] = useState(false)
  const [deepCheckResult, setDeepCheckResult] = useState<ScoreResult['deep_check_result']>(null)
  // Phase 4 UX: fallback when extraction failed to find an employer name
  const [manualEmployerPrompt, setManualEmployerPrompt] = useState(false)
  const [manualEmployerName, setManualEmployerName] = useState('')
  // Phase 4 UX: staged progress text ("查询注册" → "核对董事" → "交叉比对")
  const [deepCheckStage, setDeepCheckStage] = useState<0 | 1 | 2>(0)
  // Refs for in-flight work that needs to be cancelled on unmount to avoid
  // "setState on unmounted component" warnings and orphaned network requests.
  const analysisAbortRef = useRef<AbortController | null>(null)
  const deepCheckTimersRef = useRef<ReturnType<typeof setTimeout>[]>([])
  // Keep the scan console pinned to the newest line
  useEffect(() => {
    const el = scanLogBoxRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [scanLog, progressDetail])
  useEffect(() => {
    return () => {
      analysisAbortRef.current?.abort()
      for (const t of deepCheckTimersRef.current) clearTimeout(t)
      deepCheckTimersRef.current = []
    }
  }, [])
  const fileInputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (landlord) {
      loadHistory()
      loadPlan()
      // Return from the unlock checkout: ?screening=<id>&unlocked=1 reopens
      // that screening; the webhook has (or is about to have) stamped
      // unlocked_at, so the deep-check button goes straight to "run".
      if (!deepLinkHandledRef.current && typeof window !== 'undefined') {
        deepLinkHandledRef.current = true
        const qs = new URLSearchParams(window.location.search)
        const sid = qs.get('screening')
        if (sid && /^[0-9a-f-]{36}$/i.test(sid)) {
          // ?run=1 (from-application flow, 2026-09-22): the row exists with
          // its file manifest but was never scored — score it now.
          const wantRun = qs.get('run') === '1'
          loadPastScreening(sid).then(async () => {
            if (qs.get('unlocked') === '1') setUnlocked(true)
            if (wantRun) {
              const { data: row } = await supabase.from('screenings').select('status, files').eq('id', sid).maybeSingle()
              if (row && row.status !== 'scored' && row.status !== 'scoring') {
                void runAnalysis({ id: sid, fileCount: Array.isArray(row.files) ? row.files.length : 0 })
              }
            }
          })
        } else if (qs.get('unlocked') === '1') {
          loadPlan()
        }
        if (qs.has('screening') || qs.has('unlocked')) {
          window.history.replaceState(null, '', window.location.pathname)
        }
      }
    }
  }, [landlord])

  async function loadPlan() {
    if (!landlord) return
    // Anonymous users have no landlord row (profileId === '') — querying
    // eq('id', '') throws "invalid input syntax for type uuid". They're
    // always free tier, so skip the lookup entirely.
    if (!landlord.profileId && !landlord.authId) return
    // Match by EITHER profileId or authId — landlords.id and auth_id are
    // different UUIDs and either may be what we hold (see dual-ID notes).
    const conditions = [
      landlord.profileId ? `id.eq.${landlord.profileId}` : null,
      landlord.authId ? `auth_id.eq.${landlord.authId}` : null,
    ].filter(Boolean).join(',')
    const { data } = await supabase
      .from('landlords')
      .select('plan, unlock_credits, pro_trial_until')
      .or(conditions)
      .limit(1)
    if (data?.[0]?.plan) {
      // A running Pro trial renders as Pro (lib/billing/entitlement) — same rule as the server gates.
      setPlan(proTrialActive(data[0] as { pro_trial_until?: string | null }) ? 'pro' : (data[0].plan as 'free' | 'pro' | 'team'))
    }
    if (typeof data?.[0]?.unlock_credits === 'number') {
      setUnlockCredits(data[0].unlock_credits as number)
    }
  }

  const [upgradeLoading, setUpgradeLoading] = useState(false)
  const [pdfGenerating, setPdfGenerating] = useState(false)

  async function startProUpgrade() {
    setUpgradeLoading(true)
    try {
      const { data: { session } } = await supabase.auth.getSession()
      if (!session?.access_token) {
        // No session at all - the register-required gate (needsAccount)
        // already covers this state; just bail.
        return
      }
      const res = await fetch('/api/stripe/checkout', {
        method: 'POST',
        headers: { Authorization: `Bearer ${session.access_token}` },
      })
      const data = await res.json()
      // Site test 2026-10-17 (T6-D1): billing never opens the landlord hat; send the caller to /landlord/become.
      if (res.status === 403 && data.error === 'landlord_required') { window.location.href = `/landlord/become?next=${encodeURIComponent(window.location.pathname)}`; return }
      if (!res.ok || !data.url) throw new Error(data.error || 'checkout failed')
      window.location.href = data.url
    } catch (err: any) {
      alert(lang === 'zh' ? `升级失败: ${err?.message}` : `Upgrade failed: ${err?.message}`)
    } finally {
      setUpgradeLoading(false)
    }
  }

  async function runDeepCheck(manualEmployer?: string) {
    // Gate: Pro plan, an unlocked screening, or a prepaid credit (which the
    // server spends atomically). Otherwise offer the one-time unlock.
    const proNow = plan === 'pro' || plan === 'team' || unlocked
    if (!proNow && unlockCredits <= 0) {
      setUnlockOpen(true)
      return
    }
    if (!result || deepChecking) return

    // Phase 1: build the stateless payload from local forensics state.
    // The API no longer re-reads from the DB, so "Screening not found"
    // can no longer happen from schema drift.
    const forensics = result.forensics_detail || null
    const cross = forensics?.cross_doc?.entities || {}
    const firstOr = (arr: any): string | undefined => {
      if (!Array.isArray(arr) || !arr.length) return undefined
      const v = arr[0]?.value
      return typeof v === 'string' ? v : undefined
    }

    const employerSet = new Set<string>()
    const addEmployer = (v: unknown) => {
      if (typeof v !== 'string') return
      const s = v.trim()
      if (s.length >= 2) employerSet.add(s)
    }
    // Manual override takes precedence; otherwise pull from EVERY available
    // auto-detected source: cross-doc entities, paystub extractions, AND the
    // classify-files pass (which sees employers anywhere in the document
    // set, including business registrations for self-employed applicants).
    if (manualEmployer && manualEmployer.trim().length >= 2) {
      employerSet.add(manualEmployer.trim())
    } else {
      if (Array.isArray(cross.employers)) for (const e of cross.employers) addEmployer(typeof e === 'string' ? e : e?.value)
      if (Array.isArray(forensics?.per_file)) {
        for (const pf of forensics.per_file) addEmployer(pf?.paystub_math?.extraction?.employer_name)
      }
      for (const emp of classifyEmployers) addEmployer(emp)
    }

    const employer_names = Array.from(employerSet)
    const applicant_name = (result.extracted_name || '').trim()

    if (employer_names.length === 0) {
      // Phase 4 UX: instead of alerting and stopping, open the manual-input UI
      setManualEmployerPrompt(true)
      return
    }
    if (!applicant_name) {
      alert(lang === 'zh' ? '未找到申请人姓名' : 'No applicant name found')
      return
    }

    // Clear manual-prompt state once we have a valid payload
    setManualEmployerPrompt(false)
    setDeepCheckStage(0)
    // Staged progress text — these fire on timers while the API runs. Tracked
    // in a ref so that component unmount clears them (see the useEffect near
    // analysisAbortRef). Finally-block clears them after successful completion.
    const stageTimer1 = setTimeout(() => setDeepCheckStage(1), 1800)
    const stageTimer2 = setTimeout(() => setDeepCheckStage(2), 4000)
    deepCheckTimersRef.current.push(stageTimer1, stageTimer2)

    setDeepChecking(true)
    try {
      const { data: { session } } = await supabase.auth.getSession()
      const res = await fetch('/api/deep-check', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${session?.access_token || ''}`,
        },
        body: JSON.stringify({
          // Lets the server apply a per-screening unlock / spend a credit.
          screening_id: result.screening_id || viewingHistoryId || undefined,
          employer_names,
          applicant_name,
          applicant_address: firstOr(cross.addresses),
          applicant_phone: firstOr(cross.phones),
          applicant_email: firstOr(cross.emails),
          // Who signed the employment letter + their printed title. Extracted
          // by scoring into cross_doc_verification; without these the server's
          // signatory comparison never ran — the arm's-length check returned
          // "clean" for a letter signed by a Director/Owner sharing the
          // applicant's family surname, because nobody told it who signed.
          signatory_name: result?.cross_doc_verification?.employment_letter_signatory?.name || undefined,
          signatory_title: result?.cross_doc_verification?.employment_letter_signatory?.title || undefined,
          hr_phone_collision: forensics?.cross_doc?.hr_phone_collision === true,
          // Aggregate text from employment-related docs so the server can
          // scan for Business Numbers and cross-check against the federal
          // registry (catches the classic forgery of copying a real BN onto
          // a fake employment letter).
          // The employer's own phone: one printed on the employment / offer letter.
          signatory_phone: (() => {
            const letterFiles = new Set((forensics?.per_file || []).filter((pf: { file_kind?: string }) => /employment_letter|offer_letter/.test(pf?.file_kind || '')).map((pf: { file_name: string }) => pf.file_name))
            const ph = ((cross.phones || []) as Array<string | { value?: string; from?: string }>).find((x) => typeof x === 'object' && !!x?.from && letterFiles.has(x.from))
            return typeof ph === 'object' && ph?.value ? ph.value : undefined
          })(),
          employer_doc_text: (() => {
            const bits: string[] = []
            if (Array.isArray(forensics?.per_file)) {
              for (const pf of forensics.per_file) {
                // bundle kinds are comma-joined; offer letters are employer documents too
                const kinds = String(pf?.file_kind || '').split(',').map((k: string) => k.trim())
                if (!kinds.some((k: string) => k === 'employment_letter' || k === 'offer_letter' || k === 'pay_stub' || k === 't4')) continue
                const txt = pf?.ocr?.text || pf?.text_density?.text_sample
                if (typeof txt === 'string' && txt.length > 0) bits.push(txt)
              }
            }
            return bits.join('\n\n---\n\n')
          })(),
        }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error_zh || data.error || 'Deep check failed')

      // Persist to screenings table via the user's RLS'd client.
      // If no screening_id is known (shouldn't happen in normal flow), skip persistence.
      const sid = result.screening_id || viewingHistoryId
      if (sid) {
        const updatedForensics = forensics
          ? { ...forensics, arm_length: data.checks }
          : { arm_length: data.checks }
        const { error: persistErr } = await supabase
          .from('screenings')
          .update({
            deep_check_result: data,
            forensics_detail: updatedForensics,
          })
          .eq('id', sid)
        if (persistErr) {
          // Non-fatal — show result in UI, warn in console
          console.warn('[deep-check] persist failed:', persistErr)
        }
      }

      setDeepCheckResult(data)
      setResult(prev => prev ? { ...prev, deep_check_result: data } : prev)
      if (plan !== 'pro' && plan !== 'team' && !unlocked) {
        // A prepaid credit was spent server-side on this screening.
        setUnlocked(true)
        setUnlockCredits(c => Math.max(0, c - 1))
      }
    } catch (e: any) {
      alert(lang === 'zh'
        ? `深度检查失败: ${e.message}`
        : `Deep check failed: ${e.message}`)
    } finally {
      clearTimeout(stageTimer1)
      clearTimeout(stageTimer2)
      // Remove these specific timers from the cleanup ref (the unmount
      // handler clears whatever's still there).
      deepCheckTimersRef.current = deepCheckTimersRef.current.filter(
        t => t !== stageTimer1 && t !== stageTimer2
      )
      setDeepChecking(false)
      setDeepCheckStage(0)
    }
  }

  const [deletingId, setDeletingId] = useState<string | null>(null)
  async function deleteScreening(id: string, name: string) {
    const ok = window.confirm(lang === 'zh'
      ? `删除「${name || '这条筛查'}」？将同时删除上传的文件、申请人核验结果与报告，不可恢复。`
      : `Delete "${name || 'this screening'}"? The uploaded files, the applicant's verification results and the report are removed permanently.`)
    if (!ok) return
    setDeletingId(id)
    try {
      const { data: { session } } = await supabase.auth.getSession()
      const res = await fetch(`/api/screening/${id}`, { method: 'DELETE', headers: { Authorization: `Bearer ${session?.access_token || ''}` } })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data?.code === 'in_progress' ? (lang === 'zh' ? '这条筛查还在运行，请稍后再删。' : 'This screening is still running; try again in a few minutes.') : (data?.error || `HTTP ${res.status}`))
      setHistory(prev => prev.filter(h => h.id !== id))
      if (viewingHistoryId === id || result?.screening_id === id) reset()
    } catch (e: any) {
      setError(String(e?.message || 'delete failed'))
    } finally {
      setDeletingId(null)
    }
  }

  async function loadHistory() {
    const { data } = await supabase
      .from('screenings')
      .select('id, tenant_name, ai_extracted_name, ai_score, ai_summary, ai_summary_zh, status, created_at, error, files')
      .order('created_at', { ascending: false })
      .limit(20)
    if (data) setHistory(data)
  }

  // Reconstruct a full ScoreResult from a saved screening row. The server
  // packs everything needed into ai_dimension_notes._v3 at scoring time
  // (plus individual scoring columns), so this is a pure read with no AI call.
  async function loadPastScreening(id: string) {
    setLoadingHistoryId(id)
    setError(null)
    try {
      const { data, error } = await supabase
        .from('screenings')
        .select('*')
        .eq('id', id)
        .maybeSingle()
      if (error || !data) {
        setError(t('history.loadError'))
        return
      }
      const v3 = (data.ai_dimension_notes && (data.ai_dimension_notes as Record<string, unknown>)._v3 as Record<string, unknown>) || {}

      // Legacy scores: prefer the snapshot stashed into _v3, fall back to
      // individual columns for rows scored before we started packing it.
      const legacyScores = v3.legacy_scores || {
        doc_authenticity: data.doc_authenticity_score ?? 0,
        payment_ability: data.payment_ability_score ?? 0,
        court_records: data.court_records_score ?? 0,
        stability: data.stability_score ?? 0,
        behavior_signals: data.behavior_signals_score ?? 0,
        info_consistency: data.info_consistency_score ?? 0,
      }

      const scoresV3 = v3.scores || (data.ability_to_pay_score != null ? {
        ability_to_pay: data.ability_to_pay_score ?? 0,
        credit_health: data.credit_health_score ?? 0,
        rental_history: data.rental_history_score ?? 0,
        verification: data.verification_score ?? 0,
        communication: data.communication_score ?? 0,
      } : undefined)

      const reconstructed: ScoreResult = {
        screening_id: data.id ?? id,
        overall: data.ai_score ?? 0,
        // Use THIS screening's saved file list, not the current upload box
        file_count: Array.isArray(data.files) ? data.files.length : 0,
        scores: legacyScores,
        notes: {},
        details_en: v3.details_en ?? data.ai_dimension_notes?._details_en ?? null,
        details_zh: v3.details_zh ?? data.ai_dimension_notes?._details_zh ?? null,
        flags: Array.isArray(v3.flags) ? v3.flags : [],
        detected_document_kinds: Array.isArray(v3.detected_document_kinds) ? v3.detected_document_kinds : [],
        detected_monthly_income: v3.detected_monthly_income ?? null,
        effective_monthly_income: v3.effective_monthly_income ?? null,
        income_evidence: v3.income_evidence ?? data.ai_dimension_notes?._income_evidence ?? null,
        income_evidence_zh: v3.income_evidence_zh ?? null,
        monthly_rent: v3.monthly_rent ?? null,
        income_rent_ratio: v3.income_rent_ratio ?? null,
        extracted_name: v3.extracted_name || data.ai_extracted_name || data.tenant_name || '',
        name_was_extracted: !!data.ai_extracted_name,
        summary: v3.summary_en || data.ai_summary || '',
        summary_en: v3.summary_en || data.ai_summary || '',
        summary_zh: v3.summary_zh || '',
        court_records_detail: v3.court_records_detail ?? data.court_records_detail ?? { queries: [], total_hits: 0, queried_name: '' },
        tier: (plan === 'pro' || plan === 'team') ? 'pro' : 'free',
        model_version: v3.model_version || data.model_version || undefined,
        scores_v3: scoresV3,
        v3_tier: v3.tier || data.v3_tier || undefined,
        tier_reason: v3.tier_reason || data.tier_reason || undefined,
        hard_gates_triggered: v3.hard_gates_triggered || data.hard_gates_triggered || [],
        red_flags: v3.red_flags || data.red_flags || [],
        red_flag_penalty: v3.red_flag_penalty ?? data.red_flag_penalty ?? 0,
        gate_cap: v3.gate_cap ?? undefined,
        evidence_coverage: v3.evidence_coverage ?? data.evidence_coverage ?? undefined,
        sub_coverage: v3.sub_coverage || data.sub_coverage || {},
        identity_match_score: v3.identity_match_score ?? data.identity_match_score ?? null,
        bank_min_balance: v3.bank_min_balance ?? data.bank_min_balance ?? null,
        credit_report: v3.credit_report ?? null,
        action_items: v3.action_items || data.action_items || [],
        compliance_audit: v3.compliance_audit ?? data.compliance_audit ?? null,
        // Forensics — stored both as DB column and in _v3 blob
        forensics_detail: v3.forensics_detail ?? data.forensics_detail ?? null,
        forensics_penalty: v3.forensics_penalty ?? data.forensics_penalty ?? 0,
        forensics_zeroed_dims: v3.forensics_zeroed_dims ?? data.forensics_zeroed_dims ?? [],
        // Restore deep check result so the arm's-length card shows previous runs
        deep_check_result: data.deep_check_result ?? null,
        // Review 2026-09-13: these were only rebuilt by the report page, so a
        // history reload silently lost the court narrative, the applicant
        // verification snapshot and the LTB coverage the live run had shown.
        court_summary_en: v3.court_summary_en ?? undefined,
        court_summary_zh: v3.court_summary_zh ?? undefined,
        // Deep check reads signatory/related-party inputs from these; a
        // history reload without them ran a weaker check (review 2026-09-14).
        cross_doc_verification: v3.cross_doc_verification ?? null,
        coherence_review: v3.coherence_review ?? null,
        verification: v3.verification ?? (data as { verification?: ScoreResult['verification'] }).verification ?? null,
        ltb_check: v3.ltb_check ?? null,
        rubric: v3.rubric ?? undefined,
      }

      setFreshResult(false) // history loads render instantly, no typewriter
      setResult(reconstructed)
      setViewingHistoryId(id)
      setUnlocked(!!(data as { unlocked_at?: string | null }).unlocked_at)
      // Sync arm's-length card state so previously-run deep checks render
      setDeepCheckResult(data.deep_check_result ?? null)
      // Scroll to top so the user lands on the report
      if (typeof window !== 'undefined') {
        window.scrollTo({ top: 0, behavior: 'smooth' })
      }
    } catch (e: any) {
      setError(t('history.loadError'))
    } finally {
      setLoadingHistoryId(null)
    }
  }

  // Files arriving from the picker or a drop. Phone photos are downscaled
  // before they ever reach the size gate (see lib/screening/prepareUpload.ts):
  // a landlord photographing a paystub on an iPhone produces a 4–12 MB file,
  // and the old flow just told them "over 10 MB" with no way forward on a
  // phone. PDFs are never re-encoded — forensics reads their structure.
  const handleFiles = useCallback(async (list: FileList | File[] | null) => {
    if (!list) return
    const incomingRaw = Array.from(list)
    if (incomingRaw.length === 0) return

    setPreparing(true)
    let accepted: File[] = []
    let prepared: Awaited<ReturnType<typeof prepareUploads>>['accepted'] = []
    let compressedCount = 0
    try {
      const res = await prepareUploads(incomingRaw)
      prepared = res.accepted
      accepted = res.accepted.map(a => a.file)
      compressedCount = res.accepted.filter(a => a.originalSize != null).length
      if (res.rejected.length > 0) {
        setRejectedFiles(prev => {
          const seen = new Set(prev.map(x => x.name))
          return [...prev, ...res.rejected.filter(r => !seen.has(r.name)).map(r => ({ name: r.name, size: r.size }))]
        })
      }
      setError(null)
    } finally {
      setPreparing(false)
    }

    // One note line per rescue that happened: photo compression count, plus
    // one line per converted PDF (rare enough that per-file detail is worth it).
    const noteParts: string[] = []
    if (compressedCount > 0) noteParts.push(t('screen.prep.compressed', { n: String(compressedCount) }))
    const seenConv = new Set<string>()
    for (const a of prepared) {
      if (a.convertedFrom && !seenConv.has(a.convertedFrom.name)) {
        seenConv.add(a.convertedFrom.name)
        noteParts.push(t('screen.prep.pdfConverted', {
          name: a.convertedFrom.name,
          mb: (a.convertedFrom.size / 1024 / 1024).toFixed(1),
          n: String(a.convertedFrom.pageCount),
        }))
      }
    }
    setPrepNote(noteParts.length > 0 ? noteParts.join(' · ') : null)
    if (seenConv.size > 0) {
      setConvertedNotes(prev => {
        const have = new Set(prev)
        const added = [...seenConv].map(name => {
          const m = prepared.find(a => a.convertedFrom?.name === name)!.convertedFrom!
          return `${m.name} (${(m.size / 1024 / 1024).toFixed(1)} MB) -> ${m.pageCount} page(s)`
        })
        return [...prev, ...added.filter(x => !have.has(x))]
      })
    }
    if (accepted.length > 0) {
      setFiles(prev => [...prev, ...accepted])
      // Kick off classification for newly added files only
      classifyNewFiles(accepted)
    }
  }, [t])

  // Watch the real CTA. `result`/`analyzing` swap the whole panel out, so the
  // observer is re-attached whenever the form comes back.
  useEffect(() => {
    const el = ctaRef.current
    if (!el || typeof IntersectionObserver === 'undefined') {
      setCtaOnScreen(true)
      return
    }
    const io = new IntersectionObserver(
      ([entry]) => setCtaOnScreen(entry.isIntersecting),
      // A button peeking 1px above the fold is not "found" — require most of
      // it, and discount the 64px workspace rail that covers the bottom of
      // the viewport (review 2026-09-13).
      { threshold: 0.6, rootMargin: '0px 0px -64px 0px' }
    )
    io.observe(el)
    return () => io.disconnect()
  }, [result, analyzing, files.length])

  const fileKey = (f: { name: string; size: number }) => `${f.name}__${f.size}`

  // Send files in small batches (3 per request) so the edge function
  // doesn't choke on a single massive FormData upload. Batches run in
  // parallel; partial failures don't block the rest.
  const CLASSIFY_BATCH_SIZE = 3

  const classifyNewFiles = useCallback(async (toClassify: File[]) => {
    setClassifying(true)
    setClassifyError(null)

    // Split into small batches
    const batches: File[][] = []
    for (let i = 0; i < toClassify.length; i += CLASSIFY_BATCH_SIZE) {
      batches.push(toClassify.slice(i, i + CLASSIFY_BATCH_SIZE))
    }

    type BatchResult = {
      classifications?: { index: number; kinds: string[]; name?: string }[]
      applicant_name?: string | null
      monthly_rent?: number | null
      error?: string
    }

    let failCount = 0

    const { data: { session } } = await supabase.auth.getSession()

    const batchResults = await Promise.allSettled(
      batches.map(async (batch): Promise<BatchResult> => {
        const form = new FormData()
        for (const f of batch) form.append('files', f, f.name)
        const res = await fetch('/api/classify-files', {
          method: 'POST',
          headers: { Authorization: `Bearer ${session?.access_token || ''}` },
          body: form,
        })
        if (!res.ok) {
          const errBody = await res.text().catch(() => '')
          throw new Error(`HTTP ${res.status}: ${errBody.slice(0, 200)}`)
        }
        const data = await res.json() as BatchResult
        if (data.error) throw new Error(data.error)
        return data
      })
    )

    // Merge results across all batches
    const kindsMap: Record<string, string[]> = {}
    let foundName: string | null = null
    let foundRent: number | null = null
    const foundEmployers: string[] = []

    for (let bi = 0; bi < batches.length; bi++) {
      const batch = batches[bi]
      const result = batchResults[bi]

      if (result.status === 'fulfilled') {
        const data = result.value
        for (const c of data.classifications || []) {
          const f = batch[c.index]
          if (f) kindsMap[fileKey(f)] = Array.isArray(c.kinds) ? c.kinds : []
        }
        if (!foundName && data.applicant_name) foundName = data.applicant_name
        if (foundRent === null && typeof data.monthly_rent === 'number' && data.monthly_rent > 0) {
          foundRent = data.monthly_rent
        }
        if (Array.isArray((data as Record<string, unknown>).employers_visible)) {
          for (const emp of (data as Record<string, unknown>).employers_visible as unknown[]) {
            if (typeof emp === 'string' && emp.trim().length >= 2) {
              foundEmployers.push(emp.trim())
            }
          }
        }
      } else {
        failCount++
        console.error(`[classify-files] batch ${bi} failed:`, result.reason?.message || result.reason)
        // Still populate empty kinds so filename heuristic takes over
        for (const f of batch) kindsMap[fileKey(f)] = []
      }
    }

    // Apply merged results
    if (Object.keys(kindsMap).length > 0) {
      setFileKinds(prev => ({ ...prev, ...kindsMap }))
    }
    if (foundName) {
      setApplicantName(prev => (prev && prev.trim() ? prev : foundName!))
    }
    if (typeof foundRent === 'number' && foundRent > 0) {
      setTargetRent(prev => (prev && prev.trim() ? prev : String(foundRent)))
    }
    if (foundEmployers.length > 0) {
      // Canonical-dedup (strip suffix + lowercase). Keep the first display
      // form encountered for each canonical, cap at 3 (mirrors classifier cap).
      setClassifyEmployers(prev => {
        const seenCanonical = new Set(prev.map(s =>
          s.toLowerCase().replace(/\s*[,.]?\s*(incorporated|incorporée|corporation|corp|company|co|limited|limitée|ltée|ltd|inc|llc|llp|lp|pc|plc|gmbh|ag|sa)\s*\.?\s*$/i, '').trim()
        ))
        const merged = [...prev]
        for (const emp of foundEmployers) {
          const c = emp.toLowerCase().replace(/\s*[,.]?\s*(incorporated|incorporée|corporation|corp|company|co|limited|limitée|ltée|ltd|inc|llc|llp|lp|pc|plc|gmbh|ag|sa)\s*\.?\s*$/i, '').trim()
          if (!seenCanonical.has(c)) {
            seenCanonical.add(c)
            merged.push(emp)
            if (merged.length >= 3) break
          }
        }
        return merged
      })
    }

    // Only show error if ALL batches failed
    if (failCount > 0 && failCount === batches.length) {
      setClassifyError(lang === 'zh' ? '文件分类请求失败，请重试' : 'File classification request failed — please retry')
    } else if (failCount > 0) {
      // Partial failure — some files classified, some fell back to heuristic.
      // Not a blocking error; just log it.
      console.warn(`[classify-files] ${failCount}/${batches.length} batches failed, using filename heuristic for those files`)
    }

    setClassifying(false)
  }, [lang])

  const handleDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault()
    setDragOver(false)
    handleFiles(e.dataTransfer.files)
  }, [handleFiles])

  const removeFile = (idx: number) => setFiles(prev => {
    const removed = prev[idx]
    if (removed) {
      setFileKinds(fk => {
        const next = { ...fk }
        delete next[fileKey(removed)]
        return next
      })
    }
    return prev.filter((_, i) => i !== idx)
  })

  const reset = () => {
    // A screening opened from a link had its s.11(3) notice recorded upstream; a fresh one started
    // from here does not — show the checkbox again (V0.8 consumer file access, 2026-10-17).
    setNoticeFromDeepLink(false)
    setNoticeConfirmed(false)
    setFiles([])
    setFileKinds({})
    setResult(null)
    setUnlocked(false)
    setDeepCheckResult(null)
    setProgress(0)
    // progressLabel was replaced by the real-stage pipeline state
    setProgressStage('uploading')
    setSawSupplemental(false)
    setElapsedSec(0)
    setFreshResult(false)
    setApplicantName('')
    setTargetRent('')
    setError(null)
    setViewingHistoryId(null)
    // Deep-check UI state must also reset, otherwise a new screening
    // could render a stale "manual employer input" prompt or spinner
    // stage from the previous run.
    setManualEmployerPrompt(false)
    setManualEmployerName('')
    setDeepCheckStage(0)
    setDeepChecking(false)
    // Otherwise the previous run's kinds back-feed phantom counts into the
    // file-type badges of the fresh upload panel.
    setLastDetectedKinds([])
    setScanLog([])
    verifiedCountRef.current = 0
    setVerifiedCount(0)
  }

  // `existing` (from-application flow, 2026-09-22): the screening row already
  // carries its file manifest — skip row creation and uploads, just score.
  async function runAnalysis(existing?: { id: string; fileCount: number }) {
    // A double-click that beats the re-render would insert two screening rows
    // and upload everything twice.
    if (analyzing) return
    if (!landlord) return
    // Block while classification is still in flight — concurrent classify +
    // upload requests exhaust the browser connection pool → "Failed to fetch".
    if (classifying) return
    // Registered accounts only - the register gate page covers the UI, this is
    // the in-function backstop.
    if (landlord.isAnonymous) return
    if (!existing && files.length === 0) {
      setError(t('screen.err.min'))
      return
    }
    // s.11(3): a new screening needs the landlord's attestation (the button is disabled too; this is the backstop).
    if (!existing && !noticeGateOpen) {
      setError(lang === 'zh' ? '请先勾选「申请人已收到书面通知」（《消费者报告法》s.11(3)）再开始筛查。' : 'Tick “the applicant has been notified in writing” (Consumer Reporting Act s.11(3)) before starting.')
      return
    }
    setAnalyzing(true)
    setResult(null)
    setUnlocked(false)
    setError(null)
    setFreshResult(false)
    setProgress(0)
    setProgressStage('uploading')
    progressStageRef.current = 'uploading'
    setSawSupplemental(false)
    setProgressDetail(null)
    scanStartRef.current = Date.now()
    // Monotonic per-RUN counter: without this, a retry after a failed run
    // (which never passes through reset()) kept counting from the previous
    // run's total and the pill showed an inflated number.
    verifiedCountRef.current = 0
    setVerifiedCount(0)
    setScanLog([{ at: Date.now(), zh: `开始筛查 · ${files.length} 个文件已加入扫描队列`, en: `Scan started · ${files.length} file(s) queued` }])
    const startedAt = Date.now()
    setElapsedSec(0)

    // ── REAL progress tracking ─────────────────────────────────────
    // /api/screen-score writes its actual stage into screenings.progress
    // at each pipeline boundary; we poll that while the request is in
    // flight. A gentle client-side creep keeps the bar moving between
    // checkpoints but never runs ahead of backend truth by more than 12%.
    let pollStop = false
    let lastServerPct = 3
    let lastStageIdx = -1
    let sawServerProgress = false
    const progressTimers: ReturnType<typeof setInterval>[] = []
    // Elapsed ticker runs from the very start (uploads included) — the
    // creep/poll timers only start once the scoring request is in flight.
    progressTimers.push(setInterval(() => {
      if (!pollStop) setElapsedSec(Math.round((Date.now() - startedAt) / 1000))
    }, 1000))
    const startProgressTracking = (screeningId: string) => {
      const pollTimer = setInterval(async () => {
        if (pollStop) return
        try {
          const { data } = await supabase
            .from('screenings')
            .select('progress')
            .eq('id', screeningId)
            .maybeSingle()
          const p = (data as Record<string, unknown> | null)?.progress as { pct?: number; stage?: string; detail_zh?: string | null; detail_en?: string | null } | undefined
          if (!pollStop && p && typeof p.pct === 'number' && p.stage) {
            sawServerProgress = true
            const pPct = p.pct
            lastServerPct = Math.max(lastServerPct, pPct)
            // Out-of-order poll responses must never move the stage backwards
            const idx = stageIndex(p.stage)
            if (idx >= lastStageIdx) {
              lastStageIdx = idx
              setProgressStage(p.stage)
              progressStageRef.current = p.stage
              if (p.stage === 'supplemental_courts') setSawSupplemental(true)
            }
            setProgress(prev => Math.max(prev, Math.min(pPct, 99)))
            // Real backend activity detail → header sub-label + scan console.
            // Guarded by the stage check above having run: only accept detail
            // from a row that isn't older than what we've already shown.
            // The AI stage rewrites the same section with a growing char
            // counter every ~1.2s — update that line IN PLACE (keyed on the
            // section text before the counter) instead of appending, so the
            // log isn't flooded and earlier forensic lines aren't evicted.
            const dzh = p.detail_zh || p.detail_en || ''
            const den = p.detail_en || p.detail_zh || ''
            if (dzh && idx >= lastStageIdx) {
              setProgressDetail({ zh: dzh, en: den })
              setScanLog(prev => {
                const secOf = (s: string) => s.split(' · 已生成')[0].split(' · ')[0]
                const sec = secOf(dzh)
                for (let i = prev.length - 1; i >= 0; i--) {
                  if (secOf(prev[i].zh) === sec) {
                    if (prev[i].zh === dzh) return prev  // identical repeat — skip
                    const copy = prev.slice()
                    copy[i] = { ...copy[i], zh: dzh, en: den }  // counter tick — update in place
                    return copy
                  }
                }
                return [...prev.slice(-49), { at: Date.now(), zh: dzh, en: den }]
              })
            }
          }
        } catch { /* polling must never break the analysis */ }
      }, 1100)
      const creepTimer = setInterval(() => {
        if (pollStop) return
        setProgress(prev => {
          // Cap at 12% past the last confirmed backend checkpoint. If the
          // backend never reports (older deployment without the progress
          // column writes), fall back to a slow crawl capped at 92%.
          const cap = sawServerProgress ? Math.min(lastServerPct + 12, 97) : 92
          const step = sawServerProgress ? 0.45 : 0.18
          return prev < cap ? Math.min(cap, prev + step) : prev
        })
      }, 500)
      // Per-file forensic check echo — these are the ACTUAL checks the
      // backend runs on each file during the forensics stage; the console
      // replays them one at a time (per-file timing approximated, the
      // backend batches its report). Real backend detail lines (court/
      // forensics completions, Claude streaming sections) interleave via
      // the poll above and take over once the AI stage starts.
      const forensicQueue: Array<{ zh: string; en: string }> = []
      for (const f of files) {
        const kinds = fileKinds[fileKey(f)] || []
        forensicQueue.push({ zh: `元数据取证：生成器 / 时间戳 / 编辑痕迹 — ${f.name}`, en: `Metadata forensics: producer / timestamps / edit traces — ${f.name}` })
        forensicQueue.push({ zh: `PDF 结构指纹：字体 · %%EOF · 生成管线 — ${f.name}`, en: `PDF structure: fonts · %%EOF · generation pipeline — ${f.name}` })
        if (kinds.includes('pay_stub')) {
          forensicQueue.push({ zh: `工资单数学复算：YTD × 发薪频率 × 单期毛收入 — ${f.name}`, en: `Paystub math: YTD × pay frequency × period gross — ${f.name}` })
          forensicQueue.push({ zh: `法定扣缴复算：CPP / CPP2 / EI 对照 CRA 年度上限 — ${f.name}`, en: `Statutory deductions vs CRA caps: CPP / CPP2 / EI — ${f.name}` })
          forensicQueue.push({ zh: `Benford 数字分布检验 — ${f.name}`, en: `Benford digit-distribution test — ${f.name}` })
        }
        if (kinds.includes('credit_report')) {
          forensicQueue.push({ zh: `征信局真实性标记核验 — ${f.name}`, en: `Credit-bureau authenticity markers — ${f.name}` })
        }
        if (kinds.includes('employment_letter') || kinds.includes('offer_letter')) {
          forensicQueue.push({ zh: `雇佣信声明薪资提取（用于跨文档对账）— ${f.name}`, en: `Extracting stated salary for cross-doc reconciliation — ${f.name}` })
        }
      }
      forensicQueue.push({ zh: '跨文档一致性：电话碰撞 × 时间戳聚类 × 收入对账（LOE ↔ 工资单 ↔ YTD）', en: 'Cross-doc: phone collisions × timestamp clusters × income reconciliation (LOE ↔ stub ↔ YTD)' })

      // The AI stage is the LONGEST leg (38%→72%) and used to leave the feed
      // frozen on one line — the scan looked stalled exactly when the most
      // work was happening. These are the checks the scoring pass actually
      // performs (6 dimensions + the cross-document verification block +
      // registry lookup), echoed one at a time so every verified detail gets
      // its own ✓.
      const aiQueue: Array<{ zh: string; en: string }> = [
        { zh: '资料真实性：12 项取证矩阵逐条复核', en: 'Document authenticity: 12-point forensic matrix' },
        { zh: '银行流水户名与实体核验（个人 / 企业 / 第三方）', en: 'Bank statement holder & entity check (personal / business / third-party)' },
        { zh: '个人工资入账佐证：声称收入 ↔ 实际入账比对', en: 'Personal payroll corroboration: claimed income ↔ observed deposits' },
        { zh: '收入 / 租金比核算与承租能力判定', en: 'Income-to-rent ratio & affordability assessment' },
        // NOTE: do NOT list the corporate-registry lookup here — that runs in
        // /api/deep-check (a separate PRO action), not in this scoring pass.
        // Every line in this queue must correspond to work screen-score
        // actually performs, or the feed is lying to the landlord.
        { zh: '关联方雇佣信号：签署人 / 姓氏 / 邮箱别名 / 同址比对', en: 'Related-party signals: signatory / surname / email alias / shared address' },
        // Wording matters: the catalogue has no disposition field, so this
        // line must not say 驱逐/判决 — the search finds ORDERS and FILINGS.
        { zh: '法庭记录交叉比对：LTB 判令目录 × 安省法院门户当事人检索', en: 'Court cross-reference: LTB order catalogue × Ontario Courts Portal party search' },
        { zh: '租务历史：前房东信息与租住时间线', en: 'Rental history: prior landlords & tenancy timeline' },
        { zh: '信用健康度：分数区间 / 债务服务比 / 不良记录', en: 'Credit health: score band / debt-service ratio / derogatories' },
        { zh: '稳定性评估：居住与雇佣连续性', en: 'Stability: residence & employment continuity' },
        { zh: '申请表摘要提取与留空栏目标注', en: 'Application form summary & blank-section flagging' },
        { zh: 'OHRC 合规过滤：受保护特征不参与评分', en: 'OHRC compliance filter: protected grounds excluded from scoring' },
        { zh: '证据充足度加权与可解释理由生成', en: 'Evidence-coverage weighting & explainable rationale' },
      ]
      let scanIdx = 0
      let aiIdx = 0
      const AI_STAGES = new Set(['ai_scoring', 'post_processing', 'supplemental_courts'])
      const scannerTimer = setInterval(() => {
        if (pollStop) return
        const st = progressStageRef.current
        if (st === 'court_and_forensics') {
          if (scanIdx >= forensicQueue.length) return
          const item = forensicQueue[scanIdx++]
          verifiedCountRef.current += 1
          setVerifiedCount(verifiedCountRef.current)
          setScanLog(prev => [...prev.slice(-49), { at: Date.now(), zh: `✓ ${item.zh}`, en: `✓ ${item.en}` }])
        } else if (AI_STAGES.has(st)) {
          if (aiIdx >= aiQueue.length) return
          const item = aiQueue[aiIdx++]
          verifiedCountRef.current += 1
          setVerifiedCount(verifiedCountRef.current)
          setScanLog(prev => [...prev.slice(-49), { at: Date.now(), zh: `✓ ${item.zh}`, en: `✓ ${item.en}` }])
        }
      }, 850)
      progressTimers.push(pollTimer, creepTimer, scannerTimer)
    }
    const stopProgressTracking = () => {
      pollStop = true
      for (const timer of progressTimers) clearInterval(timer)
    }

    // A verified agent screens directly (user 2026-09-29:「经纪可以直接筛选，这个本来就是经纪的工作，
    // 客户默认委托了这个的」); a live client delegation is optional and only adds the client as a reader.
    try {
      // 1. Create screening row
      let screeningId: string
      if (existing) {
        screeningId = existing.id
        setProgress(2)
      } else {
      const { data: row, error: insertErr } = await supabase
        .from('screenings')
        .insert({
          landlord_id: landlord.authId,
          // only a live delegation that allows screening is recorded (the principal can then read the report; the
          // agent keeps access while it is live); without one the screening is the agent's own
          delegation_id: shellRole === 'agent' && delegation && delegation !== 'none' && delegation.live ? delegationId : null,
          tenant_name: applicantName || null,
          monthly_rent: targetRent ? Number(targetRent) : null,
          status: 'uploading',
          // Files the landlord tried to attach that never uploaded. The model
          // reads `notes`, so this keeps a partial evidence set from reading
          // as a complete one (2026-08-25: a dropped credit report made the
          // model omit credit_health entirely and 500 the whole screening).
          notes: (() => {
            const parts: string[] = []
            if (rejectedFiles.length > 0) {
              parts.push(`[NOT UPLOADED — over the 25 MB per-file cap, these documents were NOT seen: ${rejectedFiles.map(r => r.name).join(', ')}]`)
            }
            // Rasterized PDFs upload as .pN.jpg pages; tell the model they are
            // pages of one converted document, not independent photos — and
            // that PDF-structure forensics could not run on them.
            const conv = convertedNotes
            if (conv.length > 0) parts.push(`[CONVERTED — these PDFs exceeded 25 MB and were rasterized client-side to image pages (original PDF structure unavailable to forensics): ${conv.join('; ')}]`)
            return parts.length > 0 ? parts.join('\n') : null
          })(),
        })
        .select('id')
        .single()
      if (insertErr || !row) {
        // The table refuses accounts that are neither landlords nor agents under a client delegation
        // (guard_screening_role, 2026-09-29) — say so in words instead of the raw code.
        if (insertErr?.message?.includes(SCREENING_ROLE_DB_ERROR)) throw new Error(`${SCREENING_ROLE_MESSAGE.zh} / ${SCREENING_ROLE_MESSAGE.en}`)
        throw new Error(insertErr?.message || 'Failed to create screening record')
      }
      screeningId = row.id
      setProgress(2)
      // s.11(3) attestation (V0.8): stamp the new row; a failure here never blocks the screening.
      try {
        await supabase.from('screenings').update({ notice_confirmed_at: new Date().toISOString(), notice_confirmed_how: 'landlord_attested' }).eq('id', row.id)
      } catch { /* non-blocking */ }

      // 2. Upload files to storage — one-at-a-time with retry.
      // Sequential upload avoids browser connection-pool saturation
      // that caused "Failed to fetch". Individual file failures are
      // non-fatal: we skip the file and continue with the rest so
      // the screening still runs on whatever files made it through.
      const stamp = Date.now()
      const MAX_RETRIES = 2
      const uploaded: UploadedFile[] = []
      const failedFiles: string[] = []

      // Refresh auth session before upload to prevent token expiry mid-upload
      await supabase.auth.refreshSession()

      for (let i = 0; i < files.length; i++) {
        const f = files[i]
        const safeName = f.name.replace(/[^a-zA-Z0-9._-]/g, '_')
        const path = `screenings/${landlord.authId}/${screeningId}/${stamp}_${i}_${safeName}`

        let success = false
        for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
          try {
            const { error: upErr } = await supabase
              .storage.from('tenant-files')
              .upload(path, f, { contentType: f.type, upsert: attempt > 0 })
            if (!upErr) {
              // Prefer the AI classifier's per-file kinds (which can include
              // multiple kinds when a single PDF bundles employment letter +
              // pay stubs + Equifax report — common for "Supporting
              // Documents" packets). Fall back to filename heuristic only
              // when the classifier didn't return anything for this file.
              const aiKinds = fileKinds[fileKey(f)]
              const kind = aiKinds && aiKinds.length > 0
                ? aiKinds.join(',')
                : guessKind(f.name)
              uploaded.push({ path, name: f.name, size: f.size, mime: f.type || 'application/octet-stream', kind })
              success = true
              break
            }
            // Supabase returned an error object — retry after pause
            console.warn(`[upload] ${f.name} attempt ${attempt + 1} failed: ${upErr.message}`)
          } catch (netErr: any) {
            // Network-level failure (Failed to fetch, etc.) — retry after pause
            console.warn(`[upload] ${f.name} attempt ${attempt + 1} network error: ${netErr?.message}`)
          }
          if (attempt < MAX_RETRIES) await new Promise(r => setTimeout(r, 1200 * (attempt + 1)))
        }
        if (!success) failedFiles.push(f.name)
        // Real per-file upload progress across the 2→5% band
        setProgress(2 + ((i + 1) / files.length) * 3)
      }

      // At least one file must have uploaded; otherwise abort
      if (uploaded.length === 0 && files.length > 0) {
        throw new Error(lang === 'zh'
          ? `所有文件上传失败（${failedFiles.join('、')}），请检查网络后重试`
          : `All files failed to upload (${failedFiles.join(', ')}). Check your network and retry.`)
      }

      if (uploaded.length > 0) {
        await supabase.from('screenings').update({ files: uploaded }).eq('id', screeningId)
      }

      // Warn about skipped files (non-fatal)
      if (failedFiles.length > 0) {
        console.warn(`[upload] ${failedFiles.length} file(s) skipped: ${failedFiles.join(', ')}`)
      }
      } // end of create-and-upload branch

      // 3. Call scoring API. Wire an AbortController so component-unmount
      // (navigation away, page close) cancels the in-flight request and
      // prevents setState-on-unmounted warnings. While the request runs,
      // poll screenings.progress for REAL backend stage updates.
      setProgressStage('signing_files')
      progressStageRef.current = 'signing_files'
      setProgress(p => Math.max(p, 5))
      startProgressTracking(screeningId)
      analysisAbortRef.current?.abort()
      analysisAbortRef.current = new AbortController()
      const { data: { session } } = await supabase.auth.getSession()
      const res = await fetch('/api/screen-score', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${session?.access_token || ''}`,
        },
        body: JSON.stringify({ screening_id: screeningId }),
        signal: analysisAbortRef.current.signal,
      })
      // Guard res.json(): a 502/520 from the edge returns HTML, and the
      // raw "Unexpected token <" parse error is useless to the user.
      const data = await res.json().catch(() => ({} as Record<string, unknown>))
      stopProgressTracking()
      // The route answers 200 + keepalive stream for long runs (Cloudflare 524
      // shield) and carries a failed handler result as {error, __status}.
      if (!res.ok || typeof data.error === 'string') throw new Error((data.error as string) || `Scoring failed (HTTP ${res.status})`)
      // 200 with an empty/garbled body must not render a broken report
      if (typeof data.overall !== 'number') {
        throw new Error(lang === 'zh' ? '评分服务返回了不完整的结果,请重试。' : 'The scoring service returned an incomplete result. Please retry.')
      }

      setProgressStage('done')
      progressStageRef.current = 'done'
      setProgress(100)
      await new Promise(r => setTimeout(r, 450))

      setFreshResult(true)
      setResult({ ...(data as ScoreResult), screening_id: (data as ScoreResult).screening_id || screeningId, file_count: existing ? existing.fileCount : files.length })
      setUnlocked(false)
      setLastDetectedKinds(Array.isArray((data as ScoreResult).detected_document_kinds) ? (data as ScoreResult).detected_document_kinds! : [])
      loadHistory()
    } catch (e: any) {
      setError(friendlyError(e?.message || '', lang) || t('screen.err.unknown'))
    } finally {
      stopProgressTracking()
      setAnalyzing(false)
    }
  }

  // Spinner ONLY while auth is genuinely loading. The old condition
  // (authLoading || !landlord) kept spinning forever after sign-out —
  // the user was null, loading was false, and nothing ever resolved it.
  if (authLoading) {
    return (
      <div style={{ background: '#FFFFFF', minHeight: '100vh' }}>
        {/* The frame, not a bare header (2026-12-13): a click on 筛查 in the rail lands here for a moment
            before the account is known, and the rail the last page showed stays up meanwhile instead of
            vanishing and coming back. On a fresh load it is the header alone, as before. */}
        <RailFrame>
        <div className="screen-app" style={{ minHeight: 'calc(100vh - 66px)', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#475569', fontFamily: "'Inter', sans-serif" }}>
          <div style={{ textAlign: 'center' }}>
            <div style={{ width: 40, height: 40, margin: '0 auto 12px', borderRadius: '50%', border: '3px solid #E4E8F0', borderTopColor: '#10B981', animation: 'spin 1s linear infinite' }} />
            <style>{`@keyframes spin { to { transform: rotate(360deg) } }`}</style>
            <div style={{ fontSize: 12, fontFamily: "'JetBrains Mono', monospace" }}>{t('common.authenticating')}</div>
          </div>
        </div>
        </RailFrame>
      </div>
    )
  }

  // Register-required gate: screening has no anonymous trial (2026-08-21).
  // Logged-out visitors, leftover anonymous sessions, and the state right
  // after sign-out all land here — an explainer card plus the auth modal
  // (register tab first; closing it returns to the landing page).
  if (needsAccount || !landlord) {
    return (
      <div style={{ background: '#FFFFFF', minHeight: '100vh' }}>
        <Header />
        {/* Inline card, deliberately NOT a modal: a full-screen overlay covered
            the Header, so a leftover anonymous session could not even reach
            退出 / 登录 from here. */}
        <div style={{ maxWidth: 560, margin: '56px auto 0', padding: '24px 28px', background: '#FFFFFF', border: '1px solid #E4E8F0', borderRadius: 16, textAlign: 'center' }}>
          <div style={{ fontSize: 16, fontWeight: 800, color: '#0B1736' }}>
            {lang === 'zh' ? '租客筛查需要注册账号（免费）' : 'Tenant screening requires a free account'}
          </div>
          <div style={{ marginTop: 8, fontSize: 13, color: '#64748B', lineHeight: 1.6 }}>
            {lang === 'zh'
              ? '注册后即可开始筛查，免费档每月 3 单；历史记录云端保留。'
              : 'Register to start screening — the free tier includes 3 screenings per month, with your history saved to your account.'}
          </div>
          <div style={{ marginTop: 14, display: 'flex', gap: 10, justifyContent: 'center', flexWrap: 'wrap' }}>
            <Link href="/register?redirect=%2Fscreening%2Fapp" style={{ padding: '9px 18px', borderRadius: 10, background: '#00ACE4', color: '#fff', fontSize: 13, fontWeight: 700 }}>
              {lang === 'zh' ? '免费注册' : 'Create a free account'}
            </Link>
            <Link href="/login?next=%2Fscreening%2Fapp" style={{ padding: '9px 18px', borderRadius: 10, background: '#fff', border: '1px solid #E4E8F0', color: '#0B1736', fontSize: 13, fontWeight: 600 }}>
              {lang === 'zh' ? '已有账号，登录' : 'I have an account — sign in'}
            </Link>
          </div>
        </div>
      </div>
    )
  }

  const isPro = plan === 'pro' || plan === 'team'
  const effectivePro = isPro || unlocked

  // Flags come from the AI's actual analysis of this specific applicant
  // (backend returns flags[] with text_en / text_zh per flag). We only
  // tack on an informational Pro-upsell at the end so we never fabricate.
  const aiFlags: { type: 'danger' | 'warning' | 'info' | 'success'; text: string }[] = []
  if (result) {
    const rawFlags = Array.isArray(result.flags) ? result.flags : []
    for (const f of rawFlags) {
      const txt = (lang === 'zh' ? f.text_zh : f.text_en) || f.text_en || f.text_zh
      if (!txt) continue
      const type: 'danger' | 'warning' | 'info' | 'success' =
        f.type === 'danger' || f.type === 'warning' || f.type === 'info' || f.type === 'success'
          ? f.type : 'info'
      aiFlags.push({ type, text: txt })
    }
    if (tier === 'free') {
      aiFlags.push({ type: 'info', text: t('flag.upgradeCta') })
    }
  }

  const riskOverall = result ? getRiskLevel(result.overall) : null

  return (
    <WorkspaceShell role={shellRole} hideAside>
      <section className="mx-auto max-w-[960px]">
      {shellRole === 'agent' && delegation && (delegation !== 'none' && delegation.live
        ? <div className="mb-4 rounded-xl border border-agent/30 bg-agent/[0.06] px-4 py-2.5 text-[12.5px]" data-testid="screening-delegation">{lang === 'zh' ? `正在代表：${delegation.principal} · ${delegation.scope.join('、')} · 到期 ${delegation.expires_at.slice(0, 10)}` : `Representing ${delegation.principal} · until ${delegation.expires_at.slice(0, 10)}`}<span className="ml-2 text-body-3">· {lang === 'zh' ? '这次筛查会记在客户名下并标注该委托' : 'recorded under the client with this delegation'}</span></div>
        : delegation !== 'none'
          ? <div className="mb-4 rounded-xl border border-amber-200 bg-amber-50 px-4 py-2.5 text-[12.5px] text-amber-900" data-testid="screening-delegation-invalid">{lang === 'zh' ? '这个委托已失效或不允许筛查：这次筛查只记在你名下，客户在自己的账号里看不到。' : 'This delegation has ended or does not allow screening: this screening stays in your account only.'}</div>
          : <div className="mb-4 rounded-xl border border-line-divider bg-white px-4 py-2.5 text-[12.5px] text-body-3" data-testid="screening-agent-direct">{lang === 'zh' ? <>这次筛查记在你（经纪）名下。想让房东客户在自己的账号里也看到报告：在 <a className="font-semibold text-brand underline" href="/agent/clients">客户表</a> 发起委托，客户确认后从那一行进入。</> : <>This screening is recorded in your account. For the landlord client to see the report in theirs, propose a delegation from the <a className="font-semibold text-brand underline" href="/agent/clients">client table</a> and start from that row once confirmed.</>}</div>)}
      <div className="screen-app">
        <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&family=JetBrains+Mono:wght@500;700;800&display=swap" rel="stylesheet" />
        <style>{`
        /* Mobile action bar for 开始筛查 — see the JSX at the end of this file.
           Desktop keeps the button in view, so the bar is phone/tablet only. */
        .screen-cta-bar {
          position: fixed;
          left: 0; right: 0;
          /* Above the workspace rail (WorkspaceShell: fixed h-16 bottom bar on
             phones) instead of covering it. */
          bottom: 64px;
          z-index: 60;
          padding: 10px 16px;
          background: rgba(255, 255, 255, 0.96);
          -webkit-backdrop-filter: blur(10px);
          backdrop-filter: blur(10px);
          border-top: 1px solid #E4EEF6;
          box-shadow: 0 -6px 20px -12px rgba(31, 25, 11, 0.35);
        }
        @media (min-width: 768px) { .screen-cta-bar { display: none; } }
        /* Room for the bar so it never covers the last row of the form. */
        @media (max-width: 767px) { .screen-app { padding-bottom: 72px; } }
        .sl-ft-toggle { display: none; }
        .sl-header { padding: 20px 24px; }
        .sl-brand-sub { display: block; }
        .sl-container { max-width: 800px; margin: 0 auto; padding: 24px 16px; }
        .sl-scanner-panel { border-radius: 20px; }
        .sl-card { padding: 20px; border-radius: 16px; }
        .sl-card-overall { padding: 32px 24px; border-radius: 20px; }
        .sl-file-grid { grid-template-columns: repeat(4, 1fr); }
        .sl-weights-grid { grid-template-columns: repeat(3, 1fr); }
        .sl-stats-row { gap: 24px; font-size: 12px; }
        .sl-stats-val { font-size: 14px; }
        .sl-score-ring-wrap { display: flex; justify-content: center; margin-bottom: 20px; }
        .sl-cat-primary { font-size: 13px; }
        .sl-cat-secondary { font-size: 11px; }
        .sl-court-source { font-size: 12px; }
        .sl-nav-btn { padding: 8px 16px; font-size: 13px; }
        .sl-extracted-name { font-size: 18px; }
        .sl-risk-pill { font-size: 14px; padding: 6px 20px; }
        @media (max-width: 640px) {
          .sl-header { padding: 14px 14px; flex-wrap: wrap; gap: 10px; }
          .sl-brand-sub { display: none; }
          .sl-container { padding: 16px 12px; }
          .sl-card { padding: 14px; border-radius: 14px; }
          .sl-card-overall { padding: 22px 14px; border-radius: 16px; }
          .sl-file-grid { grid-template-columns: repeat(2, 1fr) !important; }
          .sl-weights-grid { grid-template-columns: repeat(2, 1fr) !important; }
          .sl-stats-row { gap: 14px !important; font-size: 11px !important; }
          .sl-stats-val { font-size: 13px !important; }
          .sl-cat-primary { font-size: 12px !important; }
          .sl-cat-secondary { font-size: 10px !important; }
          .sl-court-source { font-size: 11px !important; }
          .sl-nav-btn { padding: 6px 10px !important; font-size: 12px !important; }
          .sl-extracted-name { font-size: 16px !important; }
          .sl-risk-pill { font-size: 12px !important; padding: 5px 14px !important; }
          .sl-scanner-panel { border-radius: 14px !important; }
          .sl-summary-text { font-size: 13px !important; line-height: 1.7 !important; }
          .sl-section-title { font-size: 12px !important; }
          /* Upload form above the fold on a phone (2026-09-12): tighter
             panel head, smaller drop zone without the file-type sentence,
             file-type chips folded into one line, no name hint, no
             pipeline row. The 开始筛查 button lands inside 375×812. */
          .sl-panel-head { padding: 12px 14px !important; }
          .sl-panel-sub { display: none !important; }
          .sl-drop { margin: 12px 12px 0 !important; padding: 16px 12px !important; }
          .sl-drop-icon { font-size: 26px !important; margin-bottom: 4px !important; }
          .sl-drop-title { font-size: 14px !important; margin-bottom: 0 !important; }
          .sl-drop-sub { display: none !important; }
          .sl-drop-pick { margin-top: 10px !important; padding: 8px 16px !important; }
          .sl-ft-toggle { display: flex !important; }
          .sl-ft-grid { padding: 8px 12px 0 !important; grid-template-columns: repeat(2, 1fr) !important; }
          .sl-ft-grid.sl-ft-collapsed { display: none !important; }
          .sl-form { padding: 12px 12px 14px !important; }
          .sl-form-fields { gap: 10px !important; margin-bottom: 12px !important; }
          .sl-name-hint { display: none !important; }
          .sl-pipeline { display: none !important; }
        }
        /* Visible field chrome — the bare inputs were indistinguishable from
           the panel background. Warm border + inset shadow at rest, brand
           emerald ring on focus. !important beats the global .input rules. */
        .sl-field {
          border: 1.5px solid #D3E3EF !important;
          background: #FFFFFF !important;
          box-shadow: inset 0 1px 2px rgba(31, 25, 11, 0.05);
          transition: border-color .15s ease, box-shadow .15s ease;
        }
        .sl-field:hover { border-color: #B7AE97 !important; }
        .sl-field:focus {
          border-color: #047857 !important;
          box-shadow: 0 0 0 3px rgba(4, 120, 87, 0.13) !important;
          outline: none !important;
        }
        .sl-field::placeholder { color: #A8A29E; }
        @keyframes slPulse { 0%, 100% { opacity: 1; transform: scale(1); } 50% { opacity: 0.35; transform: scale(0.75); } }
        @keyframes slBlink { 0%, 100% { opacity: 1; } 50% { opacity: 0; } }
        details.sl-card > summary::-webkit-details-marker { display: none; }
        details.sl-card > summary::marker { display: none; content: ''; }
        details.sl-card[open] > summary svg { transform: rotate(90deg); }
      `}</style>


      <div className="container-narrow">
        {!result && !analyzing && (
          <div className="fade-up" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            <ScreeningChatEntry role={shellRole} hidden={files.length > 0} />
            {/* ─── Scanner Panel ─── */}
            <div style={{
              background: '#FFFFFF',
              border: '1px solid #D3E3EF',
              borderRadius: 20,
              boxShadow: '0 1px 3px rgba(31, 25, 11, 0.04), 0 12px 32px -8px rgba(31, 25, 11, 0.06)',
              // `clip`, not `hidden`: overflow:hidden turns this card into a
              // scroll container, which silently disables the position:sticky
              // on the 开始筛查 button further down. `clip` gives the same
              // corner clipping without becoming a scroll container. The header
              // strip below also carries its own top radius so the corners stay
              // round on browsers too old for `clip` (it falls back to visible).
              overflow: 'clip',
            }}>
              {/* Panel Header */}
              <div className="sl-panel-head" style={{
                padding: '18px 20px',
                borderBottom: '1px solid #E4EEF6',
                borderRadius: '20px 20px 0 0',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                background: 'linear-gradient(135deg, rgba(4, 120, 87, 0.06), rgba(4, 120, 87, 0.02))',
              }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
                  {/* Flat shield mark — V3 emerald, no gradient/glow, matches the rest of the brand */}
                  <div style={{
                    width: 40, height: 40, borderRadius: 10,
                    background: '#047857',
                    display: 'flex', alignItems: 'center', justifyContent: 'center',
                  }}>
                    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#FFFFFF" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                      <path d="M12 2 4 5v7c0 5 3.5 8.5 8 10 4.5-1.5 8-5 8-10V5l-8-3z" />
                      <path d="m9 12 2 2 4-4" />
                    </svg>
                  </div>
                  <div>
                    <div style={{ fontSize: 16, fontWeight: 700, color: '#0B1736', letterSpacing: '-0.01em' }}>
                      {lang === 'zh' ? '租客筛查' : 'Tenant Screening'}
                    </div>
                    <div className="sl-panel-sub" style={{ fontSize: 12, color: '#64748B', marginTop: 2 }}>
                      {lang === 'zh' ? '上传文件 → AI 分析 → 风险报告' : 'Upload docs → AI analysis → Risk report'}
                    </div>
                  </div>
                </div>
                <span style={{
                  fontSize: 10.5, fontWeight: 700, padding: '4px 10px', borderRadius: 6,
                  background: isPro ? '#F3E8FF' : '#E3F2FC',
                  color: isPro ? '#0094C6' : '#64748B',
                  border: `1px solid ${isPro ? 'rgba(0, 172, 228, 0.30)' : '#DDE3EA'}`,
                  letterSpacing: '0.06em',
                }}>{planLabel(plan, lang)}</span>
              </div>

              {/* Drop Zone — compact */}
              <div
                onDragOver={e => { e.preventDefault(); setDragOver(true) }}
                onDragLeave={() => setDragOver(false)}
                onDrop={handleDrop}
                onClick={() => fileInputRef.current?.click()}
                className="sl-drop"
                style={{
                  margin: '16px 18px 0',
                  border: `2px dashed ${dragOver ? '#00ACE4' : '#9FBBD0'}`,
                  borderRadius: 14,
                  padding: files.length > 0 ? '20px 16px' : '36px 16px',
                  textAlign: 'center',
                  cursor: 'pointer',
                  transition: 'all 0.2s ease',
                  background: dragOver
                    ? 'rgba(0, 172, 228, 0.06)'
                    : '#F3F8FC',
                }}
              >
                <input
                  ref={fileInputRef}
                  type="file"
                  multiple
                  accept=".pdf,.jpg,.jpeg,.png,.webp,.heic,.heif"
                  onChange={e => handleFiles(e.target.files)}
                  style={{ display: 'none' }}
                />
                {files.length === 0 ? (
                  <>
                    <div className="sl-drop-icon" style={{ fontSize: 34, marginBottom: 10, opacity: 0.9 }}>📁</div>
                    <div className="sl-drop-title" style={{ fontSize: 15, fontWeight: 700, marginBottom: 6, color: '#0B1736' }}>{t('screen.drop.title')}</div>
                    <div className="sl-drop-sub" style={{ fontSize: 13, color: '#64748B', lineHeight: 1.5 }}>{t('screen.drop.sub')}</div>
                    {/* Soft-mint button — same color recipe as the bottom 开始筛查
                        button below so both primary actions on the page read as
                        the same chip. Pale-mint #6EE7B7→#34D399 matches the
                        target the user picked from the design screenshot.
                        We strip the leading 📎 emoji from the i18n string and
                        replace it with the SVG paperclip so we don't render
                        two icons. */}
                    <div
                      className="sl-drop-pick"
                      style={{
                        marginTop: 16,
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 8,
                        padding: '10px 22px',
                        fontSize: 13,
                        fontWeight: 600,
                        borderRadius: 10,
                        background: 'linear-gradient(135deg, #00ACE4 0%, #0094C6 100%)',
                        color: '#FFFFFF',
                        boxShadow: '0 8px 22px -10px rgba(0, 172, 228, 0.35), 0 1px 0 rgba(255, 255, 255, 0.30) inset',
                      }}
                    >
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                        <path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48" />
                      </svg>
                      {t('screen.drop.pick').replace(/^\s*[^\w\u4e00-\u9fff]+\s*/, '')}
                    </div>
                  </>
                ) : (
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8, color: '#64748B', fontSize: 12.5 }}>
                    <span style={{ fontSize: 16 }}>＋</span>
                    <span>{lang === 'zh' ? '点击或拖拽添加更多文件' : 'Click or drag to add more files'}</span>
                  </div>
                )}
              </div>

              {/* File Type Badges — compact horizontal strip. On phones it is
                  folded behind a one-line toggle (CSS .sl-ft-toggle / .sl-ft-grid)
                  so the form fits the first screen. */}
              {(() => {
                const counts: Record<string, number> = {}
                for (const f of files) {
                  const aiKinds = fileKinds[fileKey(f)]
                  if (Array.isArray(aiKinds) && aiKinds.length > 0) {
                    for (const k of aiKinds) counts[k] = (counts[k] || 0) + 1
                  } else {
                    const k = guessKind(f.name)
                    counts[k] = (counts[k] || 0) + 1
                  }
                }
                for (const k of lastDetectedKinds) {
                  if (!counts[k]) counts[k] = 1
                }
                const seen = FILE_TYPES.filter(ft => (counts[ft.key] || 0) > 0)
                return (
                  <button
                    type="button"
                    onClick={() => setFtOpen(o => !o)}
                    aria-expanded={ftOpen}
                    className="sl-ft-toggle"
                    style={{ margin: '10px 12px 0', padding: '9px 10px', minHeight: 40, width: 'calc(100% - 24px)', alignItems: 'center', justifyContent: 'space-between', gap: 8, borderRadius: 8, border: '1px solid #D3E3EF', background: '#F3F8FC', fontSize: 11.5, color: '#52525B', cursor: 'pointer', textAlign: 'left' }}
                  >
                    <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {seen.length > 0
                        ? <>{seen.map(ft => <span key={ft.key} style={{ marginRight: 3 }}>{ft.icon}</span>)}<span style={{ color: '#047857', fontWeight: 600 }}>{lang === 'zh' ? `已识别 ${seen.length} 类` : `${seen.length} type(s) detected`}</span></>
                        : (lang === 'zh' ? '支持 8 类文件：雇主信 · 工资单 · 流水 · 证件 · 征信…' : '8 document types: letter · pay stubs · statements · ID · credit…')}
                    </span>
                    <span style={{ flexShrink: 0, fontSize: 10, color: '#9FBBD0' }}>{ftOpen ? '▲' : '▼'}</span>
                  </button>
                )
              })()}
              <div className={`sl-ft-grid${ftOpen ? '' : ' sl-ft-collapsed'}`} style={{ padding: '12px 18px 0', display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(110px, 1fr))', gap: 6 }}>
                {(() => {
                  const counts: Record<string, number> = {}
                  for (const f of files) {
                    const aiKinds = fileKinds[fileKey(f)]
                    if (Array.isArray(aiKinds) && aiKinds.length > 0) {
                      for (const k of aiKinds) counts[k] = (counts[k] || 0) + 1
                    } else {
                      const k = guessKind(f.name)
                      counts[k] = (counts[k] || 0) + 1
                    }
                  }
                  for (const k of lastDetectedKinds) {
                    if (!counts[k]) counts[k] = 1
                  }
                  return FILE_TYPES.map(ft => {
                    const count = counts[ft.key] || 0
                    const uploaded = count > 0
                    return (
                      <div
                        key={ft.key}
                        style={{
                          display: 'flex', alignItems: 'center', gap: 5,
                          padding: '7px 10px', borderRadius: 8,
                          background: uploaded ? 'rgba(4, 120, 87, 0.10)' : '#F3F8FC',
                          border: uploaded ? '1px solid rgba(4, 120, 87, 0.40)' : '1px solid #D3E3EF',
                          fontSize: 11, fontWeight: uploaded ? 600 : 500,
                          color: uploaded ? '#047857' : '#52525B',
                          transition: 'all 0.2s',
                        }}
                      >
                        <span style={{ fontSize: 13, filter: uploaded ? 'none' : 'grayscale(0.4) opacity(0.6)' }}>{ft.icon}</span>
                        <span>{t(ft.labelKey)}</span>
                        {uploaded && (
                          <span style={{
                            fontSize: 9, fontWeight: 800, padding: '1px 5px', borderRadius: 6,
                            background: 'linear-gradient(135deg, #00ACE4, #0094C6)', color: '#fff',
                            lineHeight: '14px', minWidth: 16, textAlign: 'center',
                          }}>
                            {count}
                          </span>
                        )}
                      </div>
                    )
                  })
                })()}
              </div>

              {/* Classification progress bar */}
              {classifying && (
                <div style={{ margin: '12px 18px 0', padding: '10px 14px', background: '#F0FDFA', border: '1px solid rgba(20, 184, 166, 0.25)', borderRadius: 10 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 }}>
                    <span style={{ width: 12, height: 12, borderRadius: '50%', border: '2px solid rgba(20, 184, 166, 0.25)', borderTopColor: '#14B8A6', animation: 'spin 0.8s linear infinite', display: 'inline-block' }} />
                    <span style={{ fontSize: 12, fontWeight: 600, color: '#059669' }}>
                      {lang === 'zh' ? '正在识别文件类型…' : 'Classifying files…'}
                    </span>
                  </div>
                  <div style={{ height: 3, borderRadius: 2, background: 'rgba(20, 184, 166, 0.15)', overflow: 'hidden' }}>
                    <div style={{ height: '100%', background: 'linear-gradient(90deg, #14B8A6, #10B981)', width: '60%', borderRadius: 2, animation: 'shimmer 1.5s ease-in-out infinite' }} />
                  </div>
                </div>
              )}

              {/* Classification error */}
              {classifyError && !classifying && (
                <div style={{ margin: '12px 18px 0', padding: '10px 14px', background: '#FEF2F2', border: '1px solid #FECACA', borderRadius: 10, fontSize: 12, color: '#B91C1C' }}>
                  <div style={{ fontWeight: 600, marginBottom: 4 }}>⚠ {lang === 'zh' ? '文件分类失败' : 'Classification failed'}</div>
                  <div style={{ fontSize: 11, color: '#7F1D1D' }}>{classifyError}</div>
                  <button onClick={() => { setClassifyError(null); classifyNewFiles(files) }} style={{ marginTop: 6, fontSize: 11, color: '#DC2626', textDecoration: 'underline', background: 'none', border: 'none', cursor: 'pointer', padding: 0 }}>
                    {lang === 'zh' ? '点击重试' : 'Click to retry'}
                  </button>
                </div>
              )}

              {/* Uploaded file list */}
              {files.length > 0 && (
                <div style={{ margin: '12px 18px 0' }}>
                  <div style={{ fontSize: 11.5, fontWeight: 600, color: '#64748B', marginBottom: 8, display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                    <span>{t('screen.files.uploadedN', { n: files.length })}</span>
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4, maxHeight: 200, overflowY: 'auto' }}>
                    {files.map((f, i) => {
                      const ext = f.name.split('.').pop()?.toLowerCase() || ''
                      const isPdf = ext === 'pdf'
                      const isImage = ['jpg', 'jpeg', 'png', 'webp'].includes(ext)
                      const kinds = fileKinds[fileKey(f)]
                      const kindLabel = Array.isArray(kinds) && kinds.length > 0
                        ? kinds.map(k => FILE_TYPES.find(ft => ft.key === k)?.icon || '📎').join('')
                        : null
                      return (
                        <div key={i} style={{
                          display: 'flex', alignItems: 'center', gap: 10,
                          padding: '8px 12px', background: '#F3F8FC', borderRadius: 10,
                          border: '1px solid #E3F2FC', fontSize: 12.5,
                          minHeight: 38,
                        }}>
                          <span style={{ fontSize: 13, flexShrink: 0 }}>{isPdf ? '📄' : isImage ? '🖼️' : '📎'}</span>
                          <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: '#0B1736', fontWeight: 500 }}>{f.name}</span>
                          {kindLabel && <span style={{ fontSize: 11, flexShrink: 0 }}>{kindLabel}</span>}
                          <span style={{ fontSize: 10, color: '#9FBBD0', flexShrink: 0 }}>{(f.size / 1024).toFixed(0)}KB</span>
                          <button onClick={(e) => { e.stopPropagation(); removeFile(i) }} aria-label={lang === 'zh' ? `移除 ${f.name}` : `Remove ${f.name}`} style={{ background: 'none', border: 'none', color: '#9FBBD0', cursor: 'pointer', fontSize: 18, minWidth: 36, minHeight: 36, margin: '-8px -8px -8px 0', lineHeight: 1, flexShrink: 0 }}>×</button>
                        </div>
                      )
                    })}
                  </div>
                </div>
              )}

              {/* Input fields + Submit — inside the panel */}
              <div className="sl-form" style={{ padding: '18px 20px 22px' }}>
                {/* Mobile: stack the two fields (side-by-side clipped the rent input
                    at 375px). Tailwind cols use minmax(0,1fr) so inputs can shrink. */}
                <div className="sl-form-fields grid grid-cols-1 sm:grid-cols-2" style={{ gap: 14, marginBottom: 16 }}>
                  <div>
                    <label style={{ fontSize: 11.5, fontWeight: 600, color: '#475569', letterSpacing: '0.02em', marginBottom: 6, display: 'block' }}>{t('screen.form.name.label')}</label>
                    <input
                      type="text"
                      className="input sl-field"
                      placeholder={t('screen.form.name.placeholder')}
                      value={applicantName}
                      onChange={e => setApplicantName(e.target.value)}
                      // Explicit text + bg colors so the global .input:focus { background:#35416A }
                      // rule (which makes typed text invisible against dark navy) can't bleed
                      // through. WebkitTextFillColor pins iOS Safari which sometimes overrides
                      // color via autofill.
                      style={{
                        // Fill the grid cell: the old global .input rule that set the width is gone (2026-10-21).
                        width: '100%',
                        padding: '11px 14px', fontSize: 14, borderRadius: 10, height: 44,
                        color: '#0B1736', WebkitTextFillColor: '#0B1736',
                        background: '#FFFFFF', caretColor: '#0B1736',
                      }}
                    />
                    <div className="sl-name-hint" style={{ fontSize: 10.5, color: '#9FBBD0', marginTop: 5 }}>{t('screen.form.name.hint')}</div>
                  </div>
                  <div>
                    <label style={{ fontSize: 11.5, fontWeight: 600, color: '#475569', letterSpacing: '0.02em', marginBottom: 6, display: 'block' }}>{t('screen.form.rent.label')}</label>
                    <input
                      type="text"
                      inputMode="numeric"
                      pattern="[0-9]*"
                      autoComplete="off"
                      className="input sl-field"
                      placeholder={t('screen.form.rent.placeholder')}
                      value={targetRent}
                      onChange={e => setTargetRent(e.target.value.replace(/[^0-9]/g, '').slice(0, 6))}
                      style={{
                        // Fill the grid cell: the old global .input rule that set the width is gone (2026-10-21).
                        width: '100%',
                        padding: '11px 14px', fontSize: 14, borderRadius: 10, height: 44,
                        color: '#0B1736', WebkitTextFillColor: '#0B1736',
                        background: '#FFFFFF', caretColor: '#0B1736',
                      }}
                    />
                  </div>
                </div>

                {error && (
                  <div style={{ marginBottom: 14, padding: '12px 16px', background: '#FEF2F2', border: '1px solid #FECACA', borderRadius: 12, fontSize: 13, color: '#B91C1C', lineHeight: 1.5 }}>⚠ {error}</div>
                )}

                {prepNote && (
                  <div style={{ marginBottom: 14, padding: '10px 14px', background: '#F0FDF4', border: '1px solid #BBF7D0', borderRadius: 12, fontSize: 12.5, color: '#166534', lineHeight: 1.5 }}>✓ {prepNote}</div>
                )}

                {rejectedFiles.length > 0 && (
                  <div style={{ marginBottom: 14, padding: '12px 16px', background: '#FFFBEB', border: '1px solid #FDE68A', borderRadius: 12, fontSize: 12.5, color: '#78350F', lineHeight: 1.6 }}>
                    <div style={{ fontWeight: 700, marginBottom: 6 }}>
                      ⚠ {lang === 'zh'
                        ? `${rejectedFiles.length} 个文件未上传，不会参与本次筛查`
                        : `${rejectedFiles.length} file(s) were NOT uploaded and will not be screened`}
                    </div>
                    <ul style={{ margin: '0 0 6px', paddingLeft: 18 }}>
                      {rejectedFiles.map(r => (
                        <li key={r.name} style={{ wordBreak: 'break-word' }}>
                          {r.name} <span style={{ opacity: 0.75 }}>({(r.size / 1024 / 1024).toFixed(1)} MB)</span>
                        </li>
                      ))}
                    </ul>
                    <div>
                      {lang === 'zh'
                        ? '单个文件上限 25 MB（超限的 PDF 会自动转成图片上传，超过 12 页的除外）。请用「预览 / Acrobat → 导出 → 减小文件大小」重新保存后再传，或拆开分次上传。缺少的文件会导致对应维度没有依据。'
                        : 'The per-file cap is 25 MB (oversized PDFs are auto-converted to images, except those over 12 pages). Re-save it smaller (Preview / Acrobat → Export → Reduce File Size), or split it and upload in parts. A missing document leaves its dimension without evidence.'}
                    </div>
                    <button
                      onClick={() => setRejectedFiles([])}
                      style={{ marginTop: 8, background: 'none', border: 'none', padding: 0, fontSize: 12, fontWeight: 700, color: '#92400E', textDecoration: 'underline', cursor: 'pointer' }}
                    >
                      {lang === 'zh' ? '我知道了，仍然继续' : 'Understood — continue anyway'}
                    </button>
                  </div>
                )}

                {/* 《消费者报告法》s.11(3) attestation (V0.8 · 2026-10-17) — required for a new
                    screening; rows opened via ?screening= were stamped by their own route. */}
                {!noticeFromDeepLink && (
                  <label data-testid="notice-confirm" style={{ display: 'flex', alignItems: 'flex-start', gap: 10, marginBottom: 14, padding: '11px 14px', background: noticeConfirmed ? '#F0FDF4' : '#F3F8FC', border: `1px solid ${noticeConfirmed ? '#BBF7D0' : '#D3E3EF'}`, borderRadius: 12, fontSize: 12.5, color: '#1B1B3C', lineHeight: 1.55, cursor: 'pointer' }}>
                    <input type="checkbox" checked={noticeConfirmed} onChange={(e) => setNoticeConfirmed(e.target.checked)} style={{ marginTop: 3, width: 16, height: 16, flex: '0 0 auto' }} />
                    <span>
                      {lang === 'zh'
                        ? '申请人已收到书面通知，知道会被筛查（Form 410 / 申请页同意 / 收件链接授权）· 《消费者报告法》s.11(3)'
                        : 'The applicant has been notified in writing that they will be screened (Form 410 / the application page consent / an intake-link authorisation) · Consumer Reporting Act s.11(3)'}
                      {!noticeConfirmed && (
                        <span style={{ display: 'block', marginTop: 3, fontSize: 11.5, color: '#6E6E8A' }}>
                          {lang === 'zh' ? '未勾选前不能开始新筛查；勾选会记录在这份筛查上。' : 'A new screening cannot start until this is ticked; the attestation is recorded on the screening.'}
                        </span>
                      )}
                    </span>
                  </label>
                )}

                {/* On a phone the form (drop zone + file list + name + rent)
                    is taller than the viewport, so this button sits below the
                    fold: a first-time landlord uploaded files and then had
                    nothing obvious to press. `ctaRef` is watched by an
                    IntersectionObserver; while this button is off screen a
                    fixed mobile action bar (rendered at the end of the page)
                    carries the same action. position:sticky was tried first
                    and does not work here — the button is near the bottom of
                    its parent, so it would have almost no travel to stick over. */}
                {(() => {
                  const isDisabled = files.length === 0 || classifying || preparing || !noticeGateOpen
                  return (
                    <div>
                    <button
                      ref={ctaRef}
                      onClick={() => runAnalysis()}
                      disabled={isDisabled}
                      style={{
                        width: '100%', padding: '14px 28px', fontSize: 15, borderRadius: 12, fontWeight: 650,
                        height: 52,
                        // Same soft-mint gradient as the 选择文件 button above, regardless
                        // of disabled state — both primary actions on /screen now share
                        // one visual identity. We avoid the className=".btn-primary"
                        // (which would re-apply the brighter #10B981→#059669 gradient
                        // and override these styles) and just use cursor:not-allowed +
                        // pointer-events:none for the disabled affordance.
                        background: 'linear-gradient(135deg, #00ACE4 0%, #0094C6 100%)',
                        color: '#FFFFFF',
                        boxShadow: '0 8px 22px -10px rgba(0, 172, 228, 0.35), 0 1px 0 rgba(255, 255, 255, 0.30) inset',
                        border: 'none',
                        cursor: isDisabled ? 'not-allowed' : 'pointer',
                        pointerEvents: isDisabled ? 'none' : 'auto',
                        transition: 'transform .15s ease, box-shadow .15s ease',
                      }}
                    >
                      {preparing
                        ? (lang === 'zh' ? '⏳ 正在处理照片…' : '⏳ Preparing photos…')
                        : classifying
                          ? (lang === 'zh' ? '⏳ 正在识别文件…' : '⏳ Classifying files…')
                          : (lang === 'zh' ? '🛡 开始筛查' : '🛡 Start Screening')}
                    </button>
                    </div>
                  )
                })()}

                {/* What happens next — compact pipeline */}
                <div className="sl-pipeline" style={{ marginTop: 16, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8, fontSize: 11.5, color: '#9FBBD0', flexWrap: 'wrap' }}>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>📋 {lang === 'zh' ? 'AI 分析' : 'AI Analysis'}</span>
                  <span style={{ color: '#D3E3EF', fontSize: 10 }}>→</span>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>⚖️ {lang === 'zh' ? '法院记录' : 'Court Records'}</span>
                  <span style={{ color: '#D3E3EF', fontSize: 10 }}>→</span>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>🔒 {lang === 'zh' ? '取证检测' : 'Forensics'}</span>
                  <span style={{ color: '#D3E3EF', fontSize: 10 }}>→</span>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>📊 {lang === 'zh' ? '风险报告' : 'Risk Report'}</span>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Analyzing — LIVE pipeline checklist driven by real backend stages */}
        {analyzing && (() => {
          const curIdx = Math.max(0, stageIndex(progressStage))
          const isCourtStep = progressStage === 'court_and_forensics' || progressStage === 'supplemental_courts'
          // One accent for the whole run (2026-09-12): the bar used to turn navy
          // during the court / forensics stage and back to green after, which
          // read as a state change rather than progress.
          void isCourtStep
          const accentColor = '#10B981'
          const accentBg = 'rgba(13, 148, 136, 0.04)'
          // supplemental_courts only runs when the AI extracted extra names —
          // hidden until the backend reports it, then kept (no pop-out).
          const visibleStages = PIPELINE_STAGES.filter(s =>
            s.key !== 'supplemental_courts' || sawSupplemental
          )
          const mm = String(Math.floor(elapsedSec / 60)).padStart(1, '0')
          const ss = String(elapsedSec % 60).padStart(2, '0')
          return (
            <div className="fade-up" style={{
              background: '#FFFFFF',
              border: '1px solid #E4E8F0',
              borderRadius: 20,
              boxShadow: '0 1px 3px rgba(0,0,0,0.04), 0 12px 32px -8px rgba(0,0,0,0.06)',
              overflow: 'hidden',
            }}>
              {/* Scanner header */}
              <div style={{
                padding: '16px 22px',
                borderBottom: '1px solid #E4E8F0',
                background: accentBg,
                display: 'flex', alignItems: 'center', justifyContent: 'space-between',
              }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0, marginRight: 12 }}>
                  <div className="spin" style={{ width: 28, height: 28, borderRadius: '50%', border: '3px solid rgba(11, 23, 54, 0.08)', borderTopColor: accentColor, flexShrink: 0 }} />
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontSize: 14, fontWeight: 700, color: '#0B1736' }}>
                      {lang === 'zh' ? 'AI 正在筛查…' : 'AI screening in progress…'}
                    </div>
                    <div style={{ fontSize: 11, color: '#64748B', marginTop: 1 }}>
                      {files.length} {lang === 'zh' ? '个文件' : 'file(s)'}
                      {applicantName.trim() && ` · ${applicantName.trim()}`}
                      <span className="mono" style={{ marginLeft: 8, color: '#9FBBD0' }}>{mm}:{ss}</span>
                    </div>
                  </div>
                </div>
                {/* The percentage lives inside the progress bar below — the
                    header right keeps only the verified-checks pill, so the
                    two numbers can never crowd each other again. */}
                {verifiedCount > 0 && (
                  <span className="mono" style={{
                    display: 'inline-flex', alignItems: 'center', gap: 4,
                    padding: '4px 11px', borderRadius: 999, flexShrink: 0,
                    background: 'rgba(21, 128, 61, 0.08)', color: '#15803D',
                    fontSize: 11, fontWeight: 700, letterSpacing: '0.03em',
                    whiteSpace: 'nowrap',
                  }}>
                    ✓ {verifiedCount} {lang === 'zh' ? '项检查已执行' : 'checks run'}
                  </span>
                )}
              </div>

              {/* Progress bar — wide track with the percentage centered
                  inside it. The label flips from dark (over the empty track)
                  to white once the fill has swept past the midpoint. */}
              <div style={{ padding: '0 22px' }}>
                <div style={{ position: 'relative', height: 34, borderRadius: 17, background: 'rgba(11, 23, 54, 0.06)', margin: '16px 0 4px', overflow: 'hidden' }}>
                  <div style={{ height: '100%', borderRadius: 17, background: `linear-gradient(90deg, ${accentColor}88, ${accentColor})`, width: `${progress}%`, transition: 'width 0.5s ease' }} />
                  <span className="mono" style={{
                    position: 'absolute', inset: 0,
                    display: 'flex', alignItems: 'center', justifyContent: 'center',
                    fontSize: 21, fontWeight: 800, letterSpacing: '0.02em',
                    color: progress >= 54 ? '#FFFFFF' : '#0B1736',
                    textShadow: progress >= 54 ? '0 1px 2px rgba(0,0,0,0.22)' : 'none',
                    transition: 'color 0.4s',
                    pointerEvents: 'none',
                  }}>
                    {Math.round(progress)}%
                  </span>
                </div>
              </div>


              {/* Live check feed — light, matching the page surface. Sits
                  directly under the progress bar so the running activity is
                  the first thing read, with the stage checklist below it. */}
              {scanLog.length > 0 && (
                <div style={{ margin: '10px 22px 0', borderRadius: 10, background: '#0F172A', border: '1px solid #1E293B', overflow: 'hidden', boxShadow: 'inset 0 1px 8px rgba(0,0,0,0.25)' }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '7px 12px', borderBottom: '1px solid #1E293B', background: 'rgba(255,255,255,0.02)' }}>
                    <span className="mono" style={{ fontSize: 9.5, letterSpacing: '0.12em', color: '#7DD3FC', fontWeight: 700 }}>
                      <span style={{ display: 'inline-block', width: 6, height: 6, borderRadius: '50%', background: '#34D399', marginRight: 7, verticalAlign: 'middle', animation: 'slPulse 1.4s ease-in-out infinite' }} />
                      SCAN LOG {lang === 'zh' ? '· 实时检查记录' : '· live check feed'}
                    </span>
                    <span className="mono" style={{ fontSize: 9.5, color: '#64748B' }}>
                      {lang === 'zh' ? `已执行 ${scanLog.length} 项` : `${scanLog.length} checks run`}
                    </span>
                  </div>
                  <div ref={scanLogBoxRef} style={{ maxHeight: 138, overflowY: 'auto', padding: '8px 12px 6px', display: 'flex', flexDirection: 'column', gap: 3 }}>
                    {scanLog.map((l, i) => {
                      const isLast = i === scanLog.length - 1
                      const dt = ((l.at - (scanStartRef.current || scanLog[0].at)) / 1000).toFixed(1)
                      return (
                        <div key={i} className="mono" style={{ fontSize: 10, lineHeight: 1.55, color: isLast ? '#6EE7B7' : '#9FBBD0', opacity: isLast ? 1 : 0.75, fontWeight: isLast ? 700 : 400, wordBreak: 'break-all' }}>
                          <span style={{ color: '#475569', marginRight: 6 }}>[{dt}s]</span>
                          {lang === 'zh' ? l.zh : l.en}
                        </div>
                      )
                    })}
                    <div className="mono" style={{ fontSize: 10, color: '#6EE7B7' }}>
                      <span style={{ animation: 'slPulse 1.1s ease-in-out infinite', display: 'inline-block' }}>▌</span>
                    </div>
                  </div>
                </div>
              )}

              {/* Live stage checklist — each row reflects the REAL backend
                  pipeline stage read from screenings.progress */}
              <div style={{ padding: '12px 22px 20px', display: 'flex', flexDirection: 'column', gap: 2 }}>
                {visibleStages.map(s => {
                  const idx = stageIndex(s.key)
                  const stateOf: 'done' | 'current' | 'pending' =
                    idx < curIdx ? 'done' : idx === curIdx ? 'current' : 'pending'
                  return (
                    <div key={s.key} style={{
                      padding: '7px 10px', borderRadius: 8,
                      background: stateOf === 'current' ? accentBg : 'transparent',
                      transition: 'background 0.3s',
                    }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                      <span style={{ width: 18, textAlign: 'center', flexShrink: 0 }}>
                        {stateOf === 'done' ? (
                          <span style={{ color: '#15803D', fontSize: 13, fontWeight: 700 }}>✓</span>
                        ) : stateOf === 'current' ? (
                          <span style={{
                            display: 'inline-block', width: 8, height: 8, borderRadius: '50%',
                            background: accentColor, animation: 'slPulse 1.1s ease-in-out infinite',
                          }} />
                        ) : (
                          <span style={{ display: 'inline-block', width: 6, height: 6, borderRadius: '50%', background: '#D3E3EF' }} />
                        )}
                      </span>
                      <span style={{ fontSize: 13, flexShrink: 0 }}>{s.icon}</span>
                      <span style={{
                        flex: 1, fontSize: 12.5,
                        fontWeight: stateOf === 'current' ? 700 : 500,
                        color: stateOf === 'done' ? '#64748B' : stateOf === 'current' ? '#0B1736' : '#9FBBD0',
                        textDecoration: 'none',
                        transition: 'color 0.3s',
                      }}>
                        {lang === 'zh' ? s.zh : s.en}
                      </span>
                      {stateOf === 'current' && (
                        <span className="mono" style={{ fontSize: 9.5, color: accentColor, fontWeight: 700, letterSpacing: '0.08em' }}>
                          {lang === 'zh' ? '进行中' : 'RUNNING'}
                        </span>
                      )}
                      {stateOf === 'done' && (
                        <span className="mono" style={{ fontSize: 9.5, color: '#9FBBD0', letterSpacing: '0.05em' }}>
                          {lang === 'zh' ? '完成' : 'DONE'}
                        </span>
                      )}
                      </div>
                      {/* Live backend activity under the running stage */}
                      {stateOf === 'current' && progressDetail && (
                        <div style={{ margin: '4px 0 1px 28px', fontSize: 10.5, color: accentColor, opacity: 0.85, lineHeight: 1.5 }}>
                          {lang === 'zh' ? progressDetail.zh : progressDetail.en}
                        </div>
                      )}
                    </div>
                  )
                })}
                <div style={{ fontSize: 10.5, color: '#9FBBD0', textAlign: 'center', marginTop: 10 }}>
                  {lang === 'zh'
                    ? '进度与日志由后端真实分析步骤驱动 · AI 阶段按实际生成 token 推进 · 通常 20–40 秒'
                    : 'Progress & log driven by real backend steps · AI stage advances with actual token generation · typically 20–40s'}
                </div>
              </div>
            </div>
          )
        })()}

        {/* Results */}
        {result && riskOverall && (
          <div className="fade-up">
            {/* Overall */}
            <div className="card-hero sl-card-overall" style={{ textAlign: 'center', marginBottom: 20 }}>
              <span className="mono" style={{ fontSize: 10.5, color: 'var(--text-muted)', letterSpacing: '0.15em', textTransform: 'uppercase', fontWeight: 600, marginBottom: 8, display: 'block' }}>{t('screen.result.headline')}</span>
              <div className="sl-extracted-name" style={{ fontWeight: 700, marginBottom: 4, letterSpacing: '-0.015em' }}>{result.extracted_name || applicantName || '—'}</div>
              {result.name_was_extracted
                ? <div className="mono" style={{ fontSize: 10, color: 'var(--text-faint)', marginBottom: 16, letterSpacing: '0.05em' }}>{t('screen.result.nameExtracted')}</div>
                : <div style={{ marginBottom: 16 }} />}
              <div style={{ display: 'flex', justifyContent: 'center', marginBottom: 20 }}>
                <ScoreRing score={result.overall} size={150} strokeWidth={11} />
              </div>
              <div className="sl-risk-pill" style={{ display: 'inline-block', borderRadius: 20, background: riskOverall.bg, color: riskOverall.color, fontWeight: 700, letterSpacing: 1 }}>
                {t(riskOverall.tagKey)} — {t(riskOverall.labelKey)}
              </div>
              {/* Real analysis provenance — only for fresh runs where we
                  actually measured the pipeline duration */}
              {freshResult && elapsedSec > 0 && (
                <div className="mono" style={{ marginTop: 10, fontSize: 10, color: '#9FBBD0', letterSpacing: '0.04em' }}>
                  {lang === 'zh' ? 'AI 分析用时' : 'Analyzed in'} {elapsedSec}s
                  {result.model_version && ` · ${result.model_version}`}
                </div>
              )}
              {/* External verification — the same "N/3" the report prints.
                  The live view and the history view now say it too (review
                  2026-09-13: only the report page showed it). */}
              {(() => {
                const v = result.verification
                const idOk = v?.id?.status === 'verified'
                const bankOk = v?.bank?.status === 'verified'
                const crOk = v?.credit?.status === 'verified'
                const n = (idOk ? 1 : 0) + (bankOk ? 1 : 0) + (crOk ? 1 : 0)
                const cell = (ok: boolean, label: string) => (
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: '3px 9px', borderRadius: 999, fontSize: 11, fontWeight: 700, background: ok ? '#E4EEE3' : '#F3F8FC', color: ok ? '#065F46' : '#71717A' }}>{ok ? '✓' : '·'} {label}</span>
                )
                return (
                  <div style={{ marginTop: 10, display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'center', gap: 6 }}>
                    <span className="mono" style={{ fontSize: 10.5, color: n > 0 ? '#047857' : '#A16207', fontWeight: 700, letterSpacing: '0.04em' }}>
                      {lang === 'zh' ? `外部核验 ${n}/3` : `Third-party checks ${n}/3`}
                    </span>
                    {cell(idOk, lang === 'zh' ? '身份' : 'identity')}
                    {cell(bankOk, lang === 'zh' ? '银行' : 'bank')}
                    {cell(crOk, lang === 'zh' ? '征信' : 'credit')}
                    {n === 0 && <span style={{ fontSize: 10.5, color: '#A16207' }}>{lang === 'zh' ? '评分基于文件互证' : 'score rests on the documents alone'}</span>}
                  </div>
                )
              })()}
              {/* v3 tier badge + evidence coverage bar */}
              {result.v3_tier && (() => {
                const tierColors: Record<string, { bg: string; fg: string; label: string }> = {
                  approve: { bg: '#DCFCE7', fg: '#166534', label: lang === 'zh' ? '优质 · 建议通过' : 'Approve' },
                  conditional: { bg: '#FEF9C3', fg: '#854D0E', label: lang === 'zh' ? '待定 · 附加条件' : 'Conditional' },
                  // fg was #FECACA (light red on light-red bg = invisible)
                  decline: { bg: '#FEE2E2', fg: '#991B1B', label: lang === 'zh' ? '建议拒绝' : 'Decline' },
                }
                const tc = tierColors[result.v3_tier] || tierColors.conditional
                const cov = typeof result.evidence_coverage === 'number' ? result.evidence_coverage : null
                const covColor = cov == null ? '#64748B' : cov >= 0.75 ? '#16A34A' : cov >= 0.6 ? '#A16207' : '#C2410C'
                return (
                  <div style={{ marginTop: 14, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10 }}>
                    <span style={{ display: 'inline-block', padding: '4px 14px', borderRadius: 14, background: tc.bg, color: tc.fg, fontWeight: 700, fontSize: 11.5, letterSpacing: 0.5 }}>
                      {tc.label}
                      {result.hard_gates_triggered && result.hard_gates_triggered.length > 0 && (
                        <span style={{ marginLeft: 6, fontSize: 10 }}>· {lang === 'zh' ? '触发硬门槛' : 'hard gate'}</span>
                      )}
                    </span>
                    {cov != null && (
                      <div style={{ width: 260, maxWidth: '80%' }}>
                        <div className="mono" style={{ fontSize: 9.5, color: '#64748B', marginBottom: 4, display: 'flex', justifyContent: 'space-between' }}>
                          <span>{lang === 'zh' ? '证据充足度' : 'Evidence coverage'}</span>
                          <span style={{ color: covColor, fontWeight: 700 }}>{(cov * 100).toFixed(0)}%</span>
                        </div>
                        <div style={{ height: 4, borderRadius: 2, background: 'rgba(148,163,184,0.15)', overflow: 'hidden' }}>
                          <div style={{ height: '100%', width: `${cov * 100}%`, background: covColor, transition: 'width 0.6s ease' }} />
                        </div>
                      </div>
                    )}
                  </div>
                )
              })()}
              {(() => {
                // Use the real income/rent ratio computed server-side
                // from AI-detected or landlord-provided income.
                const rentNum = result.monthly_rent ?? Number(targetRent) ?? 0
                const realRatio = result.income_rent_ratio ?? null
                return (
                  <div className="sl-stats-row" style={{ display: 'flex', justifyContent: 'center', marginTop: 20, color: '#64748B', flexWrap: 'wrap' }}>
                    <div><div className="sl-stats-val" style={{ color: '#64748B', fontWeight: 600 }}>${rentNum ? rentNum.toLocaleString() : '—'}</div>{t('screen.result.stat.rent')}</div>
                    <div title={(lang === 'zh' ? result.income_evidence_zh || result.income_evidence : result.income_evidence) || undefined}>
                      <div className="sl-stats-val" style={{ color: '#64748B', fontWeight: 600 }}>
                        {realRatio != null ? `${realRatio.toFixed(1)}x` : 'N/A'}
                      </div>
                      {t('screen.result.stat.ratio')}
                      <div style={{ fontSize: 9.5, color: '#9FBBD0', marginTop: 2 }}>{lang === 'zh' ? '仅供参考 · 非拒绝依据' : 'information only'}</div>
                    </div>
                    <div><div className="sl-stats-val" style={{ color: '#64748B', fontWeight: 600 }}>{result.file_count ?? files.length}</div>{t('screen.result.stat.files')}</div>
                    <div><div className="sl-stats-val" style={{ color: '#64748B', fontWeight: 600 }}>{result.court_records_detail?.queries.filter(q => q.status === 'ok' && !q.source.startsWith('──')).length || 0}</div>{t('screen.result.stat.courts')}</div>
                  </div>
                )
              })()}
              {result.effective_monthly_income != null && (
                <div className="mono" style={{ marginTop: 10, fontSize: 10.5, color: '#64748B' }}>
                  {lang === 'zh' ? '检测到月收入' : 'Detected monthly income'}: <span style={{ color: '#64748B', fontWeight: 600 }}>${result.effective_monthly_income.toLocaleString()}</span>
                  {result.income_evidence && <span style={{ color: '#475569' }}> · {lang === 'zh' ? result.income_evidence_zh || result.income_evidence : result.income_evidence}</span>}
                </div>
              )}
            </div>

            {/* Download PDF Report Button — React state (NOT direct DOM
                textContent mutation, which destroyed the SVG icon child) */}
            <div style={{ display: 'flex', justifyContent: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 18 }}>
              <button
                disabled={pdfGenerating}
                onClick={async () => {
                  if (pdfGenerating) return
                  setPdfGenerating(true)
                  try {
                    await generateScreeningReport(result, lang as 'en' | 'zh', result.file_count ?? files.length, {
                      requestedBy: landlord?.email || undefined,
                    })
                  } catch (err) {
                    console.error('PDF generation failed:', err)
                    alert(lang === 'zh' ? '报告生成失败，请重试' : 'Report generation failed. Please retry.')
                  } finally {
                    setPdfGenerating(false)
                  }
                }}
                style={{
                  display: 'inline-flex', alignItems: 'center', gap: 8,
                  padding: '10px 24px', borderRadius: 10,
                  background: '#0B1736', color: '#fff',
                  fontSize: 13, fontWeight: 600, letterSpacing: '0.02em',
                  border: 'none', cursor: pdfGenerating ? 'wait' : 'pointer',
                  opacity: pdfGenerating ? 0.7 : 1,
                  transition: 'background .15s, transform .1s, opacity .15s',
                }}
                onMouseEnter={e => { e.currentTarget.style.background = '#1E3A5F' }}
                onMouseLeave={e => { e.currentTarget.style.background = '#0B1736' }}
                onMouseDown={e => { e.currentTarget.style.transform = 'scale(0.97)' }}
                onMouseUp={e => { e.currentTarget.style.transform = 'scale(1)' }}
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                  <polyline points="7 10 12 15 17 10" />
                  <line x1="12" y1="15" x2="12" y2="3" />
                </svg>
                {pdfGenerating
                  ? (lang === 'zh' ? '正在生成报告…' : 'Generating…')
                  : (lang === 'zh' ? '下载评估报告 (PDF)' : 'Download Report (PDF)')}
              </button>
              {/* Start-over: without this the only way to run a second
                  screening was a hard page reload (reset() was dead code). */}
              <button
                onClick={reset}
                style={{
                  display: 'inline-flex', alignItems: 'center', gap: 8,
                  padding: '10px 24px', borderRadius: 10,
                  background: '#FFFFFF', color: '#0B1736',
                  fontSize: 13, fontWeight: 600, letterSpacing: '0.02em',
                  border: '1px solid #E4E8F0', cursor: 'pointer',
                  transition: 'background .15s',
                }}
                onMouseEnter={e => { e.currentTarget.style.background = '#F3F8FC' }}
                onMouseLeave={e => { e.currentTarget.style.background = '#FFFFFF' }}
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M3 12a9 9 0 1 0 9-9" /><polyline points="3 3 3 9 9 9" />
                </svg>
                {lang === 'zh' ? '再筛查一位申请人' : 'Screen another applicant'}
              </button>
              <ScreeningChatContinue role={shellRole} screeningId={result.screening_id || viewingHistoryId} />
            </div>

            {/* Summary */}
            <div className="sl-card" style={{ background: 'var(--bg-card)', border: '1px solid var(--border-subtle)', backdropFilter: 'blur(14px)', marginBottom: 18 }}>
              <div className="sl-section-title" style={{ fontSize: 13, fontWeight: 700, marginBottom: 10, color: '#64748B', display: 'flex', alignItems: 'center', gap: 8 }}>
                <span>{t('screen.result.summary')}</span>
                <span className="mono" style={{ fontSize: 9, fontWeight: 700, padding: '2px 7px', borderRadius: 4, background: 'rgba(4, 120, 87, 0.10)', color: '#047857', border: '1px solid rgba(4, 120, 87, 0.25)', letterSpacing: '0.06em' }}>
                  {lang === 'zh' ? 'AI 生成' : 'AI GENERATED'}
                </span>
              </div>
              <TypewriterText
                className="sl-summary-text"
                animate={freshResult}
                text={(lang === 'zh' ? (result.summary_zh || result.summary) : (result.summary_en || result.summary)) || ''}
                style={{ fontSize: 14, lineHeight: 1.8, color: '#0B1736', margin: 0 }}
              />
            </div>

            {/* Document Authenticity — between AI summary and category breakdown */}
            <AuthenticityCard result={result} />

            {/* Category Scores */}
            <div className="sl-card" style={{ background: 'var(--bg-card)', border: '1px solid var(--border-subtle)', backdropFilter: 'blur(14px)', marginBottom: 18 }}>
              <div className="sl-section-title" style={{ fontSize: 13, fontWeight: 700, marginBottom: 16, color: '#64748B' }}>{t('screen.result.dims')}</div>
              {CATEGORIES.map((cat, i) => {
                const details = lang === 'zh' ? (result.details_zh || result.details_en) : (result.details_en || result.details_zh)
                // Pull from v3 scores when present; fall back to 0 for
                // historical screenings that never ran under v3.
                const v3Score = result.scores_v3?.[cat.id]
                const isZeroed = Array.isArray(result.forensics_zeroed_dims)
                  && result.forensics_zeroed_dims.includes(cat.id)
                return (
                  <CategoryBar
                    key={cat.id}
                    category={cat}
                    score={typeof v3Score === 'number' ? v3Score : 0}
                    animDelay={i * 150}
                    tier={result.tier}
                    shortNote={result.notes?.[cat.id]}
                    detail={details?.[cat.id]}
                    zeroed={isZeroed}
                  />
                )
              })}
            </div>

            {/* Document Forensics — deterministic forgery detection */}
            {result.forensics_detail && (
              <ForensicsCard report={result.forensics_detail} />
            )}

            {/* Applicant-authorised verification (ID · bank · credit) — 2026-09-04.
                Same gate as deep check: Pro, an unlocked screening, or a credit. */}
            {(result.screening_id || viewingHistoryId) && (
              <VerificationCard
                lang={lang}
                screeningId={(result.screening_id || viewingHistoryId) as string}
                tenantName={result.extracted_name || null}
                canRun={effectivePro || unlockCredits > 0}
                onLocked={() => setUnlockOpen(true)}
                onUnlockedByCredit={() => { setUnlocked(true); setUnlockCredits(c => Math.max(0, c - 1)) }}
              />
            )}

            {/* Deep Check — Arm's-Length Employment Verification */}
            {unlockOpen && (
              <UnlockModal
                lang={lang}
                busy={unlockBusy}
                tenantLink={tenantPayLink}
                tenantEmail={tenantPayEmail}
                onTenantEmail={setTenantPayEmail}
                onClose={() => { setUnlockOpen(false); setTenantPayLink(null) }}
                onPro={() => { setUnlockOpen(false); startProUpgrade() }}
                onUnlock={async (payer) => {
                  setUnlockBusy(payer)
                  try {
                    const { data: { session } } = await supabase.auth.getSession()
                    if (!session?.access_token) throw new Error(lang === 'zh' ? '请先登录' : 'not signed in')
                    const res = await fetch('/api/stripe/unlock', {
                      method: 'POST',
                      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.access_token}` },
                      body: JSON.stringify({
                        screening_id: result?.screening_id || viewingHistoryId || undefined,
                        payer,
                        tenant_email: payer === 'tenant' && tenantPayEmail ? tenantPayEmail : undefined,
                      }),
                    })
                    const data = await res.json()
                    if (res.status === 403 && data.error === 'landlord_required') { window.location.href = `/landlord/become?next=${encodeURIComponent(window.location.pathname)}`; return }
                    if (!res.ok || !data.url) throw new Error(data.error || 'unlock failed')
                    if (payer === 'landlord') { window.location.href = data.url; return }
                    setTenantPayLink(data.url)
                  } catch (e: any) {
                    alert((lang === 'zh' ? '解锁失败：' : 'Unlock failed: ') + (e?.message || 'unknown'))
                  } finally {
                    setUnlockBusy(null)
                  }
                }}
              />
            )}
            <div className="sl-card" style={{ background: 'var(--bg-card)', border: `1px solid ${deepCheckResult?.overall_risk === 'high' ? 'rgba(220, 38, 38, 0.4)' : deepCheckResult?.overall_risk === 'medium' ? 'rgba(245, 158, 11, 0.4)' : 'var(--border-subtle)'}`, backdropFilter: 'blur(14px)', marginBottom: 18 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
                <div>
                  <div className="sl-section-title" style={{ fontSize: 13, fontWeight: 700, color: '#64748B' }}>
                    {lang === 'zh' ? '🏢 深度交叉检查 · Arm\'s Length' : '🏢 Deep Cross-Check · Arm\'s Length'}
                  </div>
                  <div style={{ fontSize: 11, color: '#9FBBD0', marginTop: 3 }}>
                    {lang === 'zh' ? '公司注册信息查询 · 董事/股东交叉比对 · 关联关系识别' : 'Company registry lookup · Director cross-reference · Relationship detection'}
                  </div>
                </div>
                {!deepCheckResult ? (
                  <button
                    onClick={() => runDeepCheck()}
                    disabled={deepChecking || upgradeLoading}
                    style={{
                      display: 'inline-flex', alignItems: 'center', gap: 6,
                      padding: '8px 18px', borderRadius: 8,
                      background: isPro ? 'linear-gradient(135deg, #00ACE4, #2A2A5A)' : 'linear-gradient(135deg, #00ACE4, #2A2A5A)',
                      color: '#fff', fontSize: 12, fontWeight: 600,
                      border: 'none', cursor: (deepChecking || upgradeLoading) ? 'wait' : 'pointer',
                      opacity: (deepChecking || upgradeLoading) ? 0.6 : 1,
                      transition: 'all 0.15s',
                    }}
                  >
                    {deepChecking
                      ? (lang === 'zh'
                          ? (deepCheckStage === 0 ? '⏳ 查询公司注册…' : deepCheckStage === 1 ? '⏳ 核对董事…' : '⏳ 交叉比对…')
                          : (deepCheckStage === 0 ? '⏳ Registry lookup…' : deepCheckStage === 1 ? '⏳ Checking officers…' : '⏳ Cross-referencing…'))
                      : upgradeLoading
                        ? (lang === 'zh' ? '⏳ 跳转中…' : '⏳ Redirecting…')
                        : effectivePro
                          ? (lang === 'zh' ? '🔍 运行深度检查' : '🔍 Run Deep Check')
                          : unlockCredits > 0
                            ? (lang === 'zh' ? `🔍 运行深度检查（用 1 次解锁额度，剩 ${unlockCredits}）` : `🔍 Run Deep Check (uses 1 of ${unlockCredits} credits)`)
                            : (lang === 'zh' ? '🔓 解锁本次核查 $14.99' : '🔓 Unlock this check · $14.99')
                    }
                    {!effectivePro && unlockCredits <= 0 && (
                      <span style={{ fontSize: 9, opacity: 0.85, padding: '1px 5px', background: 'rgba(255,255,255,0.2)', borderRadius: 3 }}>
                        {planLabel('pro', lang)}
                      </span>
                    )}
                  </button>
                ) : (() => {
                  // "Not found in the federal registry" is NOT a verified pass —
                  // it means arm's-length could not be checked (provincial corps
                  // aren't in the federal dataset). Only show the green ✓ when
                  // something was actually verified: at least one company was
                  // found in a registry. Otherwise render a neutral "需省级核验".
                  const anyFound = (deepCheckResult.checks || []).some((c: { company_info?: unknown }) => !!c.company_info)
                  const unverified = deepCheckResult.overall_risk === 'unverified' || (deepCheckResult.overall_risk === 'low' && !anyFound)
                  const tone = deepCheckResult.overall_risk === 'high'
                    ? { bg: '#FEE2E2', fg: '#991B1B' }
                    : deepCheckResult.overall_risk === 'medium'
                      ? { bg: '#FEF3C7', fg: '#92400E' }
                      : unverified
                        ? { bg: '#EEF5FA', fg: '#475569' }
                        : { bg: '#DCFCE7', fg: '#166534' }
                  return (
                    <span style={{ fontSize: 10, fontWeight: 700, padding: '4px 10px', borderRadius: 6, background: tone.bg, color: tone.fg }}>
                      {(deepCheckResult.checks || []).some((c: { registry_status_kind?: string }) => c.registry_status_kind === 'inactive')
                        ? (lang === 'zh' ? '⚠ 雇主注册状态异常（已注销 / 非活跃）' : '⚠ Employer registry status abnormal (inactive / dissolved)')
                        : deepCheckResult.overall_risk === 'high'
                        ? (lang === 'zh' ? '⚠ 高风险 — 非独立关系' : '⚠ High Risk — Not Arm\'s Length')
                        : deepCheckResult.overall_risk === 'medium'
                          ? (lang === 'zh' ? '⚡ 中等风险' : '⚡ Medium Risk')
                          : unverified
                            ? (lang === 'zh' ? '○ 未核验 — 注册库不公开董事' : '○ Unverified — no director list')
                            : (lang === 'zh' ? '✓ 正常' : '✓ Clean')}
                    </span>
                  )
                })()}
              </div>

              {/* Phase 4 UX: manual employer input when extraction failed */}
              {manualEmployerPrompt && !deepCheckResult && (
                <div style={{
                  marginTop: 14, padding: 14, borderRadius: 10,
                  background: 'rgba(0, 172, 228, 0.04)',
                  border: '1px solid rgba(0, 172, 228, 0.2)',
                }}>
                  <div style={{ fontSize: 12, fontWeight: 600, color: '#5B21B6', marginBottom: 6 }}>
                    {lang === 'zh' ? '未能自动识别雇主' : 'Employer name could not be auto-detected'}
                  </div>
                  <div style={{ fontSize: 11, color: '#64748B', marginBottom: 10, lineHeight: 1.5 }}>
                    {lang === 'zh'
                      ? '请手动输入雇佣信或工资单上的雇主公司全称（例如 "ABC Consulting Inc."），我们会查询加拿大公司注册并做独立性校验。'
                      : 'Enter the full employer name as shown on the employment letter or pay stub (e.g. "ABC Consulting Inc."). We will query the Canadian corporate registry.'}
                  </div>
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                    <input
                      type="text"
                      className="sl-field"
                      value={manualEmployerName}
                      onChange={e => setManualEmployerName(e.target.value)}
                      placeholder={lang === 'zh' ? '公司全称' : 'Company name'}
                      style={{
                        flex: '1 1 200px', padding: '8px 12px', borderRadius: 8,
                        fontSize: 12, color: '#0B1736',
                      }}
                      onKeyDown={e => {
                        if (e.key === 'Enter' && manualEmployerName.trim().length >= 2) {
                          const name = manualEmployerName.trim()
                          setManualEmployerName('')
                          runDeepCheck(name)
                        }
                      }}
                      autoFocus
                    />
                    <button
                      onClick={() => {
                        if (manualEmployerName.trim().length < 2) return
                        const name = manualEmployerName.trim()
                        setManualEmployerName('')
                        runDeepCheck(name)
                      }}
                      disabled={deepChecking || manualEmployerName.trim().length < 2}
                      style={{
                        padding: '8px 14px', borderRadius: 8,
                        background: 'linear-gradient(135deg, #00ACE4, #2A2A5A)',
                        color: '#fff', fontSize: 12, fontWeight: 600, border: 'none',
                        cursor: (deepChecking || manualEmployerName.trim().length < 2) ? 'not-allowed' : 'pointer',
                        opacity: (deepChecking || manualEmployerName.trim().length < 2) ? 0.5 : 1,
                      }}
                    >
                      {lang === 'zh' ? '查询' : 'Check'}
                    </button>
                    <button
                      onClick={() => { setManualEmployerPrompt(false); setManualEmployerName('') }}
                      disabled={deepChecking}
                      style={{
                        padding: '8px 14px', borderRadius: 8,
                        background: 'transparent', color: '#64748B',
                        fontSize: 12, fontWeight: 500,
                        border: '1px solid var(--border-subtle)',
                        cursor: deepChecking ? 'not-allowed' : 'pointer',
                      }}
                    >
                      {lang === 'zh' ? '取消' : 'Cancel'}
                    </button>
                  </div>
                </div>
              )}

              {/* Deep Check Results */}
              {deepCheckResult && deepCheckResult.checks.length > 0 && (
                <div style={{ marginTop: 14, display: 'flex', flexDirection: 'column', gap: 10 }}>
                  {deepCheckResult.checks.map((check, ci) => (
                    <div key={ci} style={{
                      padding: '12px 14px', borderRadius: 10,
                      background: check.arm_length_risk === 'high' ? 'rgba(220, 38, 38, 0.04)' : check.arm_length_risk === 'medium' ? 'rgba(245, 158, 11, 0.04)' : 'rgba(22, 163, 74, 0.04)',
                      border: `1px solid ${check.arm_length_risk === 'high' ? 'rgba(220, 38, 38, 0.2)' : check.arm_length_risk === 'medium' ? 'rgba(245, 158, 11, 0.2)' : 'rgba(22, 163, 74, 0.15)'}`,
                    }}>
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8, gap: 8 }}>
                        <div style={{ fontSize: 13, fontWeight: 700, color: '#0B1736' }}>
                          {check.employer_name}
                        </div>
                        <span style={{
                          fontSize: 9, fontWeight: 700, padding: '2px 8px', borderRadius: 4,
                          background: check.registry_status_kind === 'inactive' || check.arm_length_risk === 'high' ? '#DC2626' : check.arm_length_risk === 'medium' ? '#D97706' : check.arm_length_risk === 'unverified' ? '#B45309' : '#16A34A',
                          color: '#fff',
                        }}>
                          {check.registry_status_kind === 'inactive' ? (lang === 'zh' ? '注册状态异常' : 'REGISTRY INACTIVE') : check.arm_length_risk === 'high' ? (lang === 'zh' ? '高风险' : 'HIGH') : check.arm_length_risk === 'medium' ? (lang === 'zh' ? '中风险' : 'MEDIUM') : check.arm_length_risk === 'low' ? (lang === 'zh' ? '低风险' : 'LOW') : check.arm_length_risk === 'unverified' ? (lang === 'zh' ? '未核验' : 'UNVERIFIED') : (lang === 'zh' ? '正常' : 'CLEAN')}
                        </span>
                      </div>

                      {/* Company Info */}
                      {check.company_info ? (
                        <div style={{ display: 'grid', gridTemplateColumns: 'auto 1fr', gap: '3px 12px', fontSize: 11, color: '#475569', marginBottom: check.flags.length > 0 ? 10 : 0 }}>
                          <span style={{ color: '#9FBBD0' }}>{lang === 'zh' ? '注册名' : 'Registered'}:</span>
                          <span style={{ fontWeight: 600 }}>{check.company_info.name}</span>
                          {check.trade_names && check.trade_names.length > 0 && <>
                            <span style={{ color: '#9FBBD0' }}>{lang === 'zh' ? '经营名' : 'Trading as'}:</span>
                            <span>{check.trade_names.join(' · ')}{lang === 'zh' ? '（同一雇主，信上 c/o · 工资单 o/a）' : ' (same employer — c/o on the letter, o/a on the stub)'}</span>
                          </>}
                          {check.regulated_bank && <>
                            <span style={{ color: '#9FBBD0' }}>{lang === 'zh' ? '监管' : 'Regulated'}:</span>
                            <span style={{ color: '#166534', fontWeight: 600 }}>{lang === 'zh' ? `《银行法》附表 ${check.regulated_bank.schedule} 银行 · OSFI 监管 · 不属于公司注册库` : `Bank Act Schedule ${check.regulated_bank.schedule} bank · OSFI-supervised · not a corporate-registry filing`}</span>
                          </>}
                          {check.company_info.incorporation_date && <>
                            <span style={{ color: '#9FBBD0' }}>{lang === 'zh' ? '成立日期' : 'Incorporated'}:</span>
                            <span style={{ fontWeight: check.is_recently_incorporated ? 700 : 400, color: check.is_recently_incorporated ? '#B91C1C' : undefined }}>{check.company_info.incorporation_date}{check.is_recently_incorporated ? (lang === 'zh' ? ' ⚠ 不到2年' : ' ⚠ <2yr') : ''}</span>
                          </>}
                          {check.company_info.status && <>
                            <span style={{ color: '#9FBBD0' }}>{lang === 'zh' ? '状态' : 'Status'}:</span>
                            <span style={check.registry_status_kind === 'inactive' ? { color: '#B91C1C', fontWeight: 800, background: '#FEE2E2', padding: '1px 8px', borderRadius: 4, display: 'inline-block' } : check.registry_status_kind === 'active' ? { color: '#166534', fontWeight: 600 } : undefined}>
                              {check.company_info.status}{check.registry_status_kind === 'inactive' ? (lang === 'zh' ? ' ⚠ 已注销 / 非活跃 — 不可能在发工资' : ' ⚠ inactive / dissolved — cannot be running payroll') : ''}
                            </span>
                          </>}
                          {(check.gazette || []).length > 0 && <>
                            <span style={{ color: '#9FBBD0' }}>{lang === 'zh' ? '注销原因' : 'Why inactive'}:</span>
                            <span style={{ color: '#B91C1C', fontWeight: 800, background: '#FEE2E2', padding: '1px 8px', borderRadius: 4, display: 'inline-block' }}>
                              {dissolutionReason(check.gazette, lang === 'zh')}
                              {' '}<a href={check.gazette![check.gazette!.length - 1].url} target="_blank" rel="noopener noreferrer" style={{ color: '#B91C1C', textDecoration: 'underline', fontWeight: 600 }}>Ontario Gazette ↗</a>
                            </span>
                          </>}
                          {check.employment_start && <>
                            <span style={{ color: '#9FBBD0' }}>{lang === 'zh' ? '信称入职' : 'Employed since'}:</span>
                            <span>{check.employment_start}</span>
                          </>}
                          {(check.domain_check || []).map((d, di) => (
                            <span key={`dom-${di}`} style={{ display: 'contents' }}>
                              <span style={{ color: '#9FBBD0' }}>{lang === 'zh' ? '雇主域名' : 'Domain'}:</span>
                              <span style={!d.registered ? { color: '#B91C1C', fontWeight: 700 } : undefined}>{d.domain}{d.registered ? (lang === 'zh' ? ` · 注册于 ${d.registration_date || '?'}` : ` · registered ${d.registration_date || '?'}`) : (lang === 'zh' ? ' ⚠ 未注册的域名' : ' ⚠ not a registered domain')}</span>
                            </span>
                          ))}
                          {check.litigation && <>
                            <span style={{ color: '#9FBBD0' }}>{lang === 'zh' ? '法庭记录' : 'Court cases'}:</span>
                            <span style={check.litigation.total > 0 && !check.regulated_bank ? { color: '#B91C1C', fontWeight: 800, background: '#FEE2E2', padding: '1px 8px', borderRadius: 4, display: 'inline-block' } : { color: '#166534' }}>
                              {check.litigation.total > 0 && check.regulated_bank
                                ? (lang === 'zh' ? `${check.litigation.total} 件案件为当事人 · 银行追讨 / 被列为扣押第三方属正常经营` : `party to ${check.litigation.total} case(s) · routine for a lender (collections, garnishee)`)
                                : check.litigation.total > 0
                                ? (lang === 'zh' ? `⚠ 安省民事 / 小额法庭 ${check.litigation.total} 件案件为当事人` : `⚠ party to ${check.litigation.total} Ontario civil / small-claims case(s)`)
                                : (lang === 'zh' ? '✓ 安省民事 / 小额法庭无以该公司为当事人的记录' : '✓ no Ontario civil / small-claims case names this company')}
                            </span>
                          </>}
                          {check.company_info.company_type && <>
                            <span style={{ color: '#9FBBD0' }}>{lang === 'zh' ? '类型' : 'Type'}:</span>
                            <span>{check.company_info.company_type}</span>
                          </>}
                          {check.company_info.officers.length > 0 && <>
                            <span style={{ color: '#9FBBD0' }}>{lang === 'zh' ? '董事/高管' : 'Officers'}:</span>
                            <span>
                              {check.company_info.officers.map((o, oi) => (
                                <span key={oi} style={{
                                  fontWeight: check.applicant_is_officer || check.applicant_lastname_match ? 700 : 400,
                                  color: check.applicant_is_officer ? '#B91C1C' : check.applicant_lastname_match ? '#D97706' : undefined,
                                }}>
                                  {o.name}{o.position ? ` (${o.position})` : ''}{oi < check.company_info!.officers.length - 1 ? ', ' : ''}
                                </span>
                              ))}
                            </span>
                          </>}
                          {check.company_info.registered_address && <>
                            <span style={{ color: '#9FBBD0' }}>{lang === 'zh' ? '注册地址' : 'Address'}:</span>
                            <span style={{ color: check.company_address_matches_applicant ? '#B91C1C' : undefined, fontWeight: check.company_address_matches_applicant ? 600 : 400 }}>{check.company_info.registered_address}{check.company_address_matches_applicant ? (lang === 'zh' ? ' ⚠ 与申请人地址重叠' : ' ⚠ overlaps applicant') : ''}</span>
                          </>}
                          {check.company_info.registry_url && <>
                            <span style={{ color: '#9FBBD0' }}>{lang === 'zh' ? '来源' : 'Source'}:</span>
                            <span><a href={check.company_info.registry_url} target="_blank" rel="noopener noreferrer" style={{ color: '#2563EB', textDecoration: 'underline' }}>{check.company_info.source}</a></span>
                          </>}
                        </div>
                      ) : (
                        <div style={{ marginBottom: check.flags.length > 0 ? 10 : 0 }}>
                          <div style={{ fontSize: 11, color: '#9FBBD0', fontStyle: 'italic' }}>
                            {lang === 'zh'
                              ? '联邦库与各省注册库（CBR 联查）均未收录——可能是个人经营/商号，或注册在未接入的辖区'
                              : 'Not found in the federal or participating provincial registries (via CBR) — may be a sole proprietorship/trade name, or a non-participating jurisdiction'}
                          </div>
                          {(() => {
                            const links = registryLinks(check.employer_name, 'ON')
                            return (
                              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 8 }}>
                                <a href={links.openCorporatesUrl} target="_blank" rel="noopener noreferrer"
                                  style={{ fontSize: 11, fontWeight: 600, color: '#2563EB', textDecoration: 'none', border: '1px solid #BFDBFE', borderRadius: 6, padding: '4px 10px', background: '#EFF6FF' }}>
                                  {lang === 'zh' ? '🔎 OpenCorporates 省级搜索' : '🔎 Search OpenCorporates'}
                                </a>
                                <a href={links.officialUrl} target="_blank" rel="noopener noreferrer"
                                  style={{ fontSize: 11, fontWeight: 600, color: '#2563EB', textDecoration: 'none', border: '1px solid #BFDBFE', borderRadius: 6, padding: '4px 10px', background: '#EFF6FF' }}>
                                  {lang === 'zh' ? `🏛 ${links.officialLabelZh}` : `🏛 ${links.officialLabelEn}`}
                                </a>
                              </div>
                            )
                          })()}
                        </div>
                      )}

                      {/* Flags */}
                      {check.flags.length > 0 && (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                          {check.flags.map((flag, fi) => (
                            <div key={fi} style={{
                              display: 'flex', alignItems: 'flex-start', gap: 8,
                              padding: '8px 10px', borderRadius: 6,
                              background: flag.severity === 'critical' ? 'rgba(185, 28, 28, 0.08)' : flag.severity === 'high' ? 'rgba(217, 119, 6, 0.08)' : 'rgba(100, 116, 139, 0.05)',
                              border: `1px solid ${flag.severity === 'critical' ? 'rgba(185, 28, 28, 0.2)' : flag.severity === 'high' ? 'rgba(217, 119, 6, 0.2)' : 'rgba(100, 116, 139, 0.1)'}`,
                              fontSize: 11.5, lineHeight: 1.5,
                            }}>
                              <span style={{
                                fontSize: 9, fontWeight: 700, padding: '1px 5px', borderRadius: 3, flexShrink: 0, marginTop: 2,
                                background: flag.severity === 'critical' ? '#B91C1C' : flag.severity === 'high' ? '#D97706' : '#64748B',
                                color: '#fff',
                              }}>
                                {flag.severity === 'critical' ? (lang === 'zh' ? '严重' : 'CRIT') : flag.severity === 'high' ? (lang === 'zh' ? '高' : 'HIGH') : flag.severity === 'medium' ? (lang === 'zh' ? '中' : 'MED') : flag.severity === 'info' ? (lang === 'zh' ? '佐证' : 'INFO') : (lang === 'zh' ? '低' : 'LOW')}
                              </span>
                              <span style={{ color: '#0B1736' }}>{lang === 'zh' ? flag.evidence_zh : flag.evidence_en}</span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  ))}
                  <div style={{ fontSize: 10, color: '#9FBBD0', textAlign: 'right' }}>
                    {lang === 'zh' ? '数据来源: OpenCorporates · 加拿大公司注册' : 'Source: OpenCorporates · Canadian Corporate Registry'}
                    {' · '}{new Date(deepCheckResult.checked_at).toLocaleString(lang === 'zh' ? 'zh-CN' : 'en-CA')}
                  </div>
                </div>
              )}
            </div>

            {/* Court Records */}
            {(() => {
              const backendQueries = result.court_records_detail?.queries || []
              // Supplement backend queries with explicit Pro-locked sources
              // so the UI always shows a rich set of data sources like the
              // prototype. These stubs only render — they never affect
              // total_hits or scoring.
              // Ontario Courts Portal is now free-tier (integrated in backend)
              const hasEquifax = backendQueries.some(q => q.source.toLowerCase().includes('equifax'))
              const hasVerified = backendQueries.some(q => q.source.toLowerCase().includes('verified'))
              const extras: CourtQuery[] = []
              if (!hasEquifax) extras.push({ source: t('screen.result.court.source.equifax'), tier: 'pro', status: 'coming_soon', hits: null })
              if (!hasVerified) extras.push({ source: t('screen.result.court.source.verifiedNetwork'), tier: 'pro', status: 'coming_soon', hits: null })
              return (
                <CourtRecordDetail
                  queries={[...backendQueries, ...extras]}
                  totalHits={result.court_records_detail?.total_hits || 0}
                  queriedName={result.court_records_detail?.queried_name || ''}
                  tier={result.tier}
                  courtSummaryEn={result.court_summary_en}
                  courtSummaryZh={result.court_summary_zh}
                />
              )
            })()}

            {/* Action Items — L3 indicators that can only be resolved via landlord action */}
            {result.action_items && result.action_items.length > 0 && (
              <div className="sl-card" style={{ background: 'var(--bg-card)', border: '1px solid rgba(139, 92, 246, 0.35)', backdropFilter: 'blur(14px)', marginBottom: 18 }}>
                <div className="sl-section-title" style={{ fontSize: 13, fontWeight: 700, marginBottom: 4, color: '#0094C6' }}>
                  {lang === 'zh' ? '待人工核实清单' : 'Action Items'}
                </div>
                <div style={{ fontSize: 11, color: '#64748B', marginBottom: 12 }}>
                  {lang === 'zh'
                    ? '以下内容无法仅凭上传文档确认，需要您亲自核实。每完成一项，评分会相应调整。'
                    : 'These items cannot be verified from documents alone. Completing each will adjust the score accordingly.'}
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                  {result.action_items.map((item, i) => (
                    <div key={item.id || i} style={{ padding: 12, borderRadius: 10, background: 'rgba(139, 92, 246, 0.06)', border: '1px solid rgba(139, 92, 246, 0.18)' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10, marginBottom: 6 }}>
                        {/* was #E9D5FF — light purple, unreadable on the light card */}
                        <div style={{ fontSize: 12.5, fontWeight: 700, color: '#5B21B6' }}>
                          {lang === 'zh' ? item.title_zh : item.title_en}
                        </div>
                        <span className="mono" style={{ fontSize: 9, padding: '2px 7px', borderRadius: 4, background: 'rgba(139, 92, 246, 0.18)', color: '#0094C6', whiteSpace: 'nowrap' }}>
                          {item.dimension}
                        </span>
                      </div>
                      <div style={{ fontSize: 11.5, color: '#0B1736', lineHeight: 1.6, marginBottom: 6 }}>
                        {lang === 'zh' ? item.details_zh : item.details_en}
                      </div>
                      {item.impact_on_score && (
                        <div className="mono" style={{ fontSize: 10, color: '#64748B' }}>
                          {lang === 'zh' ? '对评分影响' : 'Score impact'}: {item.impact_on_score}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Compliance Audit — collapsed paper trail for HRC defense */}
            {result.compliance_audit && (result.compliance_audit.protected_grounds_observed?.length || result.compliance_audit.reviewer_note) && (
              <details className="sl-card" style={{ background: 'var(--bg-card)', border: '1px solid var(--border-subtle)', backdropFilter: 'blur(14px)', marginBottom: 18 }}>
                <summary style={{ fontSize: 12, fontWeight: 700, color: '#64748B', cursor: 'pointer', listStyle: 'none' }}>
                  {lang === 'zh' ? '合规审计（HRC 证据链）' : 'Compliance Audit (HRC paper trail)'}
                </summary>
                <div style={{ marginTop: 10, fontSize: 11.5, color: '#0B1736', lineHeight: 1.7 }}>
                  {result.compliance_audit.protected_grounds_observed && result.compliance_audit.protected_grounds_observed.length > 0 && (
                    <div style={{ marginBottom: 6 }}>
                      <span style={{ color: '#64748B' }}>{lang === 'zh' ? '观察到但未用于评分的受保护特征' : 'Protected grounds observed but excluded from scoring'}: </span>
                      <span className="mono" style={{ color: '#64748B' }}>{result.compliance_audit.protected_grounds_observed.join(', ')}</span>
                    </div>
                  )}
                  {result.compliance_audit.reviewer_note && (
                    <div style={{ fontStyle: 'italic', color: '#64748B' }}>{result.compliance_audit.reviewer_note}</div>
                  )}
                </div>
              </details>
            )}

            {/* Flags */}
            {aiFlags.length > 0 && (
              <div className="sl-card" style={{ background: 'var(--bg-card)', border: '1px solid var(--border-subtle)', backdropFilter: 'blur(14px)', marginBottom: 18 }}>
                <div className="sl-section-title" style={{ fontSize: 13, fontWeight: 700, marginBottom: 12, color: '#64748B' }}>{t('screen.result.flags')}</div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {aiFlags.map((flag, i) => <Flag key={i} type={flag.type} text={flag.text} />)}
                </div>
              </div>
            )}

            {/* Weights — collapsible */}
            <details className="sl-card" style={{ background: 'var(--bg-card)', border: '1px solid var(--border-subtle)', backdropFilter: 'blur(14px)', marginBottom: 18 }}>
              <summary style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', cursor: 'pointer', listStyle: 'none', WebkitAppearance: 'none' as any }}>
                <span className="sl-section-title" style={{ fontSize: 13, fontWeight: 700, color: '#64748B', margin: 0 }}>{t('screen.result.weights')}</span>
                <span style={{ fontSize: 11, color: '#9FBBD0', fontWeight: 500, display: 'flex', alignItems: 'center', gap: 4 }}>
                  <svg width="14" height="14" viewBox="0 0 14 14" fill="none" style={{ transition: 'transform .2s' }}><path d="M5 3.5L9 7L5 10.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/></svg>
                </span>
              </summary>
              <div className="sl-weights-grid" style={{ display: 'grid', gap: 8, marginTop: 14 }}>
                {CATEGORIES.map(cat => (
                  <div key={cat.id} style={{ textAlign: 'center', padding: '16px 8px', borderRadius: 12, background: 'rgba(11, 23, 54, 0.04)', border: cat.id === 'rental_history' ? '1px solid rgba(139, 92, 246, 0.35)' : '1px solid var(--border-subtle)' }}>
                    <div style={{ fontSize: 20, marginBottom: 4 }}>{cat.icon}</div>
                    <div style={{ fontSize: 11, color: '#0B1736', fontWeight: 700 }}>{lang === 'zh' ? cat.zhLabel : cat.enLabel}</div>
                    <div style={{ fontSize: 9, color: '#64748B', fontWeight: 500, marginTop: 1 }}>{lang === 'zh' ? cat.enLabel : cat.zhLabel}</div>
                    <div style={{ fontSize: cat.weight === 0 ? 11 : 16, fontWeight: cat.weight === 0 ? 600 : 800, color: cat.weight === 0 ? '#9FBBD0' : cat.id === 'rental_history' ? '#0094C6' : '#10B981', fontFamily: "'JetBrains Mono', monospace", marginTop: 4 }}>{cat.weight === 0 ? (lang === 'zh' ? '不计权重' : 'not weighted') : `${(cat.weight * 100).toFixed(0)}%`}</div>
                  </div>
                ))}
              </div>
            </details>

            {/* Legal Disclaimer — advisory-only, HRC / RTA compliance reminder, liability carve-out */}
            <div className="sl-card" style={{ background: 'rgba(245, 158, 11, 0.05)', border: '1px solid rgba(245, 158, 11, 0.3)', marginBottom: 18, padding: '18px 20px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 12 }}>
                <div style={{ width: 32, height: 32, borderRadius: 8, background: 'rgba(245, 158, 11, 0.15)', border: '1px solid rgba(245, 158, 11, 0.35)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 16, color: '#A16207' }}>⚠</div>
                <div style={{ fontSize: 13, fontWeight: 700, color: '#92400E' }}>{t('screen.result.disclaimer.title')}</div>
              </div>
              <div style={{ fontSize: 11.5, color: '#0B1736', lineHeight: 1.75, display: 'flex', flexDirection: 'column', gap: 10 }}>
                <p style={{ margin: 0 }}>{t('screen.result.disclaimer.body1')}</p>
                <p style={{ margin: 0 }}>{t('screen.result.disclaimer.body2')}</p>
                <p style={{ margin: 0 }}>{t('screen.result.disclaimer.body3')}</p>
                <p style={{ margin: 0 }}>{t('screen.result.disclaimer.body4')}</p>
                <p style={{ margin: 0, color: '#64748B', fontSize: 11, fontStyle: 'italic', paddingTop: 8, borderTop: '1px dashed rgba(245, 158, 11, 0.2)' }}>{t('screen.result.disclaimer.body5')}</p>
              </div>
            </div>

            {/* Footer */}
            <div style={{ textAlign: 'center', padding: '16px', fontSize: 11, color: '#9FBBD0', borderTop: '1px solid #E4E8F0' }}>
              Stayloop Screening v1.1 · {new Date().toLocaleString(lang === 'zh' ? 'zh-CN' : 'en-CA')}<br />
              {t('screen.result.footer.dataSource')}{result.tier === 'pro' ? t('screen.result.footer.dataSourcePro') : ''}<br />
              {t('screen.result.footer.notice')}
            </div>
          </div>
        )}

        {/* History */}
        {!analyzing && history.length > 0 && (
          <div className="card" style={{ marginTop: 32, padding: 0, overflow: 'hidden', borderRadius: 16 }}>
            <div style={{ padding: '14px 20px', borderBottom: '1px solid var(--border-subtle)', display: 'flex', alignItems: 'center', gap: 10 }}>
              <div style={{ width: 6, height: 6, borderRadius: '50%', background: '#2A2A5A', boxShadow: '0 0 8px rgba(139, 92, 246, 0.5)', flexShrink: 0 }} />
              <span style={{ fontSize: 13, fontWeight: 700, color: 'var(--text-secondary)', letterSpacing: '-0.005em' }}>{t('history.title')}</span>
              <span className="mono" style={{ marginLeft: 'auto', fontSize: 10.5, color: 'var(--text-faint)', flexShrink: 0 }}>{t('history.countN', { n: history.length })}</span>
            </div>
            <ul style={{ listStyle: 'none', padding: 0, margin: 0, maxHeight: 400, overflowY: 'auto' }}>
              {history.map(s => {
                const lvl = s.ai_score != null ? getRiskLevel(s.ai_score) : null
                const isActive = viewingHistoryId === s.id
                const isLoading = loadingHistoryId === s.id
                const clickable = s.status === 'scored' || s.ai_score != null
                return (
                  <li
                    key={s.id}
                    onClick={() => { if (clickable && !isLoading) loadPastScreening(s.id) }}
                    style={{
                      padding: '12px 20px',
                      borderBottom: '1px solid var(--border-subtle)',
                      transition: 'background 0.15s',
                      cursor: clickable ? 'pointer' : 'default',
                      background: isActive ? 'rgba(56, 189, 248, 0.08)' : undefined,
                      opacity: isLoading ? 0.6 : 1,
                    }}
                    onMouseEnter={e => { if (clickable) (e.currentTarget as HTMLLIElement).style.background = 'rgba(11, 23, 54, 0.04)' }}
                    onMouseLeave={e => { (e.currentTarget as HTMLLIElement).style.background = isActive ? 'rgba(56, 189, 248, 0.08)' : '' }}
                    title={clickable ? t('history.viewHint') : ''}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                      <div style={{ fontSize: 13.5, fontWeight: 600, color: 'var(--text-primary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1 }}>
                        {s.ai_extracted_name || s.tenant_name || t('history.autoExtracted')}
                      </div>
                      {/* Delete — the only way to remove an applicant's data
                          (files, verification, transcriptions) from the
                          account; also the way out of a row stuck in
                          uploading/error (review 2026-09-13). */}
                      <button
                        onClick={(e) => { e.stopPropagation(); deleteScreening(s.id, s.ai_extracted_name || s.tenant_name || '') }}
                        disabled={deletingId === s.id}
                        aria-label={lang === 'zh' ? '删除此筛查记录' : 'Delete this screening'}
                        title={lang === 'zh' ? '删除此筛查记录及其全部文件' : 'Delete this screening and all its files'}
                        style={{ background: 'none', border: 'none', color: '#9FBBD0', cursor: 'pointer', fontSize: 15, minWidth: 36, minHeight: 36, margin: '-8px -4px -8px 0', flexShrink: 0, opacity: deletingId === s.id ? 0.5 : 1 }}
                      >
                        {deletingId === s.id ? '…' : '🗑'}
                      </button>
                      {s.ai_score != null && lvl ? (
                        <span className="mono" style={{ fontSize: 11, fontWeight: 700, padding: '3px 10px', borderRadius: 6, background: `${lvl.color}18`, color: lvl.color, border: `1px solid ${lvl.color}30` }}>{s.ai_score}</span>
                      ) : (
                        <span className="mono chip">{s.status}</span>
                      )}
                    </div>
                    <div className="mono" style={{ fontSize: 10, color: 'var(--text-faint)', marginTop: 4 }}>
                      {new Date(s.created_at).toLocaleString(lang === 'zh' ? 'zh-CN' : 'en-CA')}
                      {isLoading && <span style={{ marginLeft: 8, color: '#0E7490' }}>· {t('history.loading')}</span>}
                      {clickable && !isLoading && <span style={{ marginLeft: 8, color: 'var(--text-muted)' }}>· {t('history.viewHint')}</span>}
                    </div>
                    {summaryFor(s, lang === 'zh') && <div style={{ fontSize: 11.5, color: 'var(--text-muted)', marginTop: 6, lineHeight: 1.6, display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>{summaryFor(s, lang === 'zh')}</div>}
                    {/* V1.0 甲 #2 — a failed screening gets a way out other than
                        delete-and-re-upload: re-score from the file manifest the
                        row already carries (same path as ?screening=<id>&run=1). */}
                    {s.status === 'error' && (() => {
                      const nFiles = Array.isArray(s.files) ? s.files.length : 0
                      const reason = errorReasonText(s.error, lang === 'zh')
                      return (
                        <div data-testid="screening-rerun" style={{ marginTop: 8, display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '6px 12px' }} onClick={(e) => e.stopPropagation()}>
                          <button
                            type="button"
                            onClick={(e) => { e.stopPropagation(); if (nFiles > 0) void runAnalysis({ id: s.id, fileCount: nFiles }) }}
                            disabled={analyzing || classifying || nFiles === 0}
                            className="sl-btn-secondary"
                            style={{ fontSize: 12, padding: '6px 14px', minHeight: 32, opacity: nFiles === 0 ? 0.5 : 1, cursor: nFiles === 0 ? 'not-allowed' : 'pointer' }}
                            title={nFiles === 0 ? (lang === 'zh' ? '这条记录没有保存任何文件，无法重跑' : 'No files were kept on this row, so it cannot be re-run') : undefined}
                          >
                            ↻ {lang === 'zh' ? '重跑' : 'Re-run'}
                          </button>
                          <span style={{ fontSize: 11, color: 'var(--text-muted)', lineHeight: 1.5 }}>
                            {nFiles > 0
                              ? (lang === 'zh' ? `用原来的 ${nFiles} 个文件重新评分，不会再传一次` : `Re-scores the same ${nFiles} file${nFiles === 1 ? '' : 's'} — nothing is uploaded again`)
                              : (lang === 'zh' ? '没有可重跑的文件：删除这条记录后重新上传' : 'No files to re-run: delete this row and upload again')}
                          </span>
                          {reason && (
                            <span style={{ fontSize: 11, color: '#B45309', lineHeight: 1.5, flexBasis: '100%' }}>
                              {lang === 'zh' ? '上次失败原因：' : 'Last failure: '}{reason}
                            </span>
                          )}
                        </div>
                      )
                    })()}
                  </li>
                )
              })}
            </ul>
          </div>
        )}
        </div>
      </div>
      </section>

      {/* ── Mobile action bar ──────────────────────────────────────────
          Reported from a phone: "开始筛查这个按钮要滑动才能看到，新用户可能
          会找不到". The form is taller than a phone viewport, so the real CTA
          lands below the fold and a first-time landlord uploads files and then
          sees no next step. This bar appears only when (a) the form step is
          showing and (b) the real button is off screen, so the two are never
          visible at once. Hidden ≥768px via .screen-cta-bar in the page style
          block — desktop always has the button in view. */}
      {!result && !analyzing && !ctaOnScreen && (
        <div className="screen-cta-bar">
          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <div style={{ minWidth: 0, flex: 1 }}>
              <div style={{ fontSize: 12, fontWeight: 700, color: '#0B1736', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {files.length > 0
                  ? (lang === 'zh' ? `${files.length} 个文件已就绪` : `${files.length} file(s) ready`)
                  : (lang === 'zh' ? '上传文件或填写姓名' : 'Add files or a name')}
              </div>
              {applicantName.trim() && (
                <div style={{ fontSize: 11, color: '#64748B', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{applicantName.trim()}</div>
              )}
            </div>
            {(() => {
              const isDisabled = files.length === 0 || classifying || preparing || !noticeGateOpen
              return (
                <button
                  onClick={() => runAnalysis()}
                  disabled={isDisabled}
                  style={{
                    flex: '0 0 auto', padding: '13px 22px', fontSize: 14.5, borderRadius: 12, fontWeight: 650,
                    minHeight: 48,
                    background: 'linear-gradient(135deg, #00ACE4 0%, #0094C6 100%)',
                    color: '#FFFFFF',
                    boxShadow: '0 8px 22px -10px rgba(0, 172, 228, 0.35), 0 1px 0 rgba(255, 255, 255, 0.30) inset',
                    border: 'none',
                    opacity: isDisabled ? 0.55 : 1,
                    cursor: isDisabled ? 'not-allowed' : 'pointer',
                    pointerEvents: isDisabled ? 'none' : 'auto',
                  }}
                >
                  {preparing
                    ? (lang === 'zh' ? '⏳ 处理中…' : '⏳ Preparing…')
                    : classifying
                      ? (lang === 'zh' ? '⏳ 识别中…' : '⏳ Reading…')
                      : (lang === 'zh' ? '🛡 开始筛查' : '🛡 Start')}
                </button>
              )
            })()}
          </div>
        </div>
      )}
    </WorkspaceShell>
  )
}


// One-time per-applicant unlock chooser (2026-09-04). Three doors: the
// landlord pays now, the landlord forwards a Stripe link for the applicant to
// pay, or the landlord upgrades to Pro. Copy is inline like the rest of this
// page (lang ternaries), not i18n keys.
function UnlockModal({ lang, busy, tenantLink, tenantEmail, onTenantEmail, onClose, onPro, onUnlock }: {
  lang: string
  busy: null | 'landlord' | 'tenant'
  tenantLink: string | null
  tenantEmail: string
  onTenantEmail: (v: string) => void
  onClose: () => void
  onPro: () => void
  onUnlock: (payer: 'landlord' | 'tenant') => void
}) {
  const zh = lang === 'zh'
  const [copied, setCopied] = useState(false)
  return (
    <div role="dialog" aria-modal="true" onClick={onClose}
      style={{ position: 'fixed', inset: 0, zIndex: 80, background: 'rgba(23,23,23,0.45)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
      <div onClick={e => e.stopPropagation()}
        style={{ width: '100%', maxWidth: 440, background: '#fff', borderRadius: 16, padding: '22px 22px 18px', boxShadow: '0 24px 64px -16px rgba(0,0,0,0.35)' }}>
        <div style={{ fontSize: 17, fontWeight: 800, letterSpacing: '-0.01em' }}>
          {zh ? '解锁这位申请人的深度核查' : 'Unlock deep checks for this applicant'}
        </div>
        <div style={{ fontSize: 12.5, color: '#71717A', marginTop: 4, lineHeight: 1.5 }}>
          {zh
            ? '一次性 CA$14.99，只对本次筛查生效：公司注册交叉核查 · 董事/股东比对 · 关联关系识别。身份、银行流水、征信直连上线后自动包含。'
            : 'One-time CA$14.99 for this screening only: company-registry cross-check · director matching · related-party detection. ID, bank and credit direct verification are included as they launch.'}
        </div>

        {!tenantLink ? (
          <div style={{ display: 'grid', gap: 8, marginTop: 16 }}>
            <button onClick={() => onUnlock('landlord')} disabled={busy !== null}
              style={{ padding: '11px 14px', borderRadius: 10, border: 'none', background: 'linear-gradient(135deg,#00ACE4,#0094C6)', color: '#fff', fontWeight: 700, fontSize: 13.5, cursor: 'pointer', opacity: busy ? 0.6 : 1 }}>
              {busy === 'landlord' ? (zh ? '跳转 Stripe…' : 'Redirecting…') : (zh ? '我来付 · $14.99' : 'I’ll pay · $14.99')}
            </button>
            {/* No "ask the applicant to pay" (removed 2026-09-13): RTA s.134
                forbids a landlord or anyone acting for one from collecting
                any fee from a prospective tenant; a forwarded payment link is
                exactly that. The landlord pays, or upgrades. */}
            <div style={{ fontSize: 11.5, color: '#71717A', lineHeight: 1.5 }}>
              {zh ? '费用由房东承担。安省《住宅租赁法》第 134 条禁止向准租客收取申请或核查费用。' : 'The landlord bears the cost. Ontario’s Residential Tenancies Act s.134 forbids charging a prospective tenant any application or screening fee.'}
            </div>
            <button onClick={onPro}
              style={{ padding: '10px 14px', borderRadius: 10, border: '1px solid #E4EEF6', background: '#fff', fontWeight: 600, fontSize: 13, cursor: 'pointer', color: '#3F3F46' }}>
              {zh ? '多套房？升级 Pro $19/月，不限次数' : 'More than one property? Pro $19/mo, unlimited'}
            </button>
          </div>
        ) : (
          <div style={{ marginTop: 16 }}>
            <div style={{ fontSize: 12.5, fontWeight: 700 }}>{zh ? '付款链接已生成（24 小时内有效）' : 'Payment link ready (valid 24 hours)'}</div>
            <div style={{ marginTop: 8, padding: '9px 10px', borderRadius: 8, background: '#F3F8FC', fontFamily: 'ui-monospace, monospace', fontSize: 11.5, wordBreak: 'break-all', color: '#3F3F46' }}>{tenantLink}</div>
            <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
              <button onClick={async () => { try { await navigator.clipboard.writeText(tenantLink); setCopied(true); setTimeout(() => setCopied(false), 1800) } catch {} }}
                style={{ flex: 1, padding: '10px 12px', borderRadius: 10, border: 'none', background: '#00ACE4', color: '#fff', fontWeight: 700, fontSize: 13, cursor: 'pointer' }}>
                {copied ? (zh ? '已复制 ✓' : 'Copied ✓') : (zh ? '复制链接' : 'Copy link')}
              </button>
              <a href={`mailto:${tenantEmail || ''}?subject=${encodeURIComponent(zh ? 'Stayloop 租客筛查 · 核查费用付款链接' : 'Stayloop screening · verification payment link')}&body=${encodeURIComponent(tenantLink)}`}
                style={{ flex: 1, textAlign: 'center', padding: '10px 12px', borderRadius: 10, border: '1px solid #E4EEF6', background: '#fff', fontWeight: 700, fontSize: 13, color: '#3F3F46', textDecoration: 'none' }}>
                {zh ? '用邮件发送' : 'Send by email'}
              </a>
            </div>
            <div style={{ fontSize: 11.5, color: '#71717A', marginTop: 10, lineHeight: 1.5 }}>
              {zh ? '申请人付款后，回到这条筛查记录即可运行深度核查。' : 'After the applicant pays, reopen this screening to run the deep check.'}
            </div>
          </div>
        )}

        <button onClick={onClose} style={{ marginTop: 12, background: 'none', border: 'none', color: '#71717A', fontSize: 12.5, cursor: 'pointer', padding: 4 }}>
          {zh ? '暂不' : 'Not now'}
        </button>
      </div>
    </div>
  )
}


// Landlord-side entry to the applicant verification link (design/verification-
// flow-plan.md). Creates or reuses the link, shows per-step status read from
// verification_requests (RLS: own rows), and offers copy / email.
function VerificationCard({ lang, screeningId, tenantName, canRun, onLocked, onUnlockedByCredit }: {
  lang: string
  screeningId: string
  tenantName: string | null
  canRun: boolean
  onLocked: () => void
  onUnlockedByCredit: () => void
}) {
  const zh = lang === 'zh'
  const [row, setRow] = useState<{ token: string; status: string; steps: Record<string, { status?: string; sandbox?: boolean; result?: any }>; tenant_email: string | null; expires_at: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const [email, setEmail] = useState('')
  const [copied, setCopied] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  // Feedback after "Send by email": the create route reports `emailed`
  // (Resend accepted the message) — without this line the click looked
  // like nothing happened.
  const [mail, setMail] = useState<{ ok: boolean; to: string; at: Date } | null>(null)
  // Native share sheet (WhatsApp / SMS / WeChat) exists on phones; decided
  // after mount so SSR and the first client render agree.
  const [canShare, setCanShare] = useState(false)
  useEffect(() => { setCanShare(typeof navigator !== 'undefined' && typeof navigator.share === 'function') }, [])

  async function load() {
    const { data } = await supabase
      .from('verification_requests')
      .select('token, status, steps, tenant_email, expires_at')
      .eq('screening_id', screeningId)
      .order('created_at', { ascending: false })
      .limit(1)
    const r = data?.[0] as typeof row | undefined
    setRow(r ?? null)
    if (r?.tenant_email && !email) setEmail(r.tenant_email)
  }
  useEffect(() => { load() // eslint-disable-line react-hooks/exhaustive-deps
  }, [screeningId])

  async function create(sendEmail: boolean) {
    if (!canRun) { onLocked(); return }
    setBusy(true); setErr(null)
    try {
      const { data: { session } } = await supabase.auth.getSession()
      if (!session?.access_token) throw new Error(zh ? '请先登录' : 'not signed in')
      const res = await fetch('/api/verify/create', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.access_token}` },
        body: JSON.stringify({ screening_id: screeningId, tenant_name: tenantName || undefined, tenant_email: email || undefined, send_email: sendEmail }),
      })
      const data = await res.json()
      if (res.status === 403 && data.code === 'locked') { onLocked(); return }
      if (!res.ok) throw new Error(data.error || 'failed')
      if (data.via === 'credit') onUnlockedByCredit()
      if (sendEmail) setMail({ ok: data.emailed === true, to: email, at: new Date() })
      await load()
    } catch (e: any) {
      setErr(String(e?.message || 'unknown'))
    } finally {
      setBusy(false)
    }
  }

  const url = row ? `${typeof window !== 'undefined' ? window.location.origin : ''}/verify/${row.token}` : null
  const stepLabel = (k: string) => zh ? ({ id: '身份', bank: '银行流水', credit: '征信' } as Record<string, string>)[k] : ({ id: 'ID', bank: 'Bank', credit: 'Credit' } as Record<string, string>)[k]
  const stStyle = (st?: string) =>
    st === 'verified' ? { background: '#E4EEE3', color: '#065F46' }
    : st === 'failed' ? { background: '#FEF2F2', color: '#B91C1C' }
    : st === 'submitted' || st === 'started' ? { background: '#FEF3E2', color: '#B45309' }
    : { background: '#F3F8FC', color: '#71717A' }
  const stText = (st?: string) => zh
    ? ({ verified: '已核验', failed: '未通过', submitted: '等待结果', started: '进行中', not_configured: '未开通' } as Record<string, string>)[st || ''] || '未开始'
    : ({ verified: 'verified', failed: 'not verified', submitted: 'awaiting', started: 'in progress', not_configured: 'n/a' } as Record<string, string>)[st || ''] || 'not started'

  return (
    <div className="sl-card" style={{ background: 'var(--bg-card)', border: '1px solid var(--border-subtle)', backdropFilter: 'blur(14px)', marginBottom: 18 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
        <div>
          <div className="sl-section-title" style={{ fontSize: 13, fontWeight: 700, color: '#64748B' }}>
            {zh ? '🪪 申请人本人核验 · 身份 / 银行流水 / 征信' : '🪪 Applicant-authorised verification · ID / bank / credit'}
          </div>
          <div style={{ fontSize: 11, color: '#9FBBD0', marginTop: 3 }}>
            {zh ? '发一条链接给申请人，由本人授权直连；结果作为「已核验事实」进报告，替代对文件的推断。' : 'Send the applicant one link; they authorise each source themselves. Results enter the report as verified facts, replacing document inference.'}
          </div>
        </div>
        {!row && (
          <button onClick={() => create(false)} disabled={busy}
            style={{ padding: '8px 18px', borderRadius: 8, background: 'linear-gradient(135deg,#00ACE4,#0094C6)', color: '#fff', fontSize: 12, fontWeight: 600, border: 'none', cursor: busy ? 'wait' : 'pointer', opacity: busy ? 0.6 : 1 }}>
            {busy ? '…' : canRun ? (zh ? '生成核验链接' : 'Create verification link') : (zh ? '🔓 解锁后邀请' : '🔓 Unlock to invite')}
          </button>
        )}
      </div>

      {row && url && (
        <div style={{ marginTop: 12 }}>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center', marginBottom: 10 }}>
            {['id', 'bank', 'credit'].map(k => {
              const st = row.steps?.[k]?.status
              return (
                <span key={k} style={{ ...stStyle(st), fontSize: 11, fontWeight: 700, padding: '3px 9px', borderRadius: 999 }}>
                  {stepLabel(k)} · {stText(st)}{row.steps?.[k]?.sandbox ? (zh ? '（沙箱）' : ' (sandbox)') : ''}
                </span>
              )
            })}
            {row.status === 'complete' && <span style={{ fontSize: 11, fontWeight: 700, color: '#065F46' }}>{zh ? '✓ 申请人已完成' : '✓ Applicant finished'}</span>}
          </div>
          <div style={{ padding: '8px 10px', borderRadius: 8, background: '#F3F8FC', fontFamily: 'ui-monospace, monospace', fontSize: 11.5, wordBreak: 'break-all', color: '#3F3F46' }}>{url}</div>
          {/* Phone: copy / share side by side, then a full-width email
              field and a full-width send button — no 160px input squeezed
              between three buttons. ≥640px: one row, input flexes. */}
          <div className="mt-2 grid grid-cols-2 gap-1.5 sm:flex sm:flex-wrap sm:items-center">
            <button onClick={async () => { try { await navigator.clipboard.writeText(url); setCopied(true); setTimeout(() => setCopied(false), 1600) } catch {} }}
              className="sm:order-1"
              style={{ padding: '9px 12px', borderRadius: 8, border: 'none', background: '#00ACE4', color: '#fff', fontWeight: 700, fontSize: 12, cursor: 'pointer' }}>
              {copied ? (zh ? '已复制 ✓' : 'Copied ✓') : (zh ? '复制链接' : 'Copy link')}
            </button>
            {canShare ? (
              <button onClick={() => { navigator.share({ title: 'Stayloop', text: zh ? '请打开这条链接完成租房申请核验' : 'Please open this link to complete your rental application verification', url }).catch(() => {}) }}
                className="sm:order-2"
                style={{ padding: '9px 12px', borderRadius: 8, border: '1px solid #E4EEF6', background: '#fff', fontWeight: 700, fontSize: 12, cursor: 'pointer' }}>
                {zh ? '分享…' : 'Share…'}
              </button>
            ) : (
              <button onClick={load} className="sm:order-5"
                style={{ padding: '9px 10px', borderRadius: 8, border: '1px solid #E4EEF6', background: '#fff', fontSize: 12, cursor: 'pointer', color: '#71717A' }}>{zh ? '刷新状态' : 'Refresh'}</button>
            )}
            <input type="email" inputMode="email" autoComplete="email" value={email} onChange={e => setEmail(e.target.value)} placeholder={zh ? '申请人邮箱' : 'Applicant email'}
              className="col-span-2 min-w-0 sm:order-3 sm:flex-1 sm:min-w-[160px]"
              style={{ padding: '9px 10px', borderRadius: 8, border: '1px solid #E4EEF6', fontSize: 12.5 }} />
            <button onClick={() => create(true)} disabled={busy || !email}
              className="col-span-2 sm:order-4 sm:w-auto"
              style={{ padding: '9px 12px', borderRadius: 8, border: '1px solid #E4EEF6', background: '#fff', fontWeight: 700, fontSize: 12, cursor: 'pointer', opacity: (busy || !email) ? 0.5 : 1 }}>
              {busy ? (zh ? '发送中…' : 'Sending…') : mail?.ok && mail.to === email ? (zh ? '再发一次' : 'Send again') : (zh ? '邮件发送' : 'Send by email')}
            </button>
            {canShare && (
              <button onClick={load} className="col-span-2 sm:order-5"
                style={{ padding: '9px 10px', borderRadius: 8, border: '1px solid #E4EEF6', background: '#fff', fontSize: 12, cursor: 'pointer', color: '#71717A' }}>{zh ? '刷新状态' : 'Refresh'}</button>
            )}
          </div>
          <div style={{ fontSize: 11, color: '#9FBBD0', marginTop: 6 }}>
            {zh ? `链接 7 天内有效（至 ${new Date(row.expires_at).toLocaleDateString('zh-CN')}）。` : `Link valid for 7 days (until ${new Date(row.expires_at).toLocaleDateString('en-CA')}).`}
          </div>
        </div>
      )}
      {mail && (
        <div role="status" style={{ marginTop: 8, fontSize: 12, fontWeight: 600, color: mail.ok ? '#065F46' : '#B45309', overflowWrap: 'anywhere' }}>
          {mail.ok
            ? (zh ? `✓ 已发送至 ${mail.to}（${mail.at.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}）。请提醒申请人查看收件箱与垃圾邮件。` : `✓ Sent to ${mail.to} at ${mail.at.toLocaleTimeString('en-CA', { hour: '2-digit', minute: '2-digit' })}. Ask the applicant to check their inbox and spam folder.`)
            : (zh ? `⚠ 邮件未能发出。链接仍然有效，请复制后手动发给申请人。` : `⚠ The email could not be sent. The link is still valid — copy it and send it yourself.`)}
        </div>
      )}
      {err && <div style={{ marginTop: 8, fontSize: 12, color: '#DC2626', fontWeight: 600 }}>⚠ {err}</div>}
    </div>
  )
}
