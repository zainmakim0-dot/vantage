// Satellite maths off the main thread: SGP4 for every catalogued object about once a second,
// plus the close-pass search, the "above me" list and the selected satellite's detail + orbit.
import { json2satrec, sgp4, gstime } from 'satellite.js'
import type { SatRec } from 'satellite.js'
import type { SatelliteRow } from '../lib/types'
import type {
  WorkerIn,
  WorkerOut,
  ClosePassMsg,
  AboveMsgItem,
} from '../lib/satellites/protocol'

const ctx = self as unknown as {
  postMessage(msg: unknown, transfer?: Transferable[]): void
  onmessage: ((e: MessageEvent<WorkerIn>) => void) | null
}
const post = (msg: WorkerOut, transfer: Transferable[] = []) => ctx.postMessage(msg, transfer)

const EARTH_RADIUS_KM = 6371
const TICK_MS = 1000
const LEAD_MS = 1000 // samples are computed slightly ahead so the main thread interpolates towards them
const CLOSE_KM = 10
const CLOSE_EVERY_TICKS = 2
const CLOSE_EMIT_MS = 20_000
const MIN_RELATIVE_SPEED = 0.1 // km/s; slower pairs are flying together (docked, formation, co-located)
const ABOVE_EVERY_TICKS = 3
const ORBIT_POINTS = 240
const DEG = Math.PI / 180
const JD_UNIX_EPOCH = 2440587.5

let rows: SatelliteRow[] = []
let recs: (SatRec | null)[] = []
let n = 0
// Latest sample, Earth-fixed km and inertial km/s.
let ecf = new Float32Array(0)
let vel = new Float32Array(0)
let ok = new Uint8Array(0)
let selected = -1
let observer: { lat: number; lon: number } | null = null
let tick = 0
let timer: ReturnType<typeof setInterval> | null = null

interface Candidate extends ClosePassMsg {
  seenAt: number
}
const candidates = new Map<string, Candidate>()
const emitted = new Set<string>()
let lastEmit = 0

function buildRecords(input: SatelliteRow[]) {
  rows = input
  n = rows.length
  recs = new Array(n)
  ecf = new Float32Array(n * 3)
  vel = new Float32Array(n * 3)
  ok = new Uint8Array(n)
  let built = 0
  for (let i = 0; i < n; i++) {
    const r = rows[i]
    try {
      const rec = json2satrec({
        OBJECT_NAME: r[0],
        NORAD_CAT_ID: r[1],
        OBJECT_ID: r[2],
        EPOCH: r[3],
        MEAN_MOTION: r[4],
        ECCENTRICITY: r[5],
        INCLINATION: r[6],
        RA_OF_ASC_NODE: r[7],
        ARG_OF_PERICENTER: r[8],
        MEAN_ANOMALY: r[9],
        BSTAR: r[10],
        MEAN_MOTION_DOT: r[11],
        MEAN_MOTION_DDOT: r[12],
        EPHEMERIS_TYPE: 0,
        CLASSIFICATION_TYPE: 'U',
        ELEMENT_SET_NO: 999,
      })
      recs[i] = rec.error ? null : rec
      if (recs[i]) built++
    } catch {
      recs[i] = null
    }
  }
  candidates.clear()
  return built
}

function minutesSinceEpoch(rec: SatRec, tMs: number) {
  return (tMs / 86_400_000 + JD_UNIX_EPOCH - rec.jdsatepoch) * 1440
}

/** Propagate everything to tMs; fills ecf/vel/ok and returns positions in globe units. */
function sample(tMs: number): Float32Array {
  const out = new Float32Array(n * 3)
  const gmst = gstime(new Date(tMs))
  const cg = Math.cos(gmst)
  const sg = Math.sin(gmst)
  for (let i = 0; i < n; i++) {
    const rec = recs[i]
    const j = i * 3
    ok[i] = 0
    if (!rec) continue
    let pv
    try {
      pv = sgp4(rec, minutesSinceEpoch(rec, tMs))
    } catch {
      pv = null
    }
    if (!pv || !pv.position) continue
    const p = pv.position
    const v = pv.velocity
    // Inertial (TEME) to Earth-fixed: rotate about the pole by sidereal time.
    const x = p.x * cg + p.y * sg
    const y = -p.x * sg + p.y * cg
    const z = p.z
    const r2 = x * x + y * y + z * z
    if (!(r2 > 6300 * 6300) || !(r2 < 500_000 * 500_000)) continue // NaN, underground, or gone
    ok[i] = 1
    ecf[j] = x
    ecf[j + 1] = y
    ecf[j + 2] = z
    vel[j] = v.x
    vel[j + 1] = v.y
    vel[j + 2] = v.z
    // Globe units: +Y north, longitude 0 along +X, 90°E along -Z (lib/geo.ts ecefKmToVec3).
    out[j] = x / EARTH_RADIUS_KM
    out[j + 1] = z / EARTH_RADIUS_KM
    out[j + 2] = -y / EARTH_RADIUS_KM
  }
  return out
}

