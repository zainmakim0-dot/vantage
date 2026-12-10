// Satellite layer: every catalogued satellite as one point cloud at true height.
// Positions come from workers/satellites.worker.ts about once a second; the GPU blends
// between the two latest samples every frame.
import * as THREE from 'three'
import type { GlobeContext, GlobeLayer, PickResult } from '../globe-layer'
import type { AboveItem, FeedEvent, SatelliteCatalog, SatelliteRow, Selection } from '../types'
import { LAYER_COLORS } from '../theme'
import { iconCanvas } from '../icons'
import { useAppStore } from '../store'
import type { WorkerIn, WorkerOut } from './protocol'
import { clearSatelliteHighlights, publishSatelliteHighlights } from '../highlights'

const PICK_TOLERANCE_PX = 7

export type OrbitBand = 'low' | 'medium' | 'geostationary' | 'other'

export function orbitBand(row: SatelliteRow): OrbitBand {
  const revsPerDay = row[4]
  const ecc = row[5]
  if (ecc > 0.25) return 'other'
  if (revsPerDay > 11.25) return 'low'
  if (revsPerDay > 0.99 && revsPerDay < 1.01) return 'geostationary'
  if (revsPerDay >= 1.01) return 'medium'
  return 'other'
}

const BAND_LABEL: Record<OrbitBand, string> = {
  low: 'Low Earth orbit',
  medium: 'Medium Earth orbit',
  geostationary: 'Geostationary orbit',
  other: 'High or elongated orbit',
}

function bandColors(): Record<OrbitBand, THREE.Color> {
  const base = new THREE.Color(LAYER_COLORS.satellites)
  return {
    low: base.clone(),
    medium: base.clone().offsetHSL(-0.11, 0.05, 0.0), // towards aqua
    geostationary: base.clone().offsetHSL(0.13, 0.15, 0.04), // towards violet
    other: base.clone().offsetHSL(0.02, -0.35, -0.08), // muted
  }
}

const BAND_SIZE: Record<OrbitBand, number> = { low: 1, medium: 1.7, geostationary: 1.9, other: 1.5 }

const POINT_VERTEX = /* glsl */ `
  attribute vec3 next;
  attribute vec3 color;
  attribute float scale;
  uniform float uMix;
  uniform float uSize;
  uniform float uPxPerUnit;
  uniform float uMinPx;
  uniform float uMaxPx;
  varying vec3 vColor;
  varying float vFade;
  varying float vIcon;
  void main() {
    if (dot(position, position) < 0.5 || dot(next, next) < 0.5) {
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      gl_PointSize = 0.0;
      return;
    }
    vec3 p = mix(position, next, uMix);
    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    gl_Position = projectionMatrix * mv;
    float px = uSize * scale * uPxPerUnit / max(0.001, -mv.z);
    // Sparse high orbits keep a larger floor so the geostationary ring reads from far away.
    float high = step(1.2, scale);
    float minPx = uMinPx * (1.0 + 0.45 * high);
    vFade = mix(clamp(px / uMinPx, 0.5, 1.0), 1.0, high);
    gl_PointSize = clamp(px, minPx, uMaxPx);
    // Below about 5 px the icon cannot be told from a dot, so the soft dot is kept there.
    vIcon = smoothstep(3.0, 5.0, gl_PointSize / uMinPx);
    vColor = color;
  }
`

const POINT_FRAGMENT = /* glsl */ `
  uniform sampler2D uIcon; // the shared satellite icon (lib/icons)
  varying vec3 vColor;
  varying float vFade;
  varying float vIcon;
  void main() {
    float d = length(gl_PointCoord - 0.5);
    float a = smoothstep(0.5, 0.12, d);
    if (vIcon > 0.0) a = mix(a, texture2D(uIcon, vec2(gl_PointCoord.x, 1.0 - gl_PointCoord.y)).a, vIcon);
    if (a < 0.02) discard;
    gl_FragColor = vec4(vColor * (0.65 + 0.6 * a), a * 0.8 * vFade);
    #include <colorspace_fragment>
  }
`

const RING_VERTEX = /* glsl */ `
  uniform float uPx;
  void main() {
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    gl_PointSize = uPx;
  }
`

