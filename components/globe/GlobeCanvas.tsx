'use client'

// The full-screen globe: Earth, atmosphere, stars, camera controls, and the three data layers.
import { useEffect, useRef } from 'react'
import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { createSatelliteLayer } from '@/lib/satellites'
import { createAircraftLayer } from '@/lib/aircraft'
import { createQuakeLayer } from '@/lib/quakes'
import { useAppStore } from '@/lib/store'
import { EARTH_RADIUS_KM, geoToVec3 } from '@/lib/geo'
import type { GlobeLayer } from '@/lib/globe-layer'
import type { CameraTarget } from '@/lib/types'

const MIN_DISTANCE = 1.22
const MAX_DISTANCE = 16 // geostationary satellites sit 6.6 radii out; this shows the whole ring
const HOME_DISTANCE = 3.3
const BACKGROUND = 0x020409

const EARTH_VERTEX = /* glsl */ `
  varying vec2 vUv;
  varying vec3 vNormalW;
  varying vec3 vPosW;
  void main() {
    vUv = uv;
    vNormalW = normalize(mat3(modelMatrix) * normal);
    vec4 world = modelMatrix * vec4(position, 1.0);
    vPosW = world.xyz;
    gl_Position = projectionMatrix * viewMatrix * world;
  }
`

const EARTH_FRAGMENT = /* glsl */ `
  uniform sampler2D uNight;
  uniform sampler2D uDay;
  uniform vec3 uSun;
  uniform float uReveal;
  varying vec2 vUv;
  varying vec3 vNormalW;
  varying vec3 vPosW;
  void main() {
    vec3 n = normalize(vNormalW);
    vec3 view = normalize(cameraPosition - vPosW);
    float sun = dot(n, uSun);
    float day = smoothstep(-0.1, 0.3, sun);
    vec3 night = texture2D(uNight, vUv).rgb;
    vec3 dayTex = texture2D(uDay, vUv).rgb;
    float lum = dot(dayTex, vec3(0.299, 0.587, 0.114));
    // The lit side stays dim and cool so the data on top remains the brightest thing on screen.
    vec3 dayDim = mix(vec3(lum), dayTex, 0.6) * vec3(0.62, 0.8, 1.0) * 0.5;
    vec3 lights = night * vec3(1.25, 1.12, 0.92) * 1.55;
    vec3 col = lights * (1.0 - day * 0.94) + dayDim * day;
    col += vec3(lum) * vec3(0.05, 0.08, 0.14) * (1.0 - day); // continents just readable at night
    float fres = pow(1.0 - max(dot(n, view), 0.0), 3.2);
    col += vec3(0.18, 0.42, 0.95) * fres * (0.3 + 0.7 * day);
    gl_FragColor = vec4(col * uReveal, 1.0);
    #include <colorspace_fragment>
  }
`

const ATMOSPHERE_VERTEX = /* glsl */ `
  varying vec3 vNormalW;
  varying vec3 vPosW;
  void main() {
    vNormalW = normalize(mat3(modelMatrix) * normal);
    vec4 world = modelMatrix * vec4(position, 1.0);
    vPosW = world.xyz;
    gl_Position = projectionMatrix * viewMatrix * world;
  }
`

const ATMOSPHERE_FRAGMENT = /* glsl */ `
  uniform vec3 uSun;
  uniform float uEdge;
  varying vec3 vNormalW;
  varying vec3 vPosW;
  void main() {
    vec3 n = normalize(vNormalW);
    vec3 ray = normalize(vPosW - cameraPosition);
    // Back faces only: strongest where the line of sight grazes the Earth, zero at the outer edge.
    float glow = pow(clamp(dot(n, ray) / uEdge, 0.0, 1.0), 3.0);
    float lit = 0.32 + 0.68 * smoothstep(-0.45, 0.45, dot(n, uSun));
    gl_FragColor = vec4(vec3(0.24, 0.52, 1.0) * glow * lit * 0.75, 1.0);
    #include <colorspace_fragment>
  }
`

/** Direction to the sun in globe coordinates (good to a degree or so). */
function sunDirection(nowMs: number, out: THREE.Vector3): THREE.Vector3 {
  const d = new Date(nowMs)
  const start = Date.UTC(d.getUTCFullYear(), 0, 0)
  const dayOfYear = (nowMs - start) / 86_400_000
  const declination = -23.44 * Math.cos(((2 * Math.PI) / 365) * (dayOfYear + 10))
  const b = (2 * Math.PI * (dayOfYear - 81)) / 364
  const equationOfTimeMin = 9.87 * Math.sin(2 * b) - 7.53 * Math.cos(b) - 1.5 * Math.sin(b)
  const utcHours = d.getUTCHours() + d.getUTCMinutes() / 60 + d.getUTCSeconds() / 3600
  const lon = -15 * (utcHours - 12 + equationOfTimeMin / 60)
  return geoToVec3(declination, lon, 0, out).normalize()
}