function geodetic(x: number, y: number, z: number) {
  // WGS84, a few iterations is plenty.
  const a = 6378.137
  const f = 1 / 298.257223563
  const e2 = 2 * f - f * f
  const lon = Math.atan2(y, x)
  const p = Math.sqrt(x * x + y * y)
  let lat = Math.atan2(z, p)
  let c = 1
  for (let k = 0; k < 6; k++) {
    const s = Math.sin(lat)
    c = 1 / Math.sqrt(1 - e2 * s * s)
    lat = Math.atan2(z + a * c * e2 * s, p)
  }
  const height = p / Math.cos(lat) - a * c
  return { lat: lat / DEG, lon: lon / DEG, height }
}

function postSelected(tMs: number) {
  const i = selected
  if (i < 0 || i >= n) return
  const rec = recs[i]
  // The card shows where it is at tMs exactly (the shared samples run a second ahead).
  let now = null
  if (rec) {
    try {
      now = sgp4(rec, minutesSinceEpoch(rec, tMs))
    } catch {
      now = null
    }
  }
  if (!rec || !now || !now.position || !ok[i]) {
    post({ type: 'selected', index: i, ok: false, t: tMs })
    return
  }
  const gmstNow = gstime(new Date(tMs))
  const px = now.position.x * Math.cos(gmstNow) + now.position.y * Math.sin(gmstNow)
  const py = -now.position.x * Math.sin(gmstNow) + now.position.y * Math.cos(gmstNow)
  const g = geodetic(px, py, now.position.z)
  const speed = Math.hypot(now.velocity.x, now.velocity.y, now.velocity.z)
  // One revolution, frozen at the current sidereal time so it draws as a closed ellipse.
  const periodMin = 1440 / rows[i][4]
  const gmst = gstime(new Date(tMs))
  const cg = Math.cos(gmst)
  const sg = Math.sin(gmst)
  const t0 = minutesSinceEpoch(rec, tMs)
  const orbit = new Float32Array((ORBIT_POINTS + 1) * 3)
  let count = 0
  for (let k = 0; k <= ORBIT_POINTS; k++) {
    let pv
    try {
      pv = sgp4(rec, t0 + (k / ORBIT_POINTS) * periodMin)
    } catch {
      pv = null
    }
    if (!pv || !pv.position) continue
    const p = pv.position
    const x = p.x * cg + p.y * sg
    const y = -p.x * sg + p.y * cg
    orbit[count * 3] = x / EARTH_RADIUS_KM
    orbit[count * 3 + 1] = p.z / EARTH_RADIUS_KM
    orbit[count * 3 + 2] = -y / EARTH_RADIUS_KM
    count++
  }
  const line = count === ORBIT_POINTS + 1 ? orbit : orbit.slice(0, count * 3)
  post(
    {
      type: 'selected',
      index: i,
      ok: true,
      t: tMs,
      lat: g.lat,
      lon: g.lon,
      heightKm: g.height,
      speedKmS: speed,
      orbit: line,
    },
    [line.buffer],
  )
}

// ---- Close passes: hash every satellite into a 10 km grid and only compare neighbours ----
const CELL = CLOSE_KM
const OFFSET = 60_000 // cells; keeps indices positive out to 600,000 km
const SPAN = 120_000
const cellKey = (ix: number, iy: number, iz: number) => (ix * SPAN + iy) * SPAN + iz

