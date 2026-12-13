'use client'

// The workspace rail on pages that are not a hat's own (2026-12-13; user, pointing at 找人 in the rail:
// 「出来后的页面里没有了侧边栏，和其他的侧边栏点击的不一样了」).
//
// 找人 is an entry of every hat's rail, but it leads to 「找经纪和服务商」 — pages an anonymous visitor reads
// too, so they were built as public pages: the site header, the page, the footer. One click on the rail and
// the rail was gone, with no way back but the browser's. The same happened one click below 租约, on a
// tenancy's hub (/h/<id>).
//
// A page that can be reached from the rail but belongs to no hat wraps its body in <RailFrame>:
//   · signed in, from md up, the account's rail stands on the left — the workspace rail of the hat the header
//     names, or the provider's own — and the header is the solid one every rail page has;
//   · signed out, the page is exactly what it was (the `header` variant it asks for, no rail);
//   · phones are untouched: the bottom bar is the Header's business (components/MobileBottomNav.tsx) and has
//     followed the account onto public pages since 2026-09-25. This is the desktop half of that rule.
// Which item is lit is the rail's own rule (railItemOn in ./rail): 找人 on the directory pages, 租约 on a hub.
//
// The page keeps its own ground, sections and footer: they are the frame's children and sit in the column
// beside the rail. Adding a page of this kind = wrap it here, and if it belongs to a rail item, name its
// address in ALSO_ON (./rail). Do not hand-mount a rail on a page.
import { useEffect, useState, type ReactNode } from 'react'
import { usePathname } from 'next/navigation'
import Header from '@/components/Header'
import { ProviderRail } from '@/components/provider/ProviderNav'
import { roleFromPath } from '@/lib/activeRole'
import { displayIdentity, type DisplayIdentity } from '@/lib/displayIdentity'
import { shouldShowMobileNav } from '@/lib/mobileNavRoutes'
import { roleStorageKey, useAuth } from '@/lib/useAuth'
import { activeHat, useHats, type Hats } from '@/lib/useHats'
import { lastRailShown, noteRailShown } from '@/lib/ui/railShown'
import { WorkspaceRail } from './rail'

/**
 * Whose rail a signed-in account gets on a page that is no hat's own: the identity the header's 「我是…」
 * names there (lib/displayIdentity.ts) — the remembered hat when the account holds it, else the best one it
 * does hold; the provider's when the account was last acting as a provider, or is nothing but one.
 * `remembered` is the raw value kept for the account (tenant | landlord | agent | provider | null).
 */
export function railIdentity(path: string, remembered: string | null, hats: Pick<Hats, 'landlord' | 'agent' | 'provider'>): DisplayIdentity {
  const role = activeHat(hats, roleFromPath(path) ?? remembered)
  const onProvider = path.startsWith('/provider/') || (remembered === 'provider' && !!hats.provider && !roleFromPath(path))
  return hats.provider && displayIdentity(path, onProvider, role, hats) === 'provider' ? 'provider' : role
}

function rememberedFor(uid: string): string | null {
  try { return window.localStorage.getItem(roleStorageKey(uid)) } catch { return null }
}

/** The rail to show on this page, or null: signed out, or not known yet on a fresh load. */
export function useRailIdentity(): DisplayIdentity | null {
  const path = usePathname() || '/'
  const auth = useAuth()
  const hats = useHats()
  // Start from the rail the page before this one showed (lib/ui/railShown.ts): a click on 找人 from a
  // workspace page then has its rail from the first frame instead of a fifth of a second later.
  const [carried] = useState<DisplayIdentity | null>(() => lastRailShown())
  const uid = auth.user && !(auth.user as { is_anonymous?: boolean }).is_anonymous ? auth.user.id : null
  // undefined = still finding out
  const now: DisplayIdentity | null | undefined = auth.loading ? undefined : !uid ? null : hats.loading ? undefined : railIdentity(path, rememberedFor(uid), hats)
  useEffect(() => { if (now !== undefined) noteRailShown(now) }, [now])
  return now === undefined ? carried : now
}

export default function RailFrame({ header = 'solid', fill = false, children }: {
  /** The header a signed-out visitor gets. Signed in, beside a rail, it is always the solid one. */
  header?: 'solid' | 'transparent'
  /** The page is a full-height column (its parent is `flex min-h-screen flex-col`): the frame takes the
   *  remaining height and hands it on, so a footer inside still sits at the bottom of a short page. */
  fill?: boolean
  children: ReactNode
}) {
  const identity = useRailIdentity()
  const path = usePathname() || '/'
  // Phones. On public addresses the Header already mounts the account's bottom bar
  // (components/MobileBottomNav.tsx), so the frame adds none. On the addresses that bar skips — a tenancy's
  // hub under /h/, the landlord hat's door under /landlord/ — nothing mounted one, and a phone lost its
  // navigation there just as the desktop lost its rail. There the frame mounts it, and reserves its height
  // the way the public bar does.
  const phoneBar = !!identity && !shouldShowMobileNav(path)
  useEffect(() => {
    if (!phoneBar) return
    document.body.classList.add('has-bottom-nav')
    return () => document.body.classList.remove('has-bottom-nav')
  }, [phoneBar])
  return (
    <>
      <Header variant={identity ? 'solid' : header} />
      <div className={fill ? 'flex flex-1 flex-col md:flex-row' : 'md:flex'} data-testid="rail-frame" data-rail={identity ?? 'none'}>
        {/* Desktop only: on phones the Header has already mounted this account's bottom bar. */}
        {identity === 'provider' ? <ProviderRail phone={phoneBar} /> : identity ? <WorkspaceRail role={identity} phone={phoneBar} /> : null}
        <div className={fill ? 'flex min-w-0 flex-1 flex-col' : 'min-w-0 flex-1'} data-testid="rail-frame-body">{children}</div>
      </div>
    </>
  )
}
