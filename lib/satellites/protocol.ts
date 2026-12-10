// Messages between the satellite layer (main thread) and workers/satellites.worker.ts.
import type { SatelliteRow } from '../types'

export type WorkerIn =
  | { type: 'catalog'; rows: SatelliteRow[] }
  | { type: 'select'; index: number } // -1 clears
  | { type: 'observer'; observer: { lat: number; lon: number } | null }

export interface ClosePassMsg {
  id: string
  nameA: string
  nameB: string
  noradA: number
  noradB: number
  distanceKm: number
  relativeSpeedKmS: number
  lat: number
  lon: number
  altKm: number
  at: number
}

export interface AboveMsgItem {
  index: number
  elevationDeg: number
  rangeKm: number
  heightKm: number
}

export type WorkerOut =
  | { type: 'ready'; count: number; built: number }
  /** Positions in globe units for time t (ms); failed satellites sit at the origin. */
  | { type: 'positions'; t: number; positions: Float32Array; valid: number }
  | {
      type: 'selected'
      index: number
      ok: boolean
      t: number
      lat?: number
      lon?: number
      heightKm?: number
      speedKmS?: number
      orbit?: Float32Array
    }
  | { type: 'closePasses'; passes: ClosePassMsg[] }
  | { type: 'above'; items: AboveMsgItem[]; total: number }
