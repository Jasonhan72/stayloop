'use client'

// The product page's opening picture (2026-12-30): the products as a ring of scene cards turning in 3D —
// the one in front is named and links to its block, the others stand turned away on either side. Plain CSS
// transforms in one perspective; no library, no canvas. It turns by itself every few seconds until the
// visitor points at it, focuses it or picks a card; under reduced motion it does not turn by itself.
// The first render is always the first product in front (nothing here reads the clock or the browser).
import { useEffect, useState } from 'react'

export type OrbitItem = { id: string; img: string; alt: string; name: string; line: string; color: string }

const TURN_MS = 3600

export default function ProductOrbit({ items, zh }: { items: OrbitItem[]; zh: boolean }) {
  const n = items.length
  const [front, setFront] = useState(0)
  const [held, setHeld] = useState(false)

  useEffect(() => {
    if (held || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return
    const t = window.setInterval(() => setFront((x) => (x + 1) % n), TURN_MS)
    return () => window.clearInterval(t)
  }, [held, n])

  const half = Math.floor(n / 2)
  return (
    <div
      className="relative mx-auto w-full [--w:min(76vw,560px)]"
      onPointerEnter={(e) => { if (e.pointerType === 'mouse') setHeld(true) }}
      onPointerLeave={() => setHeld(false)}
      onFocus={() => setHeld(true)}
      onBlur={() => setHeld(false)}
      data-testid="platform-orbit"
    >
      <div className="relative mx-auto h-[calc(var(--w)*0.667)] [perspective:1500px]" style={{ transformStyle: 'preserve-3d' }}>
        {items.map((it, k) => {
          // where this card stands, counted from the front one: … -2 -1 0 1 2 …
          const d = ((k - front + n + half) % n) - half
          const a = Math.abs(d)
          const gone = a > 2
          return (
            <a
              key={it.id}
              href={`#${it.id}`}
              aria-label={zh ? `${it.name}：${it.line}` : `${it.name}: ${it.line}`}
              aria-current={d === 0 ? 'true' : undefined}
              tabIndex={gone ? -1 : 0}
              onClick={(e) => { if (d !== 0) { e.preventDefault(); setFront(k); setHeld(true) } }}
              data-testid="platform-orbit-card"
              className="absolute left-1/2 top-0 block w-[var(--w)] overflow-hidden rounded-[22px] bg-white shadow-[0_40px_80px_-40px_rgba(27,27,60,0.6)] ring-1 ring-black/5 sm:rounded-[30px]"
              style={{
                marginLeft: 'calc(var(--w) / -2)',
                transform: `translateX(${d * 58}%) translateZ(${-a * 190}px) rotateY(${d * -34}deg)`,
                opacity: gone ? 0 : 1 - a * 0.22,
                zIndex: 10 - a,
                pointerEvents: gone ? 'none' : undefined,
                // a card that wraps round the back goes dark first and only then moves, so it never flies across the front
                transition: gone ? 'opacity .2s linear, transform 0s linear .2s' : 'transform .9s cubic-bezier(.2,.75,.2,1), opacity .6s linear',
              }}
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={it.img} alt={it.alt} width={960} height={640} loading={k < 2 || k === n - 1 ? 'eager' : 'lazy'} decoding="async" className="block aspect-[3/2] w-full object-cover" />
              <span className="absolute inset-x-0 bottom-0 flex items-end justify-between gap-3 px-4 pb-3.5 pt-16 text-left text-white sm:px-6 sm:pb-5" style={{ background: 'linear-gradient(180deg,rgba(11,11,30,0) 0%,rgba(11,11,30,0.78) 100%)' }}>
                <span className="min-w-0">
                  <span className="flex items-center gap-2 text-[17px] font-semibold leading-tight sm:text-[22px]">
                    <span aria-hidden className="h-2.5 w-2.5 flex-none rounded-full ring-2 ring-white/70" style={{ background: it.color }} />
                    {it.name}
                  </span>
                  <span className="mt-1 block text-[12.5px] leading-snug text-white/85 max-sm:line-clamp-1 sm:text-[14.5px]">{it.line}</span>
                </span>
                <span aria-hidden className="flex h-9 w-9 flex-none items-center justify-center rounded-full bg-white/95 text-[16px] font-bold text-ink max-sm:hidden">↓</span>
              </span>
            </a>
          )
        })}
      </div>
      <div className="mt-6 flex justify-center gap-1.5 sm:mt-8" role="tablist" aria-label={zh ? '选择产品' : 'Pick a product'}>
        {items.map((it, k) => (
          <button
            key={it.id}
            type="button"
            role="tab"
            aria-selected={k === front}
            aria-label={it.name}
            onClick={() => { setFront(k); setHeld(true) }}
            className="flex h-6 items-center px-1"
          >
            <span className={`block h-1.5 rounded-full transition-all duration-500 ${k === front ? 'w-7 bg-[#00ACE4]' : 'w-1.5 bg-[#B9CCDA]'}`} />
          </button>
        ))}
      </div>
    </div>
  )
}
