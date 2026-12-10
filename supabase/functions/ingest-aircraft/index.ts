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
//   "adsbfi-regions"  adsb.fi's open data, which has no worldwide call: one 250-nautical-mile
//                  circle around each of 30 busy airspaces, one request per second (their limit),
//                  merged into one snapshot about every 90 s. Aircraft outside those circles
//                  (oceans, remote areas) are not included.
import { USER_AGENT, errorText, json, rejectCaller, reportFailure, rpc } from '../_shared/common.ts'

const SOURCE = (Deno.env.get('AIRCRAFT_SOURCE') ?? 'opensky').toLowerCase()
const STATES_URL = 'https://opensky-network.org/api/states/all'
const TOKEN_URL = 'https://auth.opensky-network.org/auth/realms/opensky-network/protocol/openid-connect/token'
const ADSBLOL_MIL_URL = 'https://api.adsb.lol/v2/mil'
const CLIENT_ID = Deno.env.get('OPENSKY_CLIENT_ID') ?? ''
const CLIENT_SECRET = Deno.env.get('OPENSKY_CLIENT_SECRET') ?? ''
const HAS_ACCOUNT = CLIENT_ID !== '' && CLIENT_SECRET !== ''
const MIN_GAP_SECONDS = SOURCE === 'adsblol-mil' ? 175 : SOURCE === 'adsbfi-regions' || HAS_ACCOUNT ? 85 : 15 * 60

// adsb.fi open data: centre of each circle (250 nautical miles radius). Chosen for traffic.
const ADSBFI_RADIUS_NM = 250
const ADSBFI_SPACING_MS = 1100 // their limit is one request per second
const ADSBFI_REGIONS: [string, number, number][] = [
  ['New York', 40.7, -74.0], ['Toronto', 43.7, -79.6], ['Chicago', 41.9, -87.6], ['Atlanta', 33.6, -84.4],
  ['Miami', 26.5, -80.5], ['Dallas', 32.9, -97.0], ['Denver', 39.8, -104.7], ['Los Angeles', 34.0, -118.2],
  ['San Francisco', 37.6, -122.4], ['Seattle', 47.4, -122.3], ['Mexico City', 19.4, -99.1], ['Sao Paulo', -23.4, -46.5],
  ['London', 51.5, -0.5], ['Central France', 46.5, 3.0], ['Madrid', 40.5, -3.6], ['Frankfurt', 50.0, 8.6],
  ['Copenhagen', 56.0, 12.0], ['Rome', 41.8, 12.3], ['Vienna', 48.1, 16.6], ['Istanbul', 41.0, 28.8],
  ['Dubai', 25.2, 55.3], ['Delhi', 28.6, 77.1], ['Mumbai', 19.1, 72.9], ['Bangkok', 13.7, 100.7],
  ['Singapore', 1.35, 103.9], ['Hong Kong', 22.3, 113.9], ['Shanghai', 31.2, 121.5], ['Seoul', 37.5, 126.5],
  ['Tokyo', 35.6, 139.8], ['Sydney', -33.9, 151.2],
]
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

