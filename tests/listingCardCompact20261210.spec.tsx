// @vitest-environment jsdom
// 房源卡变短 (2026-12-10 · user, with a screenshot of three Realtor.ca cards in the AI chat:
// 「这个房源卡的长度要缩小一点，现在太长，可能文字排版再重新做一下，有些可以用图标来表示」).
//
// What changed, and what must not have:
//   • the photo is 16:9; the price and the size row share a line (the row drops under the price when
//     they do not fit); the card is a column so the note bar sits at its bottom
//   • the bed and bath icons carry the number alone — the words stay for a screen reader and as a tooltip
//   • a card from another site named the site three times (badge, 「挂牌 · Realtor.ca」, note bar): the
//     badge stays, the line is shown only when it has a brokerage to name, the note bar keeps
//     「外部房源」 and 「未经 Stayloop 核验」 and drops the name
//   • Stayloop's own cards keep 「房东直租 · Stayloop」; a brokerage keeps its bold line (O. Reg. 567/05 s.12.1)
import { afterEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import React from 'react'
import { cleanup, render } from '@testing-library/react'
import { all, only, textOf } from './helpers/dom'
import { noteWithoutSite, sizeFacts } from '@/lib/listings/cardFacts'
import type { ListingCard } from '@/lib/agent/types'

const lang = vi.hoisted(() => ({ value: 'zh' as 'zh' | 'en' }))
vi.mock('next/link', () => ({ default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => React.createElement('a', { href, ...rest }, children) }))
vi.mock('@/lib/i18n', () => ({ useT: () => ({ lang: lang.value, t: (_k: string, f?: string) => f ?? _k }) }))
vi.mock('@/lib/favorites', () => ({ favKey: () => 'k', useFavorites: () => ({ isFav: () => false, toggle: () => {} }) }))

import ListingChatCard from '../components/agent/ListingChatCard'

afterEach(() => { cleanup(); lang.value = 'zh' })

const read = (p: string) => readFileSync(p, 'utf8')
const code = (p: string) => read(p).split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n')

const REALTOR_NOTE = '外部房源 · Realtor.ca 实时 · 未经 Stayloop 验证'
const realtor: ListingCard = { id: 'r1', source: 'realtor', title: 'x', address: '211 - 6365 DRUMMOND ROAD', neighborhood: 'Dorchester', city: 'Niagara Falls', price: 1950, beds: 2, baths: 1, sqft: 600, url: 'https://www.realtor.ca/x', note: REALTOR_NOTE, note_en: 'External listing · Realtor.ca live · not verified by Stayloop' }
const building: ListingCard = { id: 'b1', source: 'rentals', title: 'x', address: '1 Example Street', city: 'Toronto', price: 1395, price_max: 2475, beds: 0, beds_max: 2, baths: 1, baths_max: 1.5, sqft_min: 346, sqft_max: 986, url: 'https://rentals.ca/x', note: '外部房源 · Rentals.ca · 未经 Stayloop 核验；这是整栋楼的挂牌，租金和户型是范围，以原页面为准', note_en: 'External listing · Rentals.ca · not verified by Stayloop; a building listing — rent and layout are ranges, see the source page' }
const own: ListingCard = { id: 's1', source: 'stayloop', title: 'x', address: '28 Avondale Ave', unit: '605', city: 'North York', price: 2650, beds: 1, baths: 1, sqft: 620, has_den: true, url: '/listings/x' }

describe('the words: a number next to an icon, the fact in words kept beside it', () => {
  it('sizeFacts gives both forms; a studio and a den keep their word', () => {
    expect(sizeFacts({ bedrooms: 2, bathrooms: 1.5, sqft: 1200, has_den: false }, 'zh')).toEqual([
      { key: 'bed', text: '2 卧', short: '2' },
      { key: 'bath', text: '1.5 浴', short: '1.5' },
      { key: 'sqft', text: '1,200 ft²', short: '1,200 ft²' },
    ])
    expect(sizeFacts({ bedrooms: 0, bathrooms: 1 }, 'zh')[0]).toEqual({ key: 'bed', text: '开间', short: '开间' })
    expect(sizeFacts({ bedrooms: 0, bathrooms: 1 }, 'en')[0].short).toBe('Studio')
    expect(sizeFacts({ bedrooms: 1, bathrooms: 1, has_den: true }, 'zh')[0]).toEqual({ key: 'bed', text: '1 卧 + 书房', short: '1 + 书房' })
    expect(sizeFacts({ bedrooms: 1, bathrooms: 1, has_den: true }, 'en')[0].short).toBe('1 + den')
  })

  it('the note loses the site and nothing else; another shape comes back untouched', () => {
    expect(noteWithoutSite(REALTOR_NOTE, 'Realtor.ca')).toBe('外部房源 · 未经 Stayloop 验证')
    expect(noteWithoutSite('外部房源 · Rentals.ca · 未经 Stayloop 核验', 'Rentals.ca')).toBe('外部房源 · 未经 Stayloop 核验')
    expect(noteWithoutSite('外部房源 · Kijiji · 未经 Stayloop 核验', 'Kijiji')).toBe('外部房源 · 未经 Stayloop 核验')
    expect(noteWithoutSite(building.note!, 'Rentals.ca')).toBe('外部房源 · 未经 Stayloop 核验；这是整栋楼的挂牌，租金和户型是范围，以原页面为准')
    expect(noteWithoutSite('External listing · Realtor.ca live · not verified by Stayloop', 'Realtor.ca')).toBe('External listing · not verified by Stayloop')
    // commercial: the price basis after the site is kept whole
    expect(noteWithoutSite('外部房源 · Realtor.ca 实时 · 报价为净租金 $/sqft/年，月租为估算、不含 TMI', 'Realtor.ca')).toBe('外部房源 · 报价为净租金 $/sqft/年，月租为估算、不含 TMI')
    // not that shape: two parts, another site in the middle, no site at all
    for (const s of ['外部房源 · 未经 Stayloop 核验', '外部房源 · Kijiji · 未经 Stayloop 核验', '这套房在你上次看过之后降了 $100']) expect(noteWithoutSite(s, 'Realtor.ca')).toBe(s)
    expect(noteWithoutSite(REALTOR_NOTE, '')).toBe(REALTOR_NOTE)
  })
})

describe('a card from another site says the site once and still says what it is', () => {
  it('Realtor.ca with no brokerage: badge, no source line, the note without the name and the whole sentence as its title', () => {
    const r = render(<ListingChatCard l={realtor} />)
    const card = only(r.container, '[data-testid="listing-card"]')
    expect(card.getAttribute('target')).toBe('_blank')
    expect(textOf(card)).toContain('REALTOR.CA')
    expect(all(card, '[data-testid="card-brokerage"]')).toEqual([])
    const note = only(card, '[data-testid="card-note"]')
    expect(textOf(note)).toBe('外部房源 · 未经 Stayloop 验证')
    expect(note.getAttribute('title')).toBe(REALTOR_NOTE)
    expect(all(note, 'svg').length).toBe(1)
    // the site is said once on the whole card
    expect(textOf(card).match(/realtor\.ca/gi)?.length).toBe(1)
  })

  it('English: the same, in English only', () => {
    lang.value = 'en'
    const r = render(<ListingChatCard l={realtor} />)
    const note = only(r.container, '[data-testid="card-note"]')
    expect(textOf(note)).toBe('External listing · not verified by Stayloop')
    expect(textOf(only(r.container, '[data-testid="listing-card"]'))).not.toMatch(/[一-鿿]/)
  })

  it('a brokerage is still named, in bold, on its own line', () => {
    const r = render(<ListingChatCard l={{ ...realtor, brokerage: 'ROYAL LEPAGE NRC REALTY, BROKERAGE' }} />)
    const line = only(r.container, '[data-testid="card-brokerage"]')
    expect(textOf(line)).toBe('挂牌 · ROYAL LEPAGE NRC REALTY, BROKERAGE')
    expect(textOf(only(line, 'b'))).toBe('ROYAL LEPAGE NRC REALTY, BROKERAGE')
  })

  it('Rentals.ca and Kijiji never had a brokerage: no line', () => {
    for (const l of [building, { ...realtor, id: 'k', source: 'kijiji' as const, note: '外部房源 · Kijiji · 未经 Stayloop 核验' }]) {
      const r = render(<ListingChatCard l={l} />)
      expect(all(r.container, '[data-testid="card-brokerage"]')).toEqual([])
      expect(textOf(only(r.container, '[data-testid="card-note"]'))).toContain('外部房源 · 未经 Stayloop 核验')
      r.unmount()
    }
  })
})

describe('the size row: icons carry the numbers', () => {
  const items = (root: ParentNode) => all(only(root, '[data-testid="card-size"]'), ':scope > span')
  it('each fact is an icon, the bare number for the eye and the words for a screen reader', () => {
    const r = render(<ListingChatCard l={realtor} />)
    const [bed, bath, area] = items(r.container)
    for (const [el, short, words] of [[bed, '2', '2 卧'], [bath, '1', '1 浴']] as const) {
      expect(all(el, 'svg').length).toBe(1)
      expect(textOf(only(el, '[aria-hidden="true"]:not(svg)'))).toBe(short)
      expect(textOf(only(el, '.sr-only'))).toBe(words)
      expect(el.getAttribute('title')).toBe(words)
    }
    // the area already reads the same with or without its icon: said once
    expect(textOf(area)).toBe('600 ft²')
    expect(all(area, '.sr-only')).toEqual([])
  })

  it('a building listing keeps its ranges, with the same three icons', () => {
    const r = render(<ListingChatCard l={building} />)
    const got = items(r.container)
    expect(got.map((el) => el.getAttribute('title'))).toEqual(['0–2 卧', '1–1.5 浴', '346–986 ft²'])
    expect(got.slice(0, 2).map((el) => textOf(only(el, '[aria-hidden="true"]:not(svg)')))).toEqual(['0–2', '1–1.5'])
    expect(textOf(got[2])).toBe('346–986 ft²')
    expect(got.every((el) => all(el, 'svg').length === 1)).toBe(true)
    expect(textOf(only(r.container, '[data-testid="card-price"]'))).toContain('$1,395–$2,475')
  })

  it("Stayloop's own card: a den keeps its word, and the source line is still there", () => {
    const r = render(<ListingChatCard l={own} />)
    const [bed] = items(r.container)
    expect(textOf(only(bed, '[aria-hidden="true"]:not(svg)'))).toBe('1 + 书房')
    expect(textOf(only(bed, '.sr-only'))).toBe('1 卧 + 书房')
    expect(textOf(only(r.container, '[data-testid="card-brokerage"]'))).toBe('房东直租 · Stayloop')
    expect(all(r.container, '[data-testid="card-note"]')).toEqual([])
  })

  it('a listing a brokerage put up keeps the brokerage in bold', () => {
    const r = render(<ListingChatCard l={{ ...own, listed_by: { name: 'Amy Chen', category: 'broker', brokerage: 'Maple Realty Inc., Brokerage', registration_no: '1234567' } as never }} />)
    const line = only(r.container, '[data-testid="card-brokerage"]')
    expect(textOf(only(line, 'b'))).toBe('Maple Realty Inc., Brokerage')
  })
})

describe('the layout lives in the one shared card', () => {
  const view = code('components/listings/ListingCardView.tsx')
  it('16:9 photo, price and size inside one wrapping row, a column so the note bar sits at the bottom', () => {
    expect(view).toContain("aspectRatio: '16 / 9'")
    expect(view).not.toContain("aspectRatio: '1.5'")
    const row = view.slice(view.indexOf('data-testid="card-price-row"'))
    expect(row.indexOf('data-testid="card-price"')).toBeGreaterThan(0)
    expect(row.indexOf('data-testid="card-size"')).toBeGreaterThan(row.indexOf('data-testid="card-price"'))
    expect(row.indexOf('data-testid="card-size"')).toBeLessThan(row.indexOf('data-testid="card-facts"'))
    expect(view).toMatch(/flexWrap: 'wrap', alignItems: 'flex-end', justifyContent: 'space-between'[^}]*\}\} data-testid="card-price-row"/)
    expect(view).toContain("display: 'flex', flexDirection: 'column', height: '100%'")
  })
  it('the size row is no smaller than before: the brokerage line under it is sized against it', () => {
    expect(view).toMatch(/fontSize: 13, color: '#171717', display: 'flex'[^}]*\}\} data-testid="card-size"/)
    expect(code('components/agent/ListingChatCard.tsx')).toContain(`fontSize: 13, color: '#3F3F46', marginTop: 4 }} data-testid="card-brokerage"`)
  })
  it('the other cards in the same grids use the same photo shape', () => {
    expect(code('app/listings/page.tsx')).not.toContain("aspectRatio: '1.5'")
    expect(code('components/agent/DraftListingChatCard.tsx')).toContain('aspect-[16/9]')
  })
})
