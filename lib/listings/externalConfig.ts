// External listing sources · the switch (app_config key 'external_listings'), server-only, 60 s cache.
//
// The AI conversation may read list pages on Realtor.ca / Rentals.ca / Kijiji and show
// what it finds as cards (lib/agent/listingSearch.ts). Everything about that is decided here:
//   { "enabled": true, "audience": "all", "sources": { "realtor": true, "rentals": true, "kijiji": true },
//     "photos": true, "per_caller_per_hour": 20, "site_wide_per_hour": 400 }
// No row, an unreadable row or a dirty value = OFF: the reply links to the sites instead,
// which is what it did from 2026-10-13 to 2026-12-08. Turning one source off is one value
// in that row and takes effect within a minute, without a deploy.
import { createClient } from '@supabase/supabase-js'
import { EXTERNAL_SOURCES, type ExternalSource } from './externalSources'

export type ExternalListingsConfig = {
  enabled: boolean
  audience: 'test' | 'all'
  allowUserIds: string[]
  sources: Record<ExternalSource, boolean>
  /** Show the source site's own photo on the card (hot-linked, never stored). Off = cards without photos. */
  photos: boolean
  /** Searches that read other sites, per caller per hour (an account, or an IP bucket for the preview). */
  perCallerPerHour: number
  siteWidePerHour: number
}

export const EXTERNAL_LISTINGS_DEFAULTS: ExternalListingsConfig = {
  enabled: false,
  audience: 'test',
  allowUserIds: [],
  sources: { realtor: false, rentals: false, kijiji: false },
  photos: true,
  perCallerPerHour: 20,
  siteWidePerHour: 400,
}

/** Pure: a raw app_config value → a sane config. A source is on only when its value is literally `true`. */
export function parseExternalListingsConfig(raw: unknown): ExternalListingsConfig {
  const v = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const src = (v.sources && typeof v.sources === 'object' ? v.sources : {}) as Record<string, unknown>
  const num = (x: unknown, d: number, lo: number, hi: number) => (typeof x === 'number' && Number.isFinite(x) ? Math.min(hi, Math.max(lo, Math.round(x))) : d)
  return {
    enabled: v.enabled === true,
    audience: v.audience === 'all' ? 'all' : 'test',
    allowUserIds: Array.isArray(v.allow_user_ids) ? v.allow_user_ids.filter((x): x is string => typeof x === 'string' && /^[0-9a-f-]{36}$/i.test(x)) : [],
    sources: { realtor: src.realtor === true, rentals: src.rentals === true, kijiji: src.kijiji === true },
    photos: v.photos !== false,
    perCallerPerHour: num(v.per_caller_per_hour, EXTERNAL_LISTINGS_DEFAULTS.perCallerPerHour, 1, 200),
    siteWidePerHour: num(v.site_wide_per_hour, EXTERNAL_LISTINGS_DEFAULTS.siteWidePerHour, 1, 5000),
  }
}

/** Pure: which sources this caller's search may read. 'test' → listed accounts only; 'all' → everyone, the preview included. */
export function externalSourcesFor(cfg: ExternalListingsConfig, who: { userId: string | null; anonymous: boolean }): ExternalSource[] {
  if (!cfg.enabled) return []
  if (cfg.audience !== 'all' && (who.anonymous || !who.userId || !cfg.allowUserIds.includes(who.userId))) return []
  return EXTERNAL_SOURCES.filter((s) => cfg.sources[s])
}

let cache: { value: ExternalListingsConfig; at: number } | null = null
const TTL_MS = 60_000

export async function loadExternalListingsConfig(): Promise<ExternalListingsConfig> {
  if (cache && Date.now() - cache.at < TTL_MS) return cache.value
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !key) return EXTERNAL_LISTINGS_DEFAULTS
  try {
    const sb = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } })
    const { data, error } = await sb.from('app_config').select('value').eq('key', 'external_listings').maybeSingle()
    if (error) throw error
    const value = parseExternalListingsConfig(data?.value)
    cache = { value, at: Date.now() }
    return value
  } catch {
    // An unreadable switch is an OFF switch: a row that says "off" must never be lost to a read error.
    cache = { value: EXTERNAL_LISTINGS_DEFAULTS, at: Date.now() }
    return cache.value
  }
}
