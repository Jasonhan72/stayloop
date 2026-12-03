'use client'

import { useEffect, useRef, useState } from 'react'
import { activeHat, useHats } from '@/lib/useHats'
import { checkVibe, OVERRIDE_REJECTED, readAssistantProfile, saveAssistantAvatar, saveAssistantName, saveAssistantVibe, VIBE_MAX } from '@/lib/agent/assistantProfile'
import AvatarPicker from '@/components/agent/AvatarPicker'
import { AssistantAvatar, getStoredAvatar, setStoredAvatar } from '@/lib/agent/avatars'
import Link from 'next/link'
import WorkspaceShell, { type WorkspaceRole } from '@/components/WorkspaceShell'
import { profilePhotoOf, readCachedProfilePhoto, useAuth, writeCachedProfilePhoto } from '@/lib/useAuth'
import { useI18n } from '@/lib/i18n'
import { getStoredAIName, invalidateAiName, resolveAccountNameFor, setAIName, GENERIC_AI_NAME, displayAiName, genericAiName, isGenericAiName } from '@/lib/aiName'
import { isRegistrationLive, statusLabel } from '@/lib/agentProfile'
import { getSupabaseBrowser } from '@/lib/supabase'
import { PROVIDER_ACCENT, ROLE_THEME } from '@/lib/roleTheme'
import { displayIdentity } from '@/lib/displayIdentity'
import { useHomeHref } from '@/lib/useHomeHref'
import { nameInitial } from '@/lib/ui/nameInitial'
import SubscriptionCard from '@/components/settings/SubscriptionCard'
import DisplayNameCard from '@/components/settings/DisplayNameCard'
import LandlordPhoneCard from '@/components/settings/LandlordPhoneCard'
import PushSettingsCard from '@/components/mobile/PushSettingsCard'
import MyDelegations from '@/components/delegations/MyDelegations'
import ConnectedAgents from '@/components/settings/ConnectedAgents'

const ROLE_COLORS: Record<string, string> = {
  tenant: ROLE_THEME.tenant.accent,
  landlord: ROLE_THEME.landlord.accent,
  agent: ROLE_THEME.agent.accent,
}

const ROLE_LABELS: Record<string, { zh: string; en: string }> = {
  tenant: { zh: '租客', en: 'Tenant' },
  landlord: { zh: '房东', en: 'Landlord' },
  agent: { zh: '经纪', en: 'Agent' },
  provider: { zh: '服务商', en: 'Provider' },
}

