// Stayloop V5.3 — Agent spine types
// Source of truth: /tenant/agent execution spec §9–§10.
// Shared by all three roles (tenant · landlord · agent).
import type { RentBenchmark } from '@/lib/market/rentBenchmark'

export type AgentRole = 'tenant' | 'landlord' | 'agent'

export type AgentStatus =
  | 'idle'
  | 'understanding'
  | 'working'
  | 'result'
  | 'approval'

export type PendingActionType =
  | 'share_passport_summary'
  | 'submit_application'
  | 'send_message'
  | 'schedule_viewing'
  | 'sign_lease'
  | 'payment_authorization'
  | 'send_renewal_letter'
  | 'rent_reminder'
  | string

export type PendingAction = {
  id: string
  user_id: string
  workflow_id?: string | null
  role: AgentRole
  action_type: PendingActionType
  title: string
  summary: string
  recipient_label?: string | null
  data_scope: string[]
  excluded_data: string[]
  risk_level: 'low' | 'medium' | 'high'
  status: 'pending' | 'approved' | 'rejected' | 'expired'
  requires_approval: boolean
  created_at: string
  expires_at?: string | null
  metadata: Record<string, unknown>
}

export type AgentConfig = {
  id: string
  user_id: string
  agent_name: string
  role: AgentRole
  tone: string
  model_tier: string
  automation_level: 'approval_required' | string
  memory_enabled: boolean
  /** Chosen avatar preset (lib/agent/avatars.tsx); null = the role's gradient orb. */
  avatar?: string | null
}

export type AgentSession = {
  id: string
  user_id: string
  agent_config_id: string
  role: AgentRole
  status: 'active' | 'ended' | 'error'
  started_at: string
}

export type WorkflowState = {
  workflow_type: string
  workflow_id: string | null
  current_stage: string
  completed_steps: string[]
  status: 'active' | 'paused' | 'completed' | 'archived'
}

export type MemoryItem = {
  key: string
  label: string
  value: unknown
  confidence: number
  memory_type: string
  /** The hat this fact was learned under ('self' = the whole-person profile). */
  role?: string
  /** 'user_edit' = typed or corrected by the person themselves (outranks inferred facts, 2026-09-26). */
  source?: string
}

export type AgentResult = {
  title: string
  body: string
  kind: 'summary' | 'recommendation' | 'warning' | 'approval_prompt'
}

export type ListingCard = {
  id: string
  // 'stayloop' is our own verified listing; the others are cards read from that site (lib/listings/externalSources.ts).
  source: 'stayloop' | 'realtor' | 'rentals' | 'kijiji'
  // 2026-10-13: test data, shown with a 测试房源 badge (lib/listingVisibility.ts).
  is_test?: boolean
  title: string
  address: string
  neighborhood?: string
  city?: string
  price: number
  beds: number
  baths?: number
  sqft?: number
  // A building listing on another site gives ranges: `price` / `beds` / `baths` are the low end, these the high end.
  price_max?: number
  beds_max?: number
  baths_max?: number
  tier?: number
  image?: string
  tags?: string[]
  url?: string
  note?: string
  // 2026-10-27: the chat card shares the /listings card; these feed its kicker, title, facts and dots.
  unit?: string
  has_den?: boolean
  available_date?: string
  pet_policy?: string
  photo_count?: number
  // Commercial-lease cards (lib/agent/commercialSearch.ts). `price` is the
  // monthly figure when known; `price_basis` says whether it is the asking
  // monthly rent, an estimate from a $/sqft/year net rate, or unknown.
  kind?: 'residential' | 'commercial'
  property_type?: string
  price_basis?: 'monthly' | 'psf_estimate' | 'unknown'
  rate_psf?: number
  // TMI (additional rent) $/sqft/yr as the listing states it; 0 = gross lease.
  tmi_psf?: number
  lease_type?: string
  // (net rate + TMI) × sqft, or 12 × monthly asking rent.
  annual_cost?: number
  monthly_all_in?: number
  sqft_min?: number
  sqft_max?: number
  clear_ft?: number
  zoning?: string
  possession?: string
  sublease?: boolean
  excluded_uses?: string[]
  specs?: string[]
  // English renderings of the same pills / note / type label — the search
  // runs server-side without knowing the viewer's UI language.
  specs_en?: string[]
  specs_warn_en?: string[]
  note_en?: string
  property_type_en?: string
  // Stable codes for the red pills (area_small / area_large / clear_short /
  // use_excluded / over_budget) — components key styling on these, not text.
  warn_codes?: string[]
  // True when annual_cost really contains TMI (or the ask is gross).
  annual_all_in?: boolean
  // Red pills: requirement shortfalls found by assessFit (面积偏小 / 净高不足 / 房东明写禁止…).
  specs_warn?: string[]
  // 0 = fits every stated requirement … 4 = use excluded by the listing.
  fit_tier?: number
  mls?: string
  brokerage?: string
  /** 代客发布: set when a registered agent lists the home for the landlord (lib/listings/listedBy.ts) */
  listed_by?: import('@/lib/listings/listedBy').ListedBy | null
  description?: string
}

