'use client'

// 「在对话里办完」 — the picture (homepage, 2026-12-11; design/ai-agent-showcase-plan-2026-12-11.md). One phone
// that plays a scene of lib/home/inChat.ts (the thread and the samples are lib/home/inChatPlay.ts): the sentence goes out with its files, the assistant answers, and the
// card under the reply fills in. It is the product's own chat and the product's own cards (rule: a demo of the
// product uses its real components) — the cards in the state a sample gives them (lib/agent/cardSamples.tsx),
// so no card here reads anybody's rows, calls a model, uploads or stores, signed in or not. (For a signed-in
// visitor the chat's composer does what the film's three composers already do on this page: it asks, cached,
// whether the account may screen in the conversation and which models it may pick. The samples use neither —
// and the chat is mounted only when the block is about to come on screen, by which time the film's composers
// have both answers cached, so this one asks nothing.)
//
// The whole phone is a picture: `inert`, hidden from assistive technology (the words beside it say what it
// shows), marked 「示例」. It plays once it is on screen, and again when another sentence is picked; under
// prefers-reduced-motion it shows the finished card and does not move.
//
// The thread is scrolled, never the page: the chat keeps its own thread at the newest message, and once the
// card has filled in this component pans that same element down the card, so the button the person would
// press comes into view. No scrollIntoView anywhere — it would pull the window to the homepage's middle.
import { useEffect, useMemo, useRef, useState } from 'react'
import AgentChat from '@/components/agent/AgentChat'
import { CardSamplesProvider } from '@/lib/agent/cardSamples'
import { CAST } from '@/lib/home/film'
import { IN_CHAT_FRAME, IN_CHAT_SCENES, IN_CHAT_WIDTH, type SceneKey } from '@/lib/home/inChat'
import { sceneMessages, sceneSample, type ScenePhase } from '@/lib/home/inChatPlay'

const noop = () => {}
/** the sentence is out → the reply and the card, reading → the card filled in */
const AFTER_SAID_MS = 1100
const AFTER_READING_MS = 1500
/** how long the top of the filled-in card is held before the thread pans down it, how fast it pans, and how long its end is held */
const HOLD_MS = 1700
const PAN_PX_PER_MS = 0.11
/** …but never longer than this: the directory's card is two cards long, and a pan that slow would be a wait */
const PAN_MAX_MS = 4600
const REST_MS = 2600
/** how much of the card's head has to fit under the sentence for the thread to start at its very top */
const CARD_HEAD_PX = 200

