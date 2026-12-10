// Shared contract: how a layer (satellites, aircraft, earthquakes) plugs into the globe.
import type * as THREE from 'three'
import type { LayerId, Selection } from './types'

export interface GlobeContext {
  scene: THREE.Scene
  camera: THREE.PerspectiveCamera
  renderer: THREE.WebGLRenderer
}

export interface PickResult {
  selection: Selection
  /** Distance from the camera to the picked object, in globe units. The nearest pick wins. */
  distance: number
}

/**
 * A layer reads its data from the store (lib/store.ts) itself, adds its objects to ctx.scene in
 * init, and moves them in update. The globe calls update once per frame while the layer exists.
 */
export interface GlobeLayer {
  id: LayerId
  init(ctx: GlobeContext): void
  /** nowMs is Date.now(); dtMs is the time since the previous frame. */
  update(nowMs: number, dtMs: number): void
  setVisible(visible: boolean): void
  /** Return what is under the ray, or null. Must ignore objects hidden behind the Earth. */
  pick(raycaster: THREE.Raycaster): PickResult | null
  dispose(): void
}
