// Client for the browser or for acting as a signed-in user. Row-level security applies.
import { createClient } from '@supabase/supabase-js'
import { realtime } from './realtime.js'

/** @typedef {import('./database.types').Database} Database */

const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? process.env.SUPABASE_URL
const key =
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? process.env.SUPABASE_PUBLISHABLE_KEY

if (!url || !key) throw new Error('Missing SUPABASE_URL or SUPABASE_PUBLISHABLE_KEY')

/** @returns {import('@supabase/supabase-js').SupabaseClient<Database>} */
export function createSupabase(options) {
  return createClient(url, key, { realtime, ...options })
}

export const supabase = createSupabase()