export default function InChatShowcase({ sceneKey, zh, onPlayed }: { sceneKey: SceneKey; zh: boolean; /** the scene has played to its end and rested there (never under reduced motion) */ onPlayed?: () => void }) {
  const scene = IN_CHAT_SCENES.find((s) => s.key === sceneKey) ?? IN_CHAT_SCENES[0]
  const cast = CAST[scene.person]
  const boxRef = useRef<HTMLDivElement>(null)
  const [reduced, setReduced] = useState(false)
  // The phase belongs to a scene: one that was just picked is at its start in the same render, never for a frame
  // at the end the last one had reached.
  const [at, setAt] = useState<{ key: SceneKey; phase: ScenePhase }>({ key: scene.key, phase: 'said' })
  const phase: ScenePhase = reduced ? 'shown' : at.key === scene.key ? at.phase : 'said'
  const [onScreen, setOnScreen] = useState(false)
  // the chat is mounted once the block is within a screen or so of the viewport — not with the hero
  const [near, setNear] = useState(false)
  const played = useRef<SceneKey | null>(null)
  const now = useMemo(() => new Date(), [])
  const onPlayedRef = useRef(onPlayed)
  useEffect(() => { onPlayedRef.current = onPlayed }, [onPlayed])

  useEffect(() => {
    const mq = window.matchMedia?.('(prefers-reduced-motion: reduce)')
    if (!mq) return
    const read = () => setReduced(mq.matches)
    read()
    mq.addEventListener?.('change', read)
    return () => mq.removeEventListener?.('change', read)
  }, [])

  useEffect(() => {
    const el = boxRef.current
    if (!el || !('IntersectionObserver' in window)) { setNear(true); setOnScreen(true); return }
    const io = new IntersectionObserver((es) => setOnScreen(es[es.length - 1].isIntersecting), { threshold: 0.3 })
    const soon = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) { setNear(true); soon.disconnect() } }, { rootMargin: '700px 0px' })
    io.observe(el)
    soon.observe(el)
    return () => { io.disconnect(); soon.disconnect() }
  }, [])

  // play the scene: once it is on screen, and from the start when another sentence is picked
  useEffect(() => {
    if (reduced || played.current === scene.key) return
    const key = scene.key
    setAt({ key, phase: 'said' })
    // a new scene starts at the top of its thread (the last one was left at the foot of its card)
    const thread = boxRef.current?.querySelector<HTMLElement>('[data-chat-thread]')
    if (thread) thread.scrollTop = 0
    if (!onScreen) return
    const t1 = window.setTimeout(() => setAt({ key, phase: 'reading' }), AFTER_SAID_MS)
    const t2 = window.setTimeout(() => { played.current = key; setAt({ key, phase: 'shown' }) }, AFTER_SAID_MS + AFTER_READING_MS)
    return () => { window.clearTimeout(t1); window.clearTimeout(t2) }
  }, [scene.key, onScreen, reduced])

  // The filled-in card is taller than the phone. First the thread settles where the card's head shows — with the
  // sentence above it when both fit, from the reply down when they do not (so nothing is cut through the middle
  // at the top edge) — and holds; then it pans down the card to the button the person would press.
  useEffect(() => {
    if (phase !== 'shown' || !near) return
    const thread = boxRef.current?.querySelector<HTMLElement>('[data-chat-thread]')
    if (!thread) return
    let frame = 0, rest = 0, hold = 0
    const settle = window.setTimeout(() => {
      const card = thread.querySelector<HTMLElement>('[data-testid$="-card"]')
      const row = card?.closest<HTMLElement>('.justify-start')
      const within = (el: HTMLElement) => el.getBoundingClientRect().top - thread.getBoundingClientRect().top + thread.scrollTop
      const start = card && row && within(card) + CARD_HEAD_PX > thread.clientHeight ? Math.max(0, within(row) - 12) : 0
      if (reduced) { thread.scrollTop = start; return }
      thread.scrollTo({ top: start, behavior: 'smooth' })
      const finished = () => { rest = window.setTimeout(() => onPlayedRef.current?.(), REST_MS) }
      hold = window.setTimeout(() => {
        const from = thread.scrollTop
        const to = thread.scrollHeight - thread.clientHeight
        if (to <= from + 1) { finished(); return }
        const ms = Math.min((to - from) / PAN_PX_PER_MS, PAN_MAX_MS)
        let t0 = 0
        const step = (t: number) => {
          if (!t0) t0 = t
          const k = Math.min(1, (t - t0) / ms)
          // ease in and out, so the pan neither starts nor stops with a jolt
          thread.scrollTop = from + (to - from) * (k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2)
          if (k < 1) frame = window.requestAnimationFrame(step)
          else finished()
        }
        frame = window.requestAnimationFrame(step)
      }, HOLD_MS)
    }, 60)
    return () => { window.clearTimeout(settle); window.clearTimeout(hold); window.clearTimeout(rest); window.cancelAnimationFrame(frame) }
  }, [phase, scene.key, reduced, near])

  const messages = useMemo(() => sceneMessages(scene, phase, zh), [scene, phase, zh])
  const sample = useMemo(() => sceneSample(scene, phase, now), [scene, phase, now])

  return (
    <div ref={boxRef} className={`relative ${IN_CHAT_WIDTH}`} data-testid="home-inchat-frame" data-scene={scene.key} data-phase={phase}>
      <span className="absolute -top-3 right-5 z-[1] rounded-full bg-white px-2.5 py-1 text-[12px] font-semibold text-body-3 shadow-[0_4px_12px_-6px_rgba(27,27,60,0.35)]">
        {zh ? '示例' : 'Sample'}
      </span>
      {/* inert: the phone is a picture — nothing in it can be focused, typed into, ticked or pressed. The chat's own
          「回到最新消息」 button, which shows whenever its thread is scrolled up, is hidden: the pan would raise it over the card. */}
      <div inert aria-hidden className={`pointer-events-none select-none overflow-hidden rounded-[22px] bg-white shadow-[0_14px_36px_rgba(27,27,60,0.18)] ring-1 ring-black/5 [&_[data-chat-thread]~button]:hidden ${IN_CHAT_FRAME}`}>
        {near && <CardSamplesProvider value={sample}>
          <AgentChat
            hero
            device
            live
            role={scene.role}
            agentName={cast.assistant}
            status={phase === 'said' ? 'working' : 'idle'}
            messages={messages}
            onSend={noop}
            memoryCount={0}
            workflow={null}
            avatar={cast.avatar}
            avatarFallback="brand"
          />
        </CardSamplesProvider>}
      </div>
    </div>
  )
}
