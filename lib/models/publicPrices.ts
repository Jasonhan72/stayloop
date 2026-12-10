// Public list prices for catalogue models nobody has priced yet (2026-12-09).
//
// Why this exists: the weekly discovery adds new models with the price left empty (the vendors' own
// "list models" endpoints carry no prices), and "the same price tier" cannot be judged for a model
// with no price. One public table — OpenRouter's model list, which needs no key and carries each
// vendor's own per-token list price and release date — fills that gap for the three vendors whose
// first-party USD prices it mirrors. It is a third-party table: every price taken from it is marked
// with its source on the row (`price_source`), shown as「待核对」in the back office, never overwrites a
// price an admin typed or a builtin list price, and an admin's edit clears the mark.
//
// Other vendors are left to the admin on purpose: the gateway keys (DashScope, custom) resell other
// people's models at their own prices, and the domestic vendors bill in CNY tiers.
//
// The request sends nothing but a GET — no key, no account data.
import type { CostTier, ModelDef } from '@/lib/modelConfig'

export const PUBLIC_PRICE_URL = 'https://openrouter.ai/api/v1/models'
export const PUBLIC_PRICE_SOURCE = 'openrouter'

/** Catalogue key env → the vendor prefix the table uses for that vendor's own models. */
export const PRICED_VENDORS: Record<string, string> = {
  ANTHROPIC_API_KEY: 'anthropic',
  OPENAI_API_KEY: 'openai',
  GEMINI_API_KEY: 'google',
}

export type PublicPrice = {
  input: number
  output: number
  cacheRead?: number
  cacheWrite?: number
  /** ISO date the vendor released the model, when the table says. */
  releasedAt?: string
}

/** `claude-sonnet-5-5` and `claude-sonnet-5.5` are one model: the table writes versions with dots. */
const norm = (id: string) => id.trim().toLowerCase().replace(/^models\//, '').replace(/\./g, '-')

export function publicPriceKey(apiKeyEnv: string, id: string): string | null {
  const vendor = PRICED_VENDORS[apiKeyEnv]
  if (!vendor || !id) return null
  return `${vendor}/${norm(id)}`
}

/** USD per token (the table's unit, as a string) → USD per million, or undefined when it is not a usable price. */
function perMillion(v: unknown): number | undefined {
  const n = typeof v === 'string' ? Number(v) : typeof v === 'number' ? v : NaN
  if (!Number.isFinite(n) || n <= 0) return undefined
  const m = Math.round(n * 1e6 * 1e6) / 1e6
  return m > 0 && m <= 1000 ? m : undefined
}

/**
 * The table as `vendor/id → price`. Variant rows (`:batch`, `:free`, `:thinking`…) and mirrors (`~vendor`)
 * are skipped: they are other prices for the same name. A row without both an input and an output price
 * is skipped rather than half-filled. Pure.
 */
export function parsePublicPriceList(json: unknown): Map<string, PublicPrice> {
  const out = new Map<string, PublicPrice>()
  const arr = (json as { data?: unknown[] } | null)?.data
  if (!Array.isArray(arr)) return out
  for (const raw of arr) {
    const r = raw as { id?: unknown; created?: unknown; pricing?: Record<string, unknown> | null }
    if (typeof r.id !== 'string' || r.id.includes(':') || r.id.startsWith('~')) continue
    const slash = r.id.indexOf('/')
    if (slash <= 0) continue
    const vendor = r.id.slice(0, slash).toLowerCase()
    const input = perMillion(r.pricing?.prompt), output = perMillion(r.pricing?.completion)
    if (input === undefined || output === undefined) continue
    const price: PublicPrice = { input, output }
    const cacheRead = perMillion(r.pricing?.input_cache_read)
    if (cacheRead !== undefined && cacheRead < input) price.cacheRead = cacheRead
    // Only Anthropic bills a per-token cache write; the table's figure for the others is a storage rate.
    const cacheWrite = vendor === 'anthropic' ? perMillion(r.pricing?.input_cache_write) : undefined
    if (cacheWrite !== undefined) price.cacheWrite = cacheWrite
    if (typeof r.created === 'number' && r.created > 1_500_000_000 && r.created < 4_000_000_000) price.releasedAt = new Date(r.created * 1000).toISOString()
    out.set(`${vendor}/${norm(r.id.slice(slash + 1))}`, price)
  }
  return out
}

/** null = the table could not be read this time. That is never "no price exists": callers leave rows as they are. */
export async function fetchPublicPrices(signal?: AbortSignal): Promise<Map<string, PublicPrice> | null> {
  try {
    const res = await fetch(PUBLIC_PRICE_URL, { headers: { accept: 'application/json' }, signal: signal ?? AbortSignal.timeout(20_000) })
    if (!res.ok) return null
    const map = parsePublicPriceList(await res.json())
    return map.size ? map : null
  } catch {
    return null
  }
}

/**
 * The 费用档 label from the output price (USD per million). The label used to be guessed from the model's
 * name, which called every Gemini model 低 — "gemini" contains "mini". Boundaries follow the builtin
 * list: Haiku / Flash / mini class under $6, Sonnet / GPT / Pro class up to $20, flagships from $20.
 */
export function tierFromPricing(p: Pick<NonNullable<ModelDef['pricing']>, 'output'>): CostTier {
  return p.output < 6 ? '低' : p.output < 20 ? '中' : '高'
}

export const priceSourceMark = (isoDate: string) => `public:${PUBLIC_PRICE_SOURCE} ${isoDate.slice(0, 10)}`
