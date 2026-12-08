// 2026-12-08 · user: 「再查一下问什么经纪的角色不能发布新房源」→「加入口」.
// Publishing a listing is a landlord-hat action in three places (the agent rail had no entry, the
// publish pages need a `landlords` row, RLS on `listings` wants the caller's own landlord id) and
// that stays. What was missing was the way there: an agent renting out their own unit had to know
// to switch hats first, and the agent's assistant had nothing to say about publishing at all.
// Now the agent rail has 「自己的房源」 → the landlord's 房源管理, and the assistant points the way.
import { describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { RAIL_BY_ROLE } from '@/components/workspace/rail'
import { roleFromPath } from '@/lib/activeRole'
import { AGENT_PUBLISH_RULE, buildSystemPrompt } from '@/lib/agent/prompts'
import { splitPaths } from '@/lib/agent/replyPaths'

vi.mock('@/lib/supabase', () => ({ supabase: {}, getSupabaseBrowser: () => ({}) }))
vi.mock('@/lib/messages/unread', () => ({ useUnreadMessages: () => 0 }))

const read = (p: string) => readFileSync(p, 'utf8')
const wf = { current_stage: 'x', completed_steps: [] } as unknown as Parameters<typeof buildSystemPrompt>[3]

describe('the agent workspace has a way to the listing pages', () => {
  it('the agent rail has 自己的房源 → /dashboard, between the work pages and 认证与主页', () => {
    const keys = RAIL_BY_ROLE.agent.map((x) => x.key)
    const item = RAIL_BY_ROLE.agent.find((x) => x.key === 'own-listing')
    expect(item).toMatchObject({ href: '/dashboard', group: 'pages', label: { zh: '自己的房源', en: 'My own rental' } })
    expect(keys.indexOf('own-listing')).toBeGreaterThan(keys.indexOf('checklist'))
    expect(keys.indexOf('own-listing')).toBeLessThan(keys.indexOf('profile'))
    // the name says whose unit: an agent cannot publish a client's unit, so the entry must not read as 「房源」
    expect(item!.label.zh).toContain('自己')
    expect(item!.desc.zh).toContain('房东身份')
    expect(item!.desc.en).toContain('landlord hat')
    // no icon twice in one hat's rail (2026-10-04)
    const icons = RAIL_BY_ROLE.agent.map((x) => (x.icon as { type: { name: string } }).type.name)
    expect(new Set(icons).size).toBe(icons.length)
    expect(RAIL_BY_ROLE.tenant.some((x) => x.href === '/dashboard')).toBe(false)
  })

  it('on a phone the public browse page is 浏览房源 once the hat has its own listings tile', () => {
    // two house tiles side by side (自己的房源 + 房源) read as the same thing
    const rail = read('components/workspace/rail.tsx')
    expect(rail).toContain("const hasListings = pages.some((it) => it.href === '/dashboard')")
    expect(rail).toContain("{hasListings ? <SearchIcon /> : <HomeIcon />}")
    expect(RAIL_BY_ROLE.landlord.some((x) => x.href === '/dashboard')).toBe(true)
  })

  it('the entry leads into the landlord hat, which is still what publishing needs', () => {
    expect(roleFromPath('/dashboard')).toBe('landlord')
    expect(roleFromPath('/dashboard/listings/quick')).toBe('landlord')
    // no landlords row → the hat's door, never a silent claim on page load
    const hook = read('lib/useLandlord.ts')
    expect(hook).toContain("router.replace('/landlord/become?next='")
    expect(hook).not.toContain("rpc('claim_landlord')")
    // the door tells an agent what the hat is for and what it is not
    const door = read('app/landlord/become/page.tsx')
    expect(door).toContain('经纪不能代替房东使用房东工作台')
    expect(door).toContain('TRESA s.32 注册人披露')
    expect(door).toContain("supabase.rpc('claim_landlord')")
    // both publish pages ask a registrant for the s.32 disclosure before an Ontario listing goes live
    for (const p of ['app/dashboard/listings/new/page.tsx', 'app/dashboard/listings/quick/page.tsx']) {
      const src = read(p)
      expect(src, p).toContain('RegistrantDisclosureModal')
      expect(src, p).toMatch(/needsDisclosure = \(\) => !!registrant\.profile && (form\.)?province === 'ON'/)
      expect(src, p).toContain('useLandlord()')
    }
  })
})

describe('the agent’s assistant says where publishing happens', () => {
  it('only the agent prompt carries the rule', () => {
    expect(buildSystemPrompt('agent', '', [], wf)).toContain(AGENT_PUBLISH_RULE)
    expect(buildSystemPrompt('landlord', '', [], wf)).not.toContain(AGENT_PUBLISH_RULE)
    expect(buildSystemPrompt('tenant', '', [], wf)).not.toContain(AGENT_PUBLISH_RULE)
  })

  it('it names both cases, drafts nothing and claims nothing', () => {
    // own unit → the landlord hat on the same account, with the disclosure
    expect(AGENT_PUBLISH_RULE).toContain('开通房东身份')
    expect(AGENT_PUBLISH_RULE).toContain('「自己的房源」')
    expect(AGENT_PUBLISH_RULE).toContain('TRESA 第 32 条')
    // a client's unit → the landlord's own account (true until publishing for a client is built)
    expect(AGENT_PUBLISH_RULE).toContain('房东本人的账号发布')
    expect(AGENT_PUBLISH_RULE).toContain('draft_listing 一律填 null')
    expect(AGENT_PUBLISH_RULE).toContain('没说是谁的房就先问一句')
    // the server never turns an agent's draft_listing into a card either
    const route = read('app/api/agent/turn/route.ts')
    expect(route).toContain("if (role === 'landlord' && dl && typeof dl === 'object'")
  })

  it('/dashboard in a reply is a link, and only that path', () => {
    const pieces = splitPaths('直接打开 /dashboard 。')
    expect(pieces).toContainEqual({ href: '/dashboard' })
    // glued to a longer path it is not the page the assistant named
    expect(splitPaths('/dashboard/listings/999/edit').some((x) => typeof x !== 'string')).toBe(false)
    for (const m of AGENT_PUBLISH_RULE.matchAll(/\/[a-z][a-z/-]+/g)) {
      expect(splitPaths(m[0] + ' ').some((x) => typeof x !== 'string'), m[0]).toBe(true)
    }
  })
})