const RING_FRAGMENT = /* glsl */ `
  uniform vec3 uColor;
  uniform float uTime;
  uniform sampler2D uIcon; // the shared satellite icon, drawn inside the ring
  void main() {
    float d = length(gl_PointCoord - 0.5) * 2.0;
    float pulse = 0.8 + 0.06 * sin(uTime * 3.0);
    float ring = smoothstep(0.08, 0.0, abs(d - pulse));
    vec2 uv = (gl_PointCoord - 0.5) / 0.52 + 0.5;
    float inside = step(abs(uv.x - 0.5), 0.5) * step(abs(uv.y - 0.5), 0.5);
    float icon = texture2D(uIcon, vec2(uv.x, 1.0 - uv.y)).a * inside;
    float a = max(ring, icon);
    if (a < 0.02) discard;
    gl_FragColor = vec4(uColor, a);
    #include <colorspace_fragment>
  }
`

function launchYear(objectId: string): string {
  const m = /^(\d{4})-/.exec(objectId ?? '')
  return m ? m[1] : 'Unknown'
}

function fmtLatLon(lat: number, lon: number): string {
  const ns = lat >= 0 ? 'N' : 'S'
  const ew = lon >= 0 ? 'E' : 'W'
  return `${Math.abs(lat).toFixed(2)}° ${ns}, ${Math.abs(lon).toFixed(2)}° ${ew}`
}

function fmtInt(v: number): string {
  return Math.round(v).toLocaleString('en-US')
}

