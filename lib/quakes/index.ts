// Stub so the app compiles; the owning lane replaces this.
import type { GlobeLayer } from '../globe-layer'

export function createQuakeLayer(): GlobeLayer {
  return {
    id: 'quakes',
    init() {},
    update() {},
    setVisible() {},
    pick() {
      return null
    },
    dispose() {},
  }
}
