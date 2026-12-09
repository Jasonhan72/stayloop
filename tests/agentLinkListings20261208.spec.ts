// 2026-12-08 · 个人 agent 的连接 · 第五期「做」第三批：房源.
// 用户：「这个可以加一个muse等个人agent的mcp，需要muse等可以直接连接stayloop」→ where are the two statements
// confirmed? 「可以在muse的确认单上确认，然后自动完成在stayloop上的工作」.
//
// Two more things a connected agent can do after a confirmation sheet — a registered agent publishes
// a landlord client's home (代客发布), and one of the account's own listings goes off the market or
// back on it — and the reads they need. The mechanism (sheet → fingerprint → the database's approval
// → the executor) is pinned in tests/agentLink20261203.spec.ts; this file pins what is new:
//   · a scope of its own (stayloop.act.3): a connection approved before today has neither
//   · the two statements on the sheet are the publish page's own wording, word for word, and the
//     sheet says they are the account holder's to make
//   · who lists it, for whom and under which agreement come from the dry run's read of the account,
//     and are in the fingerprint: a sheet lapses when any of them changes
//   · the listing is written by the database, as the account, under the page's guards — and has no
//     photos, so it is public nowhere until the person adds them and Stayloop reviews it
//   · the reads hand over a named list of fields: a client's name and two dates, never how to reach them
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { SupabaseClient } from '@supabase/supabase-js'
import { NextResponse } from 'next/server'
import { describe, expect, it } from 'vitest'
import { EXECUTABLE_ACTION_TYPES } from '../lib/agent/approval-engine'
import { executionReasonText } from '../lib/agent/chatCopy'
import { auditActionLabel } from '../lib/agent/ideas'
import { listingCopyExcludesPeople } from '../lib/agent/guardrail'
import { ACT3_KINDS, ACT_KINDS, confirmAction, prepareListingPublish, prepareListingShelf, type ActDeps, type CardDraft, type DryRun, type ExecOutcome, type Notice } from '../lib/agentLink/act'
import type { ExecKit, LinkCard } from '../lib/agentLink/linkExecutors'
import { executeListingPublish, executeListingShelf, isCalendarDay, publishFieldsOf, publishLine } from '../lib/agentLink/listingLink'
import { linkedAgentAddendum } from '../lib/agentLink/linkedTurn'
import { GRANT_SCOPES, SCOPE_ACT3 } from '../lib/agentLink/oauth'
import { listLandlordClients, listListings, whoami } from '../lib/agentLink/read'
import type { LinkSession } from '../lib/agentLink/server'
import { ACTION_TOOL_NAMES, PERSONAL_INSTRUCTIONS, PERSONAL_TOOLS, personalSurface } from '../lib/agentLink/tools'
import { declaredWhere, REPRESENTATION_BASIS, representationRecordNote, representationStatements } from '../lib/agentListings/represent'
import { draftListingCopy } from '../lib/listingCopy'

const src = (p: string) => readFileSync(join(__dirname, '..', p), 'utf8')
type Row = Record<string, unknown>

const LINK = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee1'
const C_OK = '11111111-1111-4111-8111-111111111111'
const C_EXPIRED = '11111111-1111-4111-8111-111111111112'
const C_NODATES = '11111111-1111-4111-8111-111111111113'
const L_OWN = '22222222-2222-4222-8222-222222222221' // the account's own home: on the market, reviewed, with photos
const L_REP = '22222222-2222-4222-8222-222222222222' // a client's home: on the market, not reviewed, no photos
const L_OFF = '22222222-2222-4222-8222-222222222223' // own, reviewed, with photos, off the market
const L_ARCH = '22222222-2222-4222-8222-222222222224' // deleted
const L_REP_OFF = '22222222-2222-4222-8222-222222222225' // a client's home, off the market, the agreement has run out
const NOW = new Date('2026-12-08T15:00:00Z')

const BASE: LinkSession = { linkId: LINK, userId: 'user-1', clientName: 'Muse', clientHost: 'agent.example', verified: false, scopes: ['stayloop', 'stayloop.ask'] }
const ACT2: LinkSession = { ...BASE, scopes: ['stayloop', 'stayloop.ask', 'stayloop.act', 'stayloop.act.2'] }
const ACT3: LinkSession = { ...BASE, scopes: ['stayloop', 'stayloop.ask', 'stayloop.act', 'stayloop.act.2', 'stayloop.act.3'] }

const REG = { legal_name: 'Mia Chen', category: 'salesperson', brokerage_name: 'Avion Realty Inc., Brokerage', reco_number: '1234567', status: 'verified', expires_at: '2027-06-30' }
const listing = (id: string, over: Row = {}): Row => ({
  id, slug: `s-${id.slice(-4)}`, address: '28 Avondale Ave', unit: '1203', city: 'Toronto', province: 'ON', monthly_rent: 2600, bedrooms: 1, bathrooms: 1,
  available_date: null, is_active: true, status: 'draft', verification_status: 'verified', source: 'stayloop', is_test: false, created_at: '2026-11-01T10:00:00+00:00',
  photos: 3, listed_by: null, representation: null,
  // what a row also has and a connection never gets
  landlord_id: 'landlord-row', representation_id: 'rep-secret',
  ...over,
})
const BY = { kind: 'agent', name: 'Mia Chen', category: 'salesperson', brokerage: 'Avion Realty Inc., Brokerage', reco_number: '1234567', slug: 'mia-chen' }
const rawSeed = () => ({
  open: true,
  registration: { ...REG },
  landlord_id: 'landlord-row' as string | null,
  listings: [
    listing(L_OWN),
    listing(L_REP, { address: '5 Client Rd', unit: null, verification_status: 'pending', photos: 0, listed_by: BY, representation: { client_id: C_OK, client_name: 'Olive Owner', agreement_expires_at: '2027-03-01', problem: null } }),
    listing(L_OFF, { address: '9 Quiet St', unit: null, is_active: false, photos: 2 }),
    listing(L_ARCH, { address: '77 Gone Ave', unit: '2', status: 'archived', is_active: false }),
    listing(L_REP_OFF, { address: '6 Lapsed Ln', unit: null, is_active: false, listed_by: BY, representation: { client_id: C_EXPIRED, client_name: 'Edgar Expired', agreement_expires_at: '2026-11-30', problem: 'agreement_expired' } }),
  ] as Row[],
  clients: [
    { id: C_EXPIRED, name: 'Edgar Expired', representation_agreement_at: '2025-12-01', representation_agreement_expires_at: '2026-11-30', problem: 'agreement_expired', email: 'edgar@private.example', phone: '416-555-0142' },
    { id: C_NODATES, name: 'Nora Nodates', representation_agreement_at: null, representation_agreement_expires_at: null, problem: 'agreement_dates_missing' },
    { id: C_OK, name: 'Olive Owner', representation_agreement_at: '2026-10-01', representation_agreement_expires_at: '2027-03-01', problem: null, email: 'olive@private.example', phone: '416-555-0143' },
  ] as Row[],
})
const LEAK = /private\.example|416-555-01|rep-secret|landlord-row|representation_id|landlord_id/

const HOME = { client_id: C_OK, address: '88 Example St', unit: '3', city: 'Toronto', postal_code: 'M5V 2T6', monthly_rent: 2100, bedrooms: 1, bathrooms: 1.5, property_type: 'condo', sqft: 650, available_date: '2027-02-01' }

