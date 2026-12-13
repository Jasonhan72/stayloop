import { describe, expect, it } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { buildIdeas, auditActionLabel } from '../lib/agent/ideas'
import type { MemoryItem, PendingAction } from '../lib/agent/types'

// Muse mobile benchmark 2026-09-22 (design/muse-mobile-benchmark-2026-09.md,
// user: "按照你的蓝本来改"). Guards for the phone workspace: five tabs, ideas
// planner, approvals in the thread, activity sheet, PWA files.

const mem = (key: string, value: unknown, memory_type = 'preference', label = key): MemoryItem => ({ key, label, value, confidence: 1, memory_type })
const pending: PendingAction = {
  id: 'a1', user_id: 'u', role: 'tenant', action_type: 'send_message', title: '给房东发看房请求', summary: '', data_scope: [], excluded_data: [],
  risk_level: 'low', status: 'pending', requires_approval: true, created_at: '2026-09-22T00:00:00Z', metadata: {},
}

describe('ideas planner (item D) — deterministic, with a reason each', () => {
  it('pending approvals come first and link to the todo tab', () => {
    const out = buildIdeas({ role: 'tenant', lang: 'zh', agentName: 'Luna', memories: [], workflow: null, pendingActions: [pending], recommendations: [] })
    expect(out[0].kind).toBe('pending')
    expect(out[0].href).toBe('/tenant/todo')
    expect(out[0].why).toContain('批准')
  })
  it('reads the reflection profile and concrete memories into prompts', () => {
    const memories = [
      mem('user_model', { current_focus: '11 月前搬到 King West', goals: ['找到能养猫的一居'] }, 'system'),
      mem('budget', '2800', 'constraint', '预算'),
      mem('area', 'King West', 'preference', '区域'),
    ]
    const out = buildIdeas({ role: 'tenant', lang: 'zh', agentName: 'Luna', memories, workflow: { current_stage: 'preference_collection', completed_steps: [] } as never, pendingActions: [], recommendations: [] })
    const kinds = out.map((i) => i.kind)
    expect(kinds).toContain('profile')
    expect(kinds).toContain('stage')
    expect(kinds).toContain('memory')
    const market = out.find((i) => i.id === 'market')!
    expect(market.prompt).toContain('King West')
    expect(market.why).toContain('2800')
    for (const i of out) { expect(i.why.length).toBeGreaterThan(0); expect(i.prompt || i.href).toBeTruthy() }
  })
  it('never exceeds eight and de-duplicates', () => {
    const recos = Array.from({ length: 10 }, (_, k) => ({ id: `r${k}`, title: `T${k}`, description: 'd', href: '/tenant/passport' }))
    const out = buildIdeas({ role: 'tenant', lang: 'en', agentName: 'Luna', memories: [], workflow: null, pendingActions: [], recommendations: recos })
    expect(out.length).toBeLessThanOrEqual(8)
    expect(out.filter((i) => i.href === '/tenant/passport').length).toBe(1)
  })
  it('audit labels are human and never leak raw codes for known actions', () => {
    expect(auditActionLabel('executed_showing_request', 'zh', { sent_to: 'a@b.c' })).toContain('看房')
    expect(auditActionLabel('memory_forgotten', 'en')).toMatch(/forgot/i)
    expect(auditActionLabel('some_new_thing', 'en')).toBe('some new thing')
  })
})