export default function SettingsPage() {
  const auth = useAuth()
  const hats = useHats()
  const { lang } = useI18n()
  const zh = lang === 'zh'
  // A remembered hat the account does not hold used to bounce this page to /landlord/become (review 2026-09-25).
  const shellRole = activeHat(hats, auth.role) as WorkspaceRole
  // The 「角色」 tile and the page's accent name the identity the header names (lib/displayIdentity):
  // a pure service provider has no workspace hat, so the active hat falls back to 租客 and this tile
  // said 「角色：租客」 under a header that said 「我是服务商」 (responsive check 2026-11-18, fixed 11-22).
  const home = useHomeHref()
  const identity = displayIdentity('/settings', home.onProvider, shellRole, hats)
  const color = identity === 'provider' ? PROVIDER_ACCENT : ROLE_COLORS[shellRole] || ROLE_THEME.tenant.accent

  const initial = nameInitial(auth.fullName || auth.email, 'U')
  // The name the person gave it, or 「AI 助理」/「AI Agent」 in the interface language (2026-09-28).
  // The cache can be empty (signed out and back in via /login?next=/settings, a new browser), so
  // the account's assistant_profiles.name is resolved too (sweep 2026-10-01).
  const [storedName, setStoredName] = useState<string | null>(null)
  // A save that lands before the account read returns must win: the late read would put the old name back.
  const nameGen = useRef(0)
  const onNameSaved = (name: string) => { nameGen.current++; setStoredName(name) }
  useEffect(() => {
    const uid = auth.user?.id ?? null
    setStoredName(getStoredAIName(auth.user?.id ?? null))
    if (!uid) return
    let on = true
    const gen = ++nameGen.current
    resolveAccountNameFor(uid).then(({ uid: u, name }) => {
      if (!on || gen !== nameGen.current || u !== uid || !name) return
      setAIName(name, uid)
      setStoredName(name)
    }).catch(() => {})
    return () => { on = false }
  }, [auth.user])
  const aiName = displayAiName(storedName, zh ? 'zh' : 'en')

  const fileRef = useRef<HTMLInputElement>(null)
  const [avatarUrl, setAvatarUrl] = useState<string | null>(null)
  const [photoErr, setPhotoErr] = useState<string | null>(null)

  // The account's own photo only; the cache is per account (sweep 2026-10-01).
  useEffect(() => {
    const uid = auth.user?.id
    if (!uid) { setAvatarUrl(null); return }
    const meta = profilePhotoOf(auth.user)
    if (meta) { setAvatarUrl(meta); writeCachedProfilePhoto(uid, meta) } else setAvatarUrl(readCachedProfilePhoto(uid))
  }, [auth.user])

  const handleAvatarChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file || !auth.user) return
    e.target.value = ''
    setPhotoErr(null)
    const dataUrl = await resizeAvatar(file, 200, 0.75)
    setAvatarUrl(dataUrl)
    writeCachedProfilePhoto(auth.user.id, dataUrl)
    // Its own key: a Google sign-in merges the identity's avatar_url into user_metadata and
    // replaced an upload stored there. A data-URL avatar_url is a legacy upload of ours — dropped.
    const legacy = (auth.user.user_metadata as { avatar_url?: unknown } | undefined)?.avatar_url
    const data: Record<string, unknown> = { custom_avatar_url: dataUrl }
    if (typeof legacy === 'string' && legacy.startsWith('data:')) data.avatar_url = null
    try {
      const { error } = await getSupabaseBrowser().auth.updateUser({ data })
      if (error) setPhotoErr(zh ? '照片没有保存到账号，只在这台设备上显示。请稍后再试。' : 'The photo was not saved to your account; it only shows on this device. Try again later.')
    } catch {
      setPhotoErr(zh ? '照片没有保存到账号，只在这台设备上显示。请稍后再试。' : 'The photo was not saved to your account; it only shows on this device. Try again later.')
    }
  }

  // The page is prerendered and my_hats answers after sign-in; framing it by activeHat before
  // that answer flashed the tenant rail and「租客」at an agent or provider (four-role audit
  // 2026-10-12, P1-5). Blank until auth and the hats are known — the same gate as /messages.
  if (auth.loading || hats.loading) return <div className="min-h-screen bg-[#F3F8FC]" />

  return (
    <WorkspaceShell role={shellRole} hideAside>
      <div className="mx-auto max-w-[780px]">
        {/* Profile header — Airbnb style */}
        <h1 className="text-[28px] font-bold tracking-tight">{zh ? '个人资料' : 'Profile'}</h1>

        <div className="mt-8 flex flex-col gap-8 sm:flex-row sm:items-start">
          {/* Profile card */}
          <div className="sm:flex-none">
            <div className="sl-card flex w-full flex-col items-center px-6 py-8 text-center sm:w-[220px]">
              <input ref={fileRef} type="file" accept="image/*" onChange={handleAvatarChange} className="hidden" />
              <div
                className="group relative cursor-pointer"
                onClick={() => fileRef.current?.click()}
              >
                {avatarUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={avatarUrl} alt="" className="h-[88px] w-[88px] rounded-full object-cover shadow-md" />
                ) : (
                  <div
                    className="flex h-[88px] w-[88px] items-center justify-center rounded-full text-[32px] font-bold text-white shadow-md"
                    style={{ background: `linear-gradient(135deg, ${color}88, ${color})` }}
                  >
                    {initial}
                  </div>
                )}
                <div className="absolute inset-0 flex items-center justify-center rounded-full bg-black/40 opacity-0 transition group-hover:opacity-100">
                  <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="white" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z" />
                    <circle cx="12" cy="13" r="4" />
                  </svg>
                </div>
              </div>
              <div className="mt-4 text-[20px] font-bold tracking-tight">{auth.fullName || '—'}</div>
              {photoErr && <div role="alert" className="mt-1 text-[11.5px] leading-snug text-danger">{photoErr}</div>}

              {/* Only facts the account has (sweep 2026-10-01: a fixed 「✓ 已验证」 tile and a hard-coded city
                  showed for every account, verified or not). The agent hat shows its real RECO status. */}
              <div className={'mt-5 grid w-full gap-3 border-t border-line-divider pt-5 ' + (hats.agent ? 'grid-cols-2' : 'grid-cols-1')}>
                <div className="text-center">
                  <div className="text-[18px] font-bold" style={{ color }} data-testid="settings-role">{ROLE_LABELS[identity]?.[zh ? 'zh' : 'en'] || '—'}</div>
                  <div className="text-[11px] text-body-3">{zh ? '角色' : 'Role'}</div>
                </div>
                {hats.agent && (
                  <div className="text-center" data-testid="settings-reco-status">
                    <div className="text-[18px] font-bold" style={{ color: isRegistrationLive(hats.agent) ? color : undefined }}>{isRegistrationLive(hats.agent) ? '✓' : '—'}</div>
                    <div className="text-[11px] text-body-3">{statusLabel(hats.agent, zh ? 'zh' : 'en')}</div>
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Info section */}
          <div className="min-w-0 flex-1 space-y-6">
            {/* About */}
            <div>
              <div className="flex items-center justify-between">
                <h2 className="text-[20px] font-bold tracking-tight">{zh ? '关于我' : 'About me'}</h2>
              </div>
              <div className="mt-4 space-y-3">
                <InfoRow icon="✉" label={zh ? '邮箱' : 'Email'} value={auth.email || '—'} />
                <InfoRow icon="🌐" label={zh ? '语言' : 'Language'} value={zh ? '中文 · English' : 'Chinese · English'} />
                <InfoRow icon="🤖" label={zh ? 'AI 助理' : 'AI Agent'} value={aiName} />
                <InfoRow icon="🔒" label={zh ? '登录方式' : 'Sign-in'} value={signInMethods(auth.user, zh)} />
              </div>
            </div>

            {/* Subscription & billing — landlord is the only role with a
                plan store; this card is the single place the plan is shown
                (the old "当前计划" info row read a different source and could
                disagree with it). */}
            {shellRole === 'landlord' && auth.user && (
              <SubscriptionCard userId={auth.user.id} zh={zh} />
            )}
            {shellRole === 'landlord' && auth.user && <LandlordPhoneCard userId={auth.user.id} zh={zh} />}
            {shellRole === 'agent' && auth.user && (
              <div className="sl-card p-5" data-testid="agent-plan-note">
                <div className="font-mono text-[10.5px] font-bold uppercase tracking-eyebrowLg text-body-3">{zh ? '套餐 · 经纪' : 'PLAN · AGENT'}</div>
                <p className="mt-2 text-[13.5px] text-body-2">{zh ? '经纪套餐即将推出，现在全部免费：客户表、任务、带看准备包、挂牌定价与筛查交接（有代表协议记录后）。Stayloop 不做经纪业务、不收佣金。' : 'The agent plan is coming; everything is free for now: client table, tasks, showing packs, pricing and the screening hand-off (once a representation agreement is recorded). Stayloop is not a brokerage and takes no commission.'}</p>
              </div>
            )}
            {/* Push notifications — per device, all roles (2026-09-22). */}
            {/* 找得到人 (2026-09-30): the name others see in messages, and a way to reach Stayloop. */}
            {auth.user && <DisplayNameCard zh={zh} />}
            {auth.user && <PushSettingsCard live />}
            {/* 节点 5: delegations given (as landlord / tenant) and received (as agent). */}
            {auth.user && <MyDelegations zh={zh} />}
            {/* 已连接的 agent (2026-12-03): personal agents connected to this account; hidden until there is one. */}
            {auth.user && <ConnectedAgents zh={zh} />}

            {/* Quick actions */}
            <div className="space-y-2">
              <QuickAction
                label={zh ? '修改 AI 助理名字' : 'Change AI Agent name'}
                desc={zh ? `当前：${aiName}` : `Current: ${aiName}`}
              >
                <AssistantNameEditor zh={zh} user={auth.user} color={color} current={storedName} onSaved={onNameSaved} />
              </QuickAction>
              <QuickAction
                label={zh ? '修改 AI 助理头像' : 'Change AI Agent avatar'}
                desc={zh ? '二十只毛绒宠物、二十个年轻人；手机上也在这里改' : 'Twenty plush pets and twenty young people; on phones this is the place'}
              >
                <AssistantAvatarEditor role={shellRole} zh={zh} user={auth.user} />
              </QuickAction>
              <QuickAction
                label={zh ? 'AI 助理的说话风格' : 'How your AI Agent speaks'}
                desc={zh ? '一句话，只影响语气与措辞（AI 助理面板的「身份」里也能改）' : 'One line — tone and wording only (also in the AI Agent panel)'}
              >
                <VibeEditor zh={zh} user={auth.user} />
              </QuickAction>
              <Link href="/settings/models" className="flex w-full items-center justify-between rounded-xl border border-line-divider bg-white px-4 py-3 text-left transition hover:bg-surface-chip">
                <div>
                  <div className="text-[14px] font-semibold">{zh ? 'AI 模型' : 'AI models'}</div>
                  <div className="text-[12px] text-body-3">{zh ? '为你的对话与筛查选择模型（默认跟随系统）' : 'Pick the models for your conversations and screenings (defaults follow the system)'}</div>
                </div>
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" className="text-body-3"><path d="M9 18l6-6-6-6" /></svg>
              </Link>
            </div>
          </div>
        </div>
      </div>
    </WorkspaceShell>
  )
}

