// V0.9 (2026-12-08) · 对话里做租客筛查 · 第二期 — the one-time unlock, started from the screening card.
//
// The card calls the screening page's own endpoint (/api/stripe/unlock). The only thing phase two added
// to it is where the checkout comes back to: `return_to` names one of two fixed pages of ours. It is never
// a URL, it does nothing without a screening, and fulfilment (the webhook, by metadata) does not see it.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { NextRequest } from 'next/server'

const h = vi.hoisted(() => ({
  user: { id: 'auth-1' } as null | { id: string },
  landlords: [{ id: 'profile-1', auth_id: 'auth-1', email: 'landlord-test@stayloop.ai', stripe_customer_id: null }] as Record<string, unknown>[],
  screening: { id: '11111111-2222-4333-8444-555555555555', unlocked_at: null } as Record<string, unknown> | null,
  sessions: [] as Record<string, unknown>[],
}))
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    auth: { getUser: async () => ({ data: { user: h.user }, error: null }) },
    from: (table: string) => {
      const q: Record<string, unknown> = {
        select: () => q, eq: () => q,
        or: () => Promise.resolve({ data: table === 'landlords' ? h.landlords : [] }),
        maybeSingle: async () => ({ data: table === 'screenings' ? h.screening : null }),
      }
      return q
    },
  }),
}))
vi.mock('@/lib/stripe', () => ({
  getStripe: () => ({ checkout: { sessions: { create: async (args: Record<string, unknown>) => { h.sessions.push(args); return { url: 'https://checkout.stripe.test/session' } } } } }),
}))

import { POST } from '../app/api/stripe/unlock/route'

const SID = '11111111-2222-4333-8444-555555555555'
const call = (body: Record<string, unknown>) => POST(new NextRequest('http://localhost/api/stripe/unlock', { method: 'POST', headers: { authorization: 'Bearer t', 'content-type': 'application/json' }, body: JSON.stringify(body) }))
const last = () => h.sessions[h.sessions.length - 1] as { success_url: string; cancel_url: string; metadata: Record<string, string>; mode: string }

beforeEach(() => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://db.test'
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'anon'
  process.env.NEXT_PUBLIC_STRIPE_UNLOCK_PRICE_ID = 'price_test'
  process.env.NEXT_PUBLIC_SITE_URL = 'https://www.stayloop.ai'
  h.user = { id: 'auth-1' }
  h.landlords = [{ id: 'profile-1', auth_id: 'auth-1', email: 'landlord-test@stayloop.ai', stripe_customer_id: null }]
  h.screening = { id: SID, unlocked_at: null }
  h.sessions.length = 0
})

describe('where the unlock’s checkout comes back to', () => {
  it('from the screening page: the screening page, as before', async () => {
    const res = await call({ screening_id: SID, payer: 'landlord' })
    expect(res.status).toBe(200)
    expect(last().success_url).toBe(`https://www.stayloop.ai/screening/app?screening=${SID}&unlocked=1`)
    expect(last().cancel_url).toBe(`https://www.stayloop.ai/screening/app?screening=${SID}`)
  })
  it('from the card: the conversation it was started in, with the screening that was paid for', async () => {
    await call({ screening_id: SID, payer: 'landlord', return_to: 'landlord_chat' })
    expect(last().success_url).toBe(`https://www.stayloop.ai/landlord/agent?unlocked=1&screening=${SID}`)
    expect(last().cancel_url).toBe('https://www.stayloop.ai/landlord/agent')
    await call({ screening_id: SID, payer: 'landlord', return_to: 'agent_chat' })
    expect(last().success_url).toBe(`https://www.stayloop.ai/agent/agent?unlocked=1&screening=${SID}`)
    expect(last().cancel_url).toBe('https://www.stayloop.ai/agent/agent')
  })
  it('a name, never a URL: anything else is ignored', async () => {
    for (const bad of ['https://evil.example/x', '//evil.example', '/admin', 'tenant_chat', '../agent', 42, { path: '/x' }, ['landlord_chat']]) {
      await call({ screening_id: SID, payer: 'landlord', return_to: bad })
      expect(last().success_url, String(bad)).toBe(`https://www.stayloop.ai/screening/app?screening=${SID}&unlocked=1`)
      expect(last().cancel_url, String(bad)).toBe(`https://www.stayloop.ai/screening/app?screening=${SID}`)
    }
    const src = readFileSync('app/api/stripe/unlock/route.ts', 'utf8')
    expect(src).toMatch(/const chat = body\.return_to === 'landlord_chat' \? '\/landlord\/agent' : body\.return_to === 'agent_chat' \? '\/agent\/agent' : null/)
    // the value itself is never put into a URL
    expect(src).not.toMatch(/\$\{body\.return_to/)
    expect(src).not.toMatch(/\$\{[^}]*return_to[^}]*\}/)
  })
  it('without a screening there is no conversation to come back to (a prepaid credit bought on the page)', async () => {
    await call({ payer: 'landlord', return_to: 'landlord_chat' })
    expect(last().success_url).toBe('https://www.stayloop.ai/screening/app?unlocked=1')
    expect(last().cancel_url).toBe('https://www.stayloop.ai/screening/app')
  })
})

describe('everything else about the unlock is as it was', () => {
  it('fulfilment is by metadata, which return_to does not touch', async () => {
    await call({ screening_id: SID, payer: 'landlord', return_to: 'agent_chat' })
    expect(last().mode).toBe('payment')
    expect(last().metadata).toEqual({ kind: 'unlock', landlord_id: 'profile-1', screening_id: SID, payer: 'landlord' })
    const hook = readFileSync('app/api/stripe/webhook/route.ts', 'utf8')
    expect(hook).not.toMatch(/return_to/)
  })
  it('the landlord pays, never the applicant (RTA s.134); an account with no landlord record cannot pay and none is opened for it', async () => {
    const tenantPays = await call({ screening_id: SID, payer: 'tenant', return_to: 'landlord_chat' })
    expect(tenantPays.status).toBe(400)
    expect((await tenantPays.json()).code).toBe('tenant_pay_disabled')
    h.landlords = []
    const agentOnly = await call({ screening_id: SID, payer: 'landlord', return_to: 'agent_chat' })
    expect(agentOnly.status).toBe(403)
    expect((await agentOnly.json()).error).toBe('landlord_required')
    expect(h.sessions.length).toBe(0)
    // the route reads the landlord record; it never opens one (its comments say so, and name the function it does not call)
    expect(readFileSync('app/api/stripe/unlock/route.ts', 'utf8')).not.toMatch(/rpc\(\s*'claim_landlord'/)
  })
  it('a screening the caller cannot read, or one already unlocked, never reaches Stripe', async () => {
    h.screening = null
    expect((await call({ screening_id: SID, return_to: 'landlord_chat' })).status).toBe(404)
    h.screening = { id: SID, unlocked_at: '2026-12-08T00:00:00Z' }
    const again = await call({ screening_id: SID, return_to: 'landlord_chat' })
    expect(again.status).toBe(400)
    expect((await again.json()).error).toBe('already unlocked')
    h.user = null
    expect((await call({ screening_id: SID })).status).toBe(401)
    expect(h.sessions.length).toBe(0)
  })
})
