// Fetches the USGS past-day earthquake feed and hands it to the database (ingest_quakes).
import { USER_AGENT, errorText, json, rejectCaller, reportFailure, rpc } from '../_shared/common.ts'

const FEED = 'https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/all_day.geojson'

Deno.serve(async (req) => {
  const rejected = rejectCaller(req)
  if (rejected) return rejected

  try {
    const res = await fetch(FEED, {
      headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
      signal: AbortSignal.timeout(20_000),
    })
    if (!res.ok) throw new Error(`USGS answered HTTP ${res.status}`)
    const feed = await res.json()

    const quakes = []
    for (const f of feed.features ?? []) {
      const p = f.properties ?? {}
      const c = f.geometry?.coordinates
      if (!f.id || !Array.isArray(c) || c[0] == null || c[1] == null || p.time == null) continue
      if (p.type && p.type !== 'earthquake') continue // skip quarry blasts, explosions and the like
      quakes.push({
        id: f.id,
        mag: p.mag,
        place: p.place,
        time: new Date(p.time).toISOString(),
        lon: c[0],
        lat: c[1],
        depth_km: c[2] ?? null,
        url: p.url ?? null,
      })
    }

    const result = await rpc('ingest_quakes', { p: { quakes } })
    return json({ ok: true, ...(result as object) })
  } catch (err) {
    const note = errorText(err)
    console.error('ingest-quakes failed', note)
    await reportFailure('quakes', note)
    return json({ ok: false, error: note }, 502)
  }
})
