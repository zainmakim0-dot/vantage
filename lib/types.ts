// Shared contract between all parts of the app. Do not change without the lead.

export type LayerId = 'satellites' | 'aircraft' | 'quakes'

/** One element of satellite_catalog.data (orbital elements, CelesTrak OMM fields). */
export type SatelliteRow = [
  name: string,
  noradId: number,
  objectId: string, // international designator, e.g. "1998-067A"
  epochIso: string,
  meanMotion: number, // revolutions per day
  eccentricity: number,
  inclinationDeg: number,
  raanDeg: number,
  argPericenterDeg: number,
  meanAnomalyDeg: number,
  bstar: number,
  meanMotionDot: number,
  meanMotionDdot: number,
]

export interface SatelliteCatalog {
  fetchedAt: string
  rows: SatelliteRow[]
}

/** One element of aircraft_snapshots.data (airborne aircraft with a position). */
export type AircraftRow = [
  icao24: string,
  callsign: string | null,
  lon: number,
  lat: number,
  altM: number | null,
  velocityMs: number | null,
  trackDeg: number | null, // heading over ground, degrees clockwise from north
  verticalRateMs: number | null,
  squawk: string | null,
]

export interface AircraftSnapshot {
  id: number
  takenAt: string // ISO time the positions were reported
  rows: AircraftRow[]
}

export interface TrailPoint {
  takenAt: string
  lon: number
  lat: number
  altM: number | null
}

export interface Quake {
  id: string
  mag: number
  place: string
  time: string // ISO
  lon: number
  lat: number
  depthKm: number
  url: string
}

export type EventKind = 'aircraft_emergency' | 'rapid_descent' | 'quake' | 'close_pass'

export interface FeedEvent {
  id: string // unique; database events use "db:<id>", browser events their own key
  kind: EventKind
  title: string
  detail: string
  lat: number
  lon: number
  altKm: number
  /** aircraft icao24, quake id, or satellite NORAD id as a string */
  ref: string | null
  at: string // ISO
  source: 'db' | 'local'
}

export interface FeedStatus {
  layer: LayerId
  updatedAt: string | null
  itemCount: number
  ok: boolean
  note: string | null
}

export type Selection =
  | { kind: 'satellite'; noradId: number }
  | { kind: 'aircraft'; icao24: string }
  | { kind: 'quake'; id: string }

/** What the detail card shows. Produced by the layer that owns the selected object. */
export interface DetailInfo {
  selection: Selection
  title: string
  subtitle?: string
  rows: { label: string; value: string }[]
  link?: { label: string; href: string }
  note?: string
}

export interface AboveItem {
  id: string
  label: string
  detail: string
  distanceKm: number
  selection: Selection
}

export interface CameraTarget {
  lat: number
  lon: number
  altKm?: number
  nonce: number // changes on every request so repeated targets still animate
}

export interface Observer {
  lat: number
  lon: number
}

/** The zustand store in lib/store.ts implements exactly this. */
export interface AppState {
  catalog: SatelliteCatalog | null
  aircraft: AircraftSnapshot | null
  quakes: Quake[]
  events: FeedEvent[] // newest first, de-duplicated by id, capped
  feed: Record<LayerId, FeedStatus>
  visible: Record<LayerId, boolean>
  selection: Selection | null
  detail: DetailInfo | null
  cameraTarget: CameraTarget | null
  observer: Observer | null
  aboveAircraft: AboveItem[]
  aboveSatellites: AboveItem[]
  watchers: number

  setCatalog(catalog: SatelliteCatalog): void
  setAircraft(snapshot: AircraftSnapshot): void
  setQuakes(quakes: Quake[]): void
  addEvents(events: FeedEvent[]): void
  setFeedStatus(status: FeedStatus): void
  toggleLayer(layer: LayerId): void
  /** Selecting clears the detail card until the owning layer calls setDetail. */
  select(selection: Selection | null): void
  /** Ignored unless info.selection matches the current selection. */
  setDetail(info: DetailInfo): void
  flyTo(lat: number, lon: number, altKm?: number): void
  setObserver(observer: Observer | null): void
  setAboveAircraft(items: AboveItem[]): void
  setAboveSatellites(items: AboveItem[]): void
  setWatchers(count: number): void
}
