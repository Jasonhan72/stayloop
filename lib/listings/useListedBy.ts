'use client'
// 代客发布 (2026-12-08): which of these listings a registered agent lists for a landlord client,
// for pages whose reader cannot read `listings` — an applicant's own application pages. One
// batched call to listing_listers() (definer; returns only what the public listing page shows).
// Until the answer arrives the map is empty: the page says 「房东」 first and corrects itself,
// the same order as every other client-side fact (never branch the first paint on it).
import { useEffect, useState } from 'react'
import { supabase } from '@/lib/supabase'
import { parseListedBy, type ListedBy } from '@/lib/listings/listedBy'

export function useListedBy(ids: (string | null | undefined)[]): Map<string, ListedBy> {
  const key = Array.from(new Set(ids.filter((x): x is string => !!x))).sort().join(',')
  const [map, setMap] = useState<Map<string, ListedBy>>(new Map())
  useEffect(() => {
    if (!key) { setMap(new Map()); return }
    let on = true
    supabase.rpc('listing_listers', { p_ids: key.split(',').slice(0, 200) }).then(({ data, error }) => {
      if (!on || error) return
      const out = new Map<string, ListedBy>()
      for (const r of (data ?? []) as { id: string; listed_by: unknown }[]) {
        const lb = parseListedBy(r.listed_by)
        if (lb) out.set(r.id, lb)
      }
      setMap(out)
    })
    return () => { on = false }
  }, [key])
  return map
}