function InfoRow({ icon, label, value }: { icon: string; label: string; value: string }) {
  return (
    <div className="flex items-start gap-3 text-[14px]">
      <span className="flex-none text-[16px]">{icon}</span>
      <span className="flex-none text-body-3">{label}:</span>
      <span className="min-w-0 break-words font-medium">{value}</span>
    </div>
  )
}

function QuickAction({ label, desc, children }: { label: string; desc: string; children: React.ReactNode }) {
  const [open, setOpen] = useState(false)
  return (
    <div className="rounded-xl border border-line-divider bg-white">
      <button
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center justify-between px-4 py-3 text-left transition hover:bg-surface-chip"
      >
        <div>
          <div className="text-[14px] font-semibold">{label}</div>
          <div className="text-[12px] text-body-3">{desc}</div>
        </div>
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" className={'text-body-3 transition ' + (open ? 'rotate-180' : '')}>
          <path d="M6 9l6 6 6-6" />
        </svg>
      </button>
      {open && <div className="border-t border-line-divider px-4 py-4">{children}</div>}
    </div>
  )
}

function AssistantNameEditor({ zh, user, color, current, onSaved }: { zh: boolean; user: any; color: string; current: string | null; onSaved: (name: string) => void }) {
  // Initialised from the account's resolved name (page-level), not only the browser cache.
  const currentName = isGenericAiName(current) ? '' : (current ?? '').trim()
  const placeholderName = genericAiName(zh ? 'zh' : 'en')
  const [typed, setValue] = useState(currentName)
  const [dirty, setDirty] = useState(false)
  // Until the person types, the field follows the resolved name (derived, not synced in an effect).
  const value = dirty ? typed : currentName
  const [saved, setSaved] = useState(false)
  const [saving, setSaving] = useState(false)

  const handleSave = async () => {
    const trimmed = value.trim() || GENERIC_AI_NAME
    setSaving(true)
    setAIName(trimmed, user?.id ?? null)
    if (user) {
      try {
        // One assistant per account (2026-09-25): the name lives on assistant_profiles.
        await saveAssistantName(getSupabaseBrowser(), user.id, trimmed)
        invalidateAiName()
      } catch {}
    }
    onSaved(trimmed)
    setDirty(false)
    setSaving(false)
    setSaved(true)
    setTimeout(() => setSaved(false), 2000)
  }

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2 rounded-lg border border-line-strong bg-white px-3 py-2.5">
        <span className="text-[18px] font-bold" style={{ color }}>@</span>
        <input
          type="text"
          value={value}
          onChange={(e) => { setValue(e.target.value); setDirty(true); setSaved(false) }}
          placeholder={placeholderName}
          maxLength={20}
          className="min-w-0 flex-1 border-none bg-transparent text-[16px] font-semibold outline-none"
        />
      </div>
      <div className="flex items-center gap-3">
        <button
          onClick={handleSave}
          disabled={saving || value.trim() === currentName}
          className="sl-btn-primary !py-2 !px-5 !text-[13px] disabled:opacity-40"
        >
          {saving ? '...' : saved ? '✓' : (zh ? '保存' : 'Save')}
        </button>
        {!isGenericAiName(value) && (
          <button onClick={() => { setValue(''); setDirty(true); setSaved(false) }} className="text-[12px] text-body-3 hover:text-body-2">
            {zh ? '恢复默认' : 'Reset'}
          </button>
        )}
      </div>
    </div>
  )
}