function findClosePasses(tMs: number) {
  const grid = new Map<number, number[]>()
  const cx = new Int32Array(n)
  const cy = new Int32Array(n)
  const cz = new Int32Array(n)
  for (let i = 0; i < n; i++) {
    if (!ok[i]) continue
    const j = i * 3
    const ix = (cx[i] = Math.floor(ecf[j] / CELL) + OFFSET)
    const iy = (cy[i] = Math.floor(ecf[j + 1] / CELL) + OFFSET)
    const iz = (cz[i] = Math.floor(ecf[j + 2] / CELL) + OFFSET)
    const key = cellKey(ix, iy, iz)
    const cell = grid.get(key)
    if (cell) cell.push(i)
    else grid.set(key, [i])
  }
  const hour = Math.floor(tMs / 3_600_000)
  for (let i = 0; i < n; i++) {
    if (!ok[i]) continue
    const j = i * 3
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (let dz = -1; dz <= 1; dz++) {
          const cell = grid.get(cellKey(cx[i] + dx, cy[i] + dy, cz[i] + dz))
          if (!cell) continue
          for (let c = 0; c < cell.length; c++) {
            const k = cell[c]
            if (k <= i) continue
            const m = k * 3
            const ex = ecf[j] - ecf[m]
            const ey = ecf[j + 1] - ecf[m + 1]
            const ez = ecf[j + 2] - ecf[m + 2]
            const d2 = ex * ex + ey * ey + ez * ez
            if (d2 > CLOSE_KM * CLOSE_KM) continue
            const a = rows[i]
            const b = rows[k]
            // Same launch (station modules, rideshare batches still drifting apart).
            if (a[2] && b[2] && a[2].slice(0, 8) === b[2].slice(0, 8)) continue
            const rel = Math.hypot(vel[j] - vel[m], vel[j + 1] - vel[m + 1], vel[j + 2] - vel[m + 2])
            if (rel < MIN_RELATIVE_SPEED) continue // docked, formation flying or sharing a slot
            const dist = Math.sqrt(d2)
            const id = `close:${a[1]}:${b[1]}:${hour}`
            if (emitted.has(id)) continue
            const prev = candidates.get(id)
            if (prev && prev.distanceKm <= dist) {
              prev.seenAt = tMs
              continue
            }
            const g = geodetic(
              (ecf[j] + ecf[m]) / 2,
              (ecf[j + 1] + ecf[m + 1]) / 2,
              (ecf[j + 2] + ecf[m + 2]) / 2,
            )
            candidates.set(id, {
              id,
              nameA: a[0],
              nameB: b[0],
              noradA: a[1],
              noradB: b[1],
              distanceKm: dist,
              relativeSpeedKmS: rel,
              lat: g.lat,
              lon: g.lon,
              altKm: g.height,
              at: tMs,
              seenAt: tMs,
            })
          }
        }
      }
    }
  }
  // Drop stale candidates, then release at most one (the closest) every 20 seconds.
  for (const [id, c] of candidates) if (tMs - c.seenAt > 30_000) candidates.delete(id)
  const now = Date.now()
  if (candidates.size && now - lastEmit >= CLOSE_EMIT_MS) {
    let best: Candidate | null = null
    for (const c of candidates.values()) if (!best || c.distanceKm < best.distanceKm) best = c
    if (best) {
      candidates.delete(best.id)
      emitted.add(best.id)
      lastEmit = now
      const { seenAt: _seenAt, ...msg } = best
      post({ type: 'closePasses', passes: [msg] })
    }
  }
}

function findAbove() {
  if (!observer) return
  const lat = observer.lat * DEG
  const lon = observer.lon * DEG
  // Observer on the WGS84 ellipsoid, and the local "up" direction.
  const a = 6378.137
  const e2 = 0.00669437999014
  const s = Math.sin(lat)
  const c = a / Math.sqrt(1 - e2 * s * s)
  const ox = c * Math.cos(lat) * Math.cos(lon)
  const oy = c * Math.cos(lat) * Math.sin(lon)
  const oz = c * (1 - e2) * s
  const ux = Math.cos(lat) * Math.cos(lon)
  const uy = Math.cos(lat) * Math.sin(lon)
  const uz = s
  const minSin = Math.sin(10 * DEG)
  const found: AboveMsgItem[] = []
  for (let i = 0; i < n; i++) {
    if (!ok[i]) continue
    const j = i * 3
    const dx = ecf[j] - ox
    const dy = ecf[j + 1] - oy
    const dz = ecf[j + 2] - oz
    const up = dx * ux + dy * uy + dz * uz
    if (up <= 0) continue
    const range = Math.sqrt(dx * dx + dy * dy + dz * dz)
    const sinEl = up / range
    if (sinEl < minSin) continue
    found.push({ index: i, elevationDeg: Math.asin(sinEl) / DEG, rangeKm: range, heightKm: 0 })
  }
  found.sort((p, q) => q.elevationDeg - p.elevationDeg)
  const top = found.slice(0, 15)
  for (const item of top) {
    const j = item.index * 3
    item.heightKm = geodetic(ecf[j], ecf[j + 1], ecf[j + 2]).height
  }
  post({ type: 'above', items: top, total: found.length })
}

function runTick() {
  if (!n) return
  const tMs = Date.now() + LEAD_MS
  const positions = sample(tMs)
  let valid = 0
  for (let i = 0; i < n; i++) valid += ok[i]
  post({ type: 'positions', t: tMs, positions, valid }, [positions.buffer])
  if (selected >= 0) postSelected(Date.now())
  if (tick % CLOSE_EVERY_TICKS === 0) findClosePasses(tMs)
  if (observer && tick % ABOVE_EVERY_TICKS === 0) findAbove()
  tick++
}

ctx.onmessage = (e: MessageEvent<WorkerIn>) => {
  const msg = e.data
  if (msg.type === 'catalog') {
    const built = buildRecords(msg.rows)
    selected = -1
    post({ type: 'ready', count: n, built })
    // Two samples straight away so the main thread can start interpolating.
    const now = Date.now()
    const first = sample(now)
    post({ type: 'positions', t: now, positions: first, valid: 0 }, [first.buffer])
    runTick()
    if (timer) clearInterval(timer)
    timer = setInterval(runTick, TICK_MS)
  } else if (msg.type === 'select') {
    selected = msg.index
    if (selected >= 0 && n) postSelected(Date.now())
  } else if (msg.type === 'observer') {
    observer = msg.observer
    if (observer && n) findAbove()
  }
}
