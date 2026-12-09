// 对话里做租客筛查 · which model may be handed an applicant's documents or a report (2026-12-08).
//
// The conversation model is the person's own choice (/settings/models), and that list includes
// providers on mainland-China endpoints and two free-form gateways. An applicant never chose any of
// that: on a turn that carries their documents or their report, the turn is served only by a provider
// the screening pipeline uses by default and the privacy page names for it — Anthropic, OpenAI, Google —
// whatever the account has picked for ordinary turns. Checked by the key AND the host, the same pair
// lib/modelConfig.ts uses to stop a catalogue row from sending a key somewhere else.
//
// Pure.
import type { CatalogModel } from '@/lib/modelConfig'

const OPENAI_COMPAT_HOSTS: Record<string, string> = {
  OPENAI_API_KEY: 'api.openai.com',
  GEMINI_API_KEY: 'generativelanguage.googleapis.com',
}

export const APPLICANT_DATA_PROVIDERS = ['Anthropic', 'OpenAI', 'Google'] as const

/** May this catalogue model serve a turn that carries applicant material? */
export function servesApplicantData(def: Pick<CatalogModel, 'provider' | 'apiKeyEnv' | 'baseUrl'> | null | undefined): boolean {
  if (!def) return false
  if (def.provider === 'anthropic') return def.apiKeyEnv === 'ANTHROPIC_API_KEY' && !def.baseUrl
  const host = OPENAI_COMPAT_HOSTS[def.apiKeyEnv]
  if (!host || !def.baseUrl) return false
  try {
    const u = new URL(def.baseUrl)
    return u.protocol === 'https:' && u.hostname === host
  } catch {
    return false
  }
}

/**
 * The model for such a turn: the person's pick when it qualifies, else the site's default for
 * conversations when that qualifies, else the built-in default (Anthropic).
 */
export function pinForApplicantData<T extends Pick<CatalogModel, 'provider' | 'apiKeyEnv' | 'baseUrl'>>(chosen: T, siteDefault: T | null | undefined, builtin: T): T {
  if (servesApplicantData(chosen)) return chosen
  if (siteDefault && servesApplicantData(siteDefault)) return siteDefault
  return builtin
}
