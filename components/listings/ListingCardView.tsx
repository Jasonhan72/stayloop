'use client'
// THE listing card (2026-10-27 · user: 「对话框里的房源卡片和房源页面的要对齐，或者用同一个」).
// One presentational component for every surface that shows a listing as a
// card: the /listings browse grid and the AI chat results (Stayloop rows,
// outside-site results, commercial spaces). Callers compute the words
// (lib/listings/cardFacts) and pass nodes for the parts that differ (the
// corner badge, the source line, extra chips, the note bar); the layout,
// sizes and order live here only:
//   image (corner badge · heart · dots or counter)
//   kicker (type · neighbourhood) → title (address, unit once) → test badge
//   price and the size row on one line (the row drops under the price when they do not fit)
//   → concrete facts → source line → amenities · chips
//   note bar
//
// 2026-12-10 (user, with a screenshot of three chat cards: 「这个房源卡的长度要缩小一点，现在太长，可能文字
// 排版再重新做一下，有些可以用图标来表示」): the photo is 16:9 instead of 3:2, the price and the size row share
// a line, the bed and bath icons carry the number alone (the words stay for screen readers and as a
// tooltip), the note bar is one icon and one line, and the card is a column so the note bar sits at the
// bottom of a card stretched by a taller neighbour instead of leaving white under it.
import Link from 'next/link'
import type { CSSProperties, ReactNode } from 'react'
import FavHeart from '@/components/FavHeart'
import { TEST_LISTING_LABEL } from '@/lib/listingVisibility'

/** `short` (with a `key`) is what stands next to the icon; `text` is the fact in words. */
export type CardSize = { key?: 'bed' | 'bath' | 'sqft'; text: string; short?: string }

export type ListingCardViewProps = {
  zh: boolean
  href: string
  /** Opens in a new tab (an outside site). */
  external?: boolean
  image: string | null
  /** Background when there is no photo (the browse grid's two-colour gradient). */
  fallback?: string
  photoCount?: number | null
  /** Corner badge: the verification chip on /listings, REALTOR.CA / VERIFIED in chat. */
  topLeft?: ReactNode
  fav: boolean
  onToggleFav: () => void
  kicker?: string | null
  title: string
  isTest?: boolean
  /** Replaces the default "$N/月" (commercial pricing). */
  priceNode?: ReactNode
  price?: number | null
  size: CardSize[]
  facts?: string[]
  sourceLine?: ReactNode
  amenities?: string[]
  /** After the amenities: a required-stamp chip, warnings. */
  chips?: ReactNode
  /** `full` is the whole sentence when `text` is a shortened form of it (the bar's title). */
  note?: { text: string; tone: 'external' | 'info'; full?: string } | null
  active?: boolean
  onMouseEnter?: () => void
}

// Small line icons for the size row (bed · bath · area); decorative, the text carries the meaning.
export function SizeIcon({ kind }: { kind: 'bed' | 'bath' | 'sqft' }) {
  const common = { width: 14, height: 14, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const, 'aria-hidden': true, style: { color: '#6B7280', flex: 'none' } }
  if (kind === 'bed') return <svg {...common}><path d="M3 18v-7a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v7" /><path d="M3 15h18" /><path d="M6 9V6a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v3" /></svg>
  if (kind === 'bath') return <svg {...common}><path d="M4 12h16v3a4 4 0 0 1-4 4H8a4 4 0 0 1-4-4v-3z" /><path d="M6 12V6a2 2 0 0 1 4 0" /><path d="M7 19l-1 2M17 19l1 2" /></svg>
  return <svg {...common}><path d="M4 4h16v16H4z" /><path d="M4 9h5V4M15 20v-5h5" /></svg>
}

// The mark at the head of the note bar: an arrow leaving a box for a card that opens another site, an "i" otherwise.
function NoteIcon({ external }: { external: boolean }) {
  const common = { width: 12, height: 12, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const, 'aria-hidden': true, style: { flex: 'none', marginTop: 2 } }
  if (external) return <svg {...common}><path d="M14 4h6v6" /><path d="M20 4l-9 9" /><path d="M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" /></svg>
  return <svg {...common}><circle cx="12" cy="12" r="9" /><path d="M12 11v5M12 8h.01" /></svg>
}

