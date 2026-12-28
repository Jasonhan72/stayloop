// 个人 agent 的连接 · the switch (app_config key 'agent_connect'), server-only, 60 s cache.
// Off when the row is missing or unreadable. audience 'test' = administrators and accounts on our
// own domain (the test accounts) — decided from the email address and admin_users, never from
// user_metadata, which a person can write themselves. 'all' = every signed-in account.
import { createClient, type SupabaseClient } from '@supabase/supabase-js'

/**
 * `cards` (2026-12-13): listing tools also hand their result to a view that draws it as Stayloop's
 * listing cards inside the agent's product (lib/mcp/apps.ts). Only an explicit `true` opens it; off,
 * the endpoint is exactly what it was — no view, no `resources/*`, nothing extra on a result.
 */
export type LinkConfig = {
  enabled: boolean
  audience: 'test' | 'all'
  cards: boolean
  /**
   * `handshake_first` (2026-12-14): callers told at the probe to come in by the handshake
   * (lib/mcp/jsonrpc.ts `handshakeFirst`) — beginnings of client names or User-Agents, `*` =
   * everyone, empty = nobody. A compatibility shim for a product whose 2026-07-28 client does less
   * than its handshake client; putting an entry in or taking it out needs no deploy.
   */
  handshakeFirst: string[]
}
export const LINK_CONFIG_DEFAULTS: LinkConfig = { enabled: false, audience: 'test', cards: false, handshakeFirst: [] }

/** What a connection may do per hour / hold at once. The one place these numbers live. */
export const LINK_LIMITS = {
  /** Connections one account may have at the same time; the least recently used gives way to a new one. */
  linksPerAccount: 5,
  /** Tool calls per connection per hour. */
  callsPerLinkPerHour: 120,
  /** Tool calls across every connection per hour (site-wide ceiling). */
  callsSiteWidePerHour: 6000,
  /** Dynamic registrations per address per hour / site-wide per hour. */
  registerPerIpPerHour: 20,
  registerSiteWidePerHour: 300,
  /** Token-endpoint requests per address per hour / site-wide per hour. */
  tokenPerIpPerHour: 240,
  tokenSiteWidePerHour: 6000,
  /** Exchanges with the AI Agent: per connection in any 24 hours, site-wide per hour, characters per question, earlier exchanges sent along as context. */
  askPerLinkPerDay: 30,
  askSiteWidePerHour: 300,
  askMaxChars: 2000,
  askHistoryTurns: 4,
  /**
   * Acting for the account (第三期): confirmed actions per connection in any 24 hours, confirmation
   * sheets open at once, sheets prepared per connection in 24 hours, how long a sheet stays open,
   * confirmed actions site-wide per hour, and after-the-fact notice emails per account per hour.
   */
  actPerLinkPerDay: 50,
  actOpenSheetsPerLink: 5,
  actPreparedPerLinkPerDay: 200,
  actSheetTtlMs: 10 * 60_000,
  actSiteWidePerHour: 600,
  actNoticeMailsPerHour: 30,
  /** Largest request body the MCP endpoint reads. */
  maxBodyBytes: 256 * 1024,
} as const

/** Pure: a raw app_config value → a sane config. */
export function parseLinkConfig(raw: unknown): LinkConfig {
  const v = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const list = Array.isArray(v.handshake_first) ? v.handshake_first.filter((x): x is string => typeof x === 'string' && x.trim().length > 0 && x.length <= 48).slice(0, 8) : []
  return { enabled: v.enabled === true, audience: v.audience === 'all' ? 'all' : 'test', cards: v.cards === true, handshakeFirst: list }
}

/** Pure: may this account connect an agent? */
export function linkAvailableFor(cfg: LinkConfig, who: { email: string | null | undefined; isAdmin: boolean }): boolean {
  if (!cfg.enabled) return false
  if (cfg.audience === 'all') return true
  return who.isAdmin || /@stayloop\.ai$/i.test((who.email ?? '').trim())
}

let cache: { value: LinkConfig; at: number } | null = null
const TTL_MS = 60_000

export async function loadLinkConfig(admin?: SupabaseClient): Promise<LinkConfig> {
  if (cache && Date.now() - cache.at < TTL_MS) return cache.value
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!admin && (!url || !key)) return LINK_CONFIG_DEFAULTS
  try {
    const sb = admin ?? createClient(url as string, key as string, { auth: { persistSession: false, autoRefreshToken: false } })
    const { data, error } = await sb.from('app_config').select('value').eq('key', 'agent_connect').maybeSingle()
    if (error) throw error
    const value = parseLinkConfig((data as { value?: unknown } | null)?.value)
    cache = { value, at: Date.now() }
    return value
  } catch {
    // A read that failed is not an answer. With an earlier good value, go on with it for another
    // minute. With none — a fresh isolate whose first read failed — this request is answered "off"
    // and the next one asks again: remembered for a minute, that one failure took the listing
    // cards and the handshake-first list away from every request the isolate served meanwhile,
    // and a client keeps the tool list it was given then for hours (code review 2026-12-27).
    if (!cache) return LINK_CONFIG_DEFAULTS
    cache = { value: cache.value, at: Date.now() }
    return cache.value
  }
}

/** Test hook: forget the cached switch. */
export function resetLinkConfigCache(): void {
  cache = null
}
