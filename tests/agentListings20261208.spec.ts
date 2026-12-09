// 2026-12-08 · user: 「代客发布（新能力），这个也要做」. Two answers set the shape:
//   房源挂在谁名下 → 「经纪名下」 (the landlord client needs no Stayloop account)
//   做到哪一步     → 「一直到起草租约」 (the signature is the landlord's own)
//
// What must stay true, and why each line is here:
//   · the database decides who may represent, what the public is told and when a listing comes down
//     (supabase/migrations/20261208_represented_listings.sql) — the pages only ask;
//   · the lister is never called 「房东」 and never named without the brokerage (O. Reg. 567/05 s.12.1);
//   · a lease on such a listing is a draft: three server paths and the database refuse to send or sign it;
//   · the capability is behind app_config.agent_listings (audience `test`) until the user opens it.
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { listedByCardLine, listedByLine, listedByName, listerNoun, listerWord, parseListedBy, representsLandlordNote } from '@/lib/listings/listedBy'
import { clientProblem, REPRESENTATION_BASIS, repProblemText, torontoToday } from '@/lib/agentListings/represent'
import { buildSharePost, shareListerLine, type ShareFacts } from '@/lib/listings/shareCopy'
import { buildSharePack } from '@/lib/listings/sharePack'
import { posterSvg } from '@/lib/listings/poster'
import { AGENT_PUBLISH_RULE, AGENT_PUBLISH_RULE_OPEN, buildSystemPrompt } from '@/lib/agent/prompts'
import { splitPaths } from '@/lib/agent/replyPaths'
import { partyDisplay, type Party } from '@/lib/threads/server'
import { leaseActionErrorText } from '@/lib/lease/leaseState'
import { executionReasonText } from '@/lib/agent/chatCopy'

const read = (p: string) => readFileSync(p, 'utf8')
const MIG = read('supabase/migrations/20261208_represented_listings.sql')
const LB = { kind: 'agent', name: 'Mia Chen', category: 'salesperson', brokerage: 'Avion Realty Inc., Brokerage', reco_number: '1234567', slug: 'mia-chen-1234' }
const wf = { current_stage: 'x', completed_steps: [] } as unknown as Parameters<typeof buildSystemPrompt>[3]

