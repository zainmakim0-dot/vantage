// Stub so the app compiles; the owning lane replaces this.
import type { GlobeLayer } from '../globe-layer'

export function createAircraftLayer(): GlobeLayer {
  return {
    id: 'aircraft',
    init() {},
    update() {},
    setVisible() {},
    pick() {
      return null
    },
    dispose() {},
  }
}
