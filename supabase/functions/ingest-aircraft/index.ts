// Collects airborne aircraft and hands the snapshot to the database (ingest_aircraft).
// The schedule ticks every 30 seconds; this function only fetches when the last attempt is old
// enough for the source in use.
//
// Sources (function secret AIRCRAFT_SOURCE):
//   "opensky"      every aircraft worldwide. 85 s between calls with account credentials
//                  (4,000 credits a day, 4 per call), 15 minutes without. OpenSky does not answer
//                  requests from Supabase's servers (checked 2026-12-10: connections hang), so this
//                  source only works where the function can reach it.
//   "adsblol-mil"  adsb.lol's worldwide military-aircraft list, a few hundred aircraft. 500 calls
//                  a day without a key, so one every 175 s.
import { USER_AGENT, errorText, json, rejectCaller, reportFailure, rpc } from '../_shared/common.ts'

const SOURCE = (Deno.env.get('AIRCRAFT_SOURCE') ?? 'opensky').toLowerCase()
const STATES_URL = 'https://opensky-network.org/api/states/all'
const TOKEN_URL = 'https://auth.opensky-network.org/auth/realms/opensky-network/protocol/openid-connect/token'
const ADSBLOL_MIL_URL = 'https://api.adsb.lol/v2/mil'
const CLIENT_ID = Deno.env.get('OPENSKY_CLIENT_ID') ?? ''
const CLIENT_SECRET = Deno.env.get('OPENSKY_CLIENT_SECRET') ?? ''
const HAS_ACCOUNT = CLIENT_ID !== '' && CLIENT_SECRET !== ''
const MIN_GAP_SECONDS = SOURCE === 'adsblol-mil' ? 175 : HAS_ACCOUNT ? 85 : 15 * 60
const STALE_POSITION_SECONDS = 60

type Row = [string, string, number | null, number | null, number | null, number | null, number | null, number | null, string | null]
type Snapshot = { takenAt: string; aircraft: Row[]; note: string; extra?: Record<string, unknown> }

class RateLimited extends Error {
  constructor(message: string, public seconds: number) {
    super(message)
  }
}

const round = (v: unknown, places: number, scale = 1): number | null => {
  if (typeof v !== 'number' || !Number.isFinite(v)) return null
  const f = 10 ** places
  return Math.round(v * scale * f) / f
}

// The OpenSky token lasts about 30 minutes; keep it while this worker stays warm.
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

async function fromOpenSky(): Promise<Snapshot> {
  const headers: Record<string, string> = { 'User-Agent': USER_AGENT, Accept: 'application/json' }
  if (HAS_ACCOUNT) headers.Authorization = `Bearer ${await getToken()}`

  const res = await fetch(STATES_URL, { headers, signal: AbortSignal.timeout(40_000) })
  if (res.status === 401) cachedToken = null
  if (res.status === 429) {
    const wait = Number(res.headers.get('x-rate-limit-retry-after-seconds') ?? '300')
    throw new RateLimited('OpenSky answered HTTP 429 (rate limited)', Number.isFinite(wait) ? wait : 300)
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
  return {
    takenAt: new Date(time * 1000).toISOString(),
    aircraft,
    note: HAS_ACCOUNT ? 'OpenSky: all aircraft, about every 90 s' : 'OpenSky without an account: all aircraft, every 15 min',
    extra: { credits_left: res.headers.get('x-rate-limit-remaining') },
  }
}

async function fromAdsbLolMilitary(): Promise<Snapshot> {
  const res = await fetch(ADSBLOL_MIL_URL, {
    headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
    signal: AbortSignal.timeout(20_000),
  })
  if (res.status === 429) throw new RateLimited('adsb.lol answered HTTP 429 (rate limited)', 900)
  if (!res.ok) throw new Error(`adsb.lol answered HTTP ${res.status}`)

  const body = await res.json()
  const aircraft: Row[] = []
  // Units arrive as feet, knots and feet per minute; stored as metres and metres per second.
  for (const a of body.ac ?? []) {
    if (typeof a.hex !== 'string' || a.hex.startsWith('~')) continue // "~" marks ids that are not real ICAO addresses
    if (typeof a.lat !== 'number' || typeof a.lon !== 'number') continue
    if (a.alt_baro === 'ground') continue
    if (typeof a.seen_pos === 'number' && a.seen_pos > STALE_POSITION_SECONDS) continue
    const altFt = typeof a.alt_baro === 'number' ? a.alt_baro : a.alt_geom
    aircraft.push([
      a.hex.toLowerCase(),
      typeof a.flight === 'string' ? a.flight.trim() : '',
      round(a.lon, 4),
      round(a.lat, 4),
      round(altFt, 0, 0.3048),
      round(a.gs, 1, 0.514444),
      round(a.track, 1),
      round(typeof a.baro_rate === 'number' ? a.baro_rate : a.geom_rate, 1, 0.00508),
      typeof a.squawk === 'string' ? a.squawk : null,
    ])
  }
  return {
    takenAt: new Date(typeof body.now === 'number' ? body.now : Date.now()).toISOString(),
    aircraft,
    note: 'adsb.lol: military aircraft only, every 3 min',
  }
}

Deno.serve(async (req) => {
  const rejected = rejectCaller(req)
  if (rejected) return rejected

  try {
    // Records the attempt before fetching, so overlapping ticks and failures also wait out the gap.
    const claimed = await rpc<boolean>('claim_ingest', { p_layer: 'aircraft', p_min_gap_seconds: MIN_GAP_SECONDS })
    if (!claimed) return json({ ok: true, skipped: `last attempt was under ${MIN_GAP_SECONDS} s ago`, source: SOURCE })
  } catch (err) {
    return json({ ok: false, error: errorText(err) }, 500)
  }

  try {
    const snap = SOURCE === 'adsblol-mil' ? await fromAdsbLolMilitary() : await fromOpenSky()
    const result = await rpc('ingest_aircraft', {
      p: { taken_at: snap.takenAt, aircraft: snap.aircraft, note: snap.note },
    })
    return json({ ok: true, source: SOURCE, ...(snap.extra ?? {}), ...(result as object) })
  } catch (err) {
    let note = errorText(err)
    if (err instanceof RateLimited) {
      // Wait as long as the provider asks (between 2 minutes and an hour) before the next attempt.
      const seconds = Math.min(Math.max(err.seconds, 120), 3600)
      note += `; next attempt in ${seconds} s`
      try {
        await rpc('defer_ingest', { p_layer: 'aircraft', p_seconds: seconds })
      } catch (e) {
        console.error('could not defer', e)
      }
    }
    console.error('ingest-aircraft failed', note)
    await reportFailure('aircraft', `${SOURCE}: ${note}`)
    return json({ ok: false, source: SOURCE, error: note }, 502)
  }
})
