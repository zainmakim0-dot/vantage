// Server only. The secret key bypasses row-level security, so never import this in browser code.
import { createClient } from '@supabase/supabase-js'
import { realtime } from './realtime.js'

/** @typedef {import('./database.types').Database} Database */

if (typeof window !== 'undefined') throw new Error('supabase-admin must not run in the browser')

const url = process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL
const key = process.env.SUPABASE_SECRET_KEY

if (!url || !key) throw new Error('Missing SUPABASE_URL or SUPABASE_SECRET_KEY')

/** @type {import('@supabase/supabase-js').SupabaseClient<Database>} */
export const supabaseAdmin = createClient(url, key, {
  realtime,
  auth: { persistSession: false, autoRefreshToken: false },
})
