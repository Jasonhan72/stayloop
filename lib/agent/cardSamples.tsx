'use client'

// The in-chat cards, shown with a sample (2026-12-11, user: 「这么多 ai native 的功能，我们在首页的介绍你没有表达
// 出来」 → design/ai-agent-showcase-plan-2026-12-11.md → 「按建议做」).
//
// The homepage shows what a sentence and a file do in the conversation, and the rule for such pictures is that
// they are the product's own components, not drawings of them. These cards, though, only know how to work for
// the person who is signed in: they read that person's rows, call a model on the file they were given and
// write on confirm. A provider of this context puts a card in the state a sample describes instead:
//
//   · its state comes from the sample, and only from it — which step it is on, what the fields hold, which of
//     them carry 「AI 读出」, which files are listed;
//   · it reads nothing, sends nothing and stores nothing: no session, no model call, no upload, no browser
//     storage. Every effect and every handler that would returns first when a sample is present, so a card
//     that some old browser lets a visitor reach by keyboard (the picture is `inert`) still cannot create a
//     tenancy or start a screening from sample data;
//   · it renders for a visitor with no account (the cards are otherwise nothing at all without one).
//
// Outside a provider `useCardSample` is null and a card is exactly what it was. Only components/home mounts a
// provider (tests/inChatShowcase20261211 keeps it so): a sample in a real conversation would be a card that
// looks filled in and does nothing.
import { createContext, useContext } from 'react'
import type { ImportField, ImportForm } from '@/lib/household/importForm'
import type { RentTenancy } from '@/lib/household/rentRecord'
import type { DirectoryCredential, DirectoryProvider } from '@/lib/marketplace/directory'
import type { PackPay } from '@/lib/profile/packExtract'
import type { PackFillField, PackFillValues } from '@/lib/profile/packFill'
import type { ProfileFileKind } from '@/lib/profile/types'

/** A file as a card lists it: a name, a type and a size. There are no bytes behind it. */
export type SampleFile = { name: string; type: string; size: number }

export type LeaseImportSample = { step: 'reading' | 'form'; files: SampleFile[]; form: ImportForm; read: ImportField[] }
export type ScreeningSample = { step: 'reading' | 'ready'; files: (SampleFile & { kinds: string[] })[]; name: string; rent: string }
export type PackFillSample = {
  step: 'reading' | 'form'
  files: (SampleFile & { kind: ProfileFileKind; asOf: string })[]
  /** what the pack still lacked and the documents showed */
  values: PackFillValues
  read: PackFillField[]
  /** what the pack already held, left as it was */
  kept: PackFillField[]
  /** the pay as printed, for the line that says what the monthly figure was worked out from */
  pay: PackPay | null
}
/** The rent record card: the ledger is being read · the periods that can be recorded are listed, with the ones
 *  the person ticked and the day they gave for each. */
export type RentRecordSample = { step: 'loading' | 'pick'; tenancies: RentTenancy[]; ticked: string[]; paidOn: Record<string, string> }
/** The directory card, on the maintenance list: the directory is being read · its rows are in. There are no
 *  reviews in a sample — a rating would be a number nobody gave. */
export type DirectorySample = { step: 'loading' | 'ready'; providers: DirectoryProvider[]; creds: DirectoryCredential[] }
export type CardSamples = {
  leaseImport?: LeaseImportSample; screening?: ScreeningSample; packFill?: PackFillSample
  rentRecord?: RentRecordSample; directory?: DirectorySample
}

const Ctx = createContext<CardSamples | null>(null)

export const CardSamplesProvider = Ctx.Provider

/** The sample this card is to show, or null: null everywhere but inside the homepage's picture. */
export function useCardSample<K extends keyof CardSamples>(card: K): NonNullable<CardSamples[K]> | null {
  const all = useContext(Ctx)
  return (all?.[card] ?? null) as NonNullable<CardSamples[K]> | null
}

/** Stands where an account's id would while a card shows a sample. It is not an id and reaches no request. */
export const SAMPLE_UID = 'sample'

/** A File with the name, type and size a card shows and nothing in it. */
export function sampleFile(f: SampleFile): File {
  const file = new File([], f.name, { type: f.type })
  Object.defineProperty(file, 'size', { value: f.size })
  return file
}
