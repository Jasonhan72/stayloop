'use client'

// The back office's one frame (2026-12-12; user: 「把九个后台子页也统一一下」).
//
// Before this, each of the ten /admin pages drew its own: three grounds (white, #F3F8FC,
// bg-surface), six container widths (860–1320px), headings from 24 to 30px with the way back
// written four ways (or missing), three "no access" blocks and three looks for a two-way switch.
// Now every page stands in the site's standard container on the same ground, opens with the same
// heading, and says "no access" and "loading" the same way. A page keeps what is its own — its
// panels, tables and forms — and only that.
import Link from 'next/link'
import Header from '@/components/Header'
import { useAuth } from '@/lib/useAuth'

/** The site's standard page container, in line with the header. */
export const ADMIN_CONTAINER = 'mx-auto max-w-[1320px] px-6 py-8 sm:px-8 lg:px-12'

export function AdminShell({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-screen bg-surface text-body" data-testid="admin-shell">
      <Header />
      <main className={ADMIN_CONTAINER}>{children}</main>
    </div>
  )
}

/**
 * What every back-office page opens with: the way back to /admin, the page's name, at most one
 * paragraph under it, and whatever the page switches or refreshes with on the right.
 * `eyebrow` replaces the way back — only the home page, which has nowhere to go back to, passes it.
 */
export function AdminHead({
  title,
  lead,
  leadTestId,
  right,
  eyebrow,
}: {
  title: React.ReactNode
  lead?: React.ReactNode
  leadTestId?: string
  right?: React.ReactNode
  eyebrow?: React.ReactNode
}) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3" data-testid="admin-head">
      {/* basis, not content width: a long lead would otherwise claim the whole row and push the
          switch on the right down to a line of its own. */}
      <div className="min-w-0 flex-1 basis-[20rem]">
        {eyebrow ? (
          <div className="font-mono text-[11px] font-bold uppercase tracking-eyebrowLg text-brand">{eyebrow}</div>
        ) : (
          <Link href="/admin" className="font-mono text-[11px] font-bold uppercase tracking-eyebrowLg text-body-3 hover:text-brand" data-testid="admin-back">
            ← STAYLOOP ADMIN
          </Link>
        )}
        <h1 className="mt-1.5 text-[26px] font-extrabold tracking-tight">{title}</h1>
        {lead && (
          <p className="mt-1.5 max-w-[860px] text-[13px] leading-relaxed text-body-2" data-testid={leadTestId}>
            {lead}
          </p>
        )}
      </div>
      {right && <div className="flex flex-none flex-wrap items-center gap-2 text-[12.5px]">{right}</div>}
    </div>
  )
}

/** One look for "pending / all" and for a day range: a segmented switch, the chosen side in ink. */
export function AdminTabs<T extends string | number>({
  tabs,
  value,
  onChange,
  testid,
}: {
  tabs: ReadonlyArray<{ key: T; label: React.ReactNode }>
  value: T
  onChange: (key: T) => void
  testid?: string
}) {
  return (
    <div className="inline-flex overflow-hidden rounded-lg border border-line-strong bg-white" role="tablist" data-testid={testid}>
      {tabs.map((t) => (
        <button
          key={String(t.key)}
          type="button"
          role="tab"
          aria-selected={value === t.key}
          onClick={() => onChange(t.key)}
          className={'whitespace-nowrap px-3.5 py-1.5 text-[12.5px] font-bold transition ' + (value === t.key ? 'bg-ink text-white' : 'text-body-2 hover:text-body')}
        >
          {t.label}
        </button>
      ))}
    </div>
  )
}

/** A quiet button for the heading's right side (refresh and the like). */
export const ADMIN_HEAD_BUTTON = 'rounded-lg border border-line-strong bg-white px-3.5 py-1.5 text-[12.5px] font-semibold text-body-2 transition hover:text-body disabled:opacity-50'

export function AdminLoading({ zh }: { zh: boolean }) {
  return (
    <AdminShell>
      <div className="flex min-h-[50vh] items-center justify-center text-[13.5px] text-body-3" data-testid="admin-loading">{zh ? '加载中…' : 'Loading…'}</div>
    </AdminShell>
  )
}

/**
 * Not signed in, or signed in with an account outside the admin group. `next` is the page to come
 * back to after signing in — a literal site path written by the page itself, never user input.
 */
export function AdminNoAccess({ zh, next }: { zh: boolean; next: string }) {
  const signedIn = !!useAuth().user
  return (
    <AdminShell>
      <div className="mx-auto max-w-[520px] py-24 text-center" data-testid="admin-no-access">
        <div className="font-mono text-[11px] font-bold uppercase tracking-eyebrowLg text-body-3">STAYLOOP ADMIN</div>
        <h1 className="mt-3 text-[26px] font-extrabold tracking-tight">{zh ? '无访问权限' : 'No access'}</h1>
        <p className="mt-3 text-[14px] text-body-2">
          {!signedIn
            ? (zh ? '请先登录，并使用属于 Stayloop 管理组的账号。' : 'Sign in with a Stayloop admin-group account first.')
            : (zh ? '这个账号不在 Stayloop 后台管理组里。' : 'This account is not in the Stayloop admin group.')}
        </p>
        <Link href={signedIn ? '/' : `/login?redirect=${next}`} className="sl-btn-primary mt-6">
          {signedIn ? (zh ? '返回首页' : 'Back home') : (zh ? '去登录' : 'Sign in')}
        </Link>
      </div>
    </AdminShell>
  )
}
