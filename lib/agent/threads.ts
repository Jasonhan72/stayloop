// Conversation threads (agent_threads): the assistant's message history per
// user × role, one row per conversation, messages stored as the same
// ChatMessage array the chat renders (attachments' data URLs stripped, last
// MAX_STORED kept). RLS = self; every call here runs under the user's client.
// The "current thread" pointer is a per-browser convenience in localStorage.
import type { SupabaseClient } from '@supabase/supabase-js'
import { receiptSummary } from './receipt'
import type { AgentRole, ChatMessage } from './types'

export const MAX_STORED_MESSAGES = 300
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export type ThreadRow = { id: string; title: string | null; messages: ChatMessage[]; created_at: string; updated_at: string }
/** A conversation as the AI chats list shows it — no messages, just what it amounted to. */
export type ThreadListRow = { id: string; role: string; title: string | null; /** The name the user gave it (the list's ⋯ → 重命名); shown as typed. */ custom_title?: string | null; summary: string | null; turn_count: number; message_count: number; created_at: string; updated_at: string; last_message_at: string | null; /** The pinned 主对话 of its hat (2026-10-25). */ is_main?: boolean }

export function stripForStorage(messages: ChatMessage[]): ChatMessage[] {
  return messages.slice(-MAX_STORED_MESSAGES).map((m) => ({
    ...m,
    attachments: m.attachments?.map((a) => ({ ...a, dataUrl: '' })),
  }))
}

/** The first thing the user said, as the thread's title (≤ 60 chars). */
export function threadTitle(messages: ChatMessage[]): string | null {
  const u = messages.find((m) => m.role === 'user' && m.text.trim())
  return u ? u.text.trim().replace(/\s+/g, ' ').slice(0, 60) : null
}

/** What the conversation amounted to: the assistant's last reply, flattened
 *  to one line (≤ 240 chars). The AI chats list shows it under the title, the
 *  way Muse lists each chat with its outcome (user 2026-09-25: the log is
 *  one row per conversation, not per message). */
