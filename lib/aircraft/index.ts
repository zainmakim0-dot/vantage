// Aircraft layer: every aircraft in the latest snapshot as one batched set of heading-aligned darts.
// Between snapshots each mark is moved along its reported heading at its reported speed, so what
// is drawn is an estimate from the last report (the detail card says so). After five minutes
// without a new snapshot the marks stop moving.
import * as THREE from 'three'
import type { GlobeContext, GlobeLayer, PickResult } from '../globe-layer'
import { useAppStore } from '../store'
import { fetchAircraftTrail } from '../data'
import { haversineKm, vec3ToGeo } from '../geo'
import { LAYER_COLORS } from '../theme'
import { iconPolygon } from '../icons'
import type { AboveItem, AircraftRow, AircraftSnapshot, DetailInfo, Observer, Selection, TrailPoint } from '../types'

const DEG = Math.PI / 180
const EARTH_RADIUS_M = 6371000
const STALE_S = 5 * 60 // stop moving marks when the snapshot is older than this
const EASE_MS = 2000 // time to glide from the old estimate to the new one
const LIFT = 0.0025 // globe units above the surface, so marks never sink into the Earth mesh
const CEILING_M = 13700 // estimated height never climbs past this (unless it was reported higher)
const MAX_EASE_JUMP = 0.03 // unit-sphere distance (about 190 km); bigger corrections just snap
const ABOVE_RADIUS_KM = 100
const ABOVE_EVERY_MS = 3000
const DETAIL_EVERY_MS = 1000
const PICK_PIXELS = 10
const EMERGENCY: Record<string, string> = {
  '7500': 'unlawful interference',
  '7600': 'radio failure',
  '7700': 'general emergency',
}

const numberFormat = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 })
const fmt = (n: number) => numberFormat.format(Math.round(n))

/** Everything derived from one snapshot, index-aligned with `rows`. */
interface Track {
  takenAtMs: number
  rows: AircraftRow[]
  index: Map<string, number>
  n: number
  p0: Float64Array // reported position as a unit vector (3 per aircraft)
  t0: Float64Array // unit vector along the heading at the reported position
  w: Float64Array // angular speed over the ground, radians per second
  alt0: Float32Array // reported height in metres (0 when unknown)
  vr: Float32Array // climb rate in metres per second
  emergency: Uint8Array
  offset: Float32Array // where the mark was when this snapshot arrived, minus the new estimate
  easeStartMs: number
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v
}

function label(row: AircraftRow): string {
  // Some transponders send filler such as "@@@@@@@@": with no letter or digit it is not a callsign.
  const callsign = row[1]?.trim()
  return callsign && /[A-Za-z0-9]/.test(callsign) ? callsign : row[0].toUpperCase()
}

function buildTrack(snapshot: AircraftSnapshot): Track {
  const rows = snapshot.rows.filter((r) => Number.isFinite(r[2]) && Number.isFinite(r[3]) && typeof r[0] === 'string')
  const n = rows.length
  const track: Track = {
    takenAtMs: Date.parse(snapshot.takenAt),
    rows,
    index: new Map(),
    n,
    p0: new Float64Array(n * 3),
    t0: new Float64Array(n * 3),
    w: new Float64Array(n),
    alt0: new Float32Array(n),
    vr: new Float32Array(n),
    emergency: new Uint8Array(n),
    offset: new Float32Array(n * 3),
    easeStartMs: 0,
  }
  for (let i = 0; i < n; i++) {
    const r = rows[i]
    track.index.set(r[0], i)
    const lat = r[3] * DEG
    const lon = r[2] * DEG
    const cl = Math.cos(lat)
    const sl = Math.sin(lat)
    const co = Math.cos(lon)
    const so = Math.sin(lon)
    // Same convention as geoToVec3.
    track.p0[i * 3] = cl * co
    track.p0[i * 3 + 1] = sl
    track.p0[i * 3 + 2] = -cl * so
    // Heading tangent = north * cos(h) + east * sin(h).
    const h = (r[6] ?? 0) * DEG
    const ch = Math.cos(h)
    const sh = Math.sin(h)
    track.t0[i * 3] = -sl * co * ch - so * sh
    track.t0[i * 3 + 1] = cl * ch
    track.t0[i * 3 + 2] = sl * so * ch - co * sh
    const alt = r[4] !== null && Number.isFinite(r[4]) ? Math.max(0, r[4]) : 0
    track.alt0[i] = alt
    const speed = r[5] !== null && r[6] !== null && Number.isFinite(r[5]) ? Math.max(0, r[5]) : 0
    track.w[i] = speed / (EARTH_RADIUS_M + alt)
    track.vr[i] = r[7] !== null && Number.isFinite(r[7]) ? clamp(r[7], -80, 80) : 0
    track.emergency[i] = r[8] !== null && r[8] in EMERGENCY ? 1 : 0
  }
  return track
}