// The assistant's face (assistant_profiles.avatar). The web panel's pencil does
// this from lg up; phones reach it here and in the AI Agent sheet (2026-09-27; sheet since 2026-10-04).
function AssistantAvatarEditor({ role, zh, user }: { role: WorkspaceRole; zh: boolean; user: any }) {
  const [avatar, setAvatar] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)
  useEffect(() => {
    const cached = getStoredAvatar()
    setAvatar(cached === 'default' ? null : cached)
    if (!user) return
    let on = true
    readAssistantProfile(getSupabaseBrowser()).then((p) => { if (on && p) setAvatar(p.avatar) }).catch(() => {})
    return () => { on = false }
  }, [user])
  const pick = async (key: string | null) => {
    setAvatar(key)
    setStoredAvatar(key ?? 'default')
    if (user) { try { await saveAssistantAvatar(getSupabaseBrowser(), user.id, key) } catch {} }
    setSaved(true)
    setTimeout(() => setSaved(false), 1500)
  }
  return (
    <div className="space-y-3">
      <div className="flex items-center gap-3">
        <AssistantAvatar avatar={avatar} role={role} className="h-14 w-14" fallback="brand" />
        <div className="text-[12.5px] text-body-3">{saved ? (zh ? '已保存 ✓' : 'Saved ✓') : (zh ? '点一个即保存；所有身份下都是同一张脸。' : 'Tap one to save; the same face under every hat.')}</div>
      </div>
      <AvatarPicker role={role} avatar={avatar} live={!!user} zh={zh} onPick={(k) => void pick(k)} className="max-w-[320px] shadow-none" />
    </div>
  )
}

