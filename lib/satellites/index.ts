// Stub so the app compiles; the owning lane replaces this.
import type { GlobeLayer } from '../globe-layer'

export function createSatelliteLayer(): GlobeLayer {
  return {
    id: 'satellites',
    init() {},
    update() {},
    setVisible() {},
    pick() {
      return null
    },
    dispose() {},
  }
}