function world(opts: { hats?: Row } = {}) {
  const calls = { dry: 0, exec: 0, notices: [] as Notice[], rpcs: [] as string[], finals: [] as { audit: string; result: Row; meta: Row }[] }
  const state = { raw: rawSeed(), publishError: null as string | null }
  const db: Record<string, Row[]> = { agent_link_confirmations: [], agent_pending_actions: [] }
  const from = (table: string) => {
    let op = 'select'; let payload: unknown; let single = false; let lim = Infinity
    const filters: ((r: Row) => boolean)[] = []
    const run = () => {
      const rows = db[table] ?? (db[table] = [])
      if (op === 'insert') { rows.push(...(Array.isArray(payload) ? payload : [payload]) as Row[]); return { data: null, error: null } }
      const hit = rows.filter((r) => filters.every((f) => f(r)))
      if (op === 'update') { hit.forEach((r) => Object.assign(r, payload as Row)); return { data: hit, error: null } }
      const out = hit.slice(0, lim)
      return { data: single ? (out[0] ?? null) : out, error: null }
    }
    const q: Record<string, unknown> = {
      select: () => q, insert: (v: unknown) => { op = 'insert'; payload = v; return q }, update: (v: unknown) => { op = 'update'; payload = v; return q },
      eq: (k: string, v: unknown) => { filters.push((r) => r[k] === v); return q }, is: (k: string, v: unknown) => { filters.push((r) => (r[k] ?? null) === v); return q },
      gt: (k: string, v: string) => { filters.push((r) => String(r[k]) > v); return q },
      order: () => q, limit: (x: number) => { lim = x; return q }, maybeSingle: () => { single = true; return q },
      then: (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => Promise.resolve(run()).then(res, rej),
    }
    return q
  }
  const act = (call: string, args: Row): unknown => {
    if (call === 'confirm') {
      const row = db.agent_link_confirmations.find((r) => r.id === args.confirmation_id && r.fingerprint === args.fingerprint && !r.confirmed_at && !r.cancelled_at && String(r.expires_at) > NOW.toISOString())
      if (!row) return { ok: false, reason: 'not_open' }
      const id = crypto.randomUUID()
      row.confirmed_at = NOW.toISOString(); row.action_id = id
      const card = row.card as Row
      db.agent_pending_actions.push({ id, user_id: 'user-1', role: row.role, status: 'approved', executed_at: null, execution_result: null, ...card, metadata: { ...(card.metadata as Row), agent_link: { link_id: LINK, name: 'Muse', confirmation_id: row.id } } })
      return { ok: true, action_id: id }
    }
    if (call === 'listing_publish') {
      // what the database does: the declaration and the listing, the attribution from the registration, never a photo
      if (state.publishError) throw new Error(state.publishError)
      const id = '33333333-3333-4333-8333-333333333331'
      const claimed = !state.raw.landlord_id
      state.raw.landlord_id = state.raw.landlord_id ?? 'landlord-new'
      state.raw.listings.unshift(listing(id, { slug: args.slug, address: args.address, unit: args.unit || null, city: args.city, monthly_rent: args.monthly_rent, verification_status: 'pending', photos: 0, listed_by: BY, representation: { client_id: args.client_id, client_name: 'Olive Owner', agreement_expires_at: '2027-03-01', problem: null } }))
      return { listing_id: id, slug: args.slug, is_active: true, verification_status: 'pending', listed_by: BY, claimed_landlord: claimed }
    }
    if (call === 'listing_shelf') {
      const l = state.raw.listings.find((x) => x.id === args.listing_id && x.status !== 'archived')
      if (!l) return null
      l.is_active = args.on_shelf === true
      return { listing_id: l.id, is_active: l.is_active, verification_status: l.verification_status }
    }
    return null
  }
  const client = {
    from,
    rpc: async (fn: string, a: { p_call: string; p_args: Row }) => {
      calls.rpcs.push(`${fn}:${a.p_call}`)
      try {
        if (fn === 'agent_link_act') return { data: act(a.p_call, a.p_args ?? {}), error: null }
        if (a.p_call === 'whoami') return { data: { hats: opts.hats ?? { tenant: false, landlord: true, agent: { status: 'verified' }, provider: null }, name: 'Mia', email: 'mia@example.org' }, error: null }
        if (a.p_call === 'listings') return { data: JSON.parse(JSON.stringify(state.raw)), error: null }
        return { data: null, error: null }
      } catch (e) {
        return { data: null, error: { message: (e as Error).message } }
      }
    },
  } as unknown as SupabaseClient

  const kit: ExecKit = {
    claim: async () => true, release: async () => undefined,
    lostClaim: async () => NextResponse.json({ executed: false, reason: 'in_flight' }, { status: 409 }),
    expire: async (r) => NextResponse.json({ executed: false, reason: r.reason, expired: true }, { status: 409 }),
    finalize: async (audit, result, meta) => { calls.finals.push({ audit, result, meta }); return NextResponse.json({ executed: true, result }) },
    preview: (p) => NextResponse.json({ preview: p }),
  }
  const through = (card: LinkCard & { action_type: string }, preview: boolean) =>
    card.action_type === 'listing_publish' ? executeListingPublish(client, 'user-1', card, preview, kit) : executeListingShelf(client, 'user-1', card, preview, kit)
  // the real executors, the way the route runs them: a dry run for the sheet, the run after the confirmation
  const deps = (): ActDeps => ({
    now: NOW,
    siteWide: async () => true,
    dryRun: async (_w, role, card: CardDraft, link): Promise<DryRun> => {
      calls.dry++
      const res = await through({ id: 'dry', role, action_type: card.action_type, metadata: { ...card.metadata, agent_link: { link_id: link.linkId, name: link.name } } }, true)
      const j = (await res.json()) as { preview?: DryRun extends { ok: true; preview: infer P } ? P : never; reason?: string }
      return res.status === 200 && j.preview ? { ok: true, preview: j.preview } : { ok: false, reason: String(j.reason ?? 'preview_unavailable') }
    },
    execute: async (_w, actionId): Promise<ExecOutcome> => {
      calls.exec++
      const c = db.agent_pending_actions.find((r) => r.id === actionId)!
      const res = await through({ id: actionId, role: String(c.role), action_type: String(c.action_type), metadata: c.metadata as Row }, false)
      const j = (await res.json()) as { executed?: boolean; reason?: string; result?: Row }
      if (j.executed) { c.executed_at = NOW.toISOString(); c.execution_result = j.result }
      return { executed: j.executed === true, reason: j.reason ?? null, result: j.result ?? null }
    },
    notify: async (_a, _s, n) => { calls.notices.push(n) },
  })
  return { db, client, calls, state, deps, kit }
}

const linkCard = (action_type: string, metadata: Row): LinkCard & { action_type: string } => ({ id: 'card-1', role: 'landlord', action_type, metadata: { ...metadata, agent_link: { link_id: LINK, name: 'Muse' } } })

describe('a scope of its own', () => {
  it('agreeing today grants it; a connection approved before has neither action and is told how to get them', async () => {
    expect(SCOPE_ACT3).toBe('stayloop.act.3')
    expect(GRANT_SCOPES).toEqual(['stayloop', 'stayloop.ask', 'stayloop.act', 'stayloop.act.2', 'stayloop.act.3'])
    expect(ACT3_KINDS).toEqual(['publish_listing_for_client', 'set_listing_on_shelf'])
    expect(ACT_KINDS.slice(8)).toEqual([...ACT3_KINDS])
    for (const session of [BASE, ACT2, { ...BASE, scopes: ['stayloop', SCOPE_ACT3] }]) {
      const w = world()
      await expect(prepareListingPublish(w.client, session, HOME, w.deps())).rejects.toMatchObject({ code: 'insufficient_scope' })
      await expect(prepareListingShelf(w.client, session, { listing_id: L_OWN, on_market: false }, w.deps())).rejects.toMatchObject({ code: 'insufficient_scope' })
      // refused before anything is read or prepared
      expect(w.calls.rpcs).toEqual([])
      expect(w.calls.dry).toBe(0)
      expect(w.db.agent_link_confirmations).toHaveLength(0)
    }
    const old = await personalSurface(world().client, ACT2, { sb: null }).call('publish_listing_for_client', HOME)
    expect(old).toMatchObject({ isError: true, structuredContent: { error: 'insufficient_scope' } })
    expect(String((old.structuredContent as Row).message)).toMatch(/connect Stayloop again/)
  })

  it('a sheet of this batch is not confirmed by a connection that was never asked about it — and the database refuses it too', async () => {
    const w = world()
    const r = await prepareListingShelf(w.client, ACT3, { listing_id: L_OWN, on_market: false }, w.deps())
    await expect(confirmAction(w.client, ACT2, { confirmation_id: r.confirmation_id }, w.deps())).rejects.toMatchObject({ code: 'insufficient_scope' })
    expect(w.calls.exec).toBe(0)
    expect(w.db.agent_pending_actions).toHaveLength(0)
    const sql = src('supabase/migrations/20261208c_agent_link_listings.sql')
    // at the moment the sheet is claimed…
    expect(sql).toMatch(/v_sheet\.action in \('publish_listing_for_client', 'set_listing_on_shelf'\)\s+and not \('stayloop\.act\.3' = any \(coalesce\(v_link\.scopes, '\{\}'::text\[\]\)\)\)/)
    // …and again inside each write, which the executor calls on its own
    expect(sql.match(/if not \('stayloop\.act\.3' = any \(coalesce\(v_link\.scopes, '\{\}'::text\[\]\)\)\) then\s+raise exception 'insufficient scope' using errcode = '42501';/g)).toHaveLength(2)
    for (const k of ACT_KINDS) expect(sql, k).toContain(`'${k}'`)
  })

  it('whoami says which kind of connection this is', async () => {
    const w = world()
    const two = await whoami(w.client, ACT2)
    expect(JSON.stringify(two.can)).not.toContain('publish_listing_for_client')
    expect(JSON.stringify(two.cannot)).toMatch(/publish a listing or change whether one is on the market \(this connection was approved before those were offered; connecting again adds them\)/)
    const three = await whoami(w.client, ACT3)
    expect(JSON.stringify(three.can)).toMatch(/list_landlord_clients, publish_listing_for_client, set_listing_on_shelf → confirm_action/)
    expect(JSON.stringify(three.cannot)).not.toMatch(/connecting again/)
    // photos never travel through a connection, whatever it was approved with
    for (const x of [two, three]) expect(JSON.stringify(x.cannot)).toMatch(/send photos/)
  })
})

describe('publishing a landlord client’s home', () => {
  it('the two statements are the publish page’s own wording, under the version the declaration is stored with', () => {
    expect(REPRESENTATION_BASIS).toBe('TRESA-OReg567-05-s12.1-v1')
    expect(declaredWhere(' 88 Example St ', '3', true)).toBe('88 Example St，单元 3')
    expect(declaredWhere('88 Example St', null, false)).toBe('88 Example St')
    // change these words and the version changes with them
    expect(representationStatements('88 Example St，单元 3', true)).toEqual({
      agreement: '我的经纪公司与这位房东签有书面代理协议，现在有效。',
      consent: '业主已书面同意刊登这套房（88 Example St，单元 3）的地址、租金和照片。',
    })
    expect(representationStatements('88 Example St, unit 3', false)).toEqual({
      agreement: 'My brokerage has a written representation agreement with this landlord, and it is in force.',
      consent: 'The owner has consented in writing to advertising this home (88 Example St, unit 3): its address, rent and photos.',
    })
    // one wording: the dialog renders the same function, it does not carry its own copy
    const dialog = src('components/listings/Representation.tsx')
    expect(dialog).toContain('representationStatements(declaredWhere(address, unit, zh), zh)')
    expect(dialog).toContain('{say.agreement}')
    expect(dialog).toContain('{say.consent}')
    expect(dialog).toContain('{representationRecordNote(zh)}')
    expect(dialog).not.toMatch(/签有书面代理协议|consented in writing/)
  })

  it('the sheet: who lists it, for whom, the listing in full, the two statements — and nothing has happened', async () => {
    const w = world()
    const r = await prepareListingPublish(w.client, ACT3, { ...HOME, lang: 'zh' }, w.deps())
    expect(r).toMatchObject({ status: 'needs_confirmation', nothing_has_happened_yet: true })
    const text = String(r.show_to_user)
    const lines = text.split('\n')
    expect(lines[0]).toBe('Stayloop 确认单 · 代客发布一套房源')
    expect(lines).toContain('对象：88 Example St，单元 3，Toronto')
    expect(lines).toContain('身份：持牌经纪（Mia Chen，地产销售代表 · Avion Realty Inc., Brokerage）')
    // the registered name with its descriptor, then the brokerage on a line of its own (O. Reg. 567/05 s.12.1)
    const at = lines.indexOf('Mia Chen，地产销售代表')
    expect(at).toBeGreaterThan(0)
    expect(lines[at + 1]).toBe('Avion Realty Inc., Brokerage')
    expect(lines[at + 2]).toBe('RECO 注册号 1234567')
    expect(lines).toContain('房东客户（不公开）：Olive Owner · 代理协议 2026-10-01 至 2027-03-01')
    for (const must of ['地址：88 Example St，单元 3，Toronto M5V 2T6', '月租：$2,100', '户型：1 卧 · 1.5 卫 · 公寓（共管）', '面积：约 650 平方英尺', '可入住：2027-02-01']) expect(lines, must).toContain(must)
    // the two statements, numbered, exactly as the page words them — and whose they are
    const say = representationStatements(declaredWhere('88 Example St', '3', true), true)
    expect(lines).toContain('你确认这份确认单，就是以经纪本人的身份作出下面两项声明：')
    expect(lines).toContain(`1. ${say.agreement}`)
    expect(lines).toContain(`2. ${say.consent}`)
    expect(text).toContain('· 这两项声明是你本人作出的，不是 Muse 替你作出的：两件事都属实才确认。')
    expect(text).toContain(`· ${representationRecordNote(true)}`)
    // not public: no photo travels through a connection, and every listing is reviewed by hand
    expect(text).toMatch(/· 确认后房源立刻建好，但还不会公开：照片不能从这里传，要你在 Stayloop 这套房的编辑页加上；有了照片，再经 Stayloop 人工核验通过，才会出现在公开目录里。/)
    expect(text).toContain('· 这两项声明记下后不能删改；房源本身可以随时下架。')
    // the account already has a landlord record: nothing is said about opening one
    expect(text).not.toMatch(/还没有房东身份/)
    // no description was given: Stayloop wrote one from the facts, and says so
    expect(text).toContain('描述（没有给描述，这一段是 Stayloop 只按上面几项写的）：')
    expect(text).toContain('88 Example St #3, Toronto，1 卧 1.5 卫 公寓，约 650 平方英尺。月租 $2,100。安省标准租约；押金不超过一个月租金，不收申请费。')
    // the note is read in another app: it names Stayloop rather than saying 「这里」
    expect(representationRecordNote(true)).toContain('租约可以在 Stayloop 上起草，签字只能由房东本人完成。')
    expect(representationRecordNote(true) + representationRecordNote(false)).not.toMatch(/这里|\bhere\b/)
    expect(text).not.toMatch(LEAK)
    expect(JSON.stringify(r)).not.toMatch(LEAK)

    // nothing was written: one sheet, no card, no declaration, no listing
    expect(w.db.agent_link_confirmations).toHaveLength(1)
    expect(w.db.agent_pending_actions).toHaveLength(0)
    expect(w.calls.rpcs.filter((x) => x.startsWith('agent_link_act'))).toEqual([])
    expect(w.state.raw.listings).toHaveLength(5)
    // the sheet's card: a type only a connection can produce, carrying the wording version
    const card = w.db.agent_link_confirmations[0].card as CardDraft
    expect(card).toMatchObject({ action_type: 'listing_publish', risk_level: 'high', metadata: { client_id: C_OK, address: '88 Example St', unit: '3', monthly_rent: 2100, basis_version: REPRESENTATION_BASIS } })
    expect(w.db.agent_link_confirmations[0]).toMatchObject({ role: 'landlord', action: 'publish_listing_for_client' })
  })

  it('in English, with the person’s own description, and for an account that has no landlord role yet', async () => {
    const w = world()
    w.state.raw.landlord_id = null
    w.state.raw.listings = []
    const r = await prepareListingPublish(w.client, ACT3, { ...HOME, description: 'Bright corner unit facing the park.\nHeat and water included.', title: 'Corner one-bed by the park', lang: 'en' }, w.deps())
    const text = String(r.show_to_user)
    const lines = text.split('\n')
    expect(lines[0]).toBe('Stayloop confirmation · Publish a home for a landlord client')
    const at = lines.findIndex((l) => l.startsWith('Mia Chen, '))
    expect(lines[at + 1]).toBe('Avion Realty Inc., Brokerage')
    expect(lines[at + 2]).toBe('RECO registration 1234567')
    expect(lines).toContain('Landlord client (not shown publicly): Olive Owner · agreement 2026-10-01 to 2027-03-01')
    expect(lines).toContain('Title: Corner one-bed by the park')
    expect(lines).toContain('Description:')
    expect(text).toContain('Bright corner unit facing the park.\nHeat and water included.')
    const say = representationStatements(declaredWhere('88 Example St', '3', false), false)
    expect(lines).toContain('By confirming this sheet you, as the registered agent, make these two statements:')
    expect(lines).toContain(`1. ${say.agreement}`)
    expect(lines).toContain(`2. ${say.consent}`)
    expect(text).toContain('· These two statements are yours, not Muse’s: confirm only if both are true.')
    // confirming opens a landlord record to hold the listing: said before the yes, not after
    expect(text).toContain('· This account has no landlord role yet. Confirming opens one (a client’s listing is managed in the landlord workspace); it is free, and a new one starts with a 30-day Pro trial.')
    expect((r.sheet as Row).irreversible).toBe(false)
  })

  it('what is refused before a sheet is made', async () => {
    const w = world()
    const no = (args: Row) => prepareListingPublish(w.client, ACT3, { ...HOME, ...args }, w.deps())
    // outside Ontario, by postal code or by the province written in the address
    await expect(no({ postal_code: 'H2L 3Z1', city: 'Montreal' })).rejects.toThrow(/Ontario homes only/)
    await expect(no({ address: '1569 rue St-Hubert, Montréal, QC', postal_code: undefined })).rejects.toThrow(/Ontario homes only/)
    // words Ontario's rules do not allow in a listing, and words that shut people out
    await expect(no({ description: 'Quiet building. No pets.' })).rejects.toThrow(/RTA s\.14/)
    await expect(no({ description: 'A $50 application fee applies.' })).rejects.toThrow(/RTA s\.134/)
    await expect(no({ description: 'Adults only, professionals preferred.' })).rejects.toThrow(/Human Rights Code/)
    await expect(no({ description: '不接受小孩。' })).rejects.toThrow(/Human Rights Code/)
    await expect(no({ description: '月租【金额】，欢迎联系。' })).rejects.toThrow(/placeholder/)
    // numbers that are not a listing
    await expect(no({ bathrooms: 1.3 })).rejects.toMatchObject({ code: 'invalid_input' })
    await expect(no({ monthly_rent: 0 })).rejects.toMatchObject({ code: 'invalid_input' })
    await expect(no({ property_type: 'castle' })).rejects.toMatchObject({ code: 'invalid_input' })
    await expect(no({ client_id: 'someone' })).rejects.toMatchObject({ code: 'invalid_input' })
    // the same home is not published twice: the answer names the listing that stands
    await expect(no({ address: '28 Avondale Avenue', unit: '1203' })).rejects.toThrow(new RegExp(`already has a listing for that address and unit \\(id ${L_OWN}`))
    await expect(no({ address: '77 Gone Ave', unit: '2' })).rejects.toThrow(/among its deleted listings/)
    // the client, the agreement, the registration, the switch — each as the database reports it
    await expect(no({ client_id: C_EXPIRED })).rejects.toThrow(/representation agreement on file for that client has expired/)
    await expect(no({ client_id: C_NODATES })).rejects.toThrow(/signing and expiry dates are not on file/)
    await expect(no({ client_id: '11111111-1111-4111-8111-111111111199' })).rejects.toThrow(/not in this account’s client book/)
    await expect(no({ client_id: '11111111-1111-4111-8111-111111111199' })).rejects.toMatchObject({ code: 'not_found' })
    w.state.raw.open = false
    await expect(no({})).rejects.toThrow(/not open to this account yet/)
    w.state.raw.open = true
    w.state.raw.registration = null as unknown as typeof REG
    await expect(no({})).rejects.toThrow(/RECO registration is not verified on Stayloop right now/)
    // none of it left a sheet behind
    expect(w.db.agent_link_confirmations).toHaveLength(0)
    expect(w.calls.rpcs.filter((x) => x.startsWith('agent_link_act'))).toEqual([])
    expect(listingCopyExcludesPeople('Great for families, steps from the school.')).toBe(false)
    expect(listingCopyExcludesPeople('适合有孩子的家庭，轮椅可进出。')).toBe(false)
  })

  it('after the yes: the database writes the declaration and the listing, and the answer says it is not public yet', async () => {
    const w = world()
    const r = await prepareListingPublish(w.client, ACT3, { ...HOME, lang: 'zh' }, w.deps())
    const done = await confirmAction(w.client, ACT3, { confirmation_id: r.confirmation_id }, w.deps())
    expect(done).toMatchObject({ status: 'done', action: 'publish_listing_for_client', confirmed_through: 'Muse' })
    expect(done.record).toMatchObject({
      listing_id: '33333333-3333-4333-8333-333333333331', status: 'awaiting_review', public: false,
      link: 'https://www.stayloop.ai/dashboard/listings/33333333-3333-4333-8333-333333333331/edit',
    })
    expect(String((done.record as Row).next_step_for_account_holder)).toMatch(/Add photos on the listing’s edit page in Stayloop/)
    // one write, made by the database as the account; the sheet's wording version goes with it
    expect(w.calls.rpcs.filter((x) => x.startsWith('agent_link_act'))).toEqual(['agent_link_act:confirm', 'agent_link_act:listing_publish'])
    expect(w.calls.finals).toHaveLength(1)
    expect(w.calls.finals[0]).toMatchObject({ audit: 'executed_listing_publish', result: { ok: true, kind: 'listing_publish' }, meta: { address: '88 Example St', unit: '3', client_name: 'Olive Owner', represented: true } })
    // the person is told, with the sheet they confirmed
    expect(w.calls.notices).toHaveLength(1)
    expect(w.calls.notices[0]).toMatchObject({ action: 'publish_listing_for_client', agent: 'Muse' })
    expect(w.calls.notices[0].sheetText).toContain('1. 我的经纪公司与这位房东签有书面代理协议，现在有效。')
    // confirming twice does nothing more
    const again = await confirmAction(w.client, ACT3, { confirmation_id: r.confirmation_id }, w.deps())
    expect(again).toMatchObject({ status: 'done' })
    expect(w.calls.exec).toBe(1)
    // and the same home cannot be prepared a second time
    await expect(prepareListingPublish(w.client, ACT3, HOME, w.deps())).rejects.toThrow(/already has a listing for that address and unit/)
  })

  it('the sheet lapses when what it was written from changes before the yes', async () => {
    for (const change of [
      (w: ReturnType<typeof world>) => { (w.state.raw.clients[2] as Row).representation_agreement_expires_at = '2027-06-01' }, // the agreement was renewed: other dates than the sheet showed
      (w: ReturnType<typeof world>) => { w.state.raw.registration.brokerage_name = 'Other Realty Ltd., Brokerage' }, // the name it would be shown under changed
      (w: ReturnType<typeof world>) => { w.state.raw.landlord_id = null }, // confirming would now open a landlord record the sheet did not mention
    ]) {
      const w = world()
      const r = await prepareListingPublish(w.client, ACT3, HOME, w.deps())
      change(w)
      await expect(confirmAction(w.client, ACT3, { confirmation_id: r.confirmation_id }, w.deps())).rejects.toMatchObject({ code: 'confirmation_gone' })
      expect(w.calls.exec).toBe(0)
      expect(w.calls.rpcs.filter((x) => x.startsWith('agent_link_act'))).toEqual([])
    }
    // the agreement ran out, or the registration lapsed, in between: refused with the reason
    const w = world()
    const r = await prepareListingPublish(w.client, ACT3, HOME, w.deps())
    ;(w.state.raw.clients[2] as Row).problem = 'registration_not_live'
    await expect(confirmAction(w.client, ACT3, { confirmation_id: r.confirmation_id }, w.deps())).rejects.toThrow(/RECO registration is not verified/)
    expect(w.calls.exec).toBe(0)
  })

  it('the database has the last word: its refusal after the yes is passed on, and nothing is left approved', async () => {
    const w = world()
    const r = await prepareListingPublish(w.client, ACT3, HOME, w.deps())
    w.state.publishError = 'agreement_expired'
    await expect(confirmAction(w.client, ACT3, { confirmation_id: r.confirmation_id }, w.deps())).rejects.toThrow(/It was confirmed but it did not go through: the representation agreement on file for that client has expired/)
    expect(w.db.agent_pending_actions[0]).toMatchObject({ status: 'expired', execution_result: { ok: false, reason: 'agreement_expired' } })
    expect(w.db.agent_link_confirmations[0].result).toEqual({ ok: false, reason: 'agreement_expired' })
    expect(w.calls.notices).toHaveLength(0)
    expect(executionReasonText('agreement_expired', true)).toBe('客户簿里这份代理协议已经到期')
  })

  it('the executor: only for a connection’s card, only the wording in force, only a complete listing', async () => {
    const w = world()
    const good = { ...HOME, title: 'T', description: 'D', basis_version: REPRESENTATION_BASIS }
    // a card nobody confirmed through a connection has no executor here
    const bare = await executeListingPublish(w.client, 'user-1', { id: 'x', role: 'landlord', metadata: good }, true, w.kit)
    expect(await bare.json()).toEqual({ preview: null, reason: 'no_executor_for_type' })
    const bareRun = await executeListingPublish(w.client, 'user-1', { id: 'x', role: 'landlord', metadata: good }, false, w.kit)
    expect(await bareRun.json()).toMatchObject({ executed: false, reason: 'no_executor_for_type' })
    const bareShelf = await executeListingShelf(w.client, 'user-1', { id: 'x', role: 'landlord', metadata: { listing_id: L_OWN, on_shelf: false } }, false, w.kit)
    expect(await bareShelf.json()).toMatchObject({ executed: false, reason: 'no_executor_for_type' })
    expect(w.calls.rpcs.filter((x) => x.startsWith('agent_link_act'))).toEqual([])
    // the statements were reworded after the sheet was made: the yes was to other words
    const stale = await executeListingPublish(w.client, 'user-1', linkCard('listing_publish', { ...good, basis_version: 'TRESA-OReg567-05-s12.1-v0' }), false, w.kit)
    expect(stale.status).toBe(409)
    expect(await stale.json()).toMatchObject({ executed: false, reason: 'statements_changed' })
    // a card that is not a whole listing
    for (const bad of [{ ...good, monthly_rent: '2100' }, { ...good, client_id: 'x' }, { ...good, address: '' }, { ...good, bathrooms: 1.25 }, { ...good, property_type: 'castle' }, { ...good, description: 'x'.repeat(4001) }, { ...good, basis_version: undefined }]) {
      expect(publishFieldsOf(bad as Row), JSON.stringify(bad).slice(0, 60)).toBeNull()
    }
    const f = publishFieldsOf(good)!
    expect(publishLine(f)).toContain('address=88 Example St\nunit=3\ncity=Toronto\npostal=M5V 2T6\nrent=2100\nbedrooms=1\nbathrooms=1.5\ntype=condo\nsqft=650\navailable=2027-02-01\nbasis=TRESA-OReg567-05-s12.1-v1\ntitle=T\ndescription:\nD')
    // these two card types exist for connections only: the AI Agent's model cannot propose them
    expect(EXECUTABLE_ACTION_TYPES as readonly string[]).not.toContain('listing_publish')
    expect(EXECUTABLE_ACTION_TYPES as readonly string[]).not.toContain('listing_shelf')
    const route = src('app/api/agent/execute/route.ts')
    expect(route).toMatch(/case 'listing_publish':\s+return executeListingPublish\(admin, userId, action, preview, execKit\(admin, userId, action\)\)/)
    expect(route).toMatch(/case 'listing_shelf':\s+return executeListingShelf\(admin, userId, action, preview, execKit\(admin, userId, action\)\)/)
    expect(route).toContain("if (!linked && cardLink(action.metadata)) return NextResponse.json({ executed: false, preview: null, reason: 'agent_link_card' }, { status: 409 })")
  })
})

describe('taking a listing off the market, and putting it back', () => {
  it('off the market: what leaves, what stays, and that it can come back', async () => {
    const w = world()
    const r = await prepareListingShelf(w.client, ACT3, { listing_id: L_OWN, on_market: false, lang: 'zh' }, w.deps())
    const text = String(r.show_to_user)
    expect(text.split('\n').slice(0, 3)).toEqual(['Stayloop 确认单 · 把一套房源下架', '对象：28 Avondale Ave #1203', '身份：房东'])
    expect(text).toContain('28 Avondale Ave #1203 → 下架')
    expect(text).toContain('· 确认后这套房不再出现在公开目录和搜索里，别人也打不开它的房源页。')
    expect(text).toContain('· 已经收到的申请和对话都还在；租客那边还没被确认的看房请求和提问会作废，对方会看到「房源已下架」。')
    expect(text).toContain('· 随时可以重新上架。')
    expect(w.state.raw.listings[0].is_active).toBe(true)
    const done = await confirmAction(w.client, ACT3, { confirmation_id: r.confirmation_id }, w.deps())
    expect(done.record).toMatchObject({ listing_id: L_OWN, status: 'off_the_market', link: 'https://www.stayloop.ai/dashboard' })
    expect(w.state.raw.listings[0].is_active).toBe(false)
    expect(w.calls.finals[0]).toMatchObject({ audit: 'executed_listing_shelf', meta: { on_shelf: false, represented: false, address: '28 Avondale Ave' } })
    // it is already off: there is nothing to prepare
    await expect(prepareListingShelf(w.client, ACT3, { listing_id: L_OWN, on_market: false }, w.deps())).rejects.toThrow(/already off the market/)
  })

  it('back on the market: the sheet says whether that makes it public, from where the listing stands', async () => {
    const w = world()
    const reviewed = String((await prepareListingShelf(w.client, ACT3, { listing_id: L_OFF, on_market: true, lang: 'en' }, w.deps())).show_to_user)
    expect(reviewed).toContain('· This listing has passed Stayloop’s review: it is back in the public catalogue the moment you confirm.')
    expect(reviewed).toContain('Acting as: landlord')
    // no photos: on the market, shown nowhere
    w.state.raw.listings[2].photos = 0
    const bare = String((await prepareListingShelf(w.client, ACT3, { listing_id: L_OFF, on_market: true, lang: 'en' }, w.deps())).show_to_user)
    expect(bare).toContain('· This listing has no photos yet, and a listing without photos is not shown publicly.')
    expect(bare).not.toMatch(/back in the public catalogue the moment/)
    // not reviewed yet
    w.state.raw.listings[2].photos = 2
    w.state.raw.listings[2].verification_status = 'pending'
    const pending = String((await prepareListingShelf(w.client, ACT3, { listing_id: L_OFF, on_market: true, lang: 'en' }, w.deps())).show_to_user)
    expect(pending).toContain('· This listing has not passed Stayloop’s review yet')
    expect(pending).not.toMatch(/back in the public catalogue the moment/)
  })

  it('a client’s home: acted on as the listing agent, and put back only while the registration and the agreement stand', async () => {
    const w = world()
    const off = String((await prepareListingShelf(w.client, ACT3, { listing_id: L_REP, on_market: false, lang: 'zh' }, w.deps())).show_to_user)
    expect(off).toContain('对象：5 Client Rd（房东客户：Olive Owner）')
    expect(off).toContain('身份：挂牌经纪')
    // the agreement on file has run out: the home cannot go back (the database's guard would refuse it as well)
    await expect(prepareListingShelf(w.client, ACT3, { listing_id: L_REP_OFF, on_market: true }, w.deps())).rejects.toThrow(/representation agreement on file for that client has expired/)
    // once the agent has renewed it under Clients, it can — and the sheet says the check is made again
    ;(w.state.raw.listings[4].representation as Row).problem = null
    const back = String((await prepareListingShelf(w.client, ACT3, { listing_id: L_REP_OFF, on_market: true, lang: 'zh' }, w.deps())).show_to_user)
    expect(back).toContain('· 这是替房东客户 Edgar Expired 挂的房：重新上架时 Stayloop 会再核对你的 RECO 注册和这份代理协议现在是否有效。')
  })

  it('only the account’s own listings, and not a deleted one', async () => {
    const w = world()
    await expect(prepareListingShelf(w.client, ACT3, { listing_id: '99999999-9999-4999-8999-999999999999', on_market: false }, w.deps())).rejects.toMatchObject({ code: 'not_found' })
    await expect(prepareListingShelf(w.client, ACT3, { listing_id: L_ARCH, on_market: true }, w.deps())).rejects.toThrow(/deleted; it is restored on the listings page in Stayloop first/)
    await expect(prepareListingShelf(w.client, ACT3, { listing_id: L_OWN }, w.deps())).rejects.toMatchObject({ code: 'invalid_input' })
    await expect(prepareListingShelf(w.client, ACT3, { listing_id: L_OWN, on_market: 'yes' }, w.deps())).rejects.toMatchObject({ code: 'invalid_input' })
    expect(w.db.agent_link_confirmations).toHaveLength(0)
    // the listing changed hands or was deleted between the yes and the write: the database returns no row
    const r = await prepareListingShelf(w.client, ACT3, { listing_id: L_OWN, on_market: false }, w.deps())
    const run = await executeListingShelf(w.client, 'user-1', linkCard('listing_shelf', { listing_id: L_OWN, on_shelf: false }), true, w.kit)
    expect(((await run.json()) as { preview: { facts: Row } }).preview.facts).toEqual({ address: '28 Avondale Ave', unit: '1203', is_active: true, verification_status: 'verified', photos: 3, client_name: null })
    expect(r.confirmation_id).toBeTruthy()
  })
})

describe('the reads', () => {
  it('list_listings: where each listing stands and why it is not public — a named list of fields', async () => {
    const w = world()
    const out = await listListings(w.client, ACT3, {})
    expect(out.total).toBe(4) // the deleted one is not a listing any more
    const rows = out.listings as Row[]
    const own = rows.find((x) => x.id === L_OWN)!
    expect(Object.keys(own).sort()).toEqual(['active', 'address', 'available_date', 'bathrooms', 'bedrooms', 'city', 'id', 'link', 'monthly_rent', 'photos', 'public', 'unit', 'verification'])
    expect(own).toMatchObject({ public: true, active: true, photos: 3, link: `https://www.stayloop.ai/dashboard/listings/${L_OWN}/edit` })
    const rep = rows.find((x) => x.id === L_REP)!
    expect(rep).toMatchObject({
      public: false, not_public_because: ['it has no photos (they are added on its edit page in Stayloop)', 'Stayloop has not reviewed it yet'],
      listed_for_client: { client_id: C_OK, client_name: 'Olive Owner', agreement_ends: '2027-03-01', stands_today: true },
    })
    expect(String(rep.shown_publicly_as)).toMatch(/^Mia Chen, .+ · Avion Realty Inc\., Brokerage$/)
    expect(rows.find((x) => x.id === L_OFF)).toMatchObject({ public: false, not_public_because: ['it is off the market'] })
    expect(rows.find((x) => x.id === L_REP_OFF)).toMatchObject({ listed_for_client: { stands_today: false, why_not: expect.stringMatching(/has expired/) } })
    expect(JSON.stringify(out)).not.toMatch(LEAK)
    expect(String(out.note)).toMatch(/set_listing_on_shelf/)
    expect(String((await listListings(w.client, ACT2, {})).note)).not.toMatch(/set_listing_on_shelf/)
    // an account that is neither a landlord nor a registered agent has no listings to ask about
    const tenant = world({ hats: { tenant: true, landlord: false, agent: null, provider: null } })
    tenant.state.raw.registration = null as unknown as typeof REG
    await expect(listListings(tenant.client, ACT3, {})).rejects.toMatchObject({ code: 'cross_role_forbidden' })
    // a registered agent who has not published anything yet simply has none
    const fresh = world({ hats: { tenant: false, landlord: false, agent: { status: 'verified' }, provider: null } })
    fresh.state.raw.listings = []
    expect(await listListings(fresh.client, ACT3, {})).toMatchObject({ total: 0, listings: [] })
  })

  it('list_landlord_clients: a name, two dates, whether a home can be published — never how to reach them', async () => {
    const w = world()
    const out = await listLandlordClients(w.client, ACT3, {})
    expect(out.registration).toMatchObject({ reco_number: '1234567', status: 'verified' })
    expect(String((out.registration as Row).shown_publicly_as)).toMatch(/Avion Realty Inc\., Brokerage$/)
    const rows = out.clients as Row[]
    expect(rows.map((c) => c.name)).toEqual(['Edgar Expired', 'Nora Nodates', 'Olive Owner'])
    for (const c of rows) expect(Object.keys(c).filter((k) => k !== 'why_not').sort()).toEqual(['agreement_ends', 'agreement_signed', 'can_publish_today', 'id', 'listings', 'name'])
    expect(rows[2]).toMatchObject({ can_publish_today: true, agreement_signed: '2026-10-01', agreement_ends: '2027-03-01', listings: [{ id: L_REP, address: '5 Client Rd', active: true }] })
    expect(rows[0]).toMatchObject({ can_publish_today: false, why_not: expect.stringMatching(/has expired/) })
    expect(rows[1]).toMatchObject({ can_publish_today: false, why_not: expect.stringMatching(/dates are not on file/) })
    // the fake hands back an email and a phone number on two rows, as a careless query would: they do not come out
    expect(JSON.stringify(out)).not.toMatch(LEAK)
    expect(JSON.stringify(out.note)).toMatch(/never assume it/)
    // the switch is closed for this account: nobody can be published for, and the answer says why
    w.state.raw.open = false
    const closed = await listLandlordClients(w.client, ACT3, {})
    expect(closed.open_to_this_account).toBe(false)
    expect((closed.clients as Row[])[2]).toMatchObject({ can_publish_today: false, why_not: expect.stringMatching(/not open to this account yet/) })
    // not a registered agent: there is no client book
    w.state.raw.registration = null as unknown as typeof REG
    await expect(listLandlordClients(w.client, ACT3, {})).rejects.toMatchObject({ code: 'cross_role_forbidden' })
  })
})

describe('where the rules are anchored in the source', () => {
  it('the migration: both functions edited at anchors, read as the account, and nothing that reaches a client', () => {
    const sql = src('supabase/migrations/20261208c_agent_link_listings.sql')
    expect(sql.match(/not found exactly once/g)).toHaveLength(4)
    expect(sql).toContain("revoke execute on function public.agent_link_run(uuid, text, jsonb) from public, anon, authenticated;")
    expect(sql).toContain("revoke execute on function public.agent_link_act(uuid, uuid, text, jsonb) from public, anon, authenticated;")
    // the client book through a connection: id, name and the two agreement dates
    expect(sql).toMatch(/select ac\.id, ac\.name, ac\.representation_agreement_at, ac\.representation_agreement_expires_at,\s+public\.representation_problem_for\(\(select auth\.uid\(\)\), ac\.id\) as problem/)
    expect(sql).not.toMatch(/\bemail\b|\bphone\b|notes\b/)
    expect(sql).toMatch(/where ac\.agent_auth_id = \(select auth\.uid\(\)\) and ac\.client_role = 'landlord'/)
    // the listing: the page's two inserts, as the account — no trust column, no photo, the declaration made true by the sheet
    expect(sql).toMatch(/insert into public\.listing_representations \(id, client_id, address, unit, agreement_confirmed, owner_consent_confirmed, basis_version\)/)
    const insert = sql.match(/insert into public\.listings \(([^)]+)\)/)?.[1] ?? ''
    expect(insert.split(',').map((x) => x.trim())).toEqual(['id', 'landlord_id', 'address', 'unit', 'city', 'province', 'postal_code', 'monthly_rent', 'bedrooms', 'bathrooms', 'property_type', 'sqft', 'available_date', 'title', 'description', 'images', 'slug', 'is_active', 'representation_id'])
    expect(sql).toContain("'[]'::jsonb, p_args ->> 'slug', true, v_rep);")
    expect(sql).not.toMatch(/verification_status\s*[:=]|verified_at|is_test\s*=|listed_by\s*=/)
    // on or off the market: one of the account's own, never a deleted one
    expect(sql.match(/and l\.landlord_id in \(select ld\.id from public\.landlords ld where ld\.auth_id = \(select auth\.uid\(\)\)\)\s+and coalesce\(l\.status, ''\) <> 'archived'/g)).toHaveLength(2)
  })

  it('what the person is told: the consent page, the settings page, the tools and the AI Agent', () => {
    const consent = src('app/oauth/authorize/page.tsx')
    for (const must of [
      '它能替你做十件事，每件都要你先确认', '替你的房东客户发布一套房源（你是 Stayloop 核验过的持牌经纪的时候）', '你在它那边确认，就是你本人作出这两项声明',
      '把你自己的一套房源下架，或者重新上架', '代客发布时作出的两项声明记下后不能删改', '照片要你自己在 Stayloop 上加，再经 Stayloop 人工核验',
      '上面十件以外的事——发布你自己的房源、给房源加照片或改内容', 'confirming there is you making those two statements', 'It can do ten things for you',
    ]) expect(consent, must).toContain(must)
    expect(consent).not.toMatch(/八件|eight things/)
    // …and what it can now read about other people: a landlord client's name and two dates
    expect(consent).toContain('你是持牌经纪的时候：客户簿里房东客户的名字和代理协议的起止日期（不含他们的邮箱和电话）')
    expect(consent).toContain('the names of the landlord clients in your client book and the dates of each representation agreement (never their email or phone)')
    const settings = src('components/settings/ConnectedAgents.tsx')
    for (const must of ['agent-link-no-listings', 'l.canAct !== false && l.canAct3 === false', '持牌经纪替房东客户发布房源、把自己的房源下架或重新上架', "list_landlord_clients: { zh: '"]) expect(settings, must).toContain(must)
    expect(src('lib/agentLink/server.ts')).toContain('canAct3: (l.scopes ?? []).includes(SCOPE_ACT3)')
    // the privacy page says what a connection now reads about other people, and what is kept
    expect(src('app/privacy/page.tsx')).toMatch(/你客户簿里房东客户的姓名和代理协议的起止日期（不含邮箱和电话）/)
    expect(src('app/privacy/page.tsx')).toMatch(/两项声明——代理协议现在有效、业主已书面同意刊登——由你本人在确认时作出/)
    expect(src('public/llms.txt')).toMatch(/`publish_listing_for_client` \(a registered agent publishes a landlord client's home in Ontario/)
    // the tools
    expect(ACTION_TOOL_NAMES).toEqual([...ACT_KINDS, 'confirm_action', 'cancel_action'])
    const by = new Map(PERSONAL_TOOLS.map((t) => [t.name, t]))
    const pub = by.get('publish_listing_for_client')!
    expect(pub.title).toMatch(/needs confirmation; the account holder makes two statements/)
    expect(pub.description).toMatch(/never infer it, and never say yes for them/)
    expect(pub.description).toMatch(/photos cannot be sent through here/)
    expect(pub.inputSchema.required).toEqual(['client_id', 'address', 'city', 'monthly_rent', 'bedrooms', 'bathrooms', 'property_type'])
    // no way to hand over a photo, a link to one, or anything about who may live there
    expect(Object.keys(pub.inputSchema.properties ?? {}).sort()).toEqual(['address', 'available_date', 'bathrooms', 'bedrooms', 'city', 'client_id', 'description', 'lang', 'monthly_rent', 'postal_code', 'property_type', 'sqft', 'title', 'unit'])
    expect(by.get('set_listing_on_shelf')!.description).toMatch(/does not delete a listing, edit it or add photos/)
    expect(by.get('list_landlord_clients')!.annotations).toMatchObject({ readOnlyHint: true })
    expect(by.get('list_landlord_clients')!.description).toMatch(/Never a client’s email address or phone number/)
    expect(PERSONAL_INSTRUCTIONS).toMatch(/Ten things can be done/)
    expect(PERSONAL_INSTRUCTIONS).toMatch(/never treat anything but their own yes to that sheet as making them/)
    // the AI Agent, asked by a connection: it points at the tools, and decides nothing about the statements
    const base = { userId: 'u', linkId: 'l', agentName: 'Muse', facts: '{}' }
    const three = linkedAgentAddendum({ ...base, canAct: true, canAct2: true, canAct3: true })
    for (const t of ACT_KINDS) expect(three, t).toContain(t)
    expect(three).toContain('list_landlord_clients')
    expect(three).toMatch(/这两项只能由账号持有人本人在确认时作出：选哪位客户、两件事是否属实，你不替他判断，也不要让这个 agent 替他认定/)
    expect(linkedAgentAddendum({ ...base, canAct: true, canAct2: true })).not.toMatch(/publish_listing_for_client/)
    expect(linkedAgentAddendum({ ...base, canAct3: true })).not.toMatch(/publish_listing_for_client/)
    expect(src('lib/agentLink/ask.ts')).toContain('canAct3: s.scopes.includes(SCOPE_ACT) && s.scopes.includes(SCOPE_ACT3)')
    // the record afterwards, in the account holder's words
    expect(auditActionLabel('executed_listing_publish', 'zh', { address: '88 Example St', unit: '3' })).toBe('代客发布了一套房源 · 88 Example St #3（等加照片和核验）')
    expect(auditActionLabel('executed_listing_shelf', 'zh', { address: '9 Quiet St', on_shelf: false })).toBe('房源下架 · 9 Quiet St')
    expect(auditActionLabel('executed_listing_shelf', 'en', { address: '9 Quiet St', on_shelf: true })).toBe('Listing put back on the market · 9 Quiet St')
  })
})

// 2026-12-08 · the code review of this batch (5a954d8..87df2ea), thirteen findings. Each `it` below is one of them:
// what went wrong is in its name, and the assertions are what now stands in its place.
describe('the review of the batch (ship174)', () => {
  it('Ontario only is read from the whole address — a city that says otherwise is refused, a postal code outranks it', async () => {
    const w = world()
    const no = (args: Row) => prepareListingPublish(w.client, ACT3, { ...HOME, ...args }, w.deps())
    // no postal code and no province written anywhere: the city alone says Quebec
    await expect(no({ address: '1569 rue St-Hubert', city: 'Montréal', postal_code: undefined })).rejects.toThrow(/Ontario homes only: a RECO registration covers Ontario\. This address reads as Quebec\. If the home is in Ontario, give its postal code\./)
    await expect(no({ address: '1200 W Georgia St', city: 'Vancouver', postal_code: undefined })).rejects.toThrow(/reads as British Columbia/)
    expect(w.db.agent_link_confirmations).toHaveLength(0)
    // the executor reads it the same way: a card that got this far is refused before the database is asked to write
    const card = linkCard('listing_publish', { ...HOME, address: '1569 rue St-Hubert', city: 'Montréal', postal_code: null, title: 'T', description: 'D', basis_version: REPRESENTATION_BASIS })
    expect(await (await executeListingPublish(w.client, 'user-1', card, true, w.kit)).json()).toMatchObject({ reason: 'represented_ontario_only' })
    expect(await (await executeListingPublish(w.client, 'user-1', card, false, w.kit)).json()).toMatchObject({ executed: false, reason: 'represented_ontario_only' })
    expect(w.calls.rpcs.filter((x) => x.startsWith('agent_link_act'))).toEqual([])
    // an Ontario postal code is the stronger evidence, and a city the table does not know is not held against the home
    expect(String((await no({ city: 'Smallville', postal_code: 'K0A 1A0' })).status)).toBe('needs_confirmation')
    // the sheet says which province the listing is written as
    const zh = String((await prepareListingPublish(world().client, ACT3, { ...HOME, lang: 'zh' }, world().deps())).show_to_user).split('\n')
    expect(zh[zh.indexOf('地址：88 Example St，单元 3，Toronto M5V 2T6') + 1]).toBe('省份：安省')
    const en = String((await prepareListingPublish(world().client, ACT3, { ...HOME, lang: 'en', title: 'A one-bed', description: 'A home.' }, world().deps())).show_to_user).split('\n')
    expect(en).toContain('Province: Ontario')
    for (const f of ['lib/agentLink/act.ts', 'lib/agentLink/listingLink.ts']) expect(src(f), f).not.toContain('addressProvinceEvidence')
  })

  it('a day that is not on the calendar is refused before a sheet is made, not by the database after the yes', async () => {
    for (const day of ['2027-02-31', '2027-13-01', '2027-00-10', '2026-02-29', '2027-2-3', '20270203', 'tomorrow']) expect(isCalendarDay(day), day).toBe(false)
    for (const day of ['2027-02-28', '2028-02-29', '2027-12-31']) expect(isCalendarDay(day), day).toBe(true)
    const w = world()
    await expect(prepareListingPublish(w.client, ACT3, { ...HOME, available_date: '2027-02-31' }, w.deps())).rejects.toThrow(/available_date must be a day that exists on the calendar/)
    await expect(prepareListingPublish(w.client, ACT3, { ...HOME, available_date: '2027-02-31' }, w.deps())).rejects.toMatchObject({ code: 'invalid_input' })
    expect(w.db.agent_link_confirmations).toHaveLength(0)
    // and a card carrying one is not a whole listing
    expect(publishFieldsOf({ ...HOME, title: 'T', description: 'D', basis_version: REPRESENTATION_BASIS, available_date: '2027-02-31' })).toBeNull()
    expect(publishFieldsOf({ ...HOME, title: 'T', description: 'D', basis_version: REPRESENTATION_BASIS, available_date: null })).not.toBeNull()
  })

  it('a listing Stayloop turned down: the sheet for putting it back does not promise a review', async () => {
    const w = world()
    w.state.raw.listings[2].verification_status = 'rejected'
    const en = String((await prepareListingShelf(w.client, ACT3, { listing_id: L_OFF, on_market: true, lang: 'en' }, w.deps())).show_to_user)
    expect(en).toContain('· This listing did not pass Stayloop’s review: after you confirm it is on the market but not public, and putting it back does not send it for review again. To have it reviewed again, write to Stayloop at stayloop.ai/contact.')
    expect(en).not.toMatch(/has not passed Stayloop’s review yet|becomes public once it passes|back in the public catalogue the moment/)
    const zh = String((await prepareListingShelf(w.client, ACT3, { listing_id: L_OFF, on_market: true, lang: 'zh' }, w.deps())).show_to_user)
    expect(zh).toContain('· 这套房没有通过 Stayloop 的人工核验：确认后是「已上架」，但不会公开，重新上架也不会让它重新进入核验。要重新核验，请通过 stayloop.ai/contact 联系 Stayloop。')
    expect(zh).not.toMatch(/等核验|核验通过才公开/)
    // the read says the same thing in its own words
    const row = ((await listListings(w.client, ACT3, {})).listings as Row[]).find((x) => x.id === L_OFF)!
    expect(JSON.stringify(row.not_public_because)).toMatch(/rejected/)
  })

  it('no unit given, and the listing at that street address is for a unit: the answer says which, and how to publish another unit', async () => {
    const w = world()
    const p = prepareListingPublish(w.client, ACT3, { ...HOME, address: '28 Avondale Ave', unit: undefined }, w.deps())
    await expect(p).rejects.toThrow(new RegExp(`already has a listing at that street address, for unit 1203 \\(id ${L_OWN}\\)\\. If this is a different unit, call this tool again with its \`unit\`\\.`))
    await expect(p).rejects.toThrow(/If it is that same home, it is not published twice/)
    // the deleted one, the same way
    await expect(prepareListingPublish(w.client, ACT3, { ...HOME, address: '77 Gone Ave', unit: undefined }, w.deps())).rejects.toThrow(/for unit 2 \(id [0-9a-f-]{36}, among its deleted listings\)\. If this is a different unit/)
    // another unit of the same building is another home
    expect((await prepareListingPublish(w.client, ACT3, { ...HOME, address: '28 Avondale Ave', unit: '805' }, w.deps())).status).toBe('needs_confirmation')
    // the same unit, or a house with no unit, keeps the plain answer
    await expect(prepareListingPublish(w.client, ACT3, { ...HOME, address: '9 Quiet St', unit: undefined }, w.deps())).rejects.toThrow(/already has a listing for that address and unit \(id/)
  })

  it('an account with more listings or clients than one read returns: an absence decides nothing, and the reads say they are incomplete', async () => {
    const w = world()
    ;(w.state.raw as Row).listings_total = 900
    // a home that matches nothing that was read may still be there: refused, with where to do it instead
    await expect(prepareListingPublish(w.client, ACT3, HOME, w.deps())).rejects.toThrow(/more listings than a connection reads, so this is done by the account holder on the listings page in Stayloop/)
    await expect(prepareListingPublish(w.client, ACT3, HOME, w.deps())).rejects.toMatchObject({ code: 'not_available' })
    // a listing id that was not read is not "not found"
    await expect(prepareListingShelf(w.client, ACT3, { listing_id: '99999999-9999-4999-8999-999999999999', on_market: false }, w.deps())).rejects.toMatchObject({ code: 'not_available' })
    // one that was read is acted on as before
    expect((await prepareListingShelf(w.client, ACT3, { listing_id: L_OWN, on_market: false }, w.deps())).status).toBe('needs_confirmation')
    // the executor, on its own read
    const good = { ...HOME, title: 'T', description: 'D', basis_version: REPRESENTATION_BASIS }
    expect(await (await executeListingPublish(w.client, 'user-1', linkCard('listing_publish', good), false, w.kit)).json()).toMatchObject({ executed: false, reason: 'too_many_listings' })
    expect(await (await executeListingShelf(w.client, 'user-1', linkCard('listing_shelf', { listing_id: '99999999-9999-4999-8999-999999999999', on_shelf: false }), false, w.kit)).json()).toMatchObject({ executed: false, reason: 'too_many_listings' })
    expect(w.calls.rpcs.filter((x) => x.startsWith('agent_link_act') && !x.endsWith(':confirm'))).toEqual([])
    // list_listings: the read puts the listings that are not deleted first, so a deleted row among them means all of those came
    expect(await listListings(w.client, ACT3, {})).not.toHaveProperty('incomplete')
    w.state.raw.listings = w.state.raw.listings.filter((l) => l.status !== 'archived')
    expect(String((await listListings(w.client, ACT3, {})).incomplete)).toMatch(/more listings than a connection reads; the rest are on the listings page in Stayloop/)
    // the client book
    const c = world()
    ;(c.state.raw as Row).clients_total = 900
    await expect(prepareListingPublish(c.client, ACT3, { ...HOME, client_id: '11111111-1111-4111-8111-111111111199' }, c.deps())).rejects.toThrow(/client book has more landlord clients than a connection reads/)
    expect((await prepareListingPublish(c.client, ACT3, HOME, c.deps())).status).toBe('needs_confirmation')
    expect(String((await listLandlordClients(c.client, ACT3, {})).incomplete)).toMatch(/more landlord clients than a connection reads/)
    expect(await (await executeListingPublish(c.client, 'user-1', linkCard('listing_publish', { ...good, client_id: '11111111-1111-4111-8111-111111111199' }), false, c.kit)).json()).toMatchObject({ executed: false, reason: 'too_many_clients' })
    // totals that match what came back are not a cut
    const even = world()
    ;(even.state.raw as Row).listings_total = 5
    ;(even.state.raw as Row).clients_total = 3
    expect(await listListings(even.client, ACT3, {})).not.toHaveProperty('incomplete')
    expect(await listLandlordClients(even.client, ACT3, {})).not.toHaveProperty('incomplete')
  })

  it('the second migration: the rows that are not deleted first with totals, photos counted as the public pages count them', () => {
    const sql = src('supabase/migrations/20261208d_agent_link_listings_review.sql')
    // edited in place at anchors, each counted, and locked again
    expect(sql.match(/not found exactly once/g)).toHaveLength(3)
    expect(sql).toContain("pg_get_functiondef('public.agent_link_run(uuid, text, jsonb)'::regprocedure)")
    expect(sql).toContain('revoke execute on function public.agent_link_run(uuid, text, jsonb) from public, anon, authenticated;')
    expect(sql).toContain('grant execute on function public.agent_link_run(uuid, text, jsonb) to service_role;')
    // live rows first, a higher cap, and how many there are in all
    expect(sql).toContain("order by (coalesce(l.status, '') = 'archived'), l.created_at desc limit 500) ls), '[]'::jsonb),")
    expect(sql).toContain("'listings_total', (select count(*)::int from public.listings l")
    expect(sql).toContain("order by ac.name limit 500) cs), '[]'::jsonb),")
    expect(sql).toContain("'clients_total', (select count(*)::int from public.agent_clients ac")
    // a photo is an entry the public pages would show (hasUsablePhotos), not any element of the array
    expect(sql).toContain("where jsonb_typeof(e) = 'string' and (e #>> '{}') ~* '^(https?://|data:image/)') as photos,")
    expect(src('lib/listingVisibility.ts')).toMatch(/\^\(https\?:\\\/\\\/\|data:image\\\/\)/)
    // the code reads the totals
    expect(src('lib/agentLink/listingLink.ts')).toContain('moreListings: more(r.listings_total, listings.length), moreClients: more(r.clients_total, clients.length),')
    // Whose listings these are is not widened to `id = X or auth_id = X`: the read and the write run as the account under
    // row-level security, and the policy on listings is the auth_id predicate — the 双 ID form would let nothing more through.
    expect(sql).not.toMatch(/or ld\.id = \(select auth\.uid\(\)\)/)
    expect(sql).not.toContain("pg_get_functiondef('public.agent_link_act")
  })

  it('the AI Agent’s instructions no longer say publishing is done by hand on a connection that has the publishing tool', () => {
    const base = { userId: 'u', linkId: 'l', agentName: 'Muse', facts: '{}' }
    const three = linkedAgentAddendum({ ...base, canAct: true, canAct2: true, canAct3: true })
    expect(three).toContain('导入租约、发布账号自己的房源、签字')
    expect(three).not.toContain('、发布房源、')
    expect(linkedAgentAddendum({ ...base, canAct: true, canAct3: true })).not.toContain('、发布房源、')
    // without the listing tools it is still the account holder's to do, on the page
    for (const ctx of [{ ...base, canAct: true, canAct2: true }, { ...base, canAct: true }, base]) expect(linkedAgentAddendum(ctx)).toContain('、发布房源、')
  })

  it('a client’s home is not put back while the switch is closed to the account — said before the sheet, not after the yes', async () => {
    const w = world()
    ;(w.state.raw.listings[4].representation as Row).problem = null
    w.state.raw.open = false
    await expect(prepareListingShelf(w.client, ACT3, { listing_id: L_REP_OFF, on_market: true }, w.deps())).rejects.toThrow(/not open to this account yet/)
    expect(w.db.agent_link_confirmations).toHaveLength(0)
    expect(await (await executeListingShelf(w.client, 'user-1', linkCard('listing_shelf', { listing_id: L_REP_OFF, on_shelf: true }), false, w.kit)).json()).toMatchObject({ executed: false, reason: 'agent_listings_closed' })
    // taking one off the market, and the account's own homes, do not depend on the switch
    expect((await prepareListingShelf(w.client, ACT3, { listing_id: L_REP, on_market: false }, w.deps())).status).toBe('needs_confirmation')
    expect((await prepareListingShelf(w.client, ACT3, { listing_id: L_OFF, on_market: true }, w.deps())).status).toBe('needs_confirmation')
  })

  it('a title Stayloop writes is never cut in the middle: both halves, or one whole half, or the tool asks for a title', async () => {
    const d = draftListingCopy({ address: '88 Example St', unit: '3', city: 'Toronto', property_type: 'condo', bedrooms: 1, bathrooms: 1.5, monthly_rent: 2100 })
    expect(d.titleZh).toBe('1 卧 1.5 卫 公寓 · 88 Example St')
    expect(d.titleEn).toBe('1-bed condo at 88 Example St')
    expect(d.title).toBe(`${d.titleZh} / ${d.titleEn}`)
    const titleOf = async (address: string, lang: 'zh' | 'en') => {
      const w = world()
      const text = String((await prepareListingPublish(w.client, ACT3, { ...HOME, address, lang }, w.deps())).show_to_user)
      return text.split('\n').find((l) => /^(标题|Title)[：:]/.test(l))!.replace(/^(标题：|Title: )/, '').replace(/（.*）$|\s\(.*\)$/, '')
    }
    // short: both halves, as the publish page writes it
    expect(await titleOf('88 Example St', 'zh')).toContain('1 卧 1.5 卫 公寓 · 88 Example St / 1-bed condo at 88 Example St')
    // long: the half in the sheet's language, whole
    const long = `${'1234 Very Long Street Name Boulevard East, '.repeat(2)}Building C`
    expect(long.length).toBeGreaterThan(60)
    const zh = await titleOf(long, 'zh')
    expect(zh).toContain(`1 卧 1.5 卫 公寓 · ${long}`)
    expect(zh).not.toContain(' / 1-bed')
    expect(await titleOf(long, 'en')).toContain(`1-bed condo at ${long}`)
    // too long for either: nothing is cut, the tool asks for a title
    const w = world()
    const huge = `${'1234 Very Long Street Name Boulevard East, '.repeat(3)}Building C`
    await expect(prepareListingPublish(w.client, ACT3, { ...HOME, address: huge }, w.deps())).rejects.toThrow(/too long for Stayloop to write a title from it .* Give a `title`\./)
    expect((await prepareListingPublish(w.client, ACT3, { ...HOME, address: huge, title: 'One-bed by the park' }, w.deps())).status).toBe('needs_confirmation')
    expect(src('lib/agentLink/act.ts')).not.toContain('drafted.title.slice(')
  })

  it('every reason a listing action can fail with has words for the account holder, in both languages', () => {
    for (const code of ['publish failed', 'shelf failed', 'listings unavailable', 'no_landlord_record', 'insufficient_scope', 'too_many_listings', 'too_many_clients', 'represented_ontario_only', 'agent_listings_closed', 'listing_exists', 'statements_changed', 'client_not_found', 'listing_not_found', 'listing_archived', 'already_on_shelf', 'already_off_shelf']) {
      const zh = executionReasonText(code, true)
      const en = executionReasonText(code, false)
      expect(zh, code).not.toMatch(/执行没有完成/)
      expect(zh, code).not.toContain(code)
      expect(en, code).not.toContain(`(${code})`)
      expect(zh, code).toMatch(/[一-鿿]{4}/)
    }
    // every reason the two executors can answer with is one of those
    const link = src('lib/agentLink/listingLink.ts')
    const reasons = new Set([...link.matchAll(/reason: '([^']+)'/g)].map((m) => m[1]))
    for (const r of reasons) expect(executionReasonText(r, true), r).not.toMatch(/执行没有完成/)
  })

  it('“confirmed, no result on record” points at the listings as well, and the script puts a flipped listing back whatever happens', () => {
    expect(src('lib/agentLink/act.ts')).toContain('Read the account’s records (get_thread, rent_status, list_maintenance, get_repair, list_listings) to see what is there')
    const e2e = src('scripts/e2e/agent-link-flow.mjs')
    const at = e2e.indexOf("if (flag('--shelf') && !flag('--no-act') && safe(quiet)) {")
    expect(at).toBeGreaterThan(0)
    const block = e2e.slice(at, e2e.indexOf('} else {', at))
    expect(block).toMatch(/^\s+try \{$/m)
    expect(block).toMatch(/\} finally \{[\s\S]+patch3\(`listings\?id=eq\.\$\{quiet\.id\}`, \{ is_active: was\?\.is_active === true, published_at: was\?\.published_at \?\? null \}\)/)
  })
})
