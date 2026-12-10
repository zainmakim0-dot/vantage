// The one shared app store. Implements AppState from lib/types.ts exactly.
import { create } from 'zustand'
import type { AppState, FeedEvent, FeedStatus, LayerId, Selection } from './types'

const MAX_EVENTS = 100

function emptyStatus(layer: LayerId): FeedStatus {
  return { layer, updatedAt: null, itemCount: 0, ok: false, note: null }
}

export function sameSelection(a: Selection | null, b: Selection | null): boolean {
  if (a === null || b === null) return a === b
  if (a.kind === 'satellite') return b.kind === 'satellite' && a.noradId === b.noradId
  if (a.kind === 'aircraft') return b.kind === 'aircraft' && a.icao24 === b.icao24
  return b.kind === 'quake' && a.id === b.id
}

let nonce = 0

export const useAppStore = create<AppState>((set) => ({
  catalog: null,
  aircraft: null,
  quakes: [],
  events: [],
  feed: {
    satellites: emptyStatus('satellites'),
    aircraft: emptyStatus('aircraft'),
    quakes: emptyStatus('quakes'),
  },
  visible: { satellites: true, aircraft: true, quakes: true },
  selection: null,
  detail: null,
  cameraTarget: null,
  observer: null,
  aboveAircraft: [],
  aboveSatellites: [],
  watchers: 1,

  setCatalog: (catalog) => set({ catalog }),
  setAircraft: (aircraft) => set({ aircraft }),
  setQuakes: (quakes) => set({ quakes }),

  addEvents: (incoming) =>
    set((state) => {
      if (incoming.length === 0) return state
      const byId = new Map<string, FeedEvent>()
      for (const e of state.events) byId.set(e.id, e)
      let changed = false
      for (const e of incoming) {
        if (!byId.has(e.id)) {
          byId.set(e.id, e)
          changed = true
        }
      }
      if (!changed) return state
      const events = [...byId.values()]
        .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
        .slice(0, MAX_EVENTS)
      return { events }
    }),

  setFeedStatus: (status) => set((state) => ({ feed: { ...state.feed, [status.layer]: status } })),

  toggleLayer: (layer) =>
    set((state) => ({ visible: { ...state.visible, [layer]: !state.visible[layer] } })),

  select: (selection) =>
    set((state) =>
      sameSelection(state.selection, selection) && state.selection !== null
        ? state
        : { selection, detail: null },
    ),

  setDetail: (info) =>
    set((state) => (sameSelection(state.selection, info.selection) ? { detail: info } : state)),

  flyTo: (lat, lon, altKm) => set({ cameraTarget: { lat, lon, altKm, nonce: ++nonce } }),

  setObserver: (observer) => set({ observer }),
  setAboveAircraft: (aboveAircraft) => set({ aboveAircraft }),
  setAboveSatellites: (aboveSatellites) => set({ aboveSatellites }),
  setWatchers: (watchers) => set({ watchers }),
}))

// Handy for checking from the browser console: __vantage.getState()
if (typeof window !== 'undefined') {
  ;(window as unknown as { __vantage?: typeof useAppStore }).__vantage = useAppStore
}
