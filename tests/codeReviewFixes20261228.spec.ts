// 2026-12-28 — fixes for the code review of ship175–191 (a0ee7a5..11cdceb).
// The screening card's own fixes are pinned in screeningChat20261208.spec.tsx, the two about other sites'
// listings in externalListings20261208.spec.ts, the pay-frequency one in incomeTrail20261210.spec.ts.
// This file: the weekly model upgrade (three), the back office's "save slots", and the picture that was
// only a name.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import type { SupabaseClient } from '@supabase/supabase-js'
import { MODEL_SLOTS, mergeCatalog, modelUsableForSlot, type ModelSlot } from '@/lib/modelConfig'
import { applyProposal, revertChange, type ChangeRow } from '@/lib/models/autoUpgrade'
import { outcomeText } from '@/lib/models/upgradePlan'

const read = (p: string) => readFileSync(p, 'utf8')

// ── an in-memory stand-in for the three tables the decisions touch ───────────
type World = {
  models: { value: Record<string, string>; updated_at: string }
  change: ChangeRow
  /** how many of the next writes to model_default_changes fail */
  failChangeWrites: number
  /** how many of the next writes to app_config fail to match (someone saved meanwhile) */
  staleConfigWrites: number
  changeWrites: number
}
function fakeAdmin(w: World): SupabaseClient {
  const from = (table: string) => {
    const eq: Record<string, unknown> = {}
    let patch: Record<string, unknown> | null = null
    const run = (): { data: unknown; error: { message: string } | null } => {
      if (table === 'model_catalog') return { data: [], error: null }
      if (table === 'app_config') {
        if (!patch) return { data: eq.key === 'models' ? { value: w.models.value, updated_at: w.models.updated_at } : null, error: null }
        if (w.staleConfigWrites > 0) { w.staleConfigWrites--; return { data: [], error: null } }
        if (eq.updated_at !== w.models.updated_at) return { data: [], error: null }
        w.models = { value: patch.value as Record<string, string>, updated_at: String(patch.updated_at) + '#' + Math.random() }
        return { data: [{ key: 'models' }], error: null }
      }
      if (table === 'model_default_changes') {
        if (!patch) return { data: eq.id === w.change.id ? [{ ...w.change }] : [], error: null }
        w.changeWrites++
        if (w.failChangeWrites > 0) { w.failChangeWrites--; return { data: null, error: { message: 'write failed' } } }
        if (eq.id !== w.change.id || (eq.status !== undefined && eq.status !== w.change.status)) return { data: [], error: null }
        w.change = { ...w.change, ...(patch as Partial<ChangeRow>) }
        return { data: [{ ...w.change }], error: null }
      }
      return { data: null, error: { message: `unexpected table ${table}` } }
    }
    const q: Record<string, unknown> = {
      select: () => q,
      update: (p: Record<string, unknown>) => { patch = p; return q },
      eq: (k: string, v: unknown) => { eq[k] = v; return q },
      maybeSingle: async () => { const r = run(); return { data: Array.isArray(r.data) ? (r.data[0] ?? null) : r.data, error: r.error } },
      then: (ok: (v: unknown) => unknown, no?: (e: unknown) => unknown) => Promise.resolve(run()).then(ok, no),
    }
    return q
  }
  return { from } as unknown as SupabaseClient
}

/** A slot and two built-in models that may both hold it. */
function pick(): { slot: ModelSlot; from: string; to: string } {
  const cat = mergeCatalog([])
  for (const slot of MODEL_SLOTS) {
    const ok = cat.filter((m) => modelUsableForSlot(m, slot))
    if (ok.length >= 2) return { slot, from: ok[0].id, to: ok[1].id }
  }
  throw new Error('no slot with two usable built-in models')
}
function world(status: ChangeRow['status'], holds: 'from' | 'to'): World & { slot: ModelSlot; from: string; to: string } {
  const p = pick()
  const value: Record<string, string> = {}
  for (const s of MODEL_SLOTS) value[s] = s === p.slot ? p[holds] : (mergeCatalog([]).find((m) => modelUsableForSlot(m, s))?.id as string)
  return {
    ...p,
    models: { value, updated_at: '2026-12-28T00:00:00.000Z' },
    change: { id: 'chg-1', created_at: '2026-12-21T13:55:00.000Z', slot: p.slot, from_model: p.from, to_model: p.to, basis: 'same_line', status, applied_by: status === 'applied' ? 'auto' : null, detail: {}, decided_at: status === 'applied' ? '2026-12-21T13:55:00.000Z' : null, decided_by: null, reverted_at: null, revert_reason: null },
    failChangeWrites: 0, staleConfigWrites: 0, changeWrites: 0,
  }
}

