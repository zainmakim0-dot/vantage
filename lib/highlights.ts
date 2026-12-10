// Live records worked out from the satellite positions the browser already holds: where the
// International Space Station is, and which satellite is lowest. The satellite layer calls
// publishSatelliteHighlights once per position sample (about once a second); the interface
// reads the small store below. Nothing here is fetched and nothing is invented.
import { create } from 'zustand'
import { EARTH_RADIUS_KM } from './geo'
import type { SatelliteRow } from './types'

export const ISS_NORAD_ID = 25544

export interface SatelliteFix {
  noradId: number
  name: string
  lat: number
  lon: number
  /** Height above the WGS84 ellipsoid, the same measure the detail card shows. */
  heightKm: number
  /** Orbital speed from the orbit's size and the current distance (vis-viva). */
  speedKmS: number
  /** True when the orbit is nearly circular, so the height is not just a low point. */
  circular: boolean
  /** True when the catalogue says the orbit is shrinking (mean motion rising). */
  sinking: boolean
}

interface HighlightState {
  iss: SatelliteFix | null
  lowest: SatelliteFix | null
}

export const useHighlights = create<HighlightState>(() => ({ iss: null, lowest: null }))

const DEG = Math.PI / 180
const WGS84_A = 6378.137
const WGS84_F = 1 / 298.257223563
const MU = 398600.4418 // km^3 / s^2
/** Anything reported below this has already come down or is a failed calculation. */
const MIN_HEIGHT_KM = 120

/** Globe units (lib/geo.ts convention) to WGS84 latitude, longitude and height. */
function geodetic(gx: number, gy: number, gz: number): { lat: number; lon: number; heightKm: number } {
  const x = gx * EARTH_RADIUS_KM
  const y = -gz * EARTH_RADIUS_KM
  const z = gy * EARTH_RADIUS_KM
  const e2 = 2 * WGS84_F - WGS84_F * WGS84_F
  const p = Math.sqrt(x * x + y * y)
  let lat = Math.atan2(z, p)
  let c = 1
  for (let k = 0; k < 6; k++) {
    const s = Math.sin(lat)
    c = 1 / Math.sqrt(1 - e2 * s * s)
    lat = Math.atan2(z + WGS84_A * c * e2 * s, p)
  }
  const cosLat = Math.cos(lat)
  // Away from the poles the usual form; at the poles the one that does not divide by zero.
  const heightKm = Math.abs(cosLat) > 1e-6 ? p / cosLat - WGS84_A * c : Math.abs(z) - WGS84_A * c * (1 - e2)
  return { lat: lat / DEG, lon: Math.atan2(y, x) / DEG, heightKm }
}

let issRows: SatelliteRow[] | null = null
let issIndex = -1

function fixFor(row: SatelliteRow, x: number, y: number, z: number): SatelliteFix | null {
  const g = geodetic(x, y, z)
  if (!Number.isFinite(g.heightKm) || !Number.isFinite(g.lat) || !Number.isFinite(g.lon) || g.heightKm < MIN_HEIGHT_KM) return null
  const rKm = Math.sqrt(x * x + y * y + z * z) * EARTH_RADIUS_KM
  const n = (row[4] * 2 * Math.PI) / 86400 // rad / s
  const a = Math.cbrt(MU / (n * n))
  const v2 = MU * (2 / rKm - 1 / a)
  if (!Number.isFinite(v2) || v2 <= 0) return null
  return {
    noradId: row[1],
    name: row[0],
    lat: g.lat,
    lon: g.lon,
    heightKm: g.heightKm,
    speedKmS: Math.sqrt(v2),
    circular: row[5] < 0.02,
    sinking: row[11] > 0,
  }
}

/**
 * `a` and `b` are the two latest position samples in globe units (failed satellites sit at the
 * origin); `mix` places "now" between them (0 = a, 1 = b).
 */
export function publishSatelliteHighlights(rows: SatelliteRow[], a: Float32Array, b: Float32Array, mix: number): void {
  const count = rows.length
  if (a.length !== count * 3 || b.length !== count * 3) return
  if (rows !== issRows) {
    issRows = rows
    issIndex = rows.findIndex((row) => row[1] === ISS_NORAD_ID)
  }
  const k = Math.min(1.5, Math.max(0, mix))
  const at = (i: number): SatelliteFix | null => {
    const j = i * 3
    const ax = a[j], ay = a[j + 1], az = a[j + 2]
    const bx = b[j], by = b[j + 1], bz = b[j + 2]
    if (ax * ax + ay * ay + az * az < 0.5 || bx * bx + by * by + bz * bz < 0.5) return null
    return fixFor(rows[i], ax + (bx - ax) * k, ay + (by - ay) * k, az + (bz - az) * k)
  }

  // Lowest: a quick pass with a close approximation of ellipsoid height, then the exact figure
  // for the winner only.
  const aGlobe = WGS84_A / EARTH_RADIUS_KM
  const floor = MIN_HEIGHT_KM / EARTH_RADIUS_KM
  let lowestIndex = -1
  let lowestHeight = Infinity
  for (let i = 0; i < count; i++) {
    const j = i * 3
    const x = b[j], y = b[j + 1], z = b[j + 2]
    const r2 = x * x + y * y + z * z
    if (!(r2 >= 0.5)) continue
    const r = Math.sqrt(r2)
    const h = r - aGlobe * (1 - (WGS84_F * y * y) / r2)
    if (h < floor || h >= lowestHeight) continue
    lowestHeight = h
    lowestIndex = i
  }

  useHighlights.setState({
    iss: issIndex >= 0 ? at(issIndex) : null,
    lowest: lowestIndex >= 0 ? at(lowestIndex) : null,
  })
}

export function clearSatelliteHighlights(): void {
  useHighlights.setState({ iss: null, lowest: null })
}