// The speaking style (assistant_profiles.vibe) — the same field as the panel's
// 助手设置 tab, here for phones, where the panel is not shown (2026-09-25).
function VibeEditor({ zh, user }: { zh: boolean; user: any }) {
  const [value, setValue] = useState('')
  const [loaded, setLoaded] = useState(false)
  const [saved, setSaved] = useState(false)
  const [saving, setSaving] = useState(false)
  useEffect(() => {
    if (!user) { setLoaded(true); return }
    let cancelled = false
    readAssistantProfile(getSupabaseBrowser()).then((p) => { if (!cancelled) { setValue(p?.vibe ?? ''); setLoaded(true) } })
    return () => { cancelled = true }
  }, [user])
  const [err, setErr] = useState<string | null>(null)
  const handleSave = async () => {
    if (!user) return
    // Rejected text is never written as NULL over the saved style (sweep 2026-10-01); the text stays for editing.
    const c = checkVibe(value)
    if (!c.ok) { setErr(zh ? OVERRIDE_REJECTED.zh : OVERRIDE_REJECTED.en); return }
    const next = c.value
    setErr(null)
    setSaving(true)
    const ok = await saveAssistantVibe(getSupabaseBrowser(), user.id, next)
    setSaving(false)
    if (ok) { setValue(next ?? ''); setSaved(true); setTimeout(() => setSaved(false), 2000) } else setErr(zh ? '没有保存成功，请再试一次。' : 'Could not save; please try again.')
  }
  return (
    <div className="space-y-3">
      <textarea
        value={value}
        maxLength={VIBE_MAX}
        rows={2}
        disabled={!loaded || !user}
        onChange={(e) => { setValue(e.target.value); setSaved(false) }}
        placeholder={zh ? '例如：直接、先给结论、少客套' : 'e.g. direct, conclusion first, no small talk'}
        aria-label={zh ? '说话风格' : 'Speaking style'}
        className="w-full resize-none rounded-lg border border-line-strong bg-white px-3 py-2.5 text-[16px] leading-snug outline-none focus:border-brand disabled:opacity-60"
      />
      <div className="flex items-center gap-3">
        <button onClick={handleSave} disabled={saving || !user} className="sl-btn-primary !py-2 !px-5 !text-[13px] disabled:opacity-40">
          {saving ? '...' : saved ? '✓' : (zh ? '保存' : 'Save')}
        </button>
        <span className="font-mono text-[11px] text-body-3">{value.length}/{VIBE_MAX}</span>
        <span className="text-[12px] text-body-3">{zh ? '不改变它遵守的规则和能做的事' : 'Never the rules it follows or what it may do'}</span>
      </div>
      {err && <p role="alert" data-testid="vibe-error" className="text-[12px] leading-snug text-danger">{err}</p>}
    </div>
  )
}