beforeEach(() => { for (const k of ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'GEMINI_API_KEY']) vi.stubEnv(k, 'test-key') })
afterEach(() => vi.unstubAllEnvs())

describe('accepting a proposal: the record is claimed before the default moves', () => {
  it('the ordinary case: the row is applied by the admin and the slot holds the new model', async () => {
    const w = world('proposed', 'from')
    const r = await applyProposal(fakeAdmin(w), 'chg-1', 'admin-1')
    expect(r.ok).toBe(true)
    expect(w.change.status).toBe('applied'); expect(w.change.applied_by).toBe('admin'); expect(w.change.decided_by).toBe('admin-1')
    expect(w.models.value[w.slot]).toBe(w.to)
  })
  it('the row cannot be written → nothing moved, and trying again works', async () => {
    const w = world('proposed', 'from')
    w.failChangeWrites = 1
    const first = await applyProposal(fakeAdmin(w), 'chg-1', 'admin-1')
    expect(first).toEqual({ ok: false, error: 'write_failed' })
    // before: the default had already moved here, under a row still saying "proposed" — it could never be accepted again
    expect(w.models.value[w.slot]).toBe(w.from)
    expect(w.change.status).toBe('proposed')
    const second = await applyProposal(fakeAdmin(w), 'chg-1', 'admin-1')
    expect(second.ok).toBe(true)
    expect(w.models.value[w.slot]).toBe(w.to)
  })
  it('someone saved the defaults meanwhile → not switched, and the proposal is open again', async () => {
    const w = world('proposed', 'from')
    w.staleConfigWrites = 1
    expect(await applyProposal(fakeAdmin(w), 'chg-1', 'admin-1')).toEqual({ ok: false, error: 'edited_meanwhile' })
    expect(w.models.value[w.slot]).toBe(w.from)
    expect(w.change.status).toBe('proposed'); expect(w.change.applied_by).toBeNull(); expect(w.change.decided_at).toBeNull()
  })
  it('a row that is no longer open is refused before anything is touched', async () => {
    const w = world('applied', 'to')
    expect(await applyProposal(fakeAdmin(w), 'chg-1', 'admin-1')).toEqual({ ok: false, error: 'not_open' })
    expect(w.changeWrites).toBe(0)
  })
})

describe('taking a switch back: the default first, the record tried twice, and a retry finishes it', () => {
  it('the ordinary case', async () => {
    const w = world('applied', 'to')
    const r = await revertChange(fakeAdmin(w), 'chg-1', null, 'auto: 5/10 calls failed')
    expect(r.ok).toBe(true)
    expect(w.models.value[w.slot]).toBe(w.from)
    expect(w.change.status).toBe('reverted'); expect(w.change.revert_reason).toBe('auto: 5/10 calls failed')
  })
  it('one failed write of the record is retried — the model is not left free to be switched in again next week', async () => {
    const w = world('applied', 'to')
    w.failChangeWrites = 1
    const r = await revertChange(fakeAdmin(w), 'chg-1', null, 'auto')
    expect(r.ok).toBe(true)
    expect(w.change.status).toBe('reverted')
    expect(w.changeWrites).toBe(2)
  })
  it('the record fails twice → the default stays back (the safe side), and the next attempt only writes the record', async () => {
    const w = world('applied', 'to')
    w.failChangeWrites = 2
    expect(await revertChange(fakeAdmin(w), 'chg-1', 'admin-1', 'by hand')).toEqual({ ok: false, error: 'write_failed' })
    expect(w.models.value[w.slot]).toBe(w.from)
    expect(w.change.status).toBe('applied')
    // before: the second attempt answered "edited meanwhile" for ever — the slot no longer held the new model
    const again = await revertChange(fakeAdmin(w), 'chg-1', 'admin-1', 'by hand')
    expect(again.ok).toBe(true)
    expect(w.change.status).toBe('reverted')
    expect(w.models.value[w.slot]).toBe(w.from)
  })
  it('a slot that holds neither model is still "edited meanwhile"', async () => {
    const w = world('applied', 'to')
    const other = mergeCatalog([]).find((m) => modelUsableForSlot(m, w.slot) && m.id !== w.from && m.id !== w.to)
    if (!other) return
    w.models.value[w.slot] = other.id
    expect(await revertChange(fakeAdmin(w), 'chg-1', 'admin-1', 'by hand')).toEqual({ ok: false, error: 'edited_meanwhile' })
    expect(w.change.status).toBe('applied')
  })
})