function makeStars(): THREE.Points {
  const count = 2600
  const positions = new Float32Array(count * 3)
  const colors = new Float32Array(count * 3)
  // Deterministic scatter so both development mounts look the same.
  let seed = 20261210
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0
    return seed / 4294967296
  }
  for (let i = 0; i < count; i++) {
    const z = rand() * 2 - 1
    const phi = rand() * Math.PI * 2
    const r = Math.sqrt(1 - z * z)
    const dist = 180 + rand() * 60
    positions[i * 3] = r * Math.cos(phi) * dist
    positions[i * 3 + 1] = z * dist
    positions[i * 3 + 2] = r * Math.sin(phi) * dist
    const brightness = 0.18 + Math.pow(rand(), 3.5) * 0.75
    const warm = rand()
    colors[i * 3] = brightness * (0.85 + 0.15 * warm)
    colors[i * 3 + 1] = brightness * 0.92
    colors[i * 3 + 2] = brightness * (1.0 - 0.12 * warm)
  }
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3))
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3))
  const material = new THREE.PointsMaterial({
    size: 1.4,
    sizeAttenuation: false,
    vertexColors: true,
    transparent: true,
    depthWrite: false,
  })
  const stars = new THREE.Points(geometry, material)
  stars.frustumCulled = false
  stars.renderOrder = -1
  return stars
}

const easeInOut = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2)

