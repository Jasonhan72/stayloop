'use client'

// 对话里做租客筛查 · the gate, as the browser knows it (2026-12-08). Asked once per account with the
// person's own session (rpc screening_chat_gate); the server asks again on every turn and is the one that
// decides — this copy only lets the composer hold a screening's worth of files and lets the screening
// page offer the way into the conversation. Closed until the answer arrives, and on any failure.
import { useEffect, useState } from 'react'
import { getSupabaseBrowser } from '@/lib/supabase'
import { useAuth } from '@/lib/useAuth'
import type { AgentRole } from '@/lib/agent/types'
import { CLOSED_GATE, chatGateFor, readChatGate, type ChatGate, type ChatGateFacts } from './chatGate'

const FACTS = new Map<string, Promise<ChatGateFacts>>()

/** Test seam. */
export function forgetChatGates(): void { FACTS.clear() }

export function useScreeningChatGate(role: AgentRole | null | undefined): ChatGate {
  const { user } = useAuth()
  const uid = user?.id ?? null
  const [facts, setFacts] = useState<ChatGateFacts>(CLOSED_GATE)
  useEffect(() => {
    if (!uid || (role !== 'landlord' && role !== 'agent')) { setFacts(CLOSED_GATE); return }
    let live = true
    let p = FACTS.get(uid)
    if (!p) { p = readChatGate(getSupabaseBrowser()); FACTS.set(uid, p) }
    void p.then((f) => { if (live) setFacts(f) }, () => { FACTS.delete(uid) })
    return () => { live = false }
  }, [uid, role])
  return role ? chatGateFor(role, facts) : { open: false, eligible: false, why: 'closed' }
}
