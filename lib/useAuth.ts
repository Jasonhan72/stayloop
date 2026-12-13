'use client'

import { clearLocalSessionState } from '@/lib/auth/clearLocalSession'
import { useEffect, useState } from 'react'
import { usePathname } from 'next/navigation'
import { clearCachedAiNames } from '@/lib/aiName'
import { clearStoredAvatar } from '@/lib/agent/avatars'
import { stopPushOnSignOut } from '@/lib/push/client'
import { rememberableRoleFromPath, roleFromPath } from '@/lib/activeRole'
export { roleFromPath }
import { getSupabaseBrowser } from './supabase'
import type { Session, User } from '@supabase/supabase-js'
import { noteRailShown } from './ui/railShown'

export type Role = 'tenant' | 'landlord' | 'agent' | null

export interface AuthState {
  loading: boolean
  user: User | null
  session: Session | null
  role: Role
  fullName: string | null
  email: string | null
}

const ROLE_KEY = 'sl-active-role'
/** Fired by setRole() so every useAuth() instance on the page picks up the new hat. */
export const ROLE_CHANGED_EVENT = 'sl-role-changed'
/** The remembered hat is per account: a landlord signing in after an agent on
 *  the same browser was shown the agent identity on /settings (2026-09-25). */
export const roleStorageKey = (uid?: string | null): string => (uid ? `${ROLE_KEY}:${uid}` : ROLE_KEY)

// ── The person's own profile photo (not the AI Agent's avatar) ──────────────
// Cached per account: one unowned 'stayloop-avatar' key showed account A's
// photo to account B on the same browser, and sign-out never cleared it
// (sweep 2026-10-01). The upload lives in user_metadata.custom_avatar_url —
// its own key, because a Google sign-in merges the identity's avatar_url into
// user_metadata and replaced the uploaded photo.
const PHOTO_KEY = 'stayloop-avatar'
export const profilePhotoKey = (uid: string): string => `${PHOTO_KEY}:${uid}`
export function readCachedProfilePhoto(uid: string | null | undefined): string | null {
  if (!uid || typeof window === 'undefined') return null
  try { return window.localStorage.getItem(profilePhotoKey(uid)) } catch { return null }
}
export function writeCachedProfilePhoto(uid: string, url: string | null): void {
  if (typeof window === 'undefined') return
  try {
    if (url) window.localStorage.setItem(profilePhotoKey(uid), url)
    else window.localStorage.removeItem(profilePhotoKey(uid))
  } catch { /* storage full or blocked: the photo still shows from user_metadata */ }
}
/** Drop every cached photo except the signed-in account's (all of them when signed out). */
export function clearCachedProfilePhotos(keepUid?: string | null): void {
  if (typeof window === 'undefined') return
  try {
    for (const k of Object.keys(window.localStorage)) {
      if ((k === PHOTO_KEY || k.startsWith(`${PHOTO_KEY}:`)) && !(keepUid && k === profilePhotoKey(keepUid))) window.localStorage.removeItem(k)
    }
  } catch { /* ignore */ }
}
/** The photo to show: the person's own upload, else the sign-in provider's picture. */
export function profilePhotoOf(user: User | null | undefined): string | null {
  const m = (user?.user_metadata ?? {}) as { custom_avatar_url?: unknown; avatar_url?: unknown }
  if (typeof m.custom_avatar_url === 'string' && m.custom_avatar_url) return m.custom_avatar_url
  if (typeof m.avatar_url === 'string' && m.avatar_url) return m.avatar_url
  return null
}

/**
 * V5 client-side auth hook. Reads Supabase session and exposes the
 * "active role" (tenant / landlord / agent) selected during onboarding.
 *
 * The active role is purposely client-stored so a logged-in user can
 * switch contexts (e.g. landlord viewing tenant-side preview) without
 * a hard reload — the role guarding for sensitive RPCs still happens
 * server-side via Supabase RLS.
 */