describe('the weekly run', () => {
  const src = read('lib/models/autoUpgrade.ts')
  it('an unreadable "declined / taken back" list ends the run — it is never an empty list', () => {
    expect(src).toMatch(/const \{ data: past, error: pastError \} = await admin\.from\('model_default_changes'\)\.select\('slot, to_model, status'\)\.in\('status', \['dismissed', 'reverted'\]\)\s*\n\s*if \(pastError\) return report/)
    // and that happens before any trial is run
    expect(src.indexOf('if (pastError) return report')).toBeLessThan(src.indexOf('const tried = await Promise.all(MODEL_SLOTS.map('))
  })
  it('a switch writes its record first: no record, no switch; a switch that did not happen closes its record', () => {
    const act = src.slice(src.indexOf("if (action === 'switch') {"), src.indexOf('await supersede(admin, plan.slot, passed.id)'))
    const insert = act.indexOf(".insert({ slot: plan.slot, from_model: plan.current, to_model: passed.id, basis: passed.basis, status: 'applied', applied_by: 'auto'")
    const move = act.indexOf('setSlotDefault(admin, plan.slot, passed.id, plan.current, null)')
    expect(insert).toBeGreaterThan(0)
    expect(move).toBeGreaterThan(insert)
    expect(act).toContain("if (error || !logged) { out.result = 'none'; out.note = 'log_failed'; out.to = undefined; continue }")
    expect(act).toContain('await markNotApplied(admin, (logged as { id: string }).id)')
    expect(src).toMatch(/async function markNotApplied[\s\S]{0,400}status: 'superseded'[\s\S]{0,200}\.eq\('id', id\)\.eq\('status', 'applied'\)/)
  })
  it('a proposal whose row could not be written is not announced as a proposal', () => {
    expect(src).toContain("if (error) { out.result = 'none'; out.note = 'log_failed'; out.to = undefined }")
    const base = { slot: 'turn' as const, mode: 'auto' as const, current: 'gemini-3.8-flash', currentLabel: 'Gemini 3.8 Flash', result: 'none' as const, candidates: [] }
    const zh = outcomeText({ ...base, note: 'log_failed' }, 'zh')
    expect(zh).toContain('记录没有写成'); expect(zh).toContain('没有换')
    const en = outcomeText({ ...base, note: 'log_failed' }, 'en')
    expect(en).toContain('could not be written'); expect(en).not.toMatch(/[一-鿿]/)
  })
})

describe('/admin/models · save slots', () => {
  const page = read('app/admin/models/page.tsx')
  it('writes behind the same lock as the weekly job, on top of the stored row — never a blind upsert of what the page loaded', () => {
    const save = page.slice(page.indexOf('const saveSlots = async () => {'), page.indexOf('// ── catalogue writes'))
    expect(save).not.toContain('.upsert(')
    expect(save).toContain(".update(row).eq('key', 'models').eq('updated_at', updatedAt).select('key')")
    expect(save).toContain('value: { ...storedRow.value, ...values }')
    // nobody's write matched → nothing saved, the row is read again and the admin is told
    expect(save).toMatch(/else if \(!\(wrote \|\| \[\]\)\.length\) \{ await load\(\); setMsg\(stale\) \}/)
    expect(save).toContain('这次没有保存')
    // no row yet: an insert, so a row that appeared meanwhile is not written over
    expect(save).toContain(".insert({ key: 'models', ...row })")
    expect(save).toContain("if (error?.code === '23505') { await load(); setMsg(stale) }")
    expect(page).toContain('setStoredRow({ value: data?.value && typeof data.value === \'object\' ? { ...(data.value as Record<string, unknown>) } : {}, exists: !!data })')
  })
})

describe('a picture that came as a name only', () => {
  it('the browser says which attachments carry no bytes', () => {
    const orch = read('lib/agent/orchestrator.ts')
    expect(orch).toContain("const unreadNames = (attachments ?? []).filter((a) => !a.dataUrl.includes(';base64,')).map((a) => a.name)")
    expect(orch).toContain('...(unreadNames.length ? { unread_names: unreadNames } : {})')
    // the line another guard pins is untouched
    expect(orch).toContain('attachment_names: attachmentNames, documents,')
  })
  it('the model is told it cannot see that picture — and, when a screening card took it, that the card has it', () => {
    const route = read('app/api/agent/turn/route.ts')
    expect(route).toContain('const unseenImages = attachmentNames.filter((n) => IMAGE_NAME.test(n) && unreadNames.has(n))')
    expect(route).toMatch(/图片 \$\{unseenImages\.join\('、'\)\} 这一轮没有交给你/)
    expect(route).toContain('不要凭想象描述或判断图片里的内容')
    expect(route).toContain('const withCard = [...nonImage, ...unseenImages]')
    // a refused screening ask keeps its own sentence, and a picture that did come with the turn gets no note
    expect(route).toContain('按规定这些文件没有交给你——不是读取失败')
    expect(route).toContain("const unreadNames = new Set(Array.isArray(body.unread_names) ? body.unread_names.slice(0, 20).map((n) => String(n).slice(0, 120)) : [])")
  })
})
