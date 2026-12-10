// DEV ONLY. A made-up aircraft snapshot for exercising the aircraft layer before the real feed
// exists. Nothing in the shipped page may import this file: the product shows no invented data.
import type { AircraftRow, AircraftSnapshot } from '../types'

/** Deterministic pseudo-random numbers so test runs are repeatable. */
function rng(seed: number): () => number {
  let s = seed >>> 0
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0
    return s / 4294967296
  }
}

export function devSyntheticAircraftSnapshot(count = 10000, ageSeconds = 20, seed = 1): AircraftSnapshot {
  const rand = rng(seed)
  const rows: AircraftRow[] = []
  for (let i = 0; i < count; i++) {
    const lat = Math.asin(rand() * 1.8 - 0.9) * (180 / Math.PI)
    const lon = rand() * 360 - 180
    const cruising = rand() > 0.25
    const squawk = i === 0 ? '7700' : i === 1 ? '7600' : i === 2 ? '7500' : '1000'
    rows.push([
      `dev${i.toString(16).padStart(3, '0')}`,
      i % 7 === 0 ? null : `DEV${i}`,
      lon,
      lat,
      cruising ? 9000 + rand() * 3000 : rand() * 6000,
      120 + rand() * 140,
      rand() * 360,
      cruising ? 0 : (rand() - 0.5) * 20,
      squawk,
    ])
  }
  return { id: -1, takenAt: new Date(Date.now() - ageSeconds * 1000).toISOString(), rows }
}
