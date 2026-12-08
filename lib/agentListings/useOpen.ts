'use client'
// Is 代客发布 open for the signed-in account? (app_config.agent_listings, decided by the database:
// rpc agent_listings_open.) Asked once per account per page load and shared — the rail, the phone
// tabs and the landlord-hat door all read it. False until the answer arrives, so the first paint is
// the same for everyone (「自己的房源」) and only an account it is open to sees the wording change.
import { useEffect, useState } from 'react'
import { supabase } from '@/lib/supabase'
import { agentListingsOpen } from './represent'

let cached: { uid: string; open: Promise<boolean> } | null = null

export function useAgentListingsOpen(enabled: boolean): boolean {
  const [open, setOpen] = useState(false)
  useEffect(() => {
    if (!enabled) { setOpen(false); return }
    let on = true
    void (async () => {
      try {
        const { data } = await supabase.auth.getSession()
        const uid = data.session?.user?.id
        if (!uid) return
        if (!cached || cached.uid !== uid) cached = { uid, open: agentListingsOpen(supabase) }
        const v = await cached.open
        if (on) setOpen(v)
      } catch { /* not signed in, or no client in this environment: stays closed */ }
    })()
    return () => { on = false }
  }, [enabled])
  return open
}