export function threadSummary(messages: ChatMessage[]): string | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]
    if (m.role !== 'agent') continue
    // 第一批 ② (2026-10-25): the outcome line is what the turn did, not the first 40 characters of prose.
    const fromReceipt = receiptSummary(m.receipt, m.memoryNotes, /[一-鿿]/.test(m.text) || !m.text.trim())
    if (fromReceipt) return fromReceipt
    if (!m.text.trim()) continue
    // 对话里做租客筛查 (2026-12-08): a reply that rested on an applicant's documents or a screening report is
    // not quoted into the list's outcome line — the line says what the turn was, not what the report said.
    if (m.applicantContent) return /[一-鿿]/.test(m.text) ? '谈了一份租客筛查的材料或报告' : 'Went through a tenant screening’s documents or report'
    const flat = m.text
      .replace(/^\s*[#>*\-·•]+\s*/gm, '')
      .replace(/[*_`]+/g, '')
      .replace(/\s+/g, ' ')
      .trim()
    return flat ? flat.slice(0, 240) : null
  }
  return null
}

/** How many times the user spoke — the "N 轮" on the activity row. */
export function userTurns(messages: ChatMessage[]): number {
  return messages.filter((m) => m.role === 'user' && m.text.trim()).length
}

// `messages` is one jsonb column that every writer reads, changes and writes back whole. Two
// writers — the open page and the cron that appends a routine's report, or two tabs — used to
// overwrite each other silently (code review 2026-11-15, S2-20). So each row is treated as
// versioned by `last_message_at`:
//   · `seenStamp` remembers the value this client last read or wrote for a thread;
//   · saveThread writes only if the row still carries it; when it does not, it reads the row,
//     keeps every message only the stored copy has (each right after the message it followed
//     there) and writes the merge;
//   · `adopted` keeps those foreign messages for later saves from the same page, whose own
//     copy still lacks them until the thread is loaded again.
const seenStamp = new Map<string, string>()
type Foreign = { after: string | null; msg: ChatMessage }
const adopted = new Map<string, Foreign[]>()

/** The messages only `stored` has, each with the id of the message it followed there. */
export function foreignMessages(local: ChatMessage[], stored: ChatMessage[]): Foreign[] {
  const mine = new Set(local.map((m) => m.id))
  const out: Foreign[] = []
  let anchor: string | null = null
  for (const m of stored) {
    if (!m || typeof m.id !== 'string') continue
    if (!mine.has(m.id)) out.push({ after: anchor, msg: m })
    anchor = m.id
  }
  return out
}

/** `local` with each foreign message put back after its anchor (at the end when the anchor is gone). */
export function placeForeign(local: ChatMessage[], foreign: Foreign[]): ChatMessage[] {
  if (!foreign.length) return local
  const out = [...local]
  for (const f of foreign) {
    if (out.some((m) => m.id === f.msg.id)) continue
    if (f.after === null) { out.unshift(f.msg); continue }
    const at = out.findIndex((m) => m.id === f.after)
    if (at === -1) out.push(f.msg)
    else out.splice(at + 1, 0, f.msg)
  }
  return out
}

/** Test hook: forget every remembered version and adopted message. */
export function __resetThreadVersions(): void { seenStamp.clear(); adopted.clear() }

const rowToThread = (r: Record<string, unknown>): ThreadRow => {
  const id = String(r.id)
  // A fresh read is the new baseline: its version, and nothing adopted (the row has it all).
  if (typeof r.last_message_at === 'string' && r.last_message_at) seenStamp.set(id, r.last_message_at)
  adopted.delete(id)
  return {
    id,
    title: (r.title as string | null) ?? null,
    messages: Array.isArray(r.messages) ? (r.messages as ChatMessage[]) : [],
    created_at: String(r.created_at),
    updated_at: String(r.updated_at),
  }
}

export async function loadThread(client: SupabaseClient, id: string): Promise<ThreadRow | null> {
  if (!UUID.test(id)) return null
  const { data } = await client.from('agent_threads').select('id, title, messages, created_at, updated_at, last_message_at').eq('id', id).maybeSingle()
  return data ? rowToThread(data as Record<string, unknown>) : null
}

export async function latestThread(client: SupabaseClient, role: AgentRole): Promise<ThreadRow | null> {
  const { data } = await client.from('agent_threads').select('id, title, messages, created_at, updated_at, last_message_at').eq('role', role).order('updated_at', { ascending: false }).limit(1).maybeSingle()
  return data ? rowToThread(data as Record<string, unknown>) : null
}

export async function createThread(client: SupabaseClient, userId: string, role: AgentRole, messages: ChatMessage[]): Promise<string | null> {
  const stored = stripForStorage(messages)
  const stamp = new Date().toISOString()
  const { data, error } = await client
    .from('agent_threads')
    .insert({ user_id: userId, role, title: threadTitle(messages), summary: threadSummary(messages), turn_count: userTurns(messages), messages: stored, message_count: stored.length, last_message_at: stamp })
    .select('id')
    .single()
  if (error) { console.warn('[threads] create failed', error.message); return null }
  const id = (data as { id: string }).id
  seenStamp.set(id, stamp)
  return id
}

function threadPatch(messages: ChatMessage[]): { patch: Record<string, unknown>; stamp: string } {
  const stored = stripForStorage(messages)
  const stamp = new Date().toISOString()
  const patch: Record<string, unknown> = { messages: stored, message_count: stored.length, summary: threadSummary(messages), turn_count: userTurns(messages), last_message_at: stamp, updated_at: stamp }
  const title = threadTitle(messages)
  if (title) patch.title = title
  return { patch, stamp }
}

export async function saveThread(client: SupabaseClient, id: string, messages: ChatMessage[]): Promise<void> {
  const kept = adopted.get(id) ?? []
  const mine = placeForeign(messages, kept)
  const known = seenStamp.get(id)
  const first = threadPatch(mine)
  if (!known) {
    // No version on record for this thread (it was not read through this module): write as before.
    const { error } = await client.from('agent_threads').update(first.patch).eq('id', id)
    if (error) console.warn('[threads] save failed', error.message)
    else seenStamp.set(id, first.stamp)
    return
  }
  const { data: hit, error } = await client.from('agent_threads').update(first.patch).eq('id', id).eq('last_message_at', known).select('id')
  if (error) { console.warn('[threads] save failed', error.message); return }
  if (hit && hit.length) { seenStamp.set(id, first.stamp); return }
  // Somebody wrote since this copy was read: keep what they added.
  const { data: cur } = await client.from('agent_threads').select('messages').eq('id', id).maybeSingle()
  if (!cur) return // the thread is gone (deleted elsewhere): nothing to write to
  const theirs = foreignMessages(mine, Array.isArray((cur as { messages?: unknown }).messages) ? ((cur as { messages: ChatMessage[] }).messages) : [])
  if (theirs.length) adopted.set(id, [...kept, ...theirs])
  const second = threadPatch(placeForeign(mine, theirs))
  const { error: e2 } = await client.from('agent_threads').update(second.patch).eq('id', id)
  if (e2) console.warn('[threads] save failed', e2.message)
  else seenStamp.set(id, second.stamp)
}

/** Append messages to a thread that is no longer the one on screen (the reply to
 *  a turn that finished after the user switched conversations — review
 *  2026-09-25: it used to land in whichever thread was open). */
export async function appendToThread(client: SupabaseClient, id: string, extra: ChatMessage[]): Promise<void> {
  const t = await loadThread(client, id)
  if (!t) return
  await saveThread(client, id, [...t.messages, ...extra])
}

/** The user's conversations under every hat, newest first — the AI chats list's
 *  rows (one assistant per account, 2026-09-25; `role` says which hat a
 *  conversation ran under, so the log can reopen it on that hat's page). */
export async function listThreads(client: SupabaseClient, limit = 30): Promise<ThreadListRow[]> {
  const { data } = await client
    .from('agent_threads')
    .select('id, role, title, custom_title, summary, turn_count, message_count, created_at, updated_at, last_message_at, is_main')
    // Same order the list shows (last message first), so the cut at `limit` drops the oldest.
    .order('last_message_at', { ascending: false, nullsFirst: false })
    .order('updated_at', { ascending: false })
    .limit(limit)
  return ((data ?? []) as Record<string, unknown>[]).map((r) => ({
    id: String(r.id),
    role: String(r.role),
    title: (r.title as string | null) ?? null,
    custom_title: (r.custom_title as string | null) ?? null,
    summary: (r.summary as string | null) ?? null,
    turn_count: Number(r.turn_count ?? 0),
    message_count: Number(r.message_count ?? 0),
    created_at: String(r.created_at),
    updated_at: String(r.updated_at),
    last_message_at: (r.last_message_at as string | null) ?? null,
    is_main: r.is_main === true,
  }))
}

// ---- per-browser "current thread" pointer ---------------------------------
const pointerKey = (role: AgentRole, scope: string) => `sl-thread-current-${role}-${scope}`
export function readPointer(role: AgentRole, scope: string): string | null {
  try { const v = localStorage.getItem(pointerKey(role, scope)); return v && UUID.test(v) ? v : null } catch { return null }
}
export function writePointer(role: AgentRole, scope: string, id: string | null): void {
  try { if (id) localStorage.setItem(pointerKey(role, scope), id); else localStorage.removeItem(pointerKey(role, scope)) } catch { /* private mode */ }
}

/** Rename a conversation (the list's ⋯ menu). Empty = back to the automatic title. */
export async function renameThread(client: SupabaseClient, id: string, name: string): Promise<boolean> {
  if (!UUID.test(id)) return false
  const v = name.replace(/\s+/g, ' ').trim().slice(0, 80)
  const { error } = await client.from('agent_threads').update({ custom_title: v || null }).eq('id', id)
  return !error
}

/** Delete a conversation (the user's own chat with the AI Agent — not a record between parties). */
export async function deleteThread(client: SupabaseClient, id: string): Promise<boolean> {
  if (!UUID.test(id)) return false
  const { error } = await client.from('agent_threads').delete().eq('id', id)
  return !error
}
