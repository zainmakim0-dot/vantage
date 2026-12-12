// Loads supabase/seed/satellites.json into satellite_catalog (and sets feed_status for satellites).
// The catalogue normally refreshes itself once a day (Vercel Cron calls app/api/ingest-satellites).
// This is the first load and the by-hand refresh: download it on a laptop and run this.
//   npm run seed:satellites                    load the committed file
//   npm run seed:satellites -- --fetch         download from CelesTrak first (AT MOST ONCE PER 2 HOURS:
//                                              a repeat returns 403 and repeated errors get you blocked)
import { readFile, writeFile } from 'node:fs/promises'
import { supabaseAdmin } from '../lib/supabase-admin.js'

const FILE = new URL('../supabase/seed/satellites.json', import.meta.url)
const FEED = 'https://celestrak.org/NORAD/elements/gp.php?GROUP=active&FORMAT=json'
const COLUMNS = ['name', 'noradId', 'objectId', 'epochIso', 'meanMotion', 'eccentricity', 'inclinationDeg',
  'raanDeg', 'argPericenterDeg', 'meanAnomalyDeg', 'bstar', 'meanMotionDot', 'meanMotionDdot']

if (process.argv.includes('--fetch')) {
  const res = await fetch(FEED) // one attempt, no retry
  if (!res.ok) throw new Error(`CelesTrak answered HTTP ${res.status}. Do not retry for two hours.`)
  const list = await res.json()
  const rows = list
    .filter((o) => o?.NORAD_CAT_ID != null && o?.MEAN_MOTION != null)
    .map((o) => [o.OBJECT_NAME, Number(o.NORAD_CAT_ID), o.OBJECT_ID, o.EPOCH, Number(o.MEAN_MOTION),
      Number(o.ECCENTRICITY), Number(o.INCLINATION), Number(o.RA_OF_ASC_NODE), Number(o.ARG_OF_PERICENTER),
      Number(o.MEAN_ANOMALY), Number(o.BSTAR), Number(o.MEAN_MOTION_DOT), Number(o.MEAN_MOTION_DDOT)])
  await writeFile(FILE, JSON.stringify({ fetched_at: new Date().toISOString(), columns: COLUMNS, rows }))
  console.log(`downloaded ${rows.length} satellites into supabase/seed/satellites.json`)
}

const seed = JSON.parse(await readFile(FILE, 'utf8'))
const { data, error } = await supabaseAdmin.rpc('store_satellites', {
  p: { fetched_at: seed.fetched_at, rows: seed.rows, note: 'CelesTrak active satellites, loaded by hand' },
})
if (error) throw new Error(`store_satellites failed: ${error.message}`)
console.log(`stored ${data.satellites} satellites, fetched at ${data.fetched_at}`)
process.exit(0)
