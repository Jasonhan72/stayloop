// 「在对话里办完」 on the homepage (2026-12-11, design/ai-agent-showcase-plan-2026-12-11.md): what a sentence and
// a file do in the conversation, as five short scenes the product's own chat and cards play
// (components/home/InChatShowcase.tsx). This file is the script: who says what, which files ride on the
// message, what the assistant answers, and the sample each card shows (lib/agent/cardSamples.tsx).
//
// What a scene may say is what the product does today for an ordinary signed-in account of that role:
//   lease      any signed-in role brings a signed lease in (lib/agent/leaseImportIntent.ts);
//   rent       a landlord or a tenant records a period of rent (lib/agent/rentRecordIntent.ts);
//   directory  a landlord or an agent asks for a tradesperson and gets the directory's own rows
//              (lib/agent/directoryIntent.ts — a tenant's broken thing is a repair request instead). The
//              providers in the sample are named 「Sample …」 and 「Example …」 on purpose: a made-up name that
//              sounded real could be a real business, shown here with a 「资质已核」 badge it never earned;
//   screening  a landlord with a verified listing of their own, or an agent with a live RECO registration
//              (lib/screening/chatGate.ts) — the scene carries that sentence as its `note`;
//   pack       a tenant fills the application pack from a pay stub (lib/agent/packFillIntent.ts).
// The replies are written the way the assistant is told to answer such a turn: it knows a card is under its
// reply, it does not see what is on it, so it says what the card will do and what is the person's own to
// confirm — never that something was imported, screened or saved.
//
// The people are the film's (lib/home/film.ts): Sarah Wang lets Unit 1207 to Mia Chen. This file is on the
// homepage's first load, so it imports types only — what the phone plays (the film's cast and dates, the
// samples) is in ./inChatPlay.ts, which arrives with the picture.
import type { AgentRole } from '@/lib/agent/types'
import type { CardSamples } from '@/lib/agent/cardSamples'

export type Bi = { zh: string; en: string }

/** The phone's box. The homepage's placeholder for the lazily loaded picture is the same box, so nothing shifts when it arrives. */
export const IN_CHAT_FRAME = 'h-[500px] sm:h-[560px] lg:h-[640px]'
export const IN_CHAT_WIDTH = 'mx-auto w-full max-w-[400px]'

export type SceneKey = 'lease' | 'rent' | 'screening' | 'pack' | 'directory'
export type SceneFile = { name: string; type: string; size: number }
/** Whose phone a scene is on — two of the film's three people. */
export type ScenePerson = 'sarah' | 'mia'

export type InChatScene = {
  key: SceneKey
  /** whose phone this is */
  person: ScenePerson
  role: AgentRole
  /** who can say this, as the list shows it */
  who: Bi
  say: Bi
  files: (SceneFile & { kinds?: string[] })[]
  reply: Bi
  /** a limit the picture must not hide */
  note?: Bi
  card: keyof CardSamples
}

export const PDF = 'application/pdf'
export const LEASE_FILE: SceneFile = { name: 'Lease_King-St-W_1207.pdf', type: PDF, size: 412_000 }
export const SCREEN_FILES: (SceneFile & { kinds: string[] })[] = [
  { name: 'Mia-Chen_ID.jpg', type: 'image/jpeg', size: 1_240_000, kinds: ['id_document'] },
  { name: 'Paystub_latest.pdf', type: PDF, size: 184_000, kinds: ['pay_stub'] },
  { name: 'Employment-letter.pdf', type: PDF, size: 96_000, kinds: ['employment_letter'] },
  { name: 'Bank-statement.pdf', type: PDF, size: 428_000, kinds: ['bank_statement'] },
]
export const PAY_FILE: SceneFile = { name: 'Paystub_latest.pdf', type: PDF, size: 184_000 }
export const IN_CHAT_SCENES: InChatScene[] = [
  {
    key: 'lease',
    person: 'sarah',
    role: 'landlord',
    who: { zh: '房东', en: 'Landlord' },
    say: { zh: '这是签好的租约，帮我放进来', en: 'Here is the signed lease — bring it in for me' },
    files: [LEASE_FILE],
    reply: {
      zh: '可以，就在这里办。下面这张卡会读出租约上的地址、租期和租金，请你逐项核对；点「确认导入」之后才会保存。',
      en: 'Yes, right here. The card below reads the address, the term and the rent from the lease — check each one; nothing is saved until you press “Confirm & import”.',
    },
    card: 'leaseImport',
  },
  {
    key: 'rent',
    person: 'sarah',
    role: 'landlord',
    who: { zh: '房东 · 租客', en: 'Landlord · tenant' },
    say: { zh: '这个月的租金收到了', en: 'This month’s rent came in' },
    files: [],
    reply: {
      zh: '好，在这里记。下面这张卡列出这份租约还没记的账期：勾上这一期，选好是哪天收到的，点确认才会记上。记上之后改不了，所以日期由你来定。',
      en: 'Sure, right here. The card below lists the periods on this tenancy that are not recorded yet: tick this one, say which day it came in, and it is recorded only when you confirm. A record cannot be changed afterwards, so the date is yours to give.',
    },
    card: 'rentRecord',
  },
  {
    key: 'screening',
    person: 'sarah',
    role: 'landlord',
    who: { zh: '房东 · 经纪', en: 'Landlord · agent' },
    say: { zh: '帮我查一查这个租客', en: 'Check this applicant for me' },
    files: SCREEN_FILES,
    reply: {
      zh: '可以，在这里就能做。下面的卡片会认出每份文件是什么、读出姓名和月租；「申请人已收到书面通知」那一项要你自己勾，勾了才开始。',
      en: 'Yes, it can be done here. The card below works out what each file is and reads the name and the rent; the box saying the applicant was notified in writing is yours to tick, and it starts only then.',
    },
    note: {
      zh: '对话里的筛查只对有已核验房源的房东和 RECO 注册有效的经纪开放。',
      en: 'Screening in the conversation is open to landlords with a verified listing and to agents with a live RECO registration.',
    },
    card: 'screening',
  },
  {
    key: 'pack',
    person: 'mia',
    role: 'tenant',
    who: { zh: '租客', en: 'Tenant' },
    say: { zh: '把这张工资单放进申请包', en: 'Put this pay stub into my application pack' },
    files: [PAY_FILE],
    reply: {
      zh: '好。下面的卡片会读出工资单上的雇主、职位和收入，只填申请包里还空着的几项；你核对后确认，才写进去。',
      en: 'Sure. The card below reads the employer, the job title and the income from the pay stub and fills only what your pack still lacks; it is written once you have checked and confirmed.',
    },
    card: 'packFill',
  },
  {
    key: 'directory',
    person: 'sarah',
    role: 'landlord',
    who: { zh: '房东 · 经纪', en: 'Landlord · agent' },
    say: { zh: '帮我找个水管工', en: 'Find me a plumber' },
    files: [],
    reply: {
      zh: '可以。下面是目录卡，按目录固定的顺序列出做水管的服务商。卡上是谁我看不到，也不做推荐；看中了哪一家，可以在卡上直接给对方发消息。',
      en: 'Yes. The card below is the directory’s own: providers who do plumbing, in the directory’s fixed order. I cannot see who is on it and I recommend nobody; you can write to any of them from the card.',
    },
    card: 'directory',
  },
]