// Some transponders send filler such as "@@@@@@@@" instead of a callsign; treat that as none.
const callsign = (v: unknown): string => {
  const text = typeof v === 'string' ? v.trim() : ''
  return /^[A-Za-z0-9][A-Za-z0-9 -]*$/.test(text) ? text : ''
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
      callsign(s[1]),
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
      callsign(a.flight),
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

async function fromAdsbFiRegions(): Promise<Snapshot> {
  // hex -> the freshest sighting of that aircraft across all circles
  const seen = new Map<string, { at: number; a: Record<string, unknown> }>()
  const failed: string[] = []
  let done = 0

  for (const [name, lat, lon] of ADSBFI_REGIONS) {
    const started = Date.now()
    try {
      const res = await fetch(`https://opendata.adsb.fi/api/v3/lat/${lat}/lon/${lon}/dist/${ADSBFI_RADIUS_NM}`, {
        headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
        signal: AbortSignal.timeout(8_000),
      })
      if (res.status === 429) {
        await res.body?.cancel()
        throw new RateLimited('adsb.fi answered HTTP 429 (rate limited)', 300)
      }
      if (!res.ok) {
        await res.body?.cancel()
        throw new Error(`HTTP ${res.status}`)
      }
      const body = await res.json()
      // "now" is milliseconds in v3 and seconds in v2.
      const now = typeof body.now === 'number' ? (body.now > 1e12 ? body.now : body.now * 1000) : Date.now()
      for (const a of body.ac ?? body.aircraft ?? []) {
        if (typeof a.hex !== 'string' || a.hex.startsWith('~')) continue // not a real ICAO address
        if (typeof a.lat !== 'number' || typeof a.lon !== 'number') continue
        if (a.alt_baro === 'ground') continue
        const age = typeof a.seen_pos === 'number' ? a.seen_pos : 0
        if (age > STALE_POSITION_SECONDS) continue
        const at = now - age * 1000
        const hex = a.hex.toLowerCase()
        const previous = seen.get(hex)
        if (!previous || previous.at < at) seen.set(hex, { at, a })
      }
      done++
    } catch (err) {
      if (err instanceof RateLimited) throw err // stop the sweep at once
      failed.push(`${name} (${errorText(err)})`)
    }
    const wait = ADSBFI_SPACING_MS - (Date.now() - started)
    if (wait > 0) await new Promise((r) => setTimeout(r, wait))
  }

  if (done < ADSBFI_REGIONS.length / 2) {
    throw new Error(`adsb.fi: only ${done} of ${ADSBFI_REGIONS.length} regions answered; first failures: ${failed.slice(0, 3).join(', ')}`)
  }

  // The sweep takes about half a minute, so each aircraft is moved along its heading at its
  // reported speed from when it was last seen to one common moment (an estimate of a few km at most).
  const takenAt = Date.now()
  const aircraft: Row[] = []
  for (const [hex, { at, a }] of seen) {
    let lat = a.lat as number
    let lon = a.lon as number
    const speed = typeof a.gs === 'number' ? a.gs * 0.514444 : null // knots to m/s
    const track = typeof a.track === 'number' ? a.track : null
    const dt = (takenAt - at) / 1000
    if (speed != null && track != null && dt > 0 && dt < 120) {
      const rad = (track * Math.PI) / 180
      lat += (speed * Math.cos(rad) * dt) / 111_320
      lon += (speed * Math.sin(rad) * dt) / (111_320 * Math.max(Math.cos((lat * Math.PI) / 180), 0.05))
      if (lon > 180) lon -= 360
      if (lon < -180) lon += 360
      lat = Math.max(-90, Math.min(90, lat))
    }
    const altFt = typeof a.alt_baro === 'number' ? a.alt_baro : a.alt_geom
    aircraft.push([
      hex,
      callsign(a.flight),
      round(lon, 4),
      round(lat, 4),
      round(altFt, 0, 0.3048), // feet to metres
      round(speed, 1),
      round(track, 1),
      round(typeof a.baro_rate === 'number' ? a.baro_rate : a.geom_rate, 1, 0.00508), // ft/min to m/s
      typeof a.squawk === 'string' ? a.squawk : null,
    ])
  }

  const partial = failed.length > 0 ? ` (${done} of ${ADSBFI_REGIONS.length} answered)` : ''
  return {
    takenAt: new Date(takenAt).toISOString(),
    aircraft,
    note: `adsb.fi: 30 busiest regions, about every 90 s${partial}`,
    extra: { regions: done, failed },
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
    const snap =
      SOURCE === 'adsblol-mil' ? await fromAdsbLolMilitary()
      : SOURCE === 'adsbfi-regions' ? await fromAdsbFiRegions()
      : await fromOpenSky()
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