export type DraftListing = {
  title?: string
  address: string
  unit?: string
  city?: string
  neighborhood?: string
  monthly_rent: number
  bedrooms?: number
  bathrooms?: number
  sqft?: number
  available_date?: string
  description?: string
  parking?: string
  pet_policy?: string
  amenities?: string[]
  has_den?: boolean
  property_type?: string
  images?: string[]
  // Realtor.ca / CREA DDF-aligned fields (see 20260707_listings_ddf_alignment.sql)
  ownership_title?: string
  bedrooms_above_grade?: number
  bedrooms_below_grade?: number
  bathrooms_half?: number
  sqft_max?: number
  storeys?: number
  land_size?: string
  heating_type?: string
  heating_fuel?: string
  cooling?: string
  basement_type?: string
  exterior_finish?: string
  appliances?: string[]
  building_features?: string[]
  pets_allowed?: string
  parking_spaces?: number
  maintenance_fee?: number
  management_company?: string
  cross_streets?: string
  furnished?: boolean
  deposit?: number
  lease_term?: string
  /** 'no' | 'yes' | 'outdoor_only' — tenants filter on it; the RTA lets a
   *  landlord set it (unlike pets). */
  smoking_policy?: string
  /** Landlord's own statement: first occupied for residential purposes after 2018-11-15 (RTA s.6.1, guideline exemption). null / undefined = not stated. */
  first_occupied_after_2018?: boolean | null
  /** Which utilities the rent covers: hydro / water / heat / gas / internet / cable. */
  utilities_included?: string[]
  virtual_tour_url?: string
  year_built?: number
  mls_number?: string
  source_url?: string
  /** Set when this draft rewrites a listing the landlord already owns (2026-09-30):
   *  publishing updates that listing in place, editing opens its own editor. */
  listing_id?: string
  listing_slug?: string
  /** The stored listing's state when the card was drafted: live or not, and its updated_at
   *  (更新房源 refuses if the listing changed since — an old card must not revert later edits). */
  listing_active?: boolean
  base_updated_at?: string
  /** The only fields 更新房源 may write: what the AI changed (the rest of the card is the stored listing). */
  changed_fields?: string[]
}

export type ChatAttachment = {
  name: string
  mediaType: string
  dataUrl: string // data:<mime>;base64,<...>
  isImage: boolean
  /** PDF attachment (乙 #9): the orchestrator sends it as `documents` and the route reads its text layer.
   *  Optional — derived from mediaType / the .pdf extension when absent. */
  isPdf?: boolean
}

// Real market context computed server-side from actual listing prices
// (Realtor.ca parse) — never hallucinated by the model.
export type MarketInsight = {
  area: string
  beds?: number | null
  sample: number
  min: number
  median: number
  max: number
  budget?: number | null
  // Official benchmark from openly licensed sources (2026-10-13): the CMHC
  // Rental Market Survey zone / condo sub-area average for the bedroom count,
  // or Statistics Canada's quarterly asking rent (Toronto CMA) when CMHC has
  // no row — both read from public.rent_benchmarks, never written by a model.
  benchmark?: RentBenchmark
}