/** Seconds of movement to apply: time since the report, held at the stale limit. */
function elapsedSeconds(track: Track, nowMs: number): number {
  const s = (nowMs - track.takenAtMs) / 1000
  return Number.isFinite(s) ? clamp(s, 0, STALE_S) : 0
}

function estimatedAltM(track: Track, i: number, elapsedS: number): number {
  const a = track.alt0[i]
  return clamp(a + track.vr[i] * elapsedS, 0, Math.max(a, CEILING_M))
}

/** Estimated unit position (out[0..2]) and unit forward direction (out[3..5]) on the great circle. */
function estimate(track: Track, i: number, elapsedS: number, out: Float64Array): void {
  const d = track.w[i] * elapsedS
  const c = Math.cos(d)
  const s = Math.sin(d)
  const j = i * 3
  const { p0, t0 } = track
  out[0] = p0[j] * c + t0[j] * s
  out[1] = p0[j + 1] * c + t0[j + 1] * s
  out[2] = p0[j + 2] * c + t0[j + 2] * s
  out[3] = t0[j] * c - p0[j] * s
  out[4] = t0[j + 1] * c - p0[j + 1] * s
  out[5] = t0[j + 2] * c - p0[j + 2] * s
}

function dartGeometry(): THREE.BufferGeometry {
  // The shared aircraft icon (lib/icons), laid flat in the local XZ plane with its nose along +Z;
  // local Y is "up" (away from the Earth).
  const outline = iconPolygon('aircraft').map(([x, y]) => new THREE.Vector2(x, y))
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(outline.flatMap((p) => [p.x, 0, p.y])), 3))
  g.setIndex(THREE.ShapeUtils.triangulateShape(outline, []).flat())
  return g
}

function ringGeometry(): THREE.BufferGeometry {
  const pts: number[] = []
  const seg = 48
  for (let i = 0; i < seg; i++) {
    const a = (i / seg) * Math.PI * 2
    pts.push(Math.cos(a), 0, Math.sin(a))
  }
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pts), 3))
  return g
}

