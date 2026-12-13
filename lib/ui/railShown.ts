// Which rail the page before this one showed (2026-12-13).
//
// A click on 找人 in the workspace rail mounts a new page whose auth hook starts over: for about a fifth of a
// second it knows nothing about the account. A framed page (components/workspace/RailFrame.tsx) would draw
// itself without a rail and then push everything sideways when the rail arrived. So every rail says what it
// is when it mounts (the workspace rail, the provider's rail, the frame itself), and a framed page starts
// from that until it knows better.
//
// It is only ever a starting value, and only after a page in this tab has shown a rail: on a fresh load it is
// null on the server and in the browser alike, so the first render matches (CLAUDE.md, 「首屏不按客户端状态分支」).
// Sign-out clears it (lib/useAuth.ts), so the next visitor's first page does not start with someone's rail.
// Nothing about the account is kept here: which rail, not whose.
export type RailShown = 'tenant' | 'landlord' | 'agent' | 'provider'

let shown: RailShown | null = null

export function noteRailShown(identity: RailShown | null): void { shown = identity }
export function lastRailShown(): RailShown | null { return shown }
