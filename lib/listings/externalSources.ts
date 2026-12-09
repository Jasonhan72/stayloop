// External listing sources policy (2026-10-13; chat search restored 2026-12-08).
//
// PropTx (TRREB) refused Stayloop's IDX/VOW request on 2026-10-13: MLS feeds
// may only power a member brokerage's own branded site, and no MLS data may be
// processed by any AI. CREA's DDF has the same structure and REALTOR.ca's terms
// forbid commercial use without written authority. Stayloop stopped READING
// Realtor.ca that day and linked to it instead.
//
// 2026-12-08, the owner's decision (「要抓取其他网站的房源的功能恢复使用…所有人的agent都可以
// 使用」, sources:「两类都要」): the AI conversation searches other sites again —
// Realtor.ca, Rentals.ca and Kijiji. What that means and does not mean:
//   - It is governed by app_config.external_listings (lib/listings/externalConfig.ts):
//     one switch per source, off in seconds without a deploy. No row = off.
//   - Plain page reads only. A page that answers with a bot check, a challenge
//     or a login wall is "unavailable" and the reply falls back to links —
//     no proxy pool, no retries dressed up as a browser (lib/agent/externalRentals.ts).
//   - Only list pages each site's robots.txt allows; filters robots.txt
//     disallows (price, sort, facet query strings) are never put in a URL.
//   - The page text is parsed by code and shown as cards that link back to the
//     source. It is never handed to a model, never stored, never put in
//     `listings`, the public catalogue or the personal-agent MCP.
//   - The standing risk is the Realtor.ca source: PropTx's refusal is in
//     writing. Turning it off is `sources.realtor = false`.
//
// REALTOR_LIVE_READS still governs everything that would STORE or REFRESH
// Realtor.ca rows (the freshness cron, the admin card, the import scripts):
// those stay off, and the constant is not an env flag.
// See design/proptx-refusal-and-listings-strategy-2026-10.md.

export const REALTOR_LIVE_READS = false as const

export type ExternalSource = 'realtor' | 'rentals' | 'kijiji'
export const EXTERNAL_SOURCES: readonly ExternalSource[] = ['realtor', 'rentals', 'kijiji']
export const EXTERNAL_SOURCE_LABEL: Record<ExternalSource, string> = { realtor: 'Realtor.ca', rentals: 'Rentals.ca', kijiji: 'Kijiji' }

/** True for a card that came from another site (anything that is not Stayloop's own listing). */
export function isExternalSource(source: string | null | undefined): source is ExternalSource {
  return source === 'realtor' || source === 'rentals' || source === 'kijiji'
}

/** "Realtor.ca、Rentals.ca" — the sources a note names, in the fixed order. */
export function sourceNames(sources: readonly ExternalSource[], zh: boolean): string {
  const names = EXTERNAL_SOURCES.filter((s) => sources.includes(s)).map((s) => EXTERNAL_SOURCE_LABEL[s])
  return names.join(zh ? '、' : ', ')
}

export type ExternalLink = { label: string; url: string; site: 'realtor' | 'rentals' | 'kijiji' }

const MLS_HOSTS = /(^|\.)(realtor\.ca|realtor\.com|mls\.ca|propertysearch\.ca|onregional\.ca|torontomls\.net|treb3pv\.com)$/i

/** True for Realtor.ca / MLS hosts whose pages Stayloop must not read. */
export function isMlsHost(url: string): boolean {
  try {
    // `www.realtor.ca.` (trailing dot) is the same host; the pattern ends in `$` (S2-8).
    return MLS_HOSTS.test(new URL(url).hostname.replace(/\.+$/, ''))
  } catch {
    return false
  }
}

export const MLS_READ_REFUSED_REASON = 'A pasted Realtor.ca / MLS listing page is not opened by Stayloop; ask the person for the details instead'

// Rentals.ca city pages (verified format: rentals.ca/<city>) and Kijiji's
// for-rent category for the GTA / City of Toronto. Only cities whose slug is
// known are linked; anything else falls back to the Toronto / GTA page.
const RENTALS_CA_CITIES: Record<string, string> = {
  toronto: 'toronto', mississauga: 'mississauga', markham: 'markham', 'richmond hill': 'richmond-hill', vaughan: 'vaughan',
  brampton: 'brampton', oakville: 'oakville', burlington: 'burlington', pickering: 'pickering', ajax: 'ajax', whitby: 'whitby',
  oshawa: 'oshawa', newmarket: 'newmarket', aurora: 'aurora', scarborough: 'toronto', 'north york': 'toronto', etobicoke: 'toronto',
  'greater toronto area': 'toronto', gta: 'toronto',
  hamilton: 'hamilton', ottawa: 'ottawa', montreal: 'montreal', montréal: 'montreal', 'kitchener': 'kitchener', waterloo: 'waterloo', london: 'london',
}

/** The Rentals.ca city slug for a city we know, else null — a reader must not fall back to another city. */
export function rentalsCaCity(city: string | null | undefined): string | null {
  return RENTALS_CA_CITIES[(city || '').trim().toLowerCase()] ?? null
}

export function rentalsCaUrl(city: string | null | undefined): string {
  const key = (city || '').trim().toLowerCase()
  const slug = RENTALS_CA_CITIES[key] || 'toronto'
  return `https://rentals.ca/${slug}`
}

export function kijijiUrl(city: string | null | undefined): string {
  const key = (city || '').trim().toLowerCase()
  const toronto = !key || key === 'toronto' || key === 'scarborough' || key === 'north york' || key === 'etobicoke'
  return toronto
    ? 'https://www.kijiji.ca/b-for-rent/city-of-toronto/c30349001l1700273'
    : 'https://www.kijiji.ca/b-for-rent/gta-greater-toronto-area/c30349001l1700272'
}

// Shown when the external sites were not read (switch off, or this account is outside the audience).
export const EXTERNAL_LINKS_NOTE = {
  zh: '这次没有读取外站的房源。按你的条件直接打开这些站点：',
  en: 'Other sites were not read this time. Open these with your criteria:',
}
