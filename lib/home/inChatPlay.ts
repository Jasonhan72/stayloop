// 「在对话里办完」 — what the phone plays (2026-12-11). The thread and the card sample of each scene of ./inChat.ts
// at each phase. Imported only by components/home/InChatShowcase.tsx, which the homepage loads after its first
// paint: the film's cast and dates and the pack's pay conversion come with it, not with the hero.
import type { ChatAttachment, ChatMessage } from '@/lib/agent/types'
import type { CardSamples } from '@/lib/agent/cardSamples'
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
  const reply: ChatMessage = { id: `in-chat-${scene.key}-reply`, role: 'agent', text: zh ? scene.reply.zh : scene.reply.en, [scene.card]: { id: `home-sample-${scene.key}` } }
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
