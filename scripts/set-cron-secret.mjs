// One-off: copies INGEST_SECRET from .env.local into Supabase Vault, where the database schedule
// reads it. The value never appears in the repository. Run again after changing the secret.
//   node --env-file=.env.local scripts/set-cron-secret.mjs
import { supabaseAdmin } from '../lib/supabase-admin.js'

const secret = process.env.INGEST_SECRET
if (!secret) throw new Error('INGEST_SECRET is missing from .env.local')

const { error } = await supabaseAdmin.rpc('set_ingest_secret', { p_secret: secret })
if (error) throw new Error(`set_ingest_secret failed: ${error.message}`)
console.log('stored the ingest secret in Vault; the schedules can now call the functions')
process.exit(0)