export default function GlobeCanvas() {
  const hostRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const host = hostRef.current
    if (!host) return

    const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' })
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
    renderer.setClearColor(BACKGROUND, 1)
    renderer.domElement.style.display = 'block'
    renderer.domElement.style.width = '100%'
    renderer.domElement.style.height = '100%'
    renderer.domElement.style.touchAction = 'none'
    host.appendChild(renderer.domElement)

    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(42, 1, 0.05, 600)

    const sun = sunDirection(Date.now(), new THREE.Vector3())

    // ---- Earth ----
    const loader = new THREE.TextureLoader()
    const maxAniso = Math.min(8, renderer.capabilities.getMaxAnisotropy())
    const loadTexture = (url: string, onLoad: () => void) => {
      const texture = loader.load(url, onLoad)
      texture.colorSpace = THREE.SRGBColorSpace
      texture.anisotropy = maxAniso
      return texture
    }
    let loaded = 0
    let revealStart = 0
    const onTexture = () => {
      loaded++
      if (loaded === 2) revealStart = performance.now()
    }
    const earthMaterial = new THREE.ShaderMaterial({
      vertexShader: EARTH_VERTEX,
      fragmentShader: EARTH_FRAGMENT,
      uniforms: {
        uNight: { value: loadTexture('/textures/earth-night.jpg', onTexture) },
        uDay: { value: loadTexture('/textures/earth-day.jpg', onTexture) },
        uSun: { value: sun },
        uReveal: { value: 0 },
      },
    })
    const earth = new THREE.Mesh(new THREE.SphereGeometry(1, 128, 64), earthMaterial)
    scene.add(earth)

    const ATMOSPHERE_RADIUS = 1.12
    const atmosphereMaterial = new THREE.ShaderMaterial({
      vertexShader: ATMOSPHERE_VERTEX,
      fragmentShader: ATMOSPHERE_FRAGMENT,
      uniforms: {
        uSun: { value: sun },
        uEdge: { value: Math.sqrt(1 - 1 / (ATMOSPHERE_RADIUS * ATMOSPHERE_RADIUS)) },
      },
      side: THREE.BackSide,
      blending: THREE.AdditiveBlending,
      transparent: true,
      depthWrite: false,
    })
    const atmosphere = new THREE.Mesh(new THREE.SphereGeometry(ATMOSPHERE_RADIUS, 96, 48), atmosphereMaterial)
    atmosphere.renderOrder = 1
    scene.add(atmosphere)

    const stars = makeStars()
    scene.add(stars)

    // ---- Camera: open on whichever populated side is in darkness near the day/night line ----
    const candidates = [-80, 15, 100]
    const probe = new THREE.Vector3()
    let homeLon = candidates[0]
    let bestScore = Infinity
    for (const lon of candidates) {
      const score = Math.abs(geoToVec3(24, lon, 0, probe).normalize().dot(sun) + 0.35)
      if (score < bestScore) {
        bestScore = score
        homeLon = lon
      }
    }
    const homeDir = geoToVec3(24, homeLon, 0, new THREE.Vector3()).normalize()
    camera.position.copy(homeDir).multiplyScalar(9)
    camera.lookAt(0, 0, 0)

    const controls = new OrbitControls(camera, renderer.domElement)
    controls.enableDamping = true
    controls.dampingFactor = 0.07
    controls.enablePan = false
    controls.minDistance = MIN_DISTANCE
    controls.maxDistance = MAX_DISTANCE
    controls.rotateSpeed = 0.5
    controls.zoomSpeed = 0.8
    controls.autoRotate = true
    controls.autoRotateSpeed = 0.3

    // ---- Camera flights (the opening move, and store.flyTo requests) ----
    let flight: {
      fromDir: THREE.Vector3
      toDir: THREE.Vector3
      fromDist: number
      toDist: number
      start: number
      duration: number
    } | null = null
    const flightQuat = new THREE.Quaternion()
    const identity = new THREE.Quaternion()
    const stepQuat = new THREE.Quaternion()
    const flightDir = new THREE.Vector3()

    const startFlight = (toDir: THREE.Vector3, toDist: number, duration: number) => {
      flight = {
        fromDir: camera.position.clone().normalize(),
        toDir: toDir.clone().normalize(),
        fromDist: camera.position.length(),
        toDist: THREE.MathUtils.clamp(toDist, MIN_DISTANCE, MAX_DISTANCE),
        start: performance.now(),
        duration,
      }
    }
    startFlight(homeDir, HOME_DISTANCE, 2600)

    const flyToTarget = (target: CameraTarget) => {
      const dir = geoToVec3(target.lat, target.lon, 0, new THREE.Vector3())
      const current = camera.position.length()
      const dist =
        target.altKm !== undefined
          ? THREE.MathUtils.clamp((1 + target.altKm / EARTH_RADIUS_KM) * 1.55 + 0.45, 1.7, 13)
          : THREE.MathUtils.clamp(current, 1.8, 2.6)
      controls.autoRotate = false
      startFlight(dir, dist, 1500)
    }

    const onControlStart = () => {
      controls.autoRotate = false
      flight = null
    }
    controls.addEventListener('start', onControlStart)

    // ---- Layers ----
    const layers: GlobeLayer[] = [createQuakeLayer(), createAircraftLayer(), createSatelliteLayer()]
    const ctx = { scene, camera, renderer }
    for (const layer of layers) layer.init(ctx)

    let shown = { ...useAppStore.getState().visible }
    for (const layer of layers) layer.setVisible(shown[layer.id])
    let lastTarget = useAppStore.getState().cameraTarget
    const unsubscribe = useAppStore.subscribe((state) => {
      if (state.visible !== shown) {
        for (const layer of layers) {
          if (state.visible[layer.id] !== shown[layer.id]) layer.setVisible(state.visible[layer.id])
        }
        shown = state.visible
      }
      if (state.cameraTarget && state.cameraTarget.nonce !== lastTarget?.nonce) flyToTarget(state.cameraTarget)
      lastTarget = state.cameraTarget
    })

    // ---- Clicks (a press that did not turn into a drag) ----
    const raycaster = new THREE.Raycaster()
    const pointer = new THREE.Vector2()
    let down: { x: number; y: number; t: number } | null = null
    const pickAt = (clientX: number, clientY: number) => {
      const rect = renderer.domElement.getBoundingClientRect()
      pointer.set(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1)
      camera.updateMatrixWorld()
      raycaster.setFromCamera(pointer, camera)
      const visibleNow = useAppStore.getState().visible
      // Nearest hit wins, except that satellites (thousands, always in front) give way to an
      // aircraft or earthquake under the pointer, which would otherwise be almost unclickable.
      let best: ReturnType<GlobeLayer['pick']> = null
      let bestSurface: ReturnType<GlobeLayer['pick']> = null
      for (const layer of layers) {
        if (!visibleNow[layer.id]) continue
        const hit = layer.pick(raycaster)
        if (!hit) continue
        if (!best || hit.distance < best.distance) best = hit
        if (layer.id !== 'satellites' && (!bestSurface || hit.distance < bestSurface.distance)) bestSurface = hit
      }
      return bestSurface ?? best
    }
    const onPointerDown = (e: PointerEvent) => {
      if (e.button !== 0) return
      down = { x: e.clientX, y: e.clientY, t: performance.now() }
    }
    const onPointerUp = (e: PointerEvent) => {
      const start = down
      down = null
      if (!start || e.button !== 0) return
      if (Math.hypot(e.clientX - start.x, e.clientY - start.y) > 5 || performance.now() - start.t > 600) return
      const best = pickAt(e.clientX, e.clientY)
      useAppStore.getState().select(best ? best.selection : null)
    }
    // Show a hand over anything that can be clicked (checked a few times a second, mouse only).
    let lastHover = 0
    const onPointerMove = (e: PointerEvent) => {
      if (e.pointerType !== 'mouse' || e.buttons !== 0) return
      const now = performance.now()
      if (now - lastHover < 90) return
      lastHover = now
      renderer.domElement.style.cursor = pickAt(e.clientX, e.clientY) ? 'pointer' : 'grab'
    }
    renderer.domElement.style.cursor = 'grab'
    renderer.domElement.addEventListener('pointerdown', onPointerDown)
    renderer.domElement.addEventListener('pointerup', onPointerUp)
    renderer.domElement.addEventListener('pointermove', onPointerMove)

    // ---- Size ----
    const resize = () => {
      const w = host.clientWidth || window.innerWidth
      const h = host.clientHeight || window.innerHeight
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
      renderer.setSize(w, h, false)
      camera.aspect = w / h
      camera.updateProjectionMatrix()
    }
    resize()
    const observer = new ResizeObserver(resize)
    observer.observe(host)
    window.addEventListener('resize', resize)

    // ---- Frame loop ----
    let frame = 0
    let last = performance.now()
    let lastSun = 0
    const tick = () => {
      frame = requestAnimationFrame(tick)
      const nowPerf = performance.now()
      const dt = Math.min(250, nowPerf - last)
      last = nowPerf
      const nowMs = Date.now()

      if (nowMs - lastSun > 30_000) {
        sunDirection(nowMs, sun)
        lastSun = nowMs
      }
      if (revealStart && earthMaterial.uniforms.uReveal.value < 1) {
        earthMaterial.uniforms.uReveal.value = Math.min(1, (nowPerf - revealStart) / 900)
      }

      if (flight) {
        const t = Math.min(1, (nowPerf - flight.start) / flight.duration)
        const k = easeInOut(t)
        flightQuat.setFromUnitVectors(flight.fromDir, flight.toDir)
        stepQuat.copy(identity).slerp(flightQuat, k)
        flightDir.copy(flight.fromDir).applyQuaternion(stepQuat)
        const dist = flight.fromDist + (flight.toDist - flight.fromDist) * k
        camera.position.copy(flightDir).multiplyScalar(dist)
        camera.lookAt(0, 0, 0)
        if (t >= 1) flight = null
      } else {
        // Turning slows down as you get close so the surface does not race past.
        controls.rotateSpeed = THREE.MathUtils.clamp((camera.position.length() - 1) * 0.28, 0.08, 0.9)
        controls.update(dt / 1000)
      }

      for (const layer of layers) layer.update(nowMs, dt)
      renderer.render(scene, camera)
    }
    frame = requestAnimationFrame(tick)

    return () => {
      cancelAnimationFrame(frame)
      unsubscribe()
      observer.disconnect()
      window.removeEventListener('resize', resize)
      renderer.domElement.removeEventListener('pointerdown', onPointerDown)
      renderer.domElement.removeEventListener('pointerup', onPointerUp)
      renderer.domElement.removeEventListener('pointermove', onPointerMove)
      controls.removeEventListener('start', onControlStart)
      controls.dispose()
      for (const layer of layers) layer.dispose()
      earth.geometry.dispose()
      ;(earthMaterial.uniforms.uNight.value as THREE.Texture).dispose()
      ;(earthMaterial.uniforms.uDay.value as THREE.Texture).dispose()
      earthMaterial.dispose()
      atmosphere.geometry.dispose()
      atmosphereMaterial.dispose()
      stars.geometry.dispose()
      ;(stars.material as THREE.Material).dispose()
      renderer.dispose()
      renderer.forceContextLoss()
      renderer.domElement.remove()
    }
  }, [])

  return <div ref={hostRef} style={{ position: 'fixed', inset: 0, background: '#020409' }} />
}
