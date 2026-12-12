// Server only. Downloads the CelesTrak active-satellite catalogue ONCE and stores it
// (store_satellites). Vercel Cron calls this route once a day (see vercel.json). It lives here
// rather than in the Supabase Edge Function of the same name because CelesTrak answers 403 to
// Supabase's servers and 200 to Vercel's (checked 2026-12-12).
//
// CelesTrak allows one download per data update (two hours); repeats return 403 and repeated
// errors get the address blocked. So: the attempt is recorded in the database before the fetch,
// a second call inside 2 h 5 min does nothing, and a refused download is never retried.
//
// Only callers that send `Authorization: Bearer <CRON_SECRET>` get in. Vercel Cron sends that
// header by itself when the project has a CRON_SECRET environment variable.
//
// A failed download is logged and answered with 502 but does not mark the layer as failing:
// orbital elements stay usable for days, and the legend calls them stale after 3 days anyway.

export const maxDuration = 60

const FEED = 'https://celestrak.org/NORAD/elements/gp.php?GROUP=active&FORMAT=json'
const USER_AGENT = 'vantage-live-earth/1.0 (+https://vantage-sage-mu.vercel.app; one download a day)'
const MIN_GAP_SECONDS = 2 * 3600 + 300
const UPSTREAM_TIMEOUT_MS = 45_000
// The catalogue holds about 17,000 satellites. Fewer than this is a bad download: keep what we have.
const MIN_SATELLITES = 10_000

const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } })

const errorText = (err: unknown) => (err instanceof Error ? `${err.name}: ${err.message}` : String(err))

function sameSecret(sent: string, expected: string): boolean {
  if (sent.length !== expected.length) return false
  let diff = 0
  for (let i = 0; i < sent.length; i++) diff |= sent.charCodeAt(i) ^ expected.charCodeAt(i)
  return diff === 0
}

export async function GET(request: Request): Promise<Response> {
  const supabaseUrl = process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL
  const secretKey = process.env.SUPABASE_SECRET_KEY
  const cronSecret = process.env.CRON_SECRET

  // Without a configured secret nobody gets in, rather than everybody.
  if (!supabaseUrl || !secretKey || !cronSecret || cronSecret.length < 16) {
    return json({ ok: false, error: 'server env vars are not configured' }, 500)
  }
  if (!sameSecret(request.headers.get('authorization') ?? '', `Bearer ${cronSecret}`)) {
    return json({ ok: false, error: 'unauthorized' }, 401)
  }

  // Calls a server-only database function with the secret key.
  async function rpc<T>(name: string, args: Record<string, unknown>): Promise<T> {
    const res = await fetch(`${supabaseUrl}/rest/v1/rpc/${name}`, {
      method: 'POST',
      headers: { apikey: secretKey!, Authorization: `Bearer ${secretKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(args),
      cache: 'no-store',
    })
    const text = await res.text()
    if (!res.ok) throw new Error(`rpc ${name} failed: HTTP ${res.status} ${text.slice(0, 300)}`)
    return (text ? JSON.parse(text) : null) as T
  }

  try {
    // Records the attempt before fetching, so a repeated call and a failure also wait out the gap.
    const claimed = await rpc<boolean>('claim_ingest', { p_layer: 'satellites', p_min_gap_seconds: MIN_GAP_SECONDS })
    if (!claimed) return json({ ok: true, skipped: 'last attempt was under 2 h 5 min ago' })
  } catch (err) {
    return json({ ok: false, error: errorText(err) }, 500)
  }

  let step = 'download'
  try {
    const res = await fetch(FEED, {
      headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
      cache: 'no-store',
    }) // one attempt, no retry
    if (!res.ok) {
      const body = (await res.text()).slice(0, 120).replace(/\s+/g, ' ')
      throw new Error(`CelesTrak answered HTTP ${res.status} ${body}`)
    }
    const list: unknown = await res.json()
    if (!Array.isArray(list)) throw new Error('CelesTrak did not return a list')

    step = 'check'
    // Same row shape as scripts/seed-satellites.mjs and the Edge Function.
    const rows: unknown[][] = []
    for (const o of list) {
      if (o?.NORAD_CAT_ID == null || o?.MEAN_MOTION == null) continue
      const noradId = Number(o.NORAD_CAT_ID)
      const meanMotion = Number(o.MEAN_MOTION)
      if (!Number.isFinite(noradId) || !Number.isFinite(meanMotion) || typeof o.EPOCH !== 'string') continue
      rows.push([
        o.OBJECT_NAME,
        noradId,
        o.OBJECT_ID,
        o.EPOCH,
        meanMotion,
        Number(o.ECCENTRICITY),
        Number(o.INCLINATION),
        Number(o.RA_OF_ASC_NODE),
        Number(o.ARG_OF_PERICENTER),
        Number(o.MEAN_ANOMALY),
        Number(o.BSTAR),
        Number(o.MEAN_MOTION_DOT),
        Number(o.MEAN_MOTION_DDOT),
      ])
    }
    if (rows.length < MIN_SATELLITES) {
      throw new Error(`only ${rows.length} usable satellites in the download (${list.length} entries), keeping the stored catalogue`)
    }

    step = 'store'
    const result = await rpc<Record<string, unknown>>('store_satellites', {
      p: { fetched_at: new Date().toISOString(), rows, note: 'CelesTrak active satellites, refreshed once a day' },
    })
    return json({ ok: true, ...result })
  } catch (err) {
    console.error(`ingest-satellites failed (${step})`, errorText(err))
    return json({ ok: false, step, error: errorText(err) }, 502)
  }
}