export function createSatelliteLayer(): GlobeLayer {
  let ctx: GlobeContext | null = null
  let worker: Worker | null = null
  let visible = true

  let catalog: SatelliteCatalog | null = null
  let rows: SatelliteRow[] = []
  let indexByNorad = new Map<number, number>()
  let count = 0

  let points: THREE.Points | null = null
  let material: THREE.ShaderMaterial | null = null
  let attrA: THREE.BufferAttribute | null = null
  let attrB: THREE.BufferAttribute | null = null
  let tA = 0
  let tB = 0
  let samples = 0

  let ring: THREE.Points | null = null
  let ringMaterial: THREE.ShaderMaterial | null = null
  let iconTexture: THREE.CanvasTexture | null = null
  let orbit: THREE.Line | null = null
  let selectedIndex = -1
  let lastSelection: Selection | null = null
  let lastObserver: { lat: number; lon: number } | null = null

  const tmp = new THREE.Vector3()
  const size = new THREE.Vector2()

  function send(msg: WorkerIn) {
    worker?.postMessage(msg)
  }

  function mixAt(nowMs: number): number {
    if (samples < 2 || tB <= tA) return 1
    return Math.min(4, Math.max(-1, (nowMs - tA) / (tB - tA)))
  }

  /** Current interpolated position of satellite i in globe units; false if it has none. */
  function positionOf(i: number, mix: number, out: THREE.Vector3): boolean {
    if (!attrA || !attrB || i < 0 || i >= count) return false
    const a = attrA.array as Float32Array
    const b = attrB.array as Float32Array
    const j = i * 3
    const ax = a[j], ay = a[j + 1], az = a[j + 2]
    const bx = b[j], by = b[j + 1], bz = b[j + 2]
    if (ax * ax + ay * ay + az * az < 0.5 || bx * bx + by * by + bz * bz < 0.5) return false
    out.set(ax + (bx - ax) * mix, ay + (by - ay) * mix, az + (bz - az) * mix)
    return true
  }

  function disposeCloud() {
    if (points && ctx) {
      ctx.scene.remove(points)
      points.geometry.dispose()
    }
    points = null
    attrA = attrB = null
    samples = 0
  }

  function buildCloud(next: SatelliteCatalog) {
    if (!ctx || !material) return
    disposeCloud()
    catalog = next
    rows = next.rows
    count = rows.length
    indexByNorad = new Map()
    const colors = new Float32Array(count * 3)
    const scales = new Float32Array(count)
    const palette = bandColors()
    for (let i = 0; i < count; i++) {
      indexByNorad.set(rows[i][1], i)
      const band = orbitBand(rows[i])
      const c = palette[band]
      colors[i * 3] = c.r
      colors[i * 3 + 1] = c.g
      colors[i * 3 + 2] = c.b
      scales[i] = BAND_SIZE[band]
    }
    const geometry = new THREE.BufferGeometry()
    attrA = new THREE.BufferAttribute(new Float32Array(count * 3), 3)
    attrB = new THREE.BufferAttribute(new Float32Array(count * 3), 3)
    attrA.setUsage(THREE.DynamicDrawUsage)
    attrB.setUsage(THREE.DynamicDrawUsage)
    geometry.setAttribute('position', attrA)
    geometry.setAttribute('next', attrB)
    geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3))
    geometry.setAttribute('scale', new THREE.BufferAttribute(scales, 1))
    points = new THREE.Points(geometry, material)
    points.frustumCulled = false
    points.renderOrder = 3
    points.visible = false // until the first two samples arrive
    ctx.scene.add(points)
    send({ type: 'catalog', rows })
    // Selection and observer indices belong to the old catalogue; re-apply them.
    lastSelection = null
    lastObserver = null
    selectedIndex = -1
  }

  function onPositions(msg: Extract<WorkerOut, { type: 'positions' }>) {
    if (!attrA || !attrB || msg.positions.length !== count * 3) return
    ;(attrA.array as Float32Array).set(attrB.array as Float32Array)
    ;(attrB.array as Float32Array).set(msg.positions)
    attrA.needsUpdate = true
    attrB.needsUpdate = true
    tA = tB
    tB = msg.t
    samples++
    if (samples >= 2 && points) points.visible = visible
    // The interface's live records (space station, lowest satellite) read these same samples.
    if (samples >= 2) publishSatelliteHighlights(rows, attrA.array as Float32Array, attrB.array as Float32Array, mixAt(Date.now()))
  }

  function onSelected(msg: Extract<WorkerOut, { type: 'selected' }>) {
    if (msg.index !== selectedIndex || msg.index >= count) return
    const row = rows[msg.index]
    const selection: Selection = { kind: 'satellite', noradId: row[1] }
    const band = orbitBand(row)
    const periodMin = 1440 / row[4]
    const ageH = (Date.now() - Date.parse(row[3].endsWith('Z') ? row[3] : `${row[3]}Z`)) / 3_600_000
    const age = Number.isFinite(ageH)
      ? ageH < 48
        ? `${Math.max(0, Math.round(ageH))} h old`
        : `${Math.round(ageH / 24)} days old`
      : 'of unknown age'
    if (!msg.ok || msg.lat === undefined) {
      useAppStore.getState().setDetail({
        selection,
        title: row[0],
        subtitle: BAND_LABEL[band],
        rows: [{ label: 'NORAD ID', value: String(row[1]) }],
        note: 'No position: the orbit model could not place this object right now.',
      })
      if (orbit) orbit.visible = false
      return
    }
    useAppStore.getState().setDetail({
      selection,
      title: row[0],
      subtitle: `${BAND_LABEL[band]} · ${row[2] || 'no designator'}`,
      rows: [
        { label: 'NORAD ID', value: String(row[1]) },
        { label: 'Height', value: `${fmtInt(msg.heightKm ?? 0)} km` },
        { label: 'Speed', value: `${(msg.speedKmS ?? 0).toFixed(2)} km/s` },
        { label: 'Over', value: fmtLatLon(msg.lat, msg.lon ?? 0) },
        { label: 'Orbit', value: BAND_LABEL[band] },
        { label: 'Period', value: `${periodMin.toFixed(1)} min` },
        { label: 'Inclination', value: `${row[6].toFixed(2)}°` },
        { label: 'Launched', value: launchYear(row[2]) },
      ],
      link: { label: 'Track on N2YO', href: `https://www.n2yo.com/satellite/?s=${row[1]}` },
      note: `Position computed in your browser (SGP4) from orbital elements ${age}.`,
    })
    if (orbit && msg.orbit && msg.orbit.length >= 6) {
      const geometry = orbit.geometry as THREE.BufferGeometry
      const existing = geometry.getAttribute('position') as THREE.BufferAttribute | undefined
      if (existing && existing.array.length === msg.orbit.length) {
        ;(existing.array as Float32Array).set(msg.orbit)
        existing.needsUpdate = true
      } else {
        geometry.setAttribute('position', new THREE.BufferAttribute(msg.orbit, 3))
      }
      geometry.setDrawRange(0, msg.orbit.length / 3)
      orbit.visible = visible
    }
  }

  function onClosePasses(msg: Extract<WorkerOut, { type: 'closePasses' }>) {
    const events: FeedEvent[] = msg.passes.map((p) => ({
      id: p.id,
      kind: 'close_pass',
      title: `Close pass: ${p.nameA} and ${p.nameB}`,
      detail: `${p.distanceKm.toFixed(1)} km apart at ${fmtInt(p.altKm)} km altitude, passing at ${p.relativeSpeedKmS.toFixed(1)} km/s`,
      lat: p.lat,
      lon: p.lon,
      altKm: p.altKm,
      ref: String(p.noradA),
      at: new Date(p.at).toISOString(),
      source: 'local',
    }))
    if (events.length) useAppStore.getState().addEvents(events)
  }

  function onAbove(msg: Extract<WorkerOut, { type: 'above' }>) {
    if (!useAppStore.getState().observer) return
    const items: AboveItem[] = []
    for (const it of msg.items) {
      const row = rows[it.index]
      if (!row) continue
      items.push({
        id: `sat:${row[1]}`,
        label: row[0],
        detail: `${Math.round(it.elevationDeg)}° up, ${fmtInt(it.heightKm)} km high`,
        distanceKm: it.rangeKm,
        selection: { kind: 'satellite', noradId: row[1] },
      })
    }
    useAppStore.getState().setAboveSatellites(items)
  }

  function syncFromStore() {
    const state = useAppStore.getState()
    if (state.catalog && state.catalog !== catalog && state.catalog.rows.length) buildCloud(state.catalog)
    if (!count) return

    if (state.selection !== lastSelection) {
      lastSelection = state.selection
      const next =
        state.selection?.kind === 'satellite' ? (indexByNorad.get(state.selection.noradId) ?? -1) : -1
      if (next !== selectedIndex) {
        selectedIndex = next
        if (orbit) orbit.visible = false
        send({ type: 'select', index: selectedIndex })
      }
    }
    if (state.observer !== lastObserver) {
      lastObserver = state.observer
      send({ type: 'observer', observer: state.observer ? { lat: state.observer.lat, lon: state.observer.lon } : null })
      if (!state.observer) state.setAboveSatellites([])
    }
  }

  return {
    id: 'satellites',

    init(context) {
      ctx = context
      iconTexture = new THREE.CanvasTexture(iconCanvas('satellites', 64))
      material = new THREE.ShaderMaterial({
        vertexShader: POINT_VERTEX,
        fragmentShader: POINT_FRAGMENT,
        uniforms: {
          uMix: { value: 1 },
          uSize: { value: 0.0075 },
          uPxPerUnit: { value: 1000 },
          uMinPx: { value: 2 },
          uMaxPx: { value: 14 },
          uIcon: { value: iconTexture },
        },
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      })

      ringMaterial = new THREE.ShaderMaterial({
        vertexShader: RING_VERTEX,
        fragmentShader: RING_FRAGMENT,
        uniforms: {
          uPx: { value: 30 },
          uTime: { value: 0 },
          uColor: { value: new THREE.Color(LAYER_COLORS.selected) },
          uIcon: { value: iconTexture },
        },
        transparent: true,
        depthWrite: false,
      })
      const ringGeometry = new THREE.BufferGeometry()
      ringGeometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(3), 3))
      ring = new THREE.Points(ringGeometry, ringMaterial)
      ring.frustumCulled = false
      ring.renderOrder = 5
      ring.visible = false
      context.scene.add(ring)

      orbit = new THREE.Line(
        new THREE.BufferGeometry(),
        new THREE.LineBasicMaterial({
          color: new THREE.Color(LAYER_COLORS.selected),
          transparent: true,
          opacity: 0.8,
          depthWrite: false,
        }),
      )
      orbit.frustumCulled = false
      orbit.renderOrder = 4
      orbit.visible = false
      context.scene.add(orbit)

      worker = new Worker(new URL('../../workers/satellites.worker.ts', import.meta.url), { type: 'module' })
      worker.onmessage = (e: MessageEvent<WorkerOut>) => {
        const msg = e.data
        if (msg.type === 'positions') onPositions(msg)
        else if (msg.type === 'selected') onSelected(msg)
        else if (msg.type === 'closePasses') onClosePasses(msg)
        else if (msg.type === 'above') onAbove(msg)
      }
      worker.onerror = (e) => console.error('[satellites] worker error', e.message)
    },

    update(nowMs) {
      if (!ctx || !material) return
      syncFromStore()
      const mix = mixAt(nowMs)
      material.uniforms.uMix.value = mix
      ctx.renderer.getDrawingBufferSize(size)
      const pxPerUnit = size.y / 2 / Math.tan((ctx.camera.fov * Math.PI) / 360)
      const dpr = ctx.renderer.getPixelRatio()
      material.uniforms.uPxPerUnit.value = pxPerUnit
      material.uniforms.uMinPx.value = 1.5 * dpr
      material.uniforms.uMaxPx.value = 9 * dpr

      if (ring && ringMaterial) {
        const show = visible && selectedIndex >= 0 && samples >= 2 && positionOf(selectedIndex, mix, tmp)
        ring.visible = show
        if (show) {
          ring.position.copy(tmp)
          ringMaterial.uniforms.uPx.value = 40 * dpr
          ringMaterial.uniforms.uTime.value = (nowMs % 100_000) / 1000
        }
      }
      if (orbit && selectedIndex < 0) orbit.visible = false
    },

    setVisible(v) {
      visible = v
      if (points) points.visible = v && samples >= 2
      if (!v) {
        if (ring) ring.visible = false
        if (orbit) orbit.visible = false
      } else if (orbit && selectedIndex >= 0 && orbit.geometry.getAttribute('position')) {
        orbit.visible = true
      }
    },

    pick(raycaster): PickResult | null {
      if (!ctx || !visible || samples < 2 || !count) return null
      const mix = mixAt(Date.now())
      const o = raycaster.ray.origin
      const d = raycaster.ray.direction
      ctx.renderer.getSize(size)
      // Angle covered by the tolerance in pixels, as a tangent.
      const tanPerPx = (2 * Math.tan((ctx.camera.fov * Math.PI) / 360)) / size.y
      const tol = PICK_TOLERANCE_PX * tanPerPx
      const oo = o.x * o.x + o.y * o.y + o.z * o.z
      let best = -1
      let bestScore = Infinity
      let bestDist = 0
      for (let i = 0; i < count; i++) {
        if (!positionOf(i, mix, tmp)) continue
        const px = tmp.x - o.x
        const py = tmp.y - o.y
        const pz = tmp.z - o.z
        const along = px * d.x + py * d.y + pz * d.z
        if (along <= 0) continue
        const len2 = px * px + py * py + pz * pz
        const perp2 = len2 - along * along
        const limit = tol * along
        if (perp2 > limit * limit) continue
        // Hidden behind the Earth? Closest point of the camera-to-satellite segment to the centre.
        const len = Math.sqrt(len2)
        const tc = -(o.x * px + o.y * py + o.z * pz) / len
        if (tc > 0 && tc < len && oo - tc * tc < 0.995) continue
        const score = perp2 / (along * along)
        if (score < bestScore) {
          bestScore = score
          best = i
          bestDist = len
        }
      }
      if (best < 0) return null
      return { selection: { kind: 'satellite', noradId: rows[best][1] }, distance: bestDist }
    },

    dispose() {
      worker?.terminate()
      worker = null
      clearSatelliteHighlights()
      disposeCloud()
      material?.dispose()
      material = null
      if (ctx) {
        if (ring) ctx.scene.remove(ring)
        if (orbit) ctx.scene.remove(orbit)
      }
      ring?.geometry.dispose()
      ringMaterial?.dispose()
      iconTexture?.dispose()
      iconTexture = null
      orbit?.geometry.dispose()
      ;(orbit?.material as THREE.Material | undefined)?.dispose()
      ring = null
      ringMaterial = null
      orbit = null
      ctx = null
      catalog = null
      count = 0
    },
  }
}
