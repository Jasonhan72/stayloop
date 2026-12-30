'use client'

// A product's picture on the product page (2026-12-30, user: 「介绍我们的主要产品，要带图片，可以和首页一样的 3d
// 动画图，要你自己安排做好再合成进去」). Two layers set in one perspective:
//
//   · the plate — a 3D scene of the film's own cast (public/home/products, drawn by
//     scripts/demo/product-scenes.mjs from the film's stills), slowly drifting;
//   · the front — the product itself, never a drawing of it: the homepage's phone playing one of its scenes
//     (components/home/InChatShowcase: the real chat and the real cards, in a sample's state, inert), or
//     whatever real thing the page hands in (the approval card, an API answer).
//
// A mouse turns the two against each other a few degrees (CSS variables on the stage — no render per move);
// touch screens and reduced motion get the resting tilt. The phone is scaled down to stand beside the scene,
// and is mounted only when the stage is near the viewport — and not at all where there is no
// IntersectionObserver, or below `sm`, where the scene stands alone (three more chats would make a long page
// longer; the homepage has the phone at full size).
import dynamic from 'next/dynamic'
import { useEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react'
import type { SceneKey } from '@/lib/home/inChat'

const Showcase = dynamic(() => import('@/components/home/InChatShowcase'), {
  ssr: false,
  loading: () => <div aria-hidden className="h-[560px] rounded-[22px] bg-white lg:h-[640px]" />,
})

/** the phone is the homepage's box (400 wide; 560 tall from sm, 640 from lg) at this scale */
const PHONE_SCALE = 0.7

export default function ProductStage({ img, alt, chip, zh, scenes, front, frontWidth = 'sm:w-[76%]', frontZoom, side = 'right', glow = '#00ACE4', testId }: {
  img: string
  alt: string
  /** one true thing about the product, floating over the scene */
  chip?: string
  zh: boolean
  /** scenes of lib/home/inChat.ts the phone plays, in turn, once */
  scenes?: SceneKey[]
  /** instead of the phone: a real component, already inert and marked as a sample by whoever passes it */
  front?: ReactNode
  /** how wide the front is beside the scene (from sm), and how much smaller than life it is drawn */
  frontWidth?: string
  frontZoom?: number
  /** which lower corner of the scene the front stands on */
  side?: 'left' | 'right'
  glow?: string
  testId?: string
}) {
  const ref = useRef<HTMLDivElement>(null)
  const [near, setNear] = useState(false)
  const [at, setAt] = useState(0)

  useEffect(() => {
    const el = ref.current
    if (!el || !scenes?.length || !('IntersectionObserver' in window)) return
    // below sm the phone is not shown (the scene stands alone): do not load the chat for a box nobody sees
    if (!window.matchMedia?.('(min-width: 640px)').matches) return
    const io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) { setNear(true); io.disconnect() } }, { rootMargin: '500px 0px' })
    io.observe(el)
    return () => io.disconnect()
  }, [scenes?.length])

  const move = (e: PointerEvent<HTMLDivElement>) => {
    const el = ref.current
    if (!el || e.pointerType !== 'mouse') return
    const r = el.getBoundingClientRect()
    el.style.setProperty('--mx', ((e.clientX - r.left) / r.width - 0.5).toFixed(3))
    el.style.setProperty('--my', ((e.clientY - r.top) / r.height - 0.5).toFixed(3))
  }
  const rest = () => { ref.current?.style.setProperty('--mx', '0'); ref.current?.style.setProperty('--my', '0') }

  const right = side === 'right'
  const hasFront = !!(scenes?.length || front)
  return (
    <div
      ref={ref}
      onPointerMove={move}
      onPointerLeave={rest}
      className={`sl-stage relative mx-auto w-full max-w-[620px] ${hasFront ? `${scenes?.length ? 'sm:pb-[240px] lg:pb-[300px]' : 'sm:pb-[150px] lg:pb-[170px]'} ${right ? 'sm:pr-10' : 'sm:pl-10'}` : ''}`}
      style={{ ['--tilt' as string]: right ? '5deg' : '-5deg', ['--turn' as string]: right ? '-11deg' : '11deg' }}
      data-testid={testId}
    >
      {/* the glow the scene stands on */}
      <div aria-hidden className="pointer-events-none absolute -inset-x-6 -top-6 bottom-10 rounded-[48px] opacity-60 blur-3xl" style={{ background: `radial-gradient(60% 60% at 50% 40%, ${glow}33 0%, transparent 70%)` }} />
      <div className="sl-stage-plate relative overflow-hidden rounded-[24px] shadow-[0_40px_90px_-45px_rgba(27,27,60,0.55)] ring-1 ring-black/5 sm:rounded-[32px]">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={img} alt={alt} width={960} height={640} loading="lazy" decoding="async" className="sl-kenburns block aspect-[3/2] w-full object-cover" />
        <span aria-hidden className="pointer-events-none absolute inset-0" style={{ background: 'linear-gradient(200deg,rgba(255,255,255,0.22) 0%,rgba(255,255,255,0) 38%)' }} />
      </div>
      {chip && (
        <span className={`sl-stage-chip sl-float absolute top-4 z-[2] inline-flex max-w-[78%] items-center gap-2 rounded-full bg-white/95 px-3.5 py-2 text-[12.5px] font-semibold leading-tight text-ink shadow-[0_14px_30px_-14px_rgba(27,27,60,0.5)] backdrop-blur sm:top-6 sm:text-[13.5px] ${right ? 'left-3 sm:-left-4' : 'right-3 sm:-right-4'}`}>
          <span aria-hidden className="h-2 w-2 flex-none rounded-full" style={{ background: glow }} />
          {chip}
        </span>
      )}
      {scenes?.length ? (
        <div className={`sl-stage-front absolute bottom-0 z-[3] hidden sm:block ${right ? 'right-0' : 'left-0'}`} style={{ width: 400 * PHONE_SCALE }}>
          <div className="sl-float-slow h-[392px] lg:h-[448px]">
            <div className="w-[400px] origin-top-left" style={{ transform: `scale(${PHONE_SCALE})` }}>
              {near
                ? <Showcase sceneKey={scenes[Math.min(at, scenes.length - 1)]} zh={zh} onPlayed={at < scenes.length - 1 ? () => setAt((x) => x + 1) : undefined} />
                : <div aria-hidden className="h-[560px] rounded-[22px] bg-white shadow-[0_14px_36px_rgba(27,27,60,0.18)] lg:h-[640px]" />}
            </div>
          </div>
        </div>
      ) : front ? (
        <div className={`sl-stage-front z-[3] mt-4 sm:absolute sm:bottom-0 sm:mt-0 ${frontWidth} ${right ? 'sm:right-0' : 'sm:left-0'}`}>
          <div className="sl-float-slow" style={frontZoom ? { zoom: frontZoom } : undefined}>{front}</div>
        </div>
      ) : null}
    </div>
  )
}
