// The one shared Supabase client for the browser. Row-level security applies: read only.
import { createClient, type SupabaseClient } from '@supabase/supabase-js'

let client: SupabaseClient | null | undefined

/** Returns the shared client, or null when the public settings are missing (never throws). */
export function getSupabaseBrowser(): SupabaseClient | null {
  if (client !== undefined) return client
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY
  if (!url || !key) {
    console.warn('[vantage] Supabase settings are missing; live data is off')
    client = null
    return client
  }
  client = createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    realtime: { params: { eventsPerSecond: 5 } },
  })
  return client
}
