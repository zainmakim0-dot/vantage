// Server only. Collects every airborne aircraft from OpenSky and hands the snapshot to the
// database (ingest_aircraft). It lives here rather than in a Supabase Edge Function because
// OpenSky does not answer requests from Supabase's servers. The database schedule calls this
// route every 30 seconds with a shared secret; the route only fetches when 85 seconds have
// passed since the last attempt (4,000 OpenSky credits a day, 4 per worldwide call).
//
// Runs on the Node.js runtime (the default). The database is reached with plain fetch and the
// secret key, read inside the handler so a build without env vars still succeeds.

export const maxDuration = 30

const STATES_URL = 'https://opensky-network.org/api/states/all'
const TOKEN_URL = 'https://auth.opensky-network.org/auth/realms/opensky-network/protocol/openid-connect/token'
const USER_AGENT = 'vantage-live-earth/1.0 (hackathon project)'
const MIN_GAP_SECONDS = 85
const UPSTREAM_TIMEOUT_MS = 12_000
const STALE_POSITION_SECONDS = 60

type Row = [string, string, number | null, number | null, number | null, number | null, number | null, number | null, string | null]

// The token lasts about 30 minutes; keep it while this server instance stays warm.
let cachedToken: { value: string; expiresAt: number } | null = null

const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } })

const errorText = (err: unknown) => (err instanceof Error ? `${err.name}: ${err.message}` : String(err))

const round = (v: unknown, places: number): number | null => {
  if (typeof v !== 'number' || !Number.isFinite(v)) return null
  const f = 10 ** places
  return Math.round(v * f) / f
}

function sameSecret(sent: string, expected: string): boolean {
  if (sent.length !== expected.length) return false
  let diff = 0
  for (let i = 0; i < sent.length; i++) diff |= sent.charCodeAt(i) ^ expected.charCodeAt(i)
  return diff === 0
}

async function handle(request: Request): Promise<Response> {
  const supabaseUrl = process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL
  const secretKey = process.env.SUPABASE_SECRET_KEY
  const ingestSecret = process.env.INGEST_SECRET
  const clientId = process.env.OPENSKY_CLIENT_ID
  const clientSecret = process.env.OPENSKY_CLIENT_SECRET

  if (!supabaseUrl || !secretKey || !ingestSecret) {
    return json({ ok: false, error: 'server env vars are not configured' }, 500)
  }
  if (!sameSecret(request.headers.get('x-ingest-secret') ?? '', ingestSecret)) {
    return json({ ok: false, error: 'unauthorized' }, 401)
  }
  if (!clientId || !clientSecret) {
    return json({ ok: false, error: 'OPENSKY_CLIENT_ID / OPENSKY_CLIENT_SECRET are not configured' }, 500)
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
    // Records the attempt before fetching, so overlapping ticks and failures also wait out the gap.
    const claimed = await rpc<boolean>('claim_ingest', { p_layer: 'aircraft', p_min_gap_seconds: MIN_GAP_SECONDS })
    if (!claimed) return json({ ok: true, skipped: `last attempt was under ${MIN_GAP_SECONDS} s ago`, source: 'opensky' })
  } catch (err) {
    return json({ ok: false, error: errorText(err) }, 500)
  }

  let step = 'token'
  try {
    if (!cachedToken || cachedToken.expiresAt < Date.now() + 60_000) {
      const tokenRes = await fetch(TOKEN_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': USER_AGENT },
        body: new URLSearchParams({ grant_type: 'client_credentials', client_id: clientId, client_secret: clientSecret }),
        signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
        cache: 'no-store',
      })
      if (!tokenRes.ok) throw new Error(`OpenSky token request answered HTTP ${tokenRes.status}`)
      const token = await tokenRes.json()
      if (!token.access_token) throw new Error('OpenSky token response had no access_token')
      cachedToken = { value: token.access_token, expiresAt: Date.now() + (token.expires_in ?? 1800) * 1000 }
    }

    step = 'states'
    const res = await fetch(STATES_URL, {
      headers: { Authorization: `Bearer ${cachedToken.value}`, 'User-Agent': USER_AGENT, Accept: 'application/json' },
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
      cache: 'no-store',
    })
    if (res.status === 401) cachedToken = null
    if (res.status === 429) {
      // Out of credits or too fast: wait as long as OpenSky asks (2 minutes to an hour).
      const asked = Number(res.headers.get('x-rate-limit-retry-after-seconds') ?? '300')
      const seconds = Math.min(Math.max(Number.isFinite(asked) ? asked : 300, 120), 3600)
      await rpc('defer_ingest', { p_layer: 'aircraft', p_seconds: seconds }).catch(() => {})
      throw new Error(`OpenSky answered HTTP 429 (rate limited); next attempt in ${seconds} s`)
    }
    if (!res.ok) throw new Error(`OpenSky answered HTTP ${res.status}`)

    const body = await res.json()
    const time: number = body.time ?? Math.floor(Date.now() / 1000)
    const aircraft: Row[] = []
    // State vector: 0 icao24, 1 callsign, 3 time_position, 5 lon, 6 lat, 7 baro altitude (m),
    // 8 on_ground, 9 velocity (m/s), 10 true track, 11 vertical rate (m/s), 14 squawk
    for (const s of body.states ?? []) {
      const lon = s[5]
      const lat = s[6]
      if (s[8] === true || lon == null || lat == null || !s[0]) continue // on the ground or no position
      if (s[3] != null && time - s[3] > STALE_POSITION_SECONDS) continue // too old to extrapolate from
      aircraft.push([
        s[0],
        typeof s[1] === 'string' ? s[1].trim() : '',
        round(lon, 4),
        round(lat, 4),
        round(s[7], 0),
        round(s[9], 1),
        round(s[10], 1),
        round(s[11], 1),
        s[14] ?? null,
      ])
    }

    step = 'store'
    const result = await rpc<Record<string, unknown>>('ingest_aircraft', {
      p: {
        taken_at: new Date(time * 1000).toISOString(),
        aircraft,
        note: 'OpenSky: all aircraft, about every 90 s',
      },
    })
    return json({ ok: true, source: 'opensky', credits_left: res.headers.get('x-rate-limit-remaining'), ...result })
  } catch (err) {
    const note = `opensky via vercel (${step}): ${errorText(err)}`
    await rpc('report_feed_failure', { p_layer: 'aircraft', p_note: note }).catch(() => {})
    return json({ ok: false, source: 'opensky', step, error: errorText(err) }, 502)
  }
}

export async function POST(request: Request) {
  return handle(request)
}

// Same thing, for a manual test with curl.
export async function GET(request: Request) {
  return handle(request)
}
