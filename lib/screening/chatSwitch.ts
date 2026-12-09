// 对话里做租客筛查 · is it open to everybody? Server-only, 60 s cache.
//
// Whether an ACCOUNT may screen in the conversation is the database's answer (rpc screening_chat_gate,
// lib/screening/chatGate.ts) and nothing here replaces it. This reader exists for the one caller that has no
// account to ask about: the signed-out preview. While the switch is on for the test audience only, the
// preview behaves as it always did. Once it is on for everybody, a signed-out 「帮我查一查这个租客」 is
// refused the way an account without KYC is — the files that came with it are not handed to the model
// (app/api/agent/turn/route.ts). No row, an unreadable row or a dirty value = not open.
import { createClient } from '@supabase/supabase-js'

export type ScreeningChatSwitch = { enabled: boolean; audience: 'test' | 'all' }
export const SCREENING_CHAT_OFF: ScreeningChatSwitch = { enabled: false, audience: 'test' }

/** Pure: a raw app_config value → the switch. Only a literal `true` / `'all'` counts. */
export function parseScreeningChatSwitch(raw: unknown): ScreeningChatSwitch {
  const v = (raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>
  return { enabled: v.enabled === true, audience: v.audience === 'all' ? 'all' : 'test' }
}

let cache: { value: ScreeningChatSwitch; at: number } | null = null
const TTL_MS = 60_000

export async function screeningChatOpenToAll(): Promise<boolean> {
  if (cache && Date.now() - cache.at < TTL_MS) return cache.value.enabled && cache.value.audience === 'all'
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY
  let value = SCREENING_CHAT_OFF
  if (url && key) {
    try {
      const sb = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } })
      const { data, error } = await sb.from('app_config').select('value').eq('key', 'screening_chat').maybeSingle()
      if (error) throw error
      value = parseScreeningChatSwitch(data?.value)
    } catch {
      value = SCREENING_CHAT_OFF
    }
  }
  cache = { value, at: Date.now() }
  return value.enabled && value.audience === 'all'
}