function resizeAvatar(file: File, size: number, quality: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(new Error('Failed to read file'))
    reader.onload = () => {
      const img = new Image()
      img.onerror = () => reject(new Error('Invalid image file'))
      img.onload = () => {
        const canvas = document.createElement('canvas')
        canvas.width = size
        canvas.height = size
        const ctx = canvas.getContext('2d')!
        const s = Math.min(img.width, img.height)
        const sx = (img.width - s) / 2
        const sy = (img.height - s) / 2
        ctx.drawImage(img, sx, sy, s, s, 0, 0, size, size)
        resolve(canvas.toDataURL('image/jpeg', quality))
      }
      img.src = reader.result as string
    }
    reader.readAsDataURL(file)
  })
}

// What sign-in methods this account actually has (three-role test report
// 2026-09-24, SL-A-02: it always said "Magic Link"). Supabase records "email"
// for both password and emailed-link sign-in, so we do not pretend to know which.
function signInMethods(user: unknown, zh: boolean): string {
  const u = user as { app_metadata?: { providers?: string[]; provider?: string }; identities?: { provider?: string }[] } | null
  const set = new Set<string>([...(u?.app_metadata?.providers ?? []), u?.app_metadata?.provider ?? '', ...((u?.identities ?? []).map((i) => i.provider ?? ''))].filter(Boolean))
  const out: string[] = []
  if (set.has('email')) out.push(zh ? '邮箱 + 密码' : 'Email + password')
  if (set.has('google')) out.push('Google')
  for (const p of set) if (p !== 'email' && p !== 'google') out.push(p)
  return out.length ? out.join(' · ') : '—'
}