const heartStyle: CSSProperties = { position: 'absolute', top: 10, right: 10, width: 30, height: 30, background: 'rgba(0,0,0,0.50)', border: 'none', borderRadius: '50%', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#fff' }

export default function ListingCardView(p: ListingCardViewProps) {
  const { zh } = p
  const bg = p.image ? `url(${p.image}) center/cover no-repeat${p.fallback ? `, ${p.fallback}` : ''}` : p.fallback || '#EEF2F5'
  const inner = (
    <>
      <div style={{ aspectRatio: '16 / 9', background: bg, position: 'relative', flex: 'none' }}>
        {p.topLeft}
        <FavHeart fav={p.fav} onToggle={p.onToggleFav} zh={zh} style={heartStyle} />
        {p.photoCount && p.photoCount > 1 && (p.photoCount <= 8 ? (
          <span style={{ position: 'absolute', bottom: 10, left: 0, right: 0, display: 'flex', justifyContent: 'center', gap: 4 }} aria-label={zh ? `${p.photoCount} 张照片` : `${p.photoCount} photos`} data-testid="card-photo-dots">
            {Array.from({ length: p.photoCount }, (_, i) => <span key={i} style={{ width: 6, height: 6, borderRadius: '50%', background: i === 0 ? '#fff' : 'rgba(255,255,255,0.55)' }} />)}
          </span>
        ) : (
          <span style={{ position: 'absolute', bottom: 10, right: 10, background: 'rgba(0,0,0,0.65)', color: '#fff', padding: '3px 8px', borderRadius: 4, fontFamily: 'JetBrains Mono, monospace', fontSize: 10.5 }} data-testid="card-photo-count">
            1 / {p.photoCount}
          </span>
        ))}
      </div>
      <div style={{ padding: 12, flex: '1 1 auto' }} data-testid="card-body">
        {p.kicker && <div style={{ fontSize: 12, color: '#71717A' }} data-testid="card-kicker">{p.kicker}</div>}
        <div style={{ fontSize: 15, fontWeight: 700, color: '#1B1B3C', marginTop: 2, lineHeight: 1.3 }} data-testid="card-address">{p.title}</div>
        {p.isTest && (
          <div className="mt-1 inline-block rounded-md border border-amber-300 bg-amber-50 px-2 py-0.5 text-[11px] font-bold text-amber-800" data-testid="test-listing-badge">
            {zh ? TEST_LISTING_LABEL.zh : TEST_LISTING_LABEL.en}
          </div>
        )}
        {/* Price left, size right, on one line; the size row drops under the price when the two do not fit. */}
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'flex-end', justifyContent: 'space-between', columnGap: 8, rowGap: 3, marginTop: 5 }} data-testid="card-price-row">
          {p.priceNode ?? (
            <div style={{ fontSize: 20, fontWeight: 700, letterSpacing: '-0.01em', lineHeight: 1.25 }} data-testid="card-price">
              ${(p.price ?? 0).toLocaleString()}
              <small style={{ fontSize: 12, fontWeight: 500, color: '#71717A' }}>{zh ? '/月' : '/mo'}</small>
            </div>
          )}
          {p.size.length > 0 && (
            <div style={{ fontSize: 13, color: '#171717', display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', paddingBottom: 3 }} data-testid="card-size">
              {p.size.map((f, i) => (
                <span key={`${f.key ?? 'x'}-${i}`} title={f.key && f.short ? f.text : undefined} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontWeight: 600, whiteSpace: f.key ? 'nowrap' : undefined }}>
                  {f.key && <SizeIcon kind={f.key} />}
                  {f.key && f.short && f.short !== f.text ? (
                    <>
                      <span aria-hidden="true">{f.short}</span>
                      <span className="sr-only">{f.text}</span>
                    </>
                  ) : f.text}
                </span>
              ))}
            </div>
          )}
        </div>
        {p.facts && p.facts.length > 0 && <div style={{ fontSize: 12.5, color: '#3F3F46', marginTop: 4 }} data-testid="card-facts">{p.facts.join(' · ')}</div>}
        {p.sourceLine}
        {((p.amenities && p.amenities.length > 0) || p.chips) && (
          <div style={{ display: 'flex', gap: 5, marginTop: 6, flexWrap: 'wrap', alignItems: 'center' }}>
            {p.amenities && p.amenities.length > 0 && <span style={{ fontSize: 12, color: '#71717A' }} data-testid="card-amenities">{p.amenities.join(' · ')}</span>}
            {p.chips}
          </div>
        )}
      </div>
      {p.note && (
        <div title={p.note.full && p.note.full !== p.note.text ? p.note.full : undefined} style={{ flex: 'none', display: 'flex', alignItems: 'flex-start', gap: 6, borderTop: '1px solid #E8E2D2', padding: '7px 12px', fontSize: 11.5, lineHeight: 1.4, background: p.note.tone === 'external' ? 'rgba(180,83,9,0.05)' : 'rgba(0,172,228,0.05)', color: p.note.tone === 'external' ? '#92400E' : '#5B21B6' }} data-testid="card-note">
          <NoteIcon external={p.note.tone === 'external'} />
          <span style={{ minWidth: 0 }}>{p.note.text}</span>
        </div>
      )}
    </>
  )
  const style: CSSProperties = { border: '1px solid #E8E2D2', borderRadius: 12, overflow: 'hidden', boxShadow: p.active ? '0 12px 28px rgba(0,0,0,0.10)' : 'none', transform: p.active ? 'translateY(-1px)' : 'none', display: 'flex', flexDirection: 'column', height: '100%' }
  if (p.external) {
    return <a href={p.href} target="_blank" rel="noopener noreferrer" onMouseEnter={p.onMouseEnter} className="bg-white transition" style={style} data-testid="listing-card">{inner}</a>
  }
  return <Link href={p.href} onMouseEnter={p.onMouseEnter} className="bg-white transition" style={style} data-testid="listing-card">{inner}</Link>
}
