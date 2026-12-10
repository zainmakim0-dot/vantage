// Earthquake layer: one ring per quake from the past 24 hours, sized by magnitude and fading with
// age; quakes from the last hour send a pulse outward. All of them are one batched draw.
import * as THREE from 'three'
import type { GlobeContext, GlobeLayer, PickResult } from '../globe-layer'
import { useAppStore } from '../store'
import { LAYER_COLORS } from '../theme'
import { iconRadii } from '../icons'
import type { DetailInfo, Quake, Selection } from '../types'

const DEG = Math.PI / 180
const LIFT = 0.002 // globe units above the surface
const CORE = 0.45 // ring radius as a share of the quad's half-width (the rest is room for the pulse)
// The mark is the shared earthquake icon (lib/icons): its ring at CORE, its centre dot in the same
// proportion. Only the stroke differs: it stays a constant width on screen at every magnitude.
const [ICON_OUTER, ICON_INNER, ICON_DOT] = iconRadii('quakes')
const DOT = (CORE * ICON_DOT) / ((ICON_OUTER + ICON_INNER) / 2)
const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS
const REFRESH_MS = 5000 // how often ages (fade, "last hour" pulse) and the open card are refreshed
const PICK_PIXELS = 8

/** Ring radius in globe units: about 40 km at M1, 190 km at M5, 430 km at M7. */
function ringRadius(mag: number): number {
  const m = Number.isFinite(mag) ? Math.max(0, Math.min(mag, 9.5)) : 0
  return 0.004 * Math.pow(1.5, m)
}

function ago(ms: number): string {
  const min = Math.max(0, Math.round(ms / 60000))
  if (min < 1) return 'just now'
  if (min < 60) return `${min} min ago`
  const h = Math.floor(min / 60)
  return `${h} h ${String(min % 60).padStart(2, '0')} min ago`
}

const VERTEX = /* glsl */ `
attribute vec4 aParams; // x = fade with age, y = 1 if in the last hour, z = pulse phase, w = 1 if selected
varying vec2 vUv;
varying vec4 vParams;
void main() {
  vUv = uv * 2.0 - 1.0;
  vParams = aParams;
  gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0);
}
`

const FRAGMENT = /* glsl */ `
uniform vec3 uColor;
uniform vec3 uSelected;
uniform float uTime;
varying vec2 vUv;
varying vec4 vParams;
void main() {
  float r = length(vUv);
  if (r > 1.0) discard;
  float core = ${CORE.toFixed(2)};
  float px = fwidth(r);
  float ring = 1.0 - smoothstep(0.0, max(0.03, px * 1.6), abs(r - core));
  float fill = (1.0 - smoothstep(0.0, core, r)) * 0.16;
  float centre = (1.0 - smoothstep(0.02, max(${DOT.toFixed(3)}, px * 2.0), r)) * 0.9;
  float a = max(ring, max(fill, centre)) * vParams.x;
  if (vParams.y > 0.5) {
    float phase = fract(uTime * 0.45 + vParams.z);
    float pr = mix(core, 0.97, phase);
    float pulse = (1.0 - smoothstep(0.0, max(0.05, px * 2.0), abs(r - pr))) * (1.0 - phase);
    a = max(a, pulse * 0.9);
  }
  a = mix(a, max(a, ring), vParams.w);
  if (a < 0.01) discard;
  gl_FragColor = vec4(mix(uColor, uSelected, vParams.w), a);
  #include <colorspace_fragment>
}
`

interface Item {
  quake: Quake
  timeMs: number
  radius: number // ring radius, globe units (= radians on the unit sphere)
  x: number // unit vector to the epicentre
  y: number
  z: number
}