// A clarifying question the agent proactively asks, with tap-to-answer chips.
export type FollowUp = {
  question: string
  options: string[]
}

export type ChatMessage = {
  id: string
  role: 'user' | 'agent'
  text: string
  attachments?: ChatAttachment[]
  listings?: ListingCard[]
  listingsSource?: 'stayloop' | 'realtor' | 'external'
  // Honest street/building-level caveat ("「Sugar Wharf」暂无直接挂牌，以下
  // 是同片区…") rendered under the listings header.
  listingsNotice?: string
  // Page size for the listing cards (the count the user asked for, ≤ 6; default 6).
  listingsPage?: number
  // Deep links (Realtor.ca / Rentals.ca / Kijiji) the person opens with their
  // criteria — the external source is linked, never read (2026-10-13).
  links?: { label: string; url: string; site: 'realtor' | 'rentals' | 'kijiji' }[]
  market?: MarketInsight
  followups?: FollowUp[]
  draftListing?: DraftListing
  /** The person asked to bring a signed lease in: the reply carries the lease import card (lib/agent/leaseImportIntent.ts). */
  leaseImport?: { id: string }
  /** The person said rent was received or paid: the reply carries the rent record card (lib/agent/rentRecordIntent.ts). */
  rentRecord?: { id: string }
  /** A tenant asked to get the application pack ready: the reply carries the pack card (lib/agent/packFillIntent.ts). */
  packFill?: { id: string }
  /** A landlord or a verified agent asked to screen an applicant: the reply carries the screening card (lib/agent/screeningIntent.ts). */
  screening?: { id: string }
  /** On the person's own message: the files the composer kept for the screening card (lib/screening/chatCarry.ts).
   *  They live in this tab's memory only — after a reload the id points at nothing and the card asks again. */
  carryId?: string
  /** The reply rests on an applicant's documents or on a screening report. It is sent with a later turn only
   *  while that turn is itself about a screening (the route blanks it otherwise), and its audit row has no text. */
  applicantContent?: boolean
  /** The screening this reply went through (the card's run finished): follow-ups in the conversation carry it. */
  screeningRef?: string
  /** The person asked for an agent, a tradesperson or a professional: the reply carries the directory card (lib/agent/directoryIntent.ts). */
  directory?: { id: string; kind: 'agents' | 'repairs' | 'professional'; trade: string | null; language: string | null; city: string | null }
  /** What the turn read / did (lib/agent/receipt.ts); rendered as the receipt card under the reply. */
  receipt?: { read: { kind: string; zh: string; en: string }[]; did: { kind: string; zh: string; en: string }[] }
  /** 「记住了：…」 lines for the memories this turn stored. */
  memoryNotes?: string[]
  /** Knowledge-base passages the reply cited (2026-10-27): numbered [1]… in the text, listed under the receipt with links. */
  knowledge?: { n: number; title: string; ref: string | null; url: string; date: string | null; inForce: boolean }[]
  /** 「折进来的」 — things from elsewhere this turn read (unread messages, scan cards), each linked. */
  sources?: { kind: 'message' | 'scan'; zh: string; en: string; href: string }[]
}

// Bilingual UI text: a plain string (legacy/demo content) or a per-language
// pair resolved at render time so the language toggle applies instantly.
export type BiText = string | { zh: string; en: string }

export type Recommendation = {
  id: string
  title: BiText
  description: BiText
  href?: string
  badge?: string
}

export type AgentSessionResponse = {
  session: AgentSession
  agent: AgentConfig
  workflow: WorkflowState
  status: AgentStatus
  memories: MemoryItem[]
  pendingActions: PendingAction[]
  latestResult?: AgentResult
  recommendations: Recommendation[]
}

// The control principles that must hold for every role (handbook §03/§07).
export const CONTROL_RULES = {
  keyActionsRequireApproval: true,
  sensitiveDataScoped: true,
  suggestionIsNotExecution: true,
  dualWriteAudit: true,
} as const