export function createAircraftLayer(): GlobeLayer {
  let ctx: GlobeContext | null = null
  let mesh: THREE.InstancedMesh | null = null
  let capacity = 0
  let visible = true
  let disposed = false

  let lastSnapshot: AircraftSnapshot | null = null
  let track: Track | null = null
  let cur = new Float32Array(0) // displayed positions in globe units (3 per aircraft)
  let baseScale = 0.004
  let colorsDirty = true

  let lastSelection: Selection | null = null
  let selectedIcao: string | null = null
  let selectedIndex = -1
  let lastDetailMs = 0

  let lastObserver: Observer | null = null
  let lastAboveMs = 0
  let aboveIndices = new Set<number>()

  // Trail of the selected aircraft.
  let trailIcao: string | null = null
  let trailPoints: TrailPoint[] = []
  let trailLine: THREE.Line | null = null
  let trailVertexCount = 0

  const geometry = dartGeometry()
  const material = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide, toneMapped: false })
  const ring = new THREE.LineLoop(
    ringGeometry(),
    new THREE.LineBasicMaterial({ color: LAYER_COLORS.selected, transparent: true, opacity: 0.9, toneMapped: false }),
  )
  ring.visible = false
  ring.frustumCulled = false
  ring.matrixAutoUpdate = false
  const trailMaterial = new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, toneMapped: false })

  const colorNormal = new THREE.Color(LAYER_COLORS.aircraft)
  const colorAlert = new THREE.Color(LAYER_COLORS.alert)
  const colorSelected = new THREE.Color(LAYER_COLORS.selected)
  const colorAbove = new THREE.Color(LAYER_COLORS.aircraft).lerp(new THREE.Color(LAYER_COLORS.selected), 0.65)
  const est = new Float64Array(6)

  function ensureCapacity(n: number): void {
    if (!ctx || (mesh && n <= capacity)) return
    if (mesh) {
      ctx.scene.remove(mesh)
      mesh.dispose()
    }
    capacity = Math.max(16384, Math.ceil(n * 1.25))
    mesh = new THREE.InstancedMesh(geometry, material, capacity)
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
    mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 3), 3)
    mesh.frustumCulled = false
    mesh.count = 0
    mesh.visible = visible
    mesh.renderOrder = 2
    ctx.scene.add(mesh)
    const next = new Float32Array(capacity * 3)
    next.set(cur.subarray(0, Math.min(cur.length, next.length)))
    cur = next
    colorsDirty = true
  }

  function acceptSnapshot(snapshot: AircraftSnapshot, nowMs: number): void {
    const next = buildTrack(snapshot)
    ensureCapacity(next.n)
    const prev = track
    const nextCur = new Float32Array(capacity * 3)
    const elapsedS = elapsedSeconds(next, nowMs)
    for (let i = 0; i < next.n; i++) {
      estimate(next, i, elapsedS, est)
      const r = 1 + LIFT + estimatedAltM(next, i, elapsedS) / EARTH_RADIUS_M
      const j = i * 3
      nextCur[j] = est[0] * r
      nextCur[j + 1] = est[1] * r
      nextCur[j + 2] = est[2] * r
      const k = prev ? prev.index.get(next.rows[i][0]) : undefined
      if (k === undefined) continue
      // Where the mark is on screen right now, as a unit vector, minus where the new track puts it.
      const cx = cur[k * 3]
      const cy = cur[k * 3 + 1]
      const cz = cur[k * 3 + 2]
      const len = Math.sqrt(cx * cx + cy * cy + cz * cz)
      if (len === 0) continue
      const ox = cx / len - est[0]
      const oy = cy / len - est[1]
      const oz = cz / len - est[2]
      if (ox * ox + oy * oy + oz * oz > MAX_EASE_JUMP * MAX_EASE_JUMP) continue
      next.offset[j] = ox
      next.offset[j + 1] = oy
      next.offset[j + 2] = oz
      nextCur[j] = cx
      nextCur[j + 1] = cy
      nextCur[j + 2] = cz
    }
    next.easeStartMs = nowMs
    track = next
    cur = nextCur
    colorsDirty = true
    aboveIndices = new Set()
    lastAboveMs = 0 // recompute "above me" against the new snapshot straight away
    selectedIndex = selectedIcao ? (next.index.get(selectedIcao) ?? -1) : -1
    if (selectedIndex >= 0 && trailIcao === selectedIcao && trailPoints.length > 0) {
      // Extend the drawn trail with the newly reported position instead of fetching again.
      const row = next.rows[selectedIndex]
      const last = Date.parse(trailPoints[trailPoints.length - 1].takenAt)
      if (next.takenAtMs > last) {
        trailPoints.push({ takenAt: snapshot.takenAt, lon: row[2], lat: row[3], altM: row[4] })
        rebuildTrail()
      }
    }
  }

  function paintColors(): void {
    if (!mesh || !track || !mesh.instanceColor) return
    const a = mesh.instanceColor.array as Float32Array
    for (let i = 0; i < track.n; i++) {
      const c =
        i === selectedIndex ? colorSelected : track.emergency[i] ? colorAlert : aboveIndices.has(i) ? colorAbove : colorNormal
      a[i * 3] = c.r
      a[i * 3 + 1] = c.g
      a[i * 3 + 2] = c.b
    }
    mesh.instanceColor.needsUpdate = true
    colorsDirty = false
  }

  function clearTrail(): void {
    if (trailLine && ctx) {
      ctx.scene.remove(trailLine)
      trailLine.geometry.dispose()
    }
    trailLine = null
    trailVertexCount = 0
  }

  /** Line through the reported positions (following the curve of the Earth), plus one moving end vertex. */
  function rebuildTrail(): void {
    clearTrail()
    if (!ctx || trailPoints.length === 0) return
    const pts: number[] = []
    const a = new THREE.Vector3()
    const b = new THREE.Vector3()
    const m = new THREE.Vector3()
    const toVec = (p: TrailPoint, out: THREE.Vector3) => {
      const lat = p.lat * DEG
      const lon = p.lon * DEG
      const r = 1 + LIFT + Math.max(0, p.altM ?? 0) / EARTH_RADIUS_M
      return out.set(r * Math.cos(lat) * Math.cos(lon), r * Math.sin(lat), -r * Math.cos(lat) * Math.sin(lon))
    }
    toVec(trailPoints[0], a)
    pts.push(a.x, a.y, a.z)
    for (let i = 1; i < trailPoints.length; i++) {
      toVec(trailPoints[i], b)
      const ra = a.length()
      const rb = b.length()
      const angle = a.angleTo(b)
      const steps = clamp(Math.ceil(angle / (0.5 * DEG)), 1, 90)
      for (let s = 1; s <= steps; s++) {
        const f = s / steps
        m.copy(a).lerp(b, f).setLength(ra + (rb - ra) * f)
        pts.push(m.x, m.y, m.z)
      }
      a.copy(b)
    }
    pts.push(a.x, a.y, a.z) // the moving end: overwritten every frame with the current estimate
    const count = pts.length / 3
    const colors = new Float32Array(count * 3)
    for (let i = 0; i < count; i++) {
      const f = 0.12 + 0.88 * (count > 1 ? i / (count - 1) : 1) // older = dimmer
      colors[i * 3] = colorNormal.r * f
      colors[i * 3 + 1] = colorNormal.g * f
      colors[i * 3 + 2] = colorNormal.b * f
    }
    const g = new THREE.BufferGeometry()
    const position = new THREE.BufferAttribute(new Float32Array(pts), 3)
    position.setUsage(THREE.DynamicDrawUsage)
    g.setAttribute('position', position)
    g.setAttribute('color', new THREE.BufferAttribute(colors, 3))
    trailLine = new THREE.Line(g, trailMaterial)
    trailLine.frustumCulled = false
    trailLine.visible = visible
    trailLine.renderOrder = 1
    trailVertexCount = count
    ctx.scene.add(trailLine)
  }

  function startTrail(icao24: string): void {
    trailIcao = icao24
    trailPoints = []
    clearTrail()
    fetchAircraftTrail(icao24)
      .then((points) => {
        if (disposed || trailIcao !== icao24 || !Array.isArray(points)) return
        const limit = track ? track.takenAtMs + 1000 : Infinity
        trailPoints = points
          .filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lon) && Date.parse(p.takenAt) <= limit)
          .sort((p, q) => Date.parse(p.takenAt) - Date.parse(q.takenAt))
        rebuildTrail()
      })
      .catch(() => {
        // No trail is not an error worth surfacing: the mark and the card still work.
      })
  }

  function onSelectionChange(selection: Selection | null): void {
    lastSelection = selection
    selectedIcao = selection && selection.kind === 'aircraft' ? selection.icao24 : null
    selectedIndex = selectedIcao && track ? (track.index.get(selectedIcao) ?? -1) : -1
    colorsDirty = true
    lastDetailMs = 0
    trailIcao = null
    trailPoints = []
    clearTrail()
    if (selectedIcao) startTrail(selectedIcao)
  }

  function publishDetail(nowMs: number): void {
    if (!selectedIcao) return
    const selection: Selection = { kind: 'aircraft', icao24: selectedIcao }
    if (!track || selectedIndex < 0) {
      useAppStore.getState().setDetail({
        selection,
        title: selectedIcao.toUpperCase(),
        rows: [{ label: 'ICAO id', value: selectedIcao.toUpperCase() }],
        note: 'Not in the latest report',
      })
      return
    }
    const row = track.rows[selectedIndex]
    const elapsedS = elapsedSeconds(track, nowMs)
    const rows: DetailInfo['rows'] = [{ label: 'ICAO id', value: row[0].toUpperCase() }]
    if (row[4] !== null) {
      const alt = estimatedAltM(track, selectedIndex, elapsedS)
      rows.push({ label: 'Height', value: `${fmt(alt)} m (${fmt(alt * 3.28084)} ft)` })
    } else {
      rows.push({ label: 'Height', value: 'not reported' })
    }
    rows.push({ label: 'Speed', value: row[5] !== null ? `${fmt(row[5] * 3.6)} km/h` : 'not reported' })
    rows.push({ label: 'Heading', value: row[6] !== null ? `${Math.round(row[6]) % 360}°` : 'not reported' })
    if (row[7] !== null) {
      const vr = row[7]
      const text = Math.abs(vr) < 0.3 ? 'level' : `${vr > 0 ? 'climbing' : 'descending'} ${Math.abs(vr).toFixed(1)} m/s`
      rows.push({ label: 'Climb rate', value: text })
    } else {
      rows.push({ label: 'Climb rate', value: 'not reported' })
    }
    if (row[8] !== null && row[8] in EMERGENCY) {
      rows.push({ label: 'Emergency code', value: `${row[8]} (${EMERGENCY[row[8]]})` })
    }
    const ageS = Math.max(0, Math.round((nowMs - track.takenAtMs) / 1000))
    const age = ageS < 120 ? `${ageS} s ago` : `${Math.floor(ageS / 60)} min ago`
    rows.push({ label: 'Last report', value: age })
    const stale = ageS > STALE_S
    useAppStore.getState().setDetail({
      selection,
      title: label(row),
      // The card header already says "Aircraft", so the subtitle is only used for an emergency code.
      subtitle: track.emergency[selectedIndex] ? `Squawking ${row[8]}` : undefined,
      rows,
      note: stale
        ? 'Position estimated from the last report; held still because the report is over 5 minutes old'
        : 'Position estimated from the last report',
    })
  }

  function publishAbove(observer: Observer | null): void {
    const store = useAppStore.getState()
    if (!observer || !track) {
      if (store.aboveAircraft.length > 0) store.setAboveAircraft([])
      if (aboveIndices.size > 0) {
        aboveIndices = new Set()
        colorsDirty = true
      }
      return
    }
    const items: AboveItem[] = []
    const indices = new Set<number>()
    const latBand = ABOVE_RADIUS_KM / 111 + 0.2
    const g = new THREE.Vector3()
    for (let i = 0; i < track.n; i++) {
      const j = i * 3
      g.set(cur[j], cur[j + 1], cur[j + 2])
      if (g.lengthSq() === 0) continue
      const geo = vec3ToGeo(g)
      if (Math.abs(geo.lat - observer.lat) > latBand) continue
      const distanceKm = haversineKm(observer.lat, observer.lon, geo.lat, geo.lon)
      if (distanceKm > ABOVE_RADIUS_KM) continue
      const row = track.rows[i]
      const parts: string[] = []
      parts.push(row[4] !== null ? `${fmt(Math.max(0, geo.altKm * 1000 - LIFT * EARTH_RADIUS_M))} m` : 'height not reported')
      if (row[6] !== null) parts.push(`heading ${Math.round(row[6]) % 360}°`)
      indices.add(i)
      items.push({
        id: row[0],
        label: label(row),
        detail: parts.join(', '),
        distanceKm,
        selection: { kind: 'aircraft', icao24: row[0] },
      })
    }
    items.sort((a, b) => a.distanceKm - b.distanceKm)
    store.setAboveAircraft(items)
    let same = indices.size === aboveIndices.size
    if (same) for (const i of indices) if (!aboveIndices.has(i)) same = false
    if (!same) {
      aboveIndices = indices
      colorsDirty = true
    }
  }

  return {
    id: 'aircraft',

    init(context) {
      ctx = context
      disposed = false
      ctx.scene.add(ring)
      ensureCapacity(0)
    },

    update(nowMs) {
      if (!ctx || disposed) return
      const state = useAppStore.getState()

      if (state.aircraft !== lastSnapshot) {
        lastSnapshot = state.aircraft
        if (state.aircraft) acceptSnapshot(state.aircraft, nowMs)
      }
      if (state.selection !== lastSelection) onSelectionChange(state.selection)
      if (state.observer !== lastObserver || (state.observer && nowMs - lastAboveMs > ABOVE_EVERY_MS)) {
        lastObserver = state.observer
        lastAboveMs = nowMs
        publishAbove(state.observer)
      }
      if (selectedIcao && nowMs - lastDetailMs >= DETAIL_EVERY_MS) {
        lastDetailMs = nowMs
        publishDetail(nowMs)
      }

      if (!mesh || !track) {
        ring.visible = false
        return
      }
      if (!visible) return

      // Keep marks a steady, small size on screen: grow a little as the camera comes closer.
      const camDist = ctx.camera.position.length()
      baseScale = 0.0052 * Math.pow(clamp((camDist - 1) / 1.6, 0.01, 3), 0.8)

      const n = track.n
      const elapsedS = elapsedSeconds(track, nowMs)
      const easeK = clamp((nowMs - track.easeStartMs) / EASE_MS, 0, 1)
      const rem = (1 - easeK) * (1 - easeK) * (1 - easeK) // share of the old-to-new correction still to go
      const m = mesh.instanceMatrix.array as Float32Array
      const { p0, t0, w, alt0, vr, emergency, offset } = track
      for (let i = 0; i < n; i++) {
        const j = i * 3
        const d = w[i] * elapsedS
        const c = Math.cos(d)
        const s = Math.sin(d)
        let px = p0[j] * c + t0[j] * s
        let py = p0[j + 1] * c + t0[j + 1] * s
        let pz = p0[j + 2] * c + t0[j + 2] * s
        let fx = t0[j] * c - p0[j] * s
        let fy = t0[j + 1] * c - p0[j + 1] * s
        let fz = t0[j + 2] * c - p0[j + 2] * s
        if (rem > 0 && (offset[j] !== 0 || offset[j + 1] !== 0 || offset[j + 2] !== 0)) {
          px += offset[j] * rem
          py += offset[j + 1] * rem
          pz += offset[j + 2] * rem
          const pl = 1 / Math.sqrt(px * px + py * py + pz * pz)
          px *= pl
          py *= pl
          pz *= pl
          // Keep the nose lying flat on the sphere at the shifted position.
          const dot = fx * px + fy * py + fz * pz
          fx -= px * dot
          fy -= py * dot
          fz -= pz * dot
          const fl = 1 / Math.sqrt(fx * fx + fy * fy + fz * fz)
          fx *= fl
          fy *= fl
          fz *= fl
        }
        const a0 = alt0[i]
        let alt = a0 + vr[i] * elapsedS
        const top = a0 > CEILING_M ? a0 : CEILING_M
        alt = alt < 0 ? 0 : alt > top ? top : alt
        const r = 1 + LIFT + alt / EARTH_RADIUS_M
        const x = px * r
        const y = py * r
        const z = pz * r
        cur[j] = x
        cur[j + 1] = y
        cur[j + 2] = z
        const sc = baseScale * (i === selectedIndex ? 2.1 : emergency[i] ? 2.2 : 1)
        // right = up × forward
        const rx = py * fz - pz * fy
        const ry = pz * fx - px * fz
        const rz = px * fy - py * fx
        const o = i * 16
        m[o] = rx * sc
        m[o + 1] = ry * sc
        m[o + 2] = rz * sc
        m[o + 3] = 0
        m[o + 4] = px * sc
        m[o + 5] = py * sc
        m[o + 6] = pz * sc
        m[o + 7] = 0
        m[o + 8] = fx * sc
        m[o + 9] = fy * sc
        m[o + 10] = fz * sc
        m[o + 11] = 0
        m[o + 12] = x
        m[o + 13] = y
        m[o + 14] = z
        m[o + 15] = 1
      }
      mesh.count = n
      mesh.instanceMatrix.needsUpdate = true
      if (colorsDirty) paintColors()

      // Selection ring and the moving end of the trail.
      if (selectedIndex >= 0 && selectedIndex < n) {
        const o = selectedIndex * 16
        const e = ring.matrix.elements
        const pulse = 3.4 + 0.5 * Math.sin(nowMs / 260)
        const k = (baseScale * pulse) / (baseScale * 2.1)
        for (let q = 0; q < 12; q++) e[q] = m[o + q] * k
        e[3] = e[7] = e[11] = 0
        e[12] = m[o + 12]
        e[13] = m[o + 13]
        e[14] = m[o + 14]
        e[15] = 1
        ring.matrixWorldNeedsUpdate = true
        ring.visible = true
        if (trailLine && trailVertexCount > 0) {
          const position = trailLine.geometry.getAttribute('position') as THREE.BufferAttribute
          position.setXYZ(trailVertexCount - 1, m[o + 12], m[o + 13], m[o + 14])
          position.needsUpdate = true
        }
      } else {
        ring.visible = false
      }
    },

    setVisible(next) {
      visible = next
      if (mesh) mesh.visible = next
      if (trailLine) trailLine.visible = next
      if (!next) ring.visible = false
    },

    pick(raycaster): PickResult | null {
      if (!ctx || !track || !visible || !mesh) return null
      const { origin, direction } = raycaster.ray
      const height = ctx.renderer.domElement.clientHeight || ctx.renderer.domElement.height || 800
      const pixelAngle = (ctx.camera.fov * DEG) / height
      const tolerance = pixelAngle * PICK_PIXELS
      let best = -1
      let bestAngle = Infinity
      let bestT = 0
      for (let i = 0; i < track.n; i++) {
        const j = i * 3
        const x = cur[j]
        const y = cur[j + 1]
        const z = cur[j + 2]
        // Behind the Earth's edge as seen from the camera: not pickable.
        if (x * origin.x + y * origin.y + z * origin.z < 1) continue
        const vx = x - origin.x
        const vy = y - origin.y
        const vz = z - origin.z
        const t = vx * direction.x + vy * direction.y + vz * direction.z
        if (t <= 0) continue
        const perp2 = vx * vx + vy * vy + vz * vz - t * t
        const angle = Math.sqrt(perp2 > 0 ? perp2 : 0) / t
        const size = (baseScale * (track.emergency[i] ? 2.2 : 1)) / t
        if (angle < Math.max(tolerance, size) && angle < bestAngle) {
          best = i
          bestAngle = angle
          bestT = t
        }
      }
      if (best < 0) return null
      return { selection: { kind: 'aircraft', icao24: track.rows[best][0] }, distance: bestT }
    },

    dispose() {
      disposed = true
      clearTrail()
      if (ctx) {
        ctx.scene.remove(ring)
        if (mesh) ctx.scene.remove(mesh)
      }
      mesh?.dispose()
      mesh = null
      capacity = 0
      geometry.dispose()
      material.dispose()
      ring.geometry.dispose()
      ;(ring.material as THREE.Material).dispose()
      trailMaterial.dispose()
      if (useAppStore.getState().aboveAircraft.length > 0) useAppStore.getState().setAboveAircraft([])
      ctx = null
    },
  }
}
