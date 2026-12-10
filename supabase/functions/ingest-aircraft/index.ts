// Fetches every airborne aircraft from OpenSky and hands the snapshot to the database
// (ingest_aircraft). The schedule ticks every 30 seconds; this function only fetches when the
// last attempt is old enough: 85 s with account credentials (4,000 credits a day, 4 per call),
// 15 minutes without.
import { USER_AGENT, errorText, json, rejectCaller, reportFailure, rpc } from '../_shared/common.ts'

const STATES_URL = 'https://opensky-network.org/api/states/all'
const TOKEN_URL = 'https://auth.opensky-network.org/auth/realms/opensky-network/protocol/openid-connect/token'
const CLIENT_ID = Deno.env.get('OPENSKY_CLIENT_ID') ?? ''
const CLIENT_SECRET = Deno.env.get('OPENSKY_CLIENT_SECRET') ?? ''
const HAS_ACCOUNT = CLIENT_ID !== '' && CLIENT_SECRET !== ''
const MIN_GAP_SECONDS = HAS_ACCOUNT ? 85 : 15 * 60
const STALE_POSITION_SECONDS = 60

// The token lasts about 30 minutes; keep it while this worker stays warm.
let cachedToken: { value: string; expiresAt: number } | null = null

async function getToken(): Promise<string> {
  if (cachedToken && cachedToken.expiresAt > Date.now() + 60_000) return cachedToken.value
  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': USER_AGENT },
    body: new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: CLIENT_ID,
      client_secret: CLIENT_SECRET,
    }),
    signal: AbortSignal.timeout(15_000),
  })
  if (!res.ok) throw new Error(`OpenSky token request answered HTTP ${res.status}`)
  const body = await res.json()
  if (!body.access_token) throw new Error('OpenSky token response had no access_token')
  cachedToken = { value: body.access_token, expiresAt: Date.now() + (body.expires_in ?? 1800) * 1000 }
  return cachedToken.value
}

const round = (v: unknown, places: number): number | null => {
  if (typeof v !== 'number' || !Number.isFinite(v)) return null
  const f = 10 ** places
  return Math.round(v * f) / f
}

Deno.serve(async (req) => {
  const rejected = rejectCaller(req)
  if (rejected) return rejected

  try {
    const claimed = await rpc<boolean>('claim_ingest', { p_layer: 'aircraft', p_min_gap_seconds: MIN_GAP_SECONDS })
    if (!claimed) return json({ ok: true, skipped: `last attempt was under ${MIN_GAP_SECONDS} s ago` })
  } catch (err) {
    return json({ ok: false, error: errorText(err) }, 500)
  }

  try {
    const headers: Record<string, string> = { 'User-Agent': USER_AGENT, Accept: 'application/json' }
    if (HAS_ACCOUNT) headers.Authorization = `Bearer ${await getToken()}`

    const res = await fetch(STATES_URL, { headers, signal: AbortSignal.timeout(40_000) })
    if (res.status === 401) cachedToken = null
    if (res.status === 429) {
      // Out of credits or too fast: wait as long as OpenSky asks (at most an hour) before trying again.
      const wait = Number(res.headers.get('x-rate-limit-retry-after-seconds') ?? '300')
      const seconds = Math.min(Math.max(Number.isFinite(wait) ? wait : 300, 120), 3600)
      await rpc('defer_ingest', { p_layer: 'aircraft', p_seconds: seconds })
      throw new Error(`OpenSky answered HTTP 429 (rate limited); next attempt in ${seconds} s`)
    }
    if (!res.ok) throw new Error(`OpenSky answered HTTP ${res.status}`)

    const body = await res.json()
    const time: number = body.time ?? Math.floor(Date.now() / 1000)
    const aircraft = []
    for (const s of body.states ?? []) {
      const lon = s[5]
      const lat = s[6]
      if (s[8] === true || lon == null || lat == null || !s[0]) continue // on the ground or no position
      if (s[3] != null && time - s[3] > STALE_POSITION_SECONDS) continue // position too old to extrapolate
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

    const result = await rpc('ingest_aircraft', {
      p: {
        taken_at: new Date(time * 1000).toISOString(),
        aircraft,
        note: HAS_ACCOUNT ? 'OpenSky, about every 90 s' : 'OpenSky without an account, every 15 min',
      },
    })
    return json({
      ok: true,
      with_account: HAS_ACCOUNT,
      credits_left: res.headers.get('x-rate-limit-remaining'),
      ...(result as object),
    })
  } catch (err) {
    const note = errorText(err)
    console.error('ingest-aircraft failed', note)
    await reportFailure('aircraft', note)
    return json({ ok: false, error: note }, 502)
  }
})
