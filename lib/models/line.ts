// Model lines (2026-12-09). The weekly default-model upgrade (lib/models/autoUpgrade.ts) may only
// move a slot along ONE vendor line: `gemini-3.7-flash` → `gemini-3.8-flash`, `claude-sonnet-4-6` →
// `claude-sonnet-5-5`. The line is everything in the id except the version; two ids are "the same
// kind of model" only when that remainder is identical, token for token. A vendor that renames its
// tiers (`gpt-5.4` → `gpt-6.2-sol`) starts a NEW line: nothing in an id says which new name took
// over which old tier, so that step is never taken automatically (see upgradePlan.ts: such models
// are proposals a person decides on).
//
// Pure; no I/O.

export type ModelLine = {
  /** The id with its version replaced by `#`: `gemini-#-flash`, `claude-sonnet-#`, `gpt-#`, `qwen#-max`. */
  key: string
  /** Version components, most significant first: `4-6` and `4.6` are both [4, 6]. */
  version: number[]
}

const DATED = /^(?:20\d{6}|\d{8})$/ // -20251001 pinned snapshot suffix
const PLAIN = /^\d+(?:\.\d+)*$/ // 4 · 3.7 · 6.2
const PREFIXED = /^([a-z]+)(\d+(?:\.\d+)*)$/ // qwen3.8 · k3 · v4

const nums = (s: string): number[] => s.split('.').map((n) => Number(n))

/**
 * Split a model id into its line and version. null = the id names no fixed version (`gemini-flash-latest`,
 * `deepseek-flash`): an alias moves when the vendor says so, so it is neither a line to follow nor a
 * version to move to.
 */
export function parseModelLine(id: string): ModelLine | null {
  const raw = String(id || '').trim().toLowerCase().replace(/^models\//, '')
  if (!raw || raw.length > 96) return null
  const tokens = raw.split('-').filter((t) => t !== '')
  if (tokens.includes('latest')) return null
  const key: string[] = []
  let version: number[] | null = null
  let open = false // still inside the first run of version tokens
  for (const t of tokens) {
    if (DATED.test(t)) { open = false; continue }
    if (PLAIN.test(t)) {
      if (version === null) { version = nums(t); key.push('#'); open = true; continue }
      if (open) { version.push(...nums(t)); continue } // claude-sonnet-4-6 → [4, 6]
      key.push(t); continue // a later number is part of the name, not the version
    }
    const m = version === null ? PREFIXED.exec(t) : null
    if (m) { version = nums(m[2]); key.push(`${m[1]}#`); open = true; continue }
    open = false
    key.push(t)
  }
  if (!version || version.some((n) => !Number.isFinite(n))) return null
  return { key: key.join('-'), version }
}

/** > 0 when a is the later version. Shorter is older when one is a prefix of the other: 5 < 5.5. */
export function compareVersions(a: number[], b: number[]): number {
  const n = Math.max(a.length, b.length)
  for (let i = 0; i < n; i++) {
    const x = a[i], y = b[i]
    if (x === undefined) return -1
    if (y === undefined) return 1
    if (x !== y) return x - y
  }
  return 0
}

/** `candidate` is a later version on the very line `current` is on. */
export function isNewerOnSameLine(current: string, candidate: string): boolean {
  const a = parseModelLine(current), b = parseModelLine(candidate)
  return !!a && !!b && a.key === b.key && compareVersions(b.version, a.version) > 0
}

/**
 * Variants built for one trade or one modality. They share a vendor and often a price with the general
 * model, which is exactly why a price-and-date comparison would pick them; they are never suggested as
 * a slot default.
 */
const SPECIALISED = /(?:^|[-_/.])(?:healthcare|medical|legal|law|cyber|security|code|coder|codex|character|roleplay|customtools|research|doc|decision|omni|audio|image|vision|search|translate|guard|safety|instruct|batch|highspeed|ultraspeed|preview|exp|experimental|beta)(?:$|[-_/.\d])/
export function isSpecialisedVariant(id: string): boolean {
  return SPECIALISED.test(String(id || '').toLowerCase())
}

/**
 * A vendor's smaller tier, by the word vendors use for it. `gemini-3.9-flash-lite` next to `gemini-3.7-flash`
 * is newer and inside the price band, and it is a step down: it is never offered in place of a model
 * whose own name does not carry the word. Whole tokens only — "gemini" is not "mini".
 */
const SMALLER = new Set(['lite', 'mini', 'nano', 'small', 'tiny', 'micro'])
export function isSmallerTier(currentId: string, candidateId: string): boolean {
  const words = (id: string) => String(id || '').toLowerCase().split(/[-_/.]/).filter((t) => SMALLER.has(t))
  const have = new Set(words(currentId))
  return words(candidateId).some((w) => !have.has(w))
}
