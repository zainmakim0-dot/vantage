// DEV ONLY. Reads the public USGS feed straight from the browser so the earthquake layer can be
// developed before the database table is filled. The shipped page reads earthquakes from the
// store only (filled by the server pipeline) and must not import this file.
import type { Quake } from '../types'

const USGS_ALL_DAY = 'https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/all_day.geojson'

interface UsgsFeature {
  id: string
  properties: { mag: number | null; place: string | null; time: number; url: string }
  geometry: { coordinates: [number, number, number] } | null
}

export async function devFetchUsgsQuakes(): Promise<Quake[]> {
  const res = await fetch(USGS_ALL_DAY)
  if (!res.ok) throw new Error(`USGS feed answered ${res.status}`)
  const body = (await res.json()) as { features: UsgsFeature[] }
  const quakes: Quake[] = []
  for (const f of body.features) {
    if (!f.geometry || f.properties.mag === null) continue
    quakes.push({
      id: f.id,
      mag: f.properties.mag,
      place: f.properties.place ?? '',
      time: new Date(f.properties.time).toISOString(),
      lon: f.geometry.coordinates[0],
      lat: f.geometry.coordinates[1],
      depthKm: f.geometry.coordinates[2],
      url: f.properties.url,
    })
  }
  return quakes
}