describe('the database decides (migration 20261208_represented_listings)', () => {
  it('ships closed to everyone but test accounts', () => {
    expect(MIG).toMatch(/'agent_listings'[\s\S]{0,200}"audience":\s*"test"/)
    // one rule for triggers, pages and the server
    expect(MIG).toContain('function public.agent_listings_open_for(')
    expect(MIG).toContain('function public.agent_listings_open()')
    expect(read('lib/agentListings/represent.ts')).toContain("sb.rpc('agent_listings_open')")
  })

  it('a declaration needs both statements and cannot be edited or removed', () => {
    expect(MIG).toContain('create table public.listing_representations (')
    expect(MIG).toMatch(/agreement_confirmed\s+boolean\s+not null\s+check \(agreement_confirmed\)/)
    expect(MIG).toMatch(/owner_consent_confirmed\s+boolean\s+not null\s+check \(owner_consent_confirmed\)/)
    // read + insert only; the client's row cannot disappear from under a declaration
    expect(MIG).toMatch(/grant select, insert on table public\.listing_representations to authenticated/)
    expect(MIG).not.toMatch(/grant[^;]*\b(update|delete)\b[^;]*on public\.listing_representations/)
    expect(MIG).toMatch(/references public\.agent_clients\(id\) on delete restrict/)
    expect(REPRESENTATION_BASIS).toBe('TRESA-OReg567-05-s12.1-v1')
  })

  it('guards sit on insert and update, and helper functions are locked from every API role first', () => {
    expect(MIG).toMatch(/create trigger trg_listing_representation\s+before insert or update on public\.listings/)
    expect(MIG).toMatch(/create trigger trg_lease_representation\s+before insert or update on public\.lease_documents/)
    expect(MIG).toMatch(/create trigger trg_agent_profile_sync_listings\s+after update or delete on public\.agent_profiles/)
    for (const fn of ['agent_listings_open_for', 'guard_listing_representation', 'guard_lease_representation', 'sync_represented_listings', 'represented_listings_sweep']) {
      expect(MIG, fn).toMatch(new RegExp(`revoke execute on function public\\.${fn}\\([^)]*\\) from public, anon, authenticated`))
    }
  })

  it('refuses in codes the pages can put into words', () => {
    for (const code of ['registration_not_live', 'client_not_found', 'client_not_landlord', 'agreement_dates_missing', 'agreement_not_started', 'agreement_expired', 'represented_ontario_only', 'agent_listings_closed', 'representation_not_found', 'representation_not_owner', 'represented_lease_is_draft_only']) {
      expect(MIG, code).toContain(code)
      const zh = repProblemText(code, true)
      const en = repProblemText(code, false)
      expect(zh, code).toBeTruthy()
      expect(en, code).toBeTruthy()
      expect(en!, code).not.toMatch(/[一-鿿]/)
    }
    expect(repProblemText('duplicate key value violates unique constraint', true)).toBeNull()
  })

  it('takes listings down when the registration lapses or the agreement ends, every day', () => {
    expect(MIG).toMatch(/cron\.schedule\(\s*'represented-listings-sweep'/)
    expect(MIG).toContain('represented_listings_sweep()')
  })

  it('patches people_for in place and leaves party_for alone', () => {
    expect(MIG).not.toMatch(/create or replace function public\.party_for/)
    expect(MIG).not.toMatch(/create or replace function public\.people_for/)
    expect(MIG).toContain('pg_get_functiondef')
    expect(MIG).toContain("l.listed_by->>'name'")
  })

  it('the applicant-side lookup returns only attributed rows and is locked the same way', () => {
    const b = read('supabase/migrations/20261208b_listing_listers.sql')
    expect(b).toContain('l.listed_by is not null and l.representation_id is not null')
    expect(b).toMatch(/revoke execute on function public\.listing_listers\(uuid\[\]\) from public, anon, authenticated/)
    expect(b).toMatch(/grant execute on function public\.listing_listers\(uuid\[\]\) to authenticated/)
    expect(read('lib/listings/useListedBy.ts')).toContain("supabase.rpc('listing_listers'")
  })
})

describe('who the public is told lists the home', () => {
  it('reads only a complete attribution written by the database', () => {
    expect(parseListedBy(LB)).toEqual(LB)
    expect(parseListedBy(null)).toBeNull()
    expect(parseListedBy({ ...LB, brokerage: ' ' })).toBeNull()
    expect(parseListedBy({ ...LB, name: '' })).toBeNull()
    expect(parseListedBy({ ...LB, kind: 'landlord' })).toBeNull()
    // odd values are dropped, never shown
    expect(parseListedBy({ ...LB, reco_number: '12', slug: '../x', category: 'ceo' })).toMatchObject({ reco_number: null, slug: null, category: 'salesperson' })
  })

  it('the name never travels without the brokerage', () => {
    const lb = parseListedBy(LB)!
    expect(listedByLine(lb, true)).toBe(`${listedByName(lb, true)} · Avion Realty Inc., Brokerage`)
    expect(listedByLine(lb, false)).toContain('Mia Chen, ')
    expect(listedByCardLine(lb, true)).toMatch(/^经纪挂牌 · Mia Chen，.+ · Avion Realty Inc\., Brokerage$/)
    expect(representsLandlordNote(lb, true)).toContain('Avion Realty Inc., Brokerage')
    expect(representsLandlordNote(lb, true)).toContain('是否出租由房东决定')
    expect(representsLandlordNote(lb, false)).not.toMatch(/[一-鿿]/)
  })

  it('the word for the other side follows the listing', () => {
    const lb = parseListedBy(LB)
    expect(listerWord(null, true)).toBe('房东')
    expect(listerWord(lb, true)).toBe('挂牌经纪')
    expect(listerWord(lb, false)).toBe('the listing agent')
    expect(listerWord(lb, false, true)).toBe('The listing agent')
    expect(listerNoun(null, false)).toBe('landlord')
  })

  it('every public surface carries the attribution and none carries the declaration id', () => {
    expect(read('app/api/listings/search/route.ts')).toMatch(/CARD_COLUMNS[\s\S]{0,900}listed_by/)
    const detail = read('app/api/listings/[slug]/route.ts')
    expect(detail).toMatch(/PRIVATE_COLUMNS = \[[^\]]*'representation_id'/)
    const mcp = read('lib/agentLink/publicListings.ts')
    expect(mcp).toContain("kind: 'listing_agent'")
    expect(mcp).toContain("{ kind: 'landlord' }")
    expect(mcp).not.toContain('representation_id')
    const page = read('app/listings/[slug]/page.tsx')
    expect(page).toContain('data-testid="listing-listed-by-line"')
    expect(page).toContain('data-testid="listing-contact-agent"')
    expect(read('app/listings/page.tsx')).toContain('parseListedBy(l.listed_by)')
    expect(read('components/agent/ListingChatCard.tsx')).toContain('l.listed_by')
    expect(read('components/ShowingRequestModal.tsx')).toContain('data-testid="showing-represented-note"')
  })
})

describe('the catalogue page does not call an agent’s listing landlord-direct', () => {
  it('the source label changes only when a represented home is on screen', () => {
    const src = read('app/listings/page.tsx')
    expect(src).toContain("k === 'stayloop' && withAgents ? (zh ? '房东直租与经纪挂牌 · Stayloop' : 'From landlords and listing agents · Stayloop')")
    expect(src).toContain('const withAgents = pageItems.some((l) => !!parseListedBy(l.listed_by))')
    expect(src.match(/sourceLabel\([a-zA-Z.]+, zh, withAgents\)/g)).toHaveLength(3)
    // and stays the old words otherwise
    expect(src).toContain("k === 'stayloop' ? (zh ? '房东直租 · Stayloop' : 'Direct from landlords · Stayloop')")
  })
})

describe('what leaves the site names the agent too', () => {
  const facts: ShareFacts = { address: '1 Main St', city: 'Toronto', monthly_rent: 2400, bedrooms: 1, bathrooms: 1 }
  const links = { wechat: 'https://s/w', xiaohongshu: 'https://s/x', facebook_group: 'https://s/f', kijiji: 'https://s/k', instagram: 'https://s/i', reply: 'https://s/r' } as never

  it('a landlord’s own listing reads exactly as before', () => {
    expect(shareListerLine(facts, 'zh')).toBe('')
    expect(buildSharePost(facts, 'zh', 'https://s/l')).not.toContain('挂牌经纪')
    for (const piece of buildSharePack(facts, 'zh', links, 'https://s/l')) expect(piece.body, piece.channel).not.toContain('挂牌经纪')
    expect(posterSvg({ address: '1 Main St', unit: null, city: 'Toronto', monthly_rent: 2400, bedrooms: 1, bathrooms: 1, sqft: null, property_type: 'condo', available_date: null, is_test: false }, 'https://s/l', 'zh', { d: '', n: 0 })).toContain('看房、提问、申请都在 Stayloop 房源页完成')
  })

  it('a represented listing says who lists it, with the brokerage, in every piece', () => {
    const f = { ...facts, listed_by: LB }
    expect(shareListerLine(f, 'zh')).toMatch(/^挂牌经纪：Mia Chen，.+ · Avion Realty Inc\., Brokerage$/)
    expect(shareListerLine(f, 'en')).toMatch(/^Listed by Mia Chen, .+ · Avion Realty Inc\., Brokerage$/)
    for (const lang of ['zh', 'en'] as const) {
      // the poster piece's text is only its link — the attribution is drawn on the poster itself (below)
      for (const piece of buildSharePack(f, lang, links, 'https://s/l').filter((x) => x.channel !== 'poster')) expect(piece.body, `${lang} ${piece.channel}`).toContain('Avion Realty Inc., Brokerage')
    }
    const svg = posterSvg({ address: '1 Main St', unit: null, city: 'Toronto', monthly_rent: 2400, bedrooms: 1, bathrooms: 1, sqft: null, property_type: 'condo', available_date: null, is_test: false, listed_by: LB }, 'https://s/l', 'zh', { d: '', n: 0 })
    expect(svg).toContain('挂牌经纪：Mia Chen')
    expect(svg).toMatch(/font-weight="700"[^>]*>Avion Realty Inc\., Brokerage</)
    expect(read('app/api/listings/poster/route.ts')).toContain('is_test, listed_by')
  })
})

describe('the publish pages ask, the database answers', () => {
  it('both pages offer the choice through one hook and pass the declaration to the row', () => {
    for (const p of ['app/dashboard/listings/quick/page.tsx', 'app/dashboard/listings/new/page.tsx']) {
      const src = read(p)
      expect(src, p).toContain('useRepresenting({')
      expect(src, p).toContain('<ForWhomCard')
      expect(src, p).toContain('<RepresentationDialog')
      expect(src, p).toContain('repProblemText(')
    }
    expect(read('lib/listingPublish.ts')).toContain('representation_id: opts.representationId')
  })

  it('the card is offered only with a live registration on an account the switch is open for', () => {
    const src = read('components/listings/Representation.tsx')
    expect(src).toContain('offered: live && open')
    expect(src).toContain('isRegistrationLive(profile.status)')
    expect(src).toContain('agentListingsOpen(supabase)')
    // the two statements are ticked by the person, one by one
    expect(src).toContain('data-testid="representation-agreement"')
    expect(src).toContain('data-testid="representation-consent"')
    // the client never writes who the agent is, nor the public attribution
    const lib = read('lib/agentListings/represent.ts')
    expect(lib).not.toMatch(/insert\(\{[^}]*agent_auth_id/)
    expect(lib).not.toContain('listed_by:')
  })

  it('the agreement dates are read as Toronto calendar days', () => {
    expect(clientProblem({ representation_agreement_at: null, representation_agreement_expires_at: '2027-01-01' }, '2026-12-08')).toBe('agreement_dates_missing')
    expect(clientProblem({ representation_agreement_at: '2026-10-01', representation_agreement_expires_at: null }, '2026-12-08')).toBe('agreement_dates_missing')
    expect(clientProblem({ representation_agreement_at: '2026-12-09', representation_agreement_expires_at: '2027-01-01' }, '2026-12-08')).toBe('agreement_not_started')
    expect(clientProblem({ representation_agreement_at: '2026-10-01', representation_agreement_expires_at: '2026-12-07' }, '2026-12-08')).toBe('agreement_expired')
    expect(clientProblem({ representation_agreement_at: '2026-10-01', representation_agreement_expires_at: '2026-12-08' }, '2026-12-08')).toBeNull()
    // 03:30 UTC on the 9th is still the 8th in Toronto
    expect(torontoToday(new Date('2026-12-09T03:30:00Z'))).toBe('2026-12-08')
  })
})

describe('the applicant is told who they are dealing with', () => {
  it('the apply page names the agent in the authorization', () => {
    const src = read('app/apply/[slug]/page.tsx')
    expect(src).toContain('data-testid="apply-represented-note"')
    expect(src).toContain('提交即代表你授权房东、代表房东的挂牌经纪（${listedByLine(listedBy, true)}）和 Stayloop')
    expect(src).toContain('我同意房东或代表房东的挂牌经纪对我进行信用查询。')
    // found on the localhost walk-through: two lines still said only the landlord reads the file
    expect(src).toContain("'所有字段都加密存储 · 挂牌经纪和房东只看到你授权的内容 · Toronto / Ontario 合规'")
    expect(src).toContain("'上传文件可让挂牌经纪用 AI 即时核验你的资料。")
    expect(src).toContain("'所有字段都加密存储 · 房东只看到你授权的内容 · Toronto / Ontario 合规'")
    // the landlord's own listing keeps its sentence, word for word
    expect(src).toContain("'提交即代表你授权房东和 Stayloop 核实信息、联系上家、查询 Ontario 公开法庭记录，以及（如勾选）拉取你的信用报告。数据保留 90 天后销毁，遵守《安大略省人权法典》。'")
  })

  it('their own application page says so, and never promises a signing link', () => {
    const src = read('app/tenant/applications/[id]/page.tsx')
    expect(src).toContain('useListedBy(')
    expect(src).toContain('data-testid="application-represented-note"')
    expect(src).toContain('landlordIsAgent={!!listedBy}')
    expect(src).toContain("lease: { zh: '已录取。挂牌经纪会和你联系签订租约；租约由房东本人签字，不在 Stayloop 上在线签署。'")
  })

  it('mail and conversations say 挂牌经纪 with the brokerage, while the side stays the landlord side', () => {
    const p: Party = { userId: 'u', email: null, kind: 'landlord', label: 'Mia Chen', roleAs: { zh: '挂牌经纪 · Avion Realty Inc., Brokerage', en: 'Listing agent · Avion Realty Inc., Brokerage' } }
    expect(partyDisplay(p, true)).toBe('Mia Chen · 挂牌经纪 · Avion Realty Inc., Brokerage')
    expect(partyDisplay(p, false)).toBe('Mia Chen · Listing agent · Avion Realty Inc., Brokerage')
    expect(partyDisplay({ userId: 'u', email: null, kind: 'landlord', label: 'landlord' }, true)).toBe('房东')
    const server = read('lib/threads/server.ts')
    // party_for() and the reply tokens depend on the kind: it is the words that change
    expect(server).toMatch(/function listerParty[\s\S]{0,700}kind: 'landlord', label: lb\.name, roleAs:/)
    expect(read('app/api/threads/notify/route.ts')).toContain('（挂牌经纪 · ${lb.brokerage}）')
    const panel = read('components/threads/ThreadPanel.tsx')
    expect(panel).toContain('landlordIsAgent')
    expect(panel).toContain("p?.role === 'agent' ? 'agent' : m.sender_kind")
  })

  it('answers and decisions go out in the agent’s name, for the landlord', () => {
    const exec = read('app/api/agent/execute/route.ts')
    expect(exec).toContain("const whoZh = lb ? '挂牌经纪' : '房东'")
    expect(exec).toContain('fromName: `${whoZh} 经 Stayloop`')
    expect(exec).toContain('这封通知由挂牌经纪 ${listedByLine(lb, true)} 代表房东发出。')
    // the approval on a represented listing: the agent gets in touch — no Stayloop signing link is promised
    const whole = exec.slice(exec.indexOf("if (decision === 'approved' && lb) {"), exec.indexOf("} else if (decision === 'approved' && !inOntario) {"))
    const branch = whole.slice(whole.indexOf('body = `'))
    expect(branch.length).toBeGreaterThan(100)
    expect(branch).toContain('接下来挂牌经纪会和你联系签订租约')
    expect(branch).not.toContain('签署链接')
    expect(branch).not.toContain('signing link')
  })
})

describe('a lease on a represented listing is a draft, everywhere', () => {
  it('sending and countersigning are refused on the server, three times over', () => {
    const send = read('app/api/lease/send/route.ts')
    expect(send).toMatch(/representation_id\) \{\s*return NextResponse\.json\(\{ error: 'represented_lease_is_draft_only'[^)]*\{ status: 409 \}\)/)
    const sign = read('app/api/lease/sign/route.ts')
    expect(sign).toMatch(/if \(lease\.representation_id\) \{\s*return NextResponse\.json\(\{ error: 'represented_lease_is_draft_only'[^)]*\{ status: 409 \}\)/)
    const exec = read('app/api/agent/execute/route.ts')
    expect(exec).toContain("if (rep?.representation_id) return expireCard(admin, action.id, { reason: 'represented_lease_is_draft_only', lease_id: lease.id })")
    // and the database refuses for every role, service role included
    expect(MIG).toMatch(/raise exception 'represented_lease_is_draft_only'/)
  })

  it('the refusal is said in words wherever it can surface', () => {
    for (const zh of [true, false]) {
      expect(leaseActionErrorText('represented_lease_is_draft_only', zh)).toBe(repProblemText('represented_lease_is_draft_only', zh))
    }
    expect(executionReasonText('represented_lease_is_draft_only', true)).toContain('由房东本人签字')
    expect(executionReasonText('represented_lease_is_draft_only', false)).not.toMatch(/[一-鿿]/)
  })

  it('the lease pages offer neither button and say whose lease it is', () => {
    const detail = read('app/landlord/leases/[id]/page.tsx')
    expect(detail).toContain('const sendable = leaseIsSendable(l) && hasTerms && !represented')
    expect(detail).toContain('const signable = leaseIsSignable(l) && hasTerms && !represented')
    expect(detail).toContain('data-testid="lease-represented"')
    const draft = read('app/landlord/leases/new/page.tsx')
    expect(draft).toContain('data-testid="lease-represented-note"')
    // the landlord named on the lease is the client; never typed over what the agent already wrote
    expect(draft).toContain("prev.landlord_legal_name.trim() ? prev : { ...prev, landlord_legal_name: name }")
    // the draft page does not promise a signing step it will refuse (walk-through, same day)
    expect(draft).toContain("repClient !== null ? (zh ? '保存草稿' : 'Save draft') : (zh ? '保存草稿 → 下一步发送签署'")
    expect(draft).toContain("'按安省法定标准租约（2229E）结构填写。保存的是草稿，打印或存成 PDF 后交给房东和租客签。'")
    expect(draft).toContain("repClient !== null ? (zh ? '租客邮箱（可选）' : 'Tenant email (optional)')")
  })
})

describe('the entry and the assistant follow the switch', () => {
  it('everyone else — and the anonymous preview — hears the older rule', () => {
    const closed = buildSystemPrompt('agent', '', [], wf)
    expect(closed).toContain(AGENT_PUBLISH_RULE)
    expect(closed).not.toContain(AGENT_PUBLISH_RULE_OPEN)
    const open = buildSystemPrompt('agent', '', [], wf, undefined, 'zh', null, null, { agentListings: true })
    expect(open).toContain(AGENT_PUBLISH_RULE_OPEN)
    expect(open).not.toContain(AGENT_PUBLISH_RULE)
    expect(buildSystemPrompt('landlord', '', [], wf, undefined, 'zh', null, null, { agentListings: true })).not.toContain(AGENT_PUBLISH_RULE_OPEN)
    // the turn route asks the database with the person's own session, never on an anonymous turn
    const route = read('app/api/agent/turn/route.ts')
    expect(route).toContain("role === 'agent' ? Promise.resolve(sbAuth.rpc('agent_listings_open'))")
    expect(route).toContain('agentListings, externalSources: extSources }')
  })

  it('the open rule drafts nothing, confirms nothing and says what happens to the lease', () => {
    expect(AGENT_PUBLISH_RULE_OPEN).toContain('draft_listing 一律填 null')
    expect(AGENT_PUBLISH_RULE_OPEN).toContain('「房东客户的房」')
    expect(AGENT_PUBLISH_RULE_OPEN).toContain('你不能替他确认')
    expect(AGENT_PUBLISH_RULE_OPEN).toContain('人工核验再上线')
    expect(AGENT_PUBLISH_RULE_OPEN).toContain('由房东本人签字')
    expect(AGENT_PUBLISH_RULE_OPEN).toContain('只支持安省')
    expect(AGENT_PUBLISH_RULE_OPEN).toContain('没说是谁的房就先问一句')
    for (const m of AGENT_PUBLISH_RULE_OPEN.matchAll(/\/[a-z][a-z/-]+/g)) {
      expect(splitPaths(m[0] + ' ').some((x) => typeof x !== 'string'), m[0]).toBe(true)
    }
    // the labels it quotes are the ones on the publish page
    const card = read('components/listings/Representation.tsx')
    expect(card).toContain("'我自己的房'")
    expect(card).toContain("'房东客户的房'")
  })

  it('the rail entry is renamed only after the database says the account is open', () => {
    const rail = read('components/workspace/rail.tsx')
    expect(rail).toContain("label: { zh: '自己的房源', en: 'My own rental' }")
    expect(rail).toContain("label: { zh: '挂牌房源', en: 'My listings' }")
    expect(rail).toContain("const open = useAgentListingsOpen(role === 'agent')")
    expect(rail).toContain("it.key === 'own-listing' ? { ...it, ...AGENT_LISTINGS_ITEM } : it")
    const hook = read('lib/agentListings/useOpen.ts')
    expect(hook).toContain('useState(false)')
    expect(hook).toContain('agentListingsOpen(supabase)')
    const door = read('app/landlord/become/page.tsx')
    expect(door).toContain('data-testid="become-represent"')
    expect(door).toContain('经纪不能代替房东使用房东工作台')
  })

  it('the agent’s own pages mark a client’s home, and the reviewer sees the declaration', () => {
    const dash = read('app/dashboard/page.tsx')
    expect(dash).toContain('data-testid="listing-represented-tag"')
    expect(dash).toContain('repProblemText(error.message, zh) ?? error.message')
    expect(read('app/landlord/applicants/[id]/page.tsx')).toContain('data-testid="applicant-represented-note"')
    const admin = read('app/admin/verify/page.tsx')
    expect(admin).toContain('data-testid="verify-representation"')
    expect(admin).toContain('Stayloop 没有看过这两份文件')
    expect(admin).toContain('data-testid="verify-representation-mismatch"')
  })
})