export function useAuth(): AuthState & { setRole: (r: Role) => void; signOut: () => Promise<void> } {
  const pathname = usePathname()
  const [state, setState] = useState<AuthState>({
    loading: true,
    user: null,
    session: null,
    role: null,
    fullName: null,
    email: null,
  })

  useEffect(() => {
    const supabase = getSupabaseBrowser()
    let cancelled = false

    const readRole = (uid?: string | null): Role => {
      if (typeof window === 'undefined' || !uid) return null
      const v = window.localStorage.getItem(roleStorageKey(uid)) as Role
      return v === 'tenant' || v === 'landlord' || v === 'agent' ? v : null
    }

    // Both getSession() and the INITIAL_SESSION / SIGNED_IN events hand back a
    // freshly parsed session object for the SAME login. Every effect in the app
    // keyed on `auth.user` re-ran once per object — every REST query on a page
    // load fired twice (perf review 2026-09-23). Keep the previous references
    // when nothing about the login changed, and skip the state update entirely
    // when there is nothing new to render.
    const apply = (s: Session | null, event?: string) => {
      setState((prev) => {
        const sameUser = !!prev.user && !!s?.user && prev.user.id === s.user.id
        const sameToken = prev.session?.access_token === s?.access_token
        const role = readRole(s?.user?.id)
        if (!prev.loading && sameUser && sameToken && event !== 'USER_UPDATED' && prev.role === role) return prev
        if (!prev.loading && !prev.user && !s && prev.role === role) return prev
        const user = sameUser && event !== 'USER_UPDATED' ? prev.user : (s?.user ?? null)
        const session = sameUser && sameToken && event !== 'USER_UPDATED' ? prev.session : (s ?? null)
        return {
          loading: false,
          user,
          session,
          role,
          email: user?.email ?? null,
          fullName: (user?.user_metadata as any)?.full_name ?? (sameUser ? prev.fullName : null),
        }
      })
    }

    supabase.auth.getSession().then(({ data }) => {
      if (cancelled) return
      clearCachedProfilePhotos(data.session?.user?.id ?? null)
      apply(data.session ?? null)
    })

    const { data: sub } = supabase.auth.onAuthStateChange((event, s) => {
      if (cancelled) return
      // Clear the persisted role on sign-out so it can't bleed into the next
      // user who logs in on the same browser.
      if (event === 'SIGNED_OUT' && typeof window !== 'undefined') {
        for (const k of Object.keys(window.localStorage)) if (k === ROLE_KEY || k.startsWith(`${ROLE_KEY}:`)) window.localStorage.removeItem(k)
      }
      // …and a page opened after it does not start with the rail the last page showed (lib/ui/railShown.ts).
      if (event === 'SIGNED_OUT') noteRailShown(null)
      // Another account's cached photo never survives a sign-out or an account switch.
      if (event === 'SIGNED_OUT' || event === 'SIGNED_IN') clearCachedProfilePhotos(s?.user?.id ?? null)
      apply(s ?? null, event)
    })

    return () => {
      cancelled = true
      sub.subscription.unsubscribe()
    }
  }, [])

  const setRole = (r: Role) => {
    // Persist OUTSIDE the state updater: an updater queued by a component that
    // unmounts in the same event never runs (the hero re-keys on a hat switch,
    // so the hat label that called setRole is gone before React gets to it —
    // prod 2026-09-25: the hero switched, localStorage kept the old hat).
    if (typeof window !== 'undefined' && state.user) {
      if (r) window.localStorage.setItem(roleStorageKey(state.user.id), r)
      else window.localStorage.removeItem(roleStorageKey(state.user.id))
    }
    setState((prev) => (prev.role === r ? prev : { ...prev, role: r }))
    // Every useAuth() instance keeps its own copy of the remembered role; a
    // switch made in one (the hat label in the homepage hero, 2026-09-25) must
    // reach the others on the page (the Header's identity menu, the hero).
    if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(ROLE_CHANGED_EVENT, { detail: r }))
  }
  useEffect(() => {
    const onChanged = (e: Event) => {
      const r = ((e as CustomEvent<Role>).detail ?? null) as Role
      setState((prev) => (prev.role === r ? prev : { ...prev, role: r }))
    }
    window.addEventListener(ROLE_CHANGED_EVENT, onChanged)
    return () => window.removeEventListener(ROLE_CHANGED_EVENT, onChanged)
  }, [])

  const signOut = async () => {
    clearCachedAiNames()
    clearStoredAvatar()
    clearLocalSessionState()
    clearCachedProfilePhotos()
    const supabase = getSupabaseBrowser()
    // before the session goes: removing this device's push row needs the signed-in user
    await stopPushOnSignOut()
    await supabase.auth.signOut()
    setRole(null)
    // Hard navigation home: drops every in-memory cache (avatar, role,
    // agent state) so the next account on this browser starts clean, and
    // no page is left rendering a user-null state it never designed for
    // (the screening app sat on its "authenticating" spinner forever).
    if (typeof window !== 'undefined') window.location.replace('/')
  }

  // Active hat = route prefix first (design/multi-role-accounts-2026-09.md
  // §3: the URL is the truth), remembered role as the fallback on neutral
  // pages such as /settings or the home page.
  // Being on a role-prefixed page IS the choice: remember it for this account.
  // Before 2026-09-25 only the login callback and the hat menu wrote it, so an
  // account that never switched hats had nothing remembered on /settings.
  useEffect(() => {
    // Gate pages (/landlord/become, /agent/verify, the screening app) carry a
    // prefix without being a choice — review 2026-09-25.
    if (!state.user || typeof window === 'undefined') return
    const key = roleStorageKey(state.user.id)
    // The provider workbench is a hat too (external review 2026-09-26, P1-1):
    // remember it for the login landing, but it is not a UI role (Role type),
    // so the in-memory role is left alone.
    if (pathname && pathname.startsWith('/provider/')) {
      if (window.localStorage.getItem(key) !== 'provider') window.localStorage.setItem(key, 'provider')
      return
    }
    const r = rememberableRoleFromPath(pathname)
    if (!r) return
    if (window.localStorage.getItem(key) !== r) window.localStorage.setItem(key, r)
    if (state.role !== r) setState((prev) => ({ ...prev, role: r }))
  }, [pathname, state.user, state.role])

  return { ...state, role: roleFromPath(pathname) ?? state.role, setRole, signOut }
}
