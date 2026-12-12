// 「在对话里办完」 — what the phone plays (2026-12-11). The thread and the card sample of each scene of ./inChat.ts
// at each phase. Imported only by components/home/InChatShowcase.tsx, which the homepage loads after its first
// paint: the film's cast and dates and the pack's pay conversion come with it, not with the hero.
import type { ChatAttachment, ChatMessage } from '@/lib/agent/types'
import type { CardSamples } from '@/lib/agent/cardSamples'
import { torontoDate } from '@/lib/household/ledger'
import { openPeriods } from '@/lib/household/rentRecord'
import { monthlyFromPay, type PackPay } from '@/lib/profile/packExtract'
import { CAST, RENT, filmDates } from './film'
import { LEASE_FILE, PAY_FILE, PDF, SCREEN_FILES, type InChatScene, type SceneFile } from './inChat'

/** The pay as the sample pay stub prints it; the monthly figure is the product's own conversion of it. */
export const SAMPLE_PAY: PackPay = { amount: 3100, period: 'biweekly' }

const attachment = (f: SceneFile): ChatAttachment => ({
  name: f.name, mediaType: f.type, dataUrl: '', isImage: f.type.startsWith('image/'), isPdf: f.type === PDF,
})

/** How far a scene has played: the sentence is out · the reply and the card are there, reading · the card is filled in. */
export type ScenePhase = 'said' | 'reading' | 'shown'

/** The thread of a scene at a phase, as the chat component takes it. */
export function sceneMessages(scene: InChatScene, phase: ScenePhase, zh: boolean): ChatMessage[] {
  const said: ChatMessage = { id: `in-chat-${scene.key}-said`, role: 'user', text: zh ? scene.say.zh : scene.say.en, attachments: scene.files.map(attachment) }
  if (phase === 'said') return [said]
  const id = `home-sample-${scene.key}`
  // the directory card is told what the person asked for — here, a plumber — and shows it as a condition they can drop
  const offer = scene.card === 'directory' ? { id, kind: 'repairs' as const, trade: 'plumbing', language: null, city: null } : { id }
  const reply: ChatMessage = { id: `in-chat-${scene.key}-reply`, role: 'agent', text: zh ? scene.reply.zh : scene.reply.en, [scene.card]: offer }
  return [said, reply]
}

const isoDay = (d: Date) => d.toISOString().slice(0, 10)

/** The sample a scene's card shows at a phase. */
export function sceneSample(scene: InChatScene, phase: ScenePhase, now: Date): CardSamples {
  const read = phase === 'shown'
  const D = filmDates(now)
  if (scene.card === 'leaseImport') {
    return {
      leaseImport: {
        step: read ? 'form' : 'reading',
        files: [LEASE_FILE],
        // the tenant's e-mail is never read from a lease (lib/household/importForm.ts), so the sample leaves it empty too
        form: { address: 'King St W', unit: '1207', city: 'Toronto', monthly_rent: String(RENT), rent_due_day: '1', start_date: D.moveIn, end_date: D.leaseEnd, tenant_name: CAST.mia.name, tenant_email: '' },
        read: ['address', 'unit', 'city', 'monthly_rent', 'rent_due_day', 'start_date', 'end_date', 'tenant_name'],
      },
    }
  }
  if (scene.card === 'screening') {
    return { screening: { step: read ? 'ready' : 'reading', files: SCREEN_FILES, name: CAST.mia.name, rent: String(RENT) } }
  }
  if (scene.card === 'rentRecord') {
    // One tenancy, one period: this month's, as the tenancy page's rent tab would offer it (the product's own
    // schedule and ledger work out whether it is already due). Sarah says it came in on the day it was due.
    const today = torontoDate(now)
    const due = `${today.slice(0, 7)}-01`
    const periods = openPeriods({ id: 'sample-tenancy', address: 'King St W', unit: '1207', city: 'Toronto', current_lease_id: 'sample-lease', start_date: due, rent_due_day: 1, monthly_rent: RENT }, null, null, [], now)
    return {
      rentRecord: {
        step: read ? 'pick' : 'loading',
        tenancies: [{ id: 'sample-tenancy', leaseId: 'sample-lease', address: 'King St W', unit: '1207', city: 'Toronto', tenant: CAST.mia.name, periods }],
        ticked: periods.map((p) => p.due),
        paidOn: Object.fromEntries(periods.map((p) => [p.due, p.due])),
      },
    }
  }
  if (scene.card === 'directory') {
    // Two providers nobody could take for a real business (see ./inChat.ts), with the credentials plumbing
    // requires — the card works out 「资质已核」 from them the way the directory does. No reviews, no rating.
    const day = (offset: number) => isoDay(new Date(now.getTime() + offset * 86_400_000))
    const cred = (provider_id: string, kind: string, expires: number | null) => ({ provider_id, kind, expires_at: expires == null ? null : day(expires), verified_at: day(-40) })
    return {
      directory: {
        step: read ? 'ready' : 'loading',
        providers: [
          { id: 'sample-provider-1', legal_name: 'Sample Plumbing & Drain Ltd.', trade_name: 'Sample Plumbing & Drain', trades: ['plumbing'], service_cities: ['Toronto', 'North York', 'Scarborough'], pricing_mode: 'hourly', call_out_fee: 90, hourly_rate: 110, contact_email: 'hello@sample-plumbing.example', contact_phone: '416-555-0142', verified_at: day(-40), languages: ['en', 'zh'], photo_key: null },
          { id: 'sample-provider-2', legal_name: 'Example Pipeworks Inc.', trade_name: 'Example Pipeworks', trades: ['plumbing', 'handyman'], service_cities: ['Toronto', 'Etobicoke', 'Mississauga'], pricing_mode: 'fixed', call_out_fee: null, hourly_rate: null, contact_email: 'office@example-pipeworks.example', contact_phone: '647-555-0117', verified_at: day(-26), languages: ['en'], photo_key: null },
        ],
        creds: [
          cred('sample-provider-1', 'sto_coq', null), cred('sample-provider-1', 'liability_insurance', 210), cred('sample-provider-1', 'wsib_clearance', 55),
          cred('sample-provider-2', 'sto_coq', null), cred('sample-provider-2', 'liability_insurance', 150), cred('sample-provider-2', 'wsib_clearance', 70), cred('sample-provider-2', 'business_registration', null),
        ],
      },
    }
  }
  // the pay stub is dated the 15th of last month
  const stub = new Date(Date.UTC(D.today.getUTCFullYear(), D.today.getUTCMonth() - 1, 15))
  return {
    packFill: {
      step: read ? 'form' : 'reading',
      files: [{ ...PAY_FILE, kind: 'paystub', asOf: isoDay(stub) }],
      values: { employment_status: 'employed', employer_name: 'Harbourfront Design Co.', job_title: 'Product Designer', employment_start_date: '2024-03-04', monthly_income: String(monthlyFromPay(SAMPLE_PAY) ?? '') },
      read: ['employment_status', 'employer_name', 'job_title', 'employment_start_date', 'monthly_income'],
      kept: ['first_name', 'last_name'],
      pay: SAMPLE_PAY,
    },
  }
}
