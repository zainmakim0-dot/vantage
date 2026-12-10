// Checks the data pipeline against the live project: schedules are delivering, event detection
// fires exactly once, and a visitor can read everything and write nothing.
//   npm run check:pipeline               waits (up to about 4 minutes) for the next aircraft snapshot
//   npm run check:pipeline -- --no-wait  accepts a recent snapshot instead of waiting for a new one
// Fake input uses an aircraft id starting with "test-": those rows are hidden from visitors by the
// events read policy and are deleted at the end.
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { createSupabase } from '../lib/supabase.js'
import { supabaseAdmin as admin } from '../lib/supabase-admin.js'

const noWait = process.argv.includes('--no-wait')
const visitor = createSupabase({ auth: { persistSession: false, autoRefreshToken: false } })
const functionsUrl = `${process.env.SUPABASE_URL}/functions/v1`
const secret = process.env.INGEST_SECRET
const testId = `test-${randomBytes(4).toString('hex')}`
const testId2 = `${testId}-b`
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let failures = 0

const ok = (name) => console.log(`ok    ${name}`)
const info = (text) => console.log(`      ${text}`)
async function check(name, fn) {
  try {
    const note = await fn()
    ok(note ? `${name} (${note})` : name)
  } catch (err) {
    failures++
    console.log(`FAIL  ${name}\n      ${err.message}`)
  }
}

