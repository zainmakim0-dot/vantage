// Fetches the CelesTrak active-satellite catalogue ONCE and stores it (store_satellites).
// CelesTrak allows one download per data update (two hours); repeats return 403 and repeated
// errors get the address blocked. So: one attempt per 2 h 5 min at most, and never a retry.
import { USER_AGENT, errorText, json, readBody, rejectCaller, reportFailure, rpc } from '../_shared/common.ts'

const FEED = 'https://celestrak.org/NORAD/elements/gp.php?GROUP=active&FORMAT=json'
const MIN_GAP_SECONDS = 2 * 3600 + 300

Deno.serve(async (req) => {
  const rejected = rejectCaller(req)
  if (rejected) return rejected

  try {
    await readBody(req)
    // Records the attempt before fetching, so a failure also waits out the full gap.
    const claimed = await rpc<boolean>('claim_ingest', { p_layer: 'satellites', p_min_gap_seconds: MIN_GAP_SECONDS })
    if (!claimed) return json({ ok: true, skipped: 'last attempt was under 2 h 5 min ago' })
  } catch (err) {
    return json({ ok: false, error: errorText(err) }, 500)
  }

  try {
    const res = await fetch(FEED, {
      headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
      signal: AbortSignal.timeout(60_000),
    })
    if (!res.ok) {
      const body = (await res.text()).slice(0, 120).replace(/\s+/g, ' ')
      throw new Error(`CelesTrak answered HTTP ${res.status} ${body}`)
    }
    const list = await res.json()
    if (!Array.isArray(list)) throw new Error('CelesTrak did not return a list')

    const rows = []
    for (const o of list) {
      if (o?.NORAD_CAT_ID == null || o?.MEAN_MOTION == null) continue
      rows.push([
        o.OBJECT_NAME,
        Number(o.NORAD_CAT_ID),
        o.OBJECT_ID,
        o.EPOCH,
        Number(o.MEAN_MOTION),
        Number(o.ECCENTRICITY),
        Number(o.INCLINATION),
        Number(o.RA_OF_ASC_NODE),
        Number(o.ARG_OF_PERICENTER),
        Number(o.MEAN_ANOMALY),
        Number(o.BSTAR),
        Number(o.MEAN_MOTION_DOT),
        Number(o.MEAN_MOTION_DDOT),
      ])
    }

    const result = await rpc('store_satellites', { p: { fetched_at: new Date().toISOString(), rows } })
    return json({ ok: true, ...(result as object) })
  } catch (err) {
    const note = errorText(err)
    console.error('ingest-satellites failed', note)
    await reportFailure('satellites', note)
    return json({ ok: false, error: note }, 502)
  }
})
