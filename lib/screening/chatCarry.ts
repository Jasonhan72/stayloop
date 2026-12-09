'use client'

// 对话里做租客筛查 · the files a message brought for the card (2026-12-08).
//
// A turn can show the model three files of four megabytes; a screening takes twenty of twenty-five. So
// when the composer is holding more than a turn can read, it keeps the files themselves here, under an
// id the message carries, and the screening card under the reply picks them up. They are File objects in
// this tab's memory: never serialised, never stored with the conversation, gone on reload (the card then
// asks for the files again). Only the last few sets are kept.
/** A screening takes this many files; the composer holds as many for an account that may screen in the conversation. */
export const CHAT_SCREEN_MAX_FILES = 20

const CARRY = new Map<string, File[]>()
const KEEP = 6

export function stashCarry(files: File[]): string {
  const id = (globalThis.crypto?.randomUUID?.() as string | undefined) || `carry-${Date.now()}-${Math.round(Math.random() * 1e9)}`
  CARRY.set(id, files.slice())
  while (CARRY.size > KEEP) {
    const oldest = CARRY.keys().next().value as string | undefined
    if (oldest === undefined) break
    CARRY.delete(oldest)
  }
  return id
}

export function carriedFiles(id: string | null | undefined): File[] | null {
  if (!id) return null
  const f = CARRY.get(id)
  return f && f.length ? f.slice() : null
}

export function dropCarry(id: string | null | undefined): void {
  if (id) CARRY.delete(id)
}

/** Test seam. */
export function forgetCarries(): void { CARRY.clear() }