describe('phone workspace wiring', () => {
  const shell = readFileSync('components/WorkspaceShell.tsx', 'utf8')
  const rail = readFileSync('components/workspace/rail.tsx', 'utf8')
  const chat = readFileSync('components/agent/AgentChat.tsx', 'utf8')
  it('five phone tabs (助手 · 待办 · 想法 · 进度 · 更多) with a pending badge; desktop rail unchanged', () => {
    expect(rail).toMatch(/export function PhoneTabs/)
    // One definition of the four pages (assistantItems, 2026-10-04); the phone bar maps it.
    for (const k of ["key: 'assistant'", "key: 'todo'", "key: 'ideas'", "key: 'progress'"]) expect(rail).toContain(k)
    expect(rail).toContain("key: it.key === 'assistant' ? 'agent' : it.key")
    expect(rail).toMatch(/badge: it\.key === 'todo' \? pendingCount : undefined/)
    expect(rail).toMatch(/hidden md:sticky md:top-\[66px\] md:flex [^"]*md:w-16/) // the desktop rail lives beside the phone bar since 2026-12-13
  })
  it('one bottom bar per phone: signed in, the public pages mount the same workbench bar (with 房源 in its 更多 sheet); visitors keep 助手 · 房源 · 筛查 · 登录 (user 2026-09-25)', () => {
    const pub = readFileSync('components/MobileBottomNav.tsx', 'utf8')
    expect(pub).toContain("import { PhoneTabs, RAIL_BY_ROLE } from './workspace/rail'")
    expect(pub).toContain('return <PhoneTabs role={role} items={RAIL_BY_ROLE[role]} />')
    expect(pub).toContain("label: zh ? '登录' : 'Sign in'") // the visitor bar; signed-in phones get the workbench bar above
    expect(rail).toContain('<Link href="/listings" className={')
    expect(shell).not.toMatch(/function PhoneTabs/)
  })
  it('agent tabs stay open before RECO verification', () => {
    // agent tabs stay open before RECO verification
    expect(shell).toMatch(/\(agent\|verify\|todo\|ideas\|progress\|audit\)/)
  })
  it('routes exist for all three roles', () => {
    for (const r of ['tenant', 'landlord', 'agent']) for (const p of ['todo', 'ideas', 'progress']) expect(existsSync(`app/${r}/${p}/page.tsx`), `${r}/${p}`).toBe(true)
  })
  it('approvals render inside the thread below lg and the status line is real', () => {
    expect(chat).toMatch(/pendingActions\?: PendingAction\[\]/)
    expect(chat).toContain("space-y-3 ${hero ? '' : 'lg:hidden'}")
    expect(chat).toMatch(/onOpenAssistant\?: \(\) => void/) // the chat head opens the AI Agent sheet (2026-10-04)
    expect(readFileSync('lib/agent/statusLine.ts', 'utf8')).toMatch(/Waiting on you/) // status line shared with the web panel (2026-09-25)
    // legacy decorative line only when the chat is used without a session (homepage)
    expect(readFileSync('lib/agent/statusLine.ts', 'utf8')).toMatch(/if \(!hasApprovals\) return zh \? '在线 · 读取你的记忆'/) // status line shared with the web panel (2026-09-25)
  })
  it('agent pages: approvals live in the thread; the web panel beside the chat is lg+ only (Muse web layout 2026-09-25)', () => {
    // one shared component behind the three routes (user 2026-09-25)
    const s = readFileSync('components/agent/AgentWorkspacePage.tsx', 'utf8')
    expect(s).not.toMatch(/PendingActionsPanel/)
    expect(s).toMatch(/hidden lg:flex lg:w-\[320px\]/)
    expect(s).toContain('<AssistantSheet ')
    expect(s).toMatch(/pendingActions=\{chatCards\}/) // preview hides demo cards once the visitor asks (2026-10-01)
  })
  it('memories are editable only for live sessions and leave audit events', () => {
    const m = readFileSync('components/agent/PrivateMemorySnapshot.tsx', 'utf8')
    expect(m).toMatch(/action: 'memory_forgotten'/)
    expect(m).toMatch(/action: 'memory_edited'/)
    expect(m).toMatch(/const canEdit = editable && !!role/)
  })
})

describe('PWA (item F)', () => {
  it('manifest + icons + a service worker with NO fetch handler (no stale cache)', () => {
    const manifest = JSON.parse(readFileSync('public/manifest.json', 'utf8'))
    expect(manifest.display).toBe('standalone')
    for (const i of manifest.icons) expect(existsSync(`public${i.src}`), i.src).toBe(true)
    const sw = readFileSync('public/sw.js', 'utf8')
    expect(sw).not.toMatch(/addEventListener\('fetch'/)
    expect(sw).not.toMatch(/caches\./)
    const layout = readFileSync('app/layout.tsx', 'utf8')
    expect(layout).toMatch(/rel="manifest" href="\/manifest.json"/)
    expect(layout).toMatch(/apple-touch-icon/)
  })
})

// 2026-09-22 (user): once signed in the homepage's three role pills duplicate
// the header menu — hide them and pin the hero to the active hat; the menu
// shows the current hat, names workspaces after the assistant, and lists
// every hat with its state.
describe('signed-in homepage + identity menu', () => {
  const home = readFileSync('components/home/HomeNext.tsx', 'utf8')
  const header = readFileSync('components/Header.tsx', 'utf8')
  it('homepage: signed-in visitors see the marketing page too (2026-10-04; only a brand-new account goes on to onboarding) — no pills, no hero conversation', () => {
    expect(home).toContain('landingForAccount(remembered, hats, named)') // homeForHats wrapped: a brand-new account goes to onboarding first (2026-09-27) // the login page's predicate: the remembered hat only when the account holds it
    expect(home).toContain("router.replace('/onboarding/name')")
    expect(home).not.toMatch(/setRole\(activeHat/)
    expect(home).not.toMatch(/换身份在右上角菜单/)
    expect(home).not.toContain('AgentChat')
  })
  it('menu: identity row, the hat\'s workspace (no quick chips — user 2026-09-22; no assistant names — user 2026-09-25), three hats with 当前 / 待认证 / 开通, red dot only when something waits', () => {
    // the chip and the workspace link name the identity of the area you are in (tests/headerIdentityColor20260929.spec.ts)
    expect(header).toMatch(/当前：\$\{ROLE_META\[displayRole\]\.label\}`/)
    expect(header).not.toMatch(/\/\$\{currentRole\}\/\$\{k\}/)
    expect(header).toMatch(/\$\{ROLE_META\[displayRole\]\.label\}工作台/)
    // 「Atlas · Nova · Brief」 made it unclear who the user is — the menu names hats only
    expect(header).not.toMatch(/aiNames|useAIName|的工作台/)
    expect(header).toMatch(/<span>\{lang === 'zh' \? ROLE_META\[r\]\.label : ROLE_META\[r\]\.labelEn\}<\/span>/)
    expect(header).toMatch(/\(\['tenant', 'landlord', 'agent'\] as const\)\.map\(\(r\) => \{\s*const held = heldRoles\.includes\(r\)/)
    expect(header).toMatch(/auth\.user && attention > 0 && \(/) // approval cards or unread messages (2026-09-30)
    expect(header).not.toMatch(/otherRoles|missingRoles/)
  })
  it('menu: the identity list folds behind one 切换身份 row, collapsed on every open (user 2026-09-26: the menu had grown too long)', () => {
    expect(header).toMatch(/const \[hatsOpen, setHatsOpen\] = useState\(false\)/)
    expect(header).toMatch(/useOnChange\(menuOpen, \(\) => \{ if \(!menuOpen\) setHatsOpen\(false\) \}\)/)
    expect(header).toContain('data-testid="identity-toggle"')
    expect(header).toContain("{lang === 'zh' ? '切换身份' : 'Switch identity'}")
    expect(header).toMatch(/\{hatsOpen && <div id="sl-identity-list"/)
    // Every hat row (three roles + both provider doors) is rendered once (identityRows) and
    // used by the folded list AND by the in-place「切换」dropdown of the app-shell chip (2026-09-27).
    const rowsStart = header.indexOf('const identityRows = (')
    const rowsEnd = header.indexOf('\n  return (', rowsStart)
    const list = header.slice(rowsStart, rowsEnd)
    expect(rowsStart).toBeGreaterThan(-1)
    expect(list).toMatch(/\(\['tenant', 'landlord', 'agent'\] as const\)\.map/)
    expect(list).toContain('data-testid="become-provider"')
    expect(list).toContain('href="/provider/jobs"')
    expect(header).toContain('{hatsOpen && <div id="sl-identity-list" className="pb-1" data-testid="identity-list">{identityPending ? identitySkeleton : identityRows}</div>}')
  })
})