async function callFunction(name, withSecret = true) {
  const res = await fetch(`${functionsUrl}/${name}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(withSecret ? { 'x-ingest-secret': secret } : {}) },
    body: '{}',
  })
  return { status: res.status, body: await res.json().catch(() => ({})) }
}

async function latestSnapshot() {
  const { data, error } = await admin
    .from('aircraft_snapshots')
    .select('id, taken_at, aircraft_count')
    .order('taken_at', { ascending: false })
    .limit(1)
    .maybeSingle()
  assert.ifError(error)
  return data
}

const count = async (query) => {
  const { count: n, error } = await query
  assert.ifError(error)
  return n
}

try {
  assert.ok(secret, 'INGEST_SECRET is missing from .env.local')

  // ------------------------------------------------------------------ the functions are locked
  await check('ingest functions refuse callers without the shared secret', async () => {
    for (const name of ['ingest-aircraft', 'ingest-quakes', 'ingest-satellites']) {
      const res = await callFunction(name, false)
      assert.equal(res.status, 401, `${name} answered ${res.status} without the secret`)
    }
  })

  // ------------------------------------------------------------------ aircraft snapshot arrives
  await check('aircraft: a new snapshot arrives and feed_status follows it', async () => {
    const { data: status } = await admin.from('feed_status').select('*').eq('layer', 'aircraft').maybeSingle()
    const military = (status?.note ?? '').startsWith('adsb.lol')
    // Worldwide (OpenSky) must exceed 3,000. The military fallback carries a few hundred at most.
    const minimum = military ? 50 : 3000
    const gapSeconds = military ? 175 : 90

    const before = await latestSnapshot()
    const called = await callFunction('ingest-aircraft')
    assert.ok(called.status === 200 && called.body.ok, `ingest-aircraft answered ${called.status} ${JSON.stringify(called.body)}`)

    let snap = await latestSnapshot()
    if (called.body.skipped) {
      if (noWait) {
        const age = (Date.now() - new Date(snap?.taken_at ?? 0).getTime()) / 1000
        assert.ok(snap && age < gapSeconds * 2 + 30, `latest snapshot is ${Math.round(age)} s old; the schedule is not delivering`)
      } else {
        info(`function skipped (too soon); waiting up to ${gapSeconds + 60} s for the schedule to deliver the next snapshot`)
        const deadline = Date.now() + (gapSeconds + 60) * 1000
        while (Date.now() < deadline && (!snap || snap.id === before?.id)) {
          await sleep(5000)
          snap = await latestSnapshot()
        }
        assert.ok(snap && snap.id !== before?.id, 'no new snapshot arrived from the schedule')
      }
    } else {
      assert.ok(snap && snap.id !== before?.id, 'the function ran but no new snapshot row appeared')
    }

    assert.ok(snap.aircraft_count > minimum, `snapshot has ${snap.aircraft_count} aircraft, expected more than ${minimum}`)
    const { data: after, error } = await admin.from('feed_status').select('*').eq('layer', 'aircraft').single()
    assert.ifError(error)
    assert.equal(after.ok, true, `feed_status says not ok: ${after.note}`)
    assert.equal(new Date(after.updated_at).getTime(), new Date(snap.taken_at).getTime(), 'feed_status.updated_at does not match the newest snapshot')
    assert.equal(after.item_count, snap.aircraft_count)
    assert.ok(await count(admin.from('aircraft_snapshots').select('id', { count: 'exact', head: true })) <= 3, 'more than 3 snapshots kept')
    return military
      ? `${snap.aircraft_count} aircraft; source is the adsb.lol MILITARY fallback, so the "more than 3,000" check does not apply`
      : `${snap.aircraft_count} aircraft; source: ${after.note}`
  })

  // ------------------------------------------------------------------ event detection, fake input
  await check('fake emergency + rapid descent produce exactly one event each, even when run twice', async () => {
    // Three snapshots a minute apart, kept inside one 6-hour dedupe window.
    let base = Date.now()
    if (base % 21_600_000 < 180_000) base += 180_000
    const at = (secondsAgo) => new Date(base - secondsAgo * 1000).toISOString()
    // [icao24, callsign, lon, lat, altM, velocityMs, trackDeg, verticalRateMs, squawk]
    // testId: cruising, then an emergency code and a real descent (two sinking readings, 2,000 m lost).
    // testId2: an impossible reading (164 m/s), which must never raise an event; filler callsign.
    const calm = [[testId, 'TEST231', 9.9, 50.0, 10200, 230, 90, 0, '1000'], [testId2, '@@@@@@@@', 5, 45, 10300, 230, 90, 0, null]]
    const sinking1 = [[testId, 'TEST231', 10.1, 50.0, 9000, 220, 90, -45, '7700'], [testId2, '@@@@@@@@', 5.1, 45, 7285, 230, 90, -164, null]]
    const sinking2 = [[testId, 'TEST231', 10.3, 50.0, 7000, 220, 90, -45, '7700'], [testId2, '@@@@@@@@', 5.2, 45, 4000, 230, 90, -164, null]]

    const first = await admin.rpc('ingest_aircraft', { p: { taken_at: at(120), aircraft: calm, test: true } })
    assert.ifError(first.error)
    assert.equal(first.data.emergency_events + first.data.descent_events, 0, 'a normal aircraft produced an event')

    const second = await admin.rpc('ingest_aircraft', { p: { taken_at: at(60), aircraft: sinking1, test: true } })
    assert.ifError(second.error)
    assert.equal(second.data.emergency_events, 1, 'the emergency code did not raise exactly one event')
    assert.equal(second.data.descent_events, 0, 'a single sinking reading raised a descent event')

    const third = await admin.rpc('ingest_aircraft', { p: { taken_at: at(0), aircraft: sinking2, test: true } })
    assert.ifError(third.error)
    assert.equal(third.data.emergency_events, 0, 'the emergency event was duplicated')
    assert.equal(third.data.descent_events, 1, 'two sinking readings with 2,000 m lost did not raise exactly one descent event')

    const fourth = await admin.rpc('ingest_aircraft', { p: { taken_at: at(0), aircraft: sinking2, test: true } })
    assert.ifError(fourth.error)
    assert.equal(fourth.data.emergency_events, 0, 'the second run added a duplicate emergency event')
    assert.equal(fourth.data.descent_events, 0, 'the second run added a duplicate descent event')

    const { data: events, error } = await admin.from('events').select('kind, title, detail').eq('ref', testId)
    assert.ifError(error)
    assert.equal(events.filter((e) => e.kind === 'aircraft_emergency').length, 1)
    assert.equal(events.filter((e) => e.kind === 'rapid_descent').length, 1)
    assert.equal(events.find((e) => e.kind === 'aircraft_emergency').title, 'Emergency 7700: TEST231')

    const impossible = await admin.from('events').select('id').eq('ref', testId2)
    assert.equal(impossible.data?.length ?? 0, 0, 'an impossible 164 m/s reading raised an event')
    const filler = await admin.from('aircraft_positions').select('callsign').eq('icao24', testId2).limit(1)
    assert.equal(filler.data?.[0]?.callsign ?? null, null, 'a filler callsign was stored as a name')

    const seen = await visitor.from('events').select('id').eq('ref', testId)
    assert.equal(seen.data?.length ?? 0, 0, 'visitors can see the test events')
    return events.map((e) => `"${e.title}"`).join(', ')
  })

  await check('aircraft_trail returns rows oldest first (visitor)', async () => {
    const fake = await visitor.rpc('aircraft_trail', { p_icao24: testId })
    assert.ifError(fake.error)
    assert.equal(fake.data.length, 3, `expected the 3 fake positions, got ${fake.data.length}`)
    assert.ok(
      new Date(fake.data[0].taken_at) < new Date(fake.data[1].taken_at) && new Date(fake.data[1].taken_at) < new Date(fake.data[2].taken_at),
      'fake trail is not oldest first')

    const { data: recent, error } = await admin
      .from('aircraft_positions').select('icao24').not('icao24', 'like', 'test-%')
      .order('taken_at', { ascending: false }).limit(1)
    assert.ifError(error)
    assert.ok(recent.length === 1, 'no real aircraft positions stored yet')
    const real = await visitor.rpc('aircraft_trail', { p_icao24: recent[0].icao24 })
    assert.ifError(real.error)
    assert.ok(real.data.length >= 1)
    for (let i = 1; i < real.data.length; i++) {
      assert.ok(new Date(real.data[i - 1].taken_at) <= new Date(real.data[i].taken_at), 'real trail is not oldest first')
    }
    return `real aircraft ${recent[0].icao24}: ${real.data.length} points`
  })

  // ------------------------------------------------------------------ earthquakes
  await check('earthquakes: ingest runs, and running it twice adds no duplicate events', async () => {
    const one = await callFunction('ingest-quakes')
    assert.ok(one.status === 200 && one.body.ok, `ingest-quakes answered ${one.status} ${JSON.stringify(one.body)}`)
    const eventsBefore = await count(admin.from('events').select('id', { count: 'exact', head: true }).eq('kind', 'quake'))
    const quakesBefore = await count(admin.from('quakes').select('id', { count: 'exact', head: true }))
    const two = await callFunction('ingest-quakes')
    assert.ok(two.status === 200 && two.body.ok)
    const eventsAfter = await count(admin.from('events').select('id', { count: 'exact', head: true }).eq('kind', 'quake'))
    const quakesAfter = await count(admin.from('quakes').select('id', { count: 'exact', head: true }))
    // A brand-new quake can land between the two runs; anything more than that is duplication.
    assert.ok(eventsAfter - eventsBefore <= two.body.quake_events, 'quake events were duplicated')
    assert.ok(quakesAfter - quakesBefore <= 2, 'quake rows were duplicated')

    const { data: big } = await admin.from('quakes').select('id', { count: 'exact' }).gte('mag', 4.5)
    for (const q of big ?? []) {
      const n = await count(admin.from('events').select('id', { count: 'exact', head: true }).eq('ref', q.id))
      assert.equal(n, 1, `quake ${q.id} has ${n} events`)
    }
    const { data: status } = await admin.from('feed_status').select('*').eq('layer', 'quakes').single()
    assert.equal(status.ok, true)
    assert.ok(Date.now() - new Date(status.updated_at).getTime() < 90_000, 'feed_status for quakes was not updated')
    return `${quakesAfter} quakes, ${big?.length ?? 0} of magnitude 4.5+ each with exactly one event`
  })

  // ------------------------------------------------------------------ satellites
  await check('satellites: catalogue is stored and readable by a visitor', async () => {
    const { data, error } = await visitor.from('satellite_catalog').select('fetched_at, count').single()
    assert.ifError(error)
    assert.ok(data.count > 10000, `only ${data.count} satellites`)
    const { data: status } = await visitor.from('feed_status').select('*').eq('layer', 'satellites').single()
    assert.equal(status.ok, true, `feed_status says not ok: ${status.note}`)
    assert.equal(status.item_count, data.count)
    const days = (Date.now() - new Date(data.fetched_at).getTime()) / 86_400_000
    return `${data.count} satellites, elements ${days.toFixed(1)} days old`
  })

  // ------------------------------------------------------------------ visitor: read all, write none
  const tables = {
    satellite_catalog: { id: 1, fetched_at: new Date().toISOString(), count: 0, data: [] },
    aircraft_snapshots: { taken_at: new Date().toISOString(), aircraft_count: 0, data: [] },
    aircraft_positions: { icao24: testId, taken_at: new Date().toISOString(), lon: 0, lat: 0 },
    quakes: { id: testId, time: new Date().toISOString(), lon: 0, lat: 0 },
    events: { kind: 'quake', title: 'x', happened_at: new Date().toISOString(), dedupe_key: testId },
    feed_status: { layer: 'aircraft', ok: false },
  }
  const anyRow = { satellite_catalog: ['id', 1], aircraft_snapshots: ['id', 0], aircraft_positions: ['icao24', ''], quakes: ['id', ''], events: ['id', 0], feed_status: ['layer', ''] }

  await check('a visitor can read every table', async () => {
    for (const table of Object.keys(tables)) {
      const { data, error } = await visitor.from(table).select('*', { count: 'exact', head: false }).limit(1)
      assert.ifError(error)
      assert.ok(data.length === 1, `${table} returned no rows to a visitor`)
    }
  })

  await check('a visitor cannot write to any table or call the ingest functions', async () => {
    for (const [table, row] of Object.entries(tables)) {
      const [column, value] = anyRow[table]
      const inserted = await visitor.from(table).insert(row)
      assert.ok(inserted.error, `visitor INSERT into ${table} was accepted`)
      // The filters match every row; a refusal must come back as an error, not as "0 rows changed".
      const updated = await visitor.from(table).update(row).neq(column, value)
      assert.ok(updated.error, `visitor UPDATE on ${table} was accepted`)
      const deleted = await visitor.from(table).delete().eq(column, value)
      assert.ok(deleted.error, `visitor DELETE on ${table} was accepted`)
    }
    for (const [fn, args] of [
      ['ingest_aircraft', { p: { aircraft: [], test: true } }],
      ['ingest_quakes', { p: { quakes: [], test: true } }],
      ['store_satellites', { p: { rows: [] } }],
      ['claim_ingest', { p_layer: 'check', p_min_gap_seconds: 999999 }],
      ['defer_ingest', { p_layer: 'check', p_seconds: 1 }],
      ['report_feed_failure', { p_layer: 'check', p_note: 'x' }],
      ['set_ingest_secret', { p_secret: 'x'.repeat(40) }],
    ]) {
      const res = await visitor.rpc(fn, args)
      assert.ok(res.error, `visitor could call ${fn}`)
    }
    const claims = await visitor.from('ingest_claims').select('*')
    assert.ok(claims.error || claims.data.length === 0, 'visitor can read ingest_claims')
  })
} finally {
  const a = await admin.from('events').delete().in('ref', [testId, testId2])
  const b = await admin.from('aircraft_positions').delete().in('icao24', [testId, testId2])
  if (a.error || b.error) console.error('Could not delete the test rows:', a.error?.message ?? b.error?.message)
  else console.log('cleaned up the test rows')
}

console.log(failures === 0 ? '\nAll pipeline checks passed.' : `\n${failures} check(s) FAILED.`)
process.exit(failures === 0 ? 0 : 1)