export function createQuakeLayer(): GlobeLayer {
  let ctx: GlobeContext | null = null
  let mesh: THREE.InstancedMesh | null = null
  let params: THREE.InstancedBufferAttribute | null = null
  let capacity = 0
  let visible = true
  let startMs = 0

  let lastQuakes: Quake[] | null = null
  let items: Item[] = []
  let lastSelection: Selection | null = null
  let selectedId: string | null = null
  let lastRefreshMs = 0

  const geometry = new THREE.PlaneGeometry(2, 2)
  const material = new THREE.ShaderMaterial({
    vertexShader: VERTEX,
    fragmentShader: FRAGMENT,
    uniforms: {
      uColor: { value: new THREE.Color(LAYER_COLORS.quakes) },
      uSelected: { value: new THREE.Color(LAYER_COLORS.selected) },
      uTime: { value: 0 },
    },
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  })

  function ensureCapacity(n: number): void {
    if (!ctx || (mesh && n <= capacity)) return
    if (mesh) {
      ctx.scene.remove(mesh)
      mesh.dispose()
    }
    capacity = Math.max(1024, Math.ceil(n * 1.5))
    params = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 4), 4)
    params.setUsage(THREE.DynamicDrawUsage)
    geometry.setAttribute('aParams', params)
    mesh = new THREE.InstancedMesh(geometry, material, capacity)
    mesh.frustumCulled = false
    mesh.count = 0
    mesh.visible = visible
    mesh.renderOrder = 1
    ctx.scene.add(mesh)
  }

  function rebuild(quakes: Quake[]): void {
    items = quakes
      .filter((q) => Number.isFinite(q.lat) && Number.isFinite(q.lon))
      .map((q) => {
        const lat = q.lat * DEG
        const lon = q.lon * DEG
        return {
          quake: q,
          timeMs: Date.parse(q.time),
          radius: ringRadius(q.mag),
          x: Math.cos(lat) * Math.cos(lon),
          y: Math.sin(lat),
          z: -Math.cos(lat) * Math.sin(lon),
        }
      })
      // Largest first, so small quakes are drawn on top of big ones.
      .sort((a, b) => b.radius - a.radius)
    ensureCapacity(items.length)
    if (!mesh) return
    const m = mesh.instanceMatrix.array as Float32Array
    for (let i = 0; i < items.length; i++) {
      const it = items[i]
      const half = it.radius / CORE
      // Basis on the surface: east, north, up.
      // east = (-sin lon, 0, -cos lon) = (z, 0, -x) / cos lat
      let ex = it.z
      let ez = -it.x
      let el = Math.sqrt(ex * ex + ez * ez)
      if (el < 1e-9) {
        ex = 1
        ez = 0
        el = 1
      }
      ex /= el
      ez /= el
      // north = up × east
      const nx = it.y * ez - it.z * 0
      const ny = it.z * ex - it.x * ez
      const nz = it.x * 0 - it.y * ex
      const r = 1 + LIFT
      const o = i * 16
      m[o] = ex * half
      m[o + 1] = 0
      m[o + 2] = ez * half
      m[o + 3] = 0
      m[o + 4] = nx * half
      m[o + 5] = ny * half
      m[o + 6] = nz * half
      m[o + 7] = 0
      m[o + 8] = it.x
      m[o + 9] = it.y
      m[o + 10] = it.z
      m[o + 11] = 0
      m[o + 12] = it.x * r
      m[o + 13] = it.y * r
      m[o + 14] = it.z * r
      m[o + 15] = 1
    }
    mesh.count = items.length
    mesh.instanceMatrix.needsUpdate = true
  }

  function refreshParams(nowMs: number): void {
    if (!params) return
    const a = params.array as Float32Array
    for (let i = 0; i < items.length; i++) {
      const it = items[i]
      const age = Number.isFinite(it.timeMs) ? Math.max(0, nowMs - it.timeMs) : DAY_MS
      a[i * 4] = 1 - 0.72 * Math.min(1, age / DAY_MS)
      a[i * 4 + 1] = age < HOUR_MS ? 1 : 0
      a[i * 4 + 2] = (i * 0.618034) % 1
      a[i * 4 + 3] = it.quake.id === selectedId ? 1 : 0
    }
    params.needsUpdate = true
  }

  function publishDetail(nowMs: number): void {
    if (!selectedId) return
    const selection: Selection = { kind: 'quake', id: selectedId }
    const it = items.find((x) => x.quake.id === selectedId)
    if (!it) {
      useAppStore.getState().setDetail({
        selection,
        title: 'Earthquake',
        rows: [],
        note: 'No longer in the past 24 hours of earthquakes',
      })
      return
    }
    const q = it.quake
    const when = new Date(it.timeMs)
    const rows: DetailInfo['rows'] = [
      { label: 'Magnitude', value: Number.isFinite(q.mag) ? q.mag.toFixed(1) : 'not reported' },
      { label: 'Depth', value: Number.isFinite(q.depthKm) ? `${q.depthKm.toFixed(1)} km` : 'not reported' },
      {
        label: 'Time',
        value: Number.isFinite(it.timeMs)
          ? when.toLocaleString(undefined, {
              weekday: 'short',
              day: 'numeric',
              month: 'short',
              hour: '2-digit',
              minute: '2-digit',
              timeZoneName: 'short',
            })
          : 'not reported',
      },
    ]
    if (Number.isFinite(it.timeMs)) rows.push({ label: 'When', value: ago(nowMs - it.timeMs) })
    rows.push({
      label: 'Location',
      value: `${Math.abs(q.lat).toFixed(2)}° ${q.lat >= 0 ? 'N' : 'S'}, ${Math.abs(q.lon).toFixed(2)}° ${q.lon >= 0 ? 'E' : 'W'}`,
    })
    const info: DetailInfo = {
      selection,
      title: Number.isFinite(q.mag) ? `M ${q.mag.toFixed(1)} earthquake` : 'Earthquake',
      subtitle: q.place || undefined,
      rows,
    }
    if (q.url) info.link = { label: 'USGS event page', href: q.url }
    useAppStore.getState().setDetail(info)
  }

  return {
    id: 'quakes',

    init(context) {
      ctx = context
      startMs = Date.now()
      ensureCapacity(0)
    },

    update(nowMs) {
      if (!ctx) return
      const state = useAppStore.getState()
      let refresh = nowMs - lastRefreshMs > REFRESH_MS
      if (state.quakes !== lastQuakes) {
        lastQuakes = state.quakes
        rebuild(state.quakes)
        refresh = true
      }
      if (state.selection !== lastSelection) {
        lastSelection = state.selection
        selectedId = state.selection && state.selection.kind === 'quake' ? state.selection.id : null
        refresh = true
      }
      if (refresh) {
        lastRefreshMs = nowMs
        refreshParams(nowMs)
        publishDetail(nowMs)
      }
      material.uniforms.uTime.value = (nowMs - startMs) / 1000
    },

    setVisible(next) {
      visible = next
      if (mesh) mesh.visible = next
    },

    pick(raycaster): PickResult | null {
      if (!ctx || !visible || items.length === 0) return null
      const { origin, direction } = raycaster.ray
      // Where the ray first meets the surface. Anything on the far side is hidden by the Earth.
      const b = origin.x * direction.x + origin.y * direction.y + origin.z * direction.z
      const c = origin.x * origin.x + origin.y * origin.y + origin.z * origin.z - (1 + LIFT) * (1 + LIFT)
      const disc = b * b - c
      if (disc < 0) return null
      const t = -b - Math.sqrt(disc)
      if (t <= 0) return null
      const hx = origin.x + direction.x * t
      const hy = origin.y + direction.y * t
      const hz = origin.z + direction.z * t
      const hl = Math.sqrt(hx * hx + hy * hy + hz * hz)
      const height = ctx.renderer.domElement.clientHeight || ctx.renderer.domElement.height || 800
      const minRadius = ((ctx.camera.fov * DEG) / height) * PICK_PIXELS * t
      let best: Item | null = null
      let bestScore = Infinity
      for (const it of items) {
        const dot = (hx * it.x + hy * it.y + hz * it.z) / hl
        const angle = Math.acos(dot > 1 ? 1 : dot < -1 ? -1 : dot)
        const reach = Math.max(it.radius * 1.1, minRadius)
        if (angle > reach) continue
        const score = angle / reach
        if (score < bestScore) {
          bestScore = score
          best = it
        }
      }
      if (!best) return null
      return { selection: { kind: 'quake', id: best.quake.id }, distance: t }
    },

    dispose() {
      if (ctx && mesh) ctx.scene.remove(mesh)
      mesh?.dispose()
      mesh = null
      params = null
      capacity = 0
      geometry.dispose()
      material.dispose()
      ctx = null
    },
  }
}
