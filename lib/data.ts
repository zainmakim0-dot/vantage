// Loads the live data from Supabase into the store and keeps it fresh.
import type { RealtimeChannel, SupabaseClient } from '@supabase/supabase-js'
import { getSupabaseBrowser } from './supabase-browser'
import { useAppStore } from './store'
import type {
  AircraftRow,
  EventKind,
  FeedEvent,
  FeedStatus,
  LayerId,
  Quake,
  SatelliteRow,
  TrailPoint,
} from './types'

const RETRY_MS = 15_000
const POLL_MS = 30_000
const LAYERS: LayerId[] = ['satellites', 'aircraft', 'quakes']
const EVENT_COLUMNS = 'id, kind, title, detail, lon, lat, alt_m, ref, happened_at'

interface EventRecord {
  id: number | string
  kind: string
  title: string
  detail: string | null
  lon: number | null
  lat: number | null
  alt_m: number | null
  ref: string | null
  happened_at: string
}

interface FeedStatusRecord {
  layer: string
  updated_at: string | null
  item_count: number | null
  ok: boolean | null
  note: string | null
}

function toFeedEvent(row: EventRecord): FeedEvent | null {
  if (row.lat == null || row.lon == null) return null
  return {
    id: `db:${row.id}`,
    kind: row.kind as EventKind,
    title: row.title,
    detail: row.detail ?? '',
    lat: row.lat,
    lon: row.lon,
    altKm: (row.alt_m ?? 0) / 1000,
    ref: row.ref,
    at: row.happened_at,
    source: 'db',
  }
}

function toFeedStatus(row: FeedStatusRecord): FeedStatus | null {
  if (!LAYERS.includes(row.layer as LayerId)) return null
  return {
    layer: row.layer as LayerId,
    updatedAt: row.updated_at,
    itemCount: row.item_count ?? 0,
    ok: row.ok ?? false,
    note: row.note,
  }
}

async function loadCatalog(db: SupabaseClient) {
  const { data, error } = await db
    .from('satellite_catalog')
    .select('fetched_at, data')
    .eq('id', 1)
    .maybeSingle()
  if (error) throw error
  if (!data) throw new Error('satellite_catalog is empty')
  useAppStore.getState().setCatalog({
    fetchedAt: data.fetched_at as string,
    rows: (data.data ?? []) as SatelliteRow[],
  })
}

async function loadAircraft(db: SupabaseClient) {
  const { data, error } = await db
    .from('aircraft_snapshots')
    .select('id, taken_at, data')
    .order('taken_at', { ascending: false })
    .limit(1)
    .maybeSingle()
  if (error) throw error
  if (!data) throw new Error('aircraft_snapshots is empty')
  const store = useAppStore.getState()
  if (store.aircraft?.id === Number(data.id)) return
  store.setAircraft({
    id: Number(data.id),
    takenAt: data.taken_at as string,
    rows: (data.data ?? []) as AircraftRow[],
  })
}

async function loadQuakes(db: SupabaseClient) {
  const since = new Date(Date.now() - 24 * 3600 * 1000).toISOString()
  const { data, error } = await db
    .from('quakes')
    .select('id, mag, place, time, lon, lat, depth_km, url')
    .gte('time', since)
    .order('time', { ascending: false })
    .limit(1000)
  if (error) throw error
  const quakes: Quake[] = (data ?? []).map((q) => ({
    id: q.id as string,
    mag: (q.mag as number | null) ?? 0,
    place: (q.place as string | null) ?? 'Unknown location',
    time: q.time as string,
    lon: q.lon as number,
    lat: q.lat as number,
    depthKm: (q.depth_km as number | null) ?? 0,
    url: (q.url as string | null) ?? '',
  }))
  useAppStore.getState().setQuakes(quakes)
}

async function loadEvents(db: SupabaseClient) {
  const { data, error } = await db
    .from('events')
    .select(EVENT_COLUMNS)
    .order('happened_at', { ascending: false })
    .limit(50)
  if (error) throw error
  const events = ((data ?? []) as EventRecord[]).map(toFeedEvent).filter((e): e is FeedEvent => e !== null)
  useAppStore.getState().addEvents(events)
}

/**
 * Starts loading and returns a function that stops everything. Safe to call when the tables do
 * not exist yet: each part logs once and retries every 15 seconds.
 */
export function startLiveData(): () => void {
  const db = getSupabaseBrowser()
  if (!db) return () => {}

  let stopped = false
  const timers = new Map<string, ReturnType<typeof setTimeout>>()
  const running = new Set<string>()
  const logged = new Set<string>()
  const lastUpdated = new Map<LayerId, string | null>()
  const channels: RealtimeChannel[] = []

  /** Runs a loader; on failure logs once and tries again in 15 seconds until it works. */
  function run(name: string, loader: (db: SupabaseClient) => Promise<void>) {
    if (stopped || running.has(name)) return
    const pending = timers.get(name)
    if (pending) {
      clearTimeout(pending)
      timers.delete(name)
    }
    running.add(name)
    loader(db!)
      .then(() => {
        logged.delete(name)
      })
      .catch((err: unknown) => {
        if (!logged.has(name)) {
          logged.add(name)
          const message = err instanceof Error ? err.message : (err as { message?: string })?.message
          console.warn(`[vantage] ${name} not loaded yet (${message ?? 'unknown error'}); retrying every 15 s`)
        }
        if (!stopped) timers.set(name, setTimeout(() => run(name, loader), RETRY_MS))
      })
      .finally(() => {
        running.delete(name)
      })
  }

  const layerLoaders: Record<LayerId, () => void> = {
    satellites: () => run('satellites', loadCatalog),
    aircraft: () => run('aircraft', loadAircraft),
    quakes: () => run('quakes', loadQuakes),
  }

  /** Stores a feed status and refetches its layer when the stored data has changed. */
  function applyStatus(record: FeedStatusRecord) {
    const status = toFeedStatus(record)
    if (!status || stopped) return
    useAppStore.getState().setFeedStatus(status)
    const seen = lastUpdated.has(status.layer)
    const changed = lastUpdated.get(status.layer) !== status.updatedAt
    lastUpdated.set(status.layer, status.updatedAt)
    // The first status seen needs no refetch: the first load of every layer is already running.
    if (seen && changed) layerLoaders[status.layer]()
  }

  async function loadStatus(client: SupabaseClient) {
    const { data, error } = await client
      .from('feed_status')
      .select('layer, updated_at, item_count, ok, note')
    if (error) throw error
    for (const row of (data ?? []) as FeedStatusRecord[]) applyStatus(row)
  }

  for (const layer of LAYERS) layerLoaders[layer]()
  run('events', loadEvents)
  run('feed status', loadStatus)

  // Live push: new events and feed changes.
  try {
    const live = db
      .channel('vantage-live')
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'events' }, (payload) => {
        const event = toFeedEvent(payload.new as EventRecord)
        if (event && !stopped) useAppStore.getState().addEvents([event])
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'feed_status' }, (payload) => {
        const record = payload.new as Partial<FeedStatusRecord> | null
        if (record && typeof record.layer === 'string') applyStatus(record as FeedStatusRecord)
      })
      .subscribe()
    channels.push(live)

    // Presence: every open browser tracks itself; the count is the number of presence keys.
    const presenceKey =
      typeof crypto !== 'undefined' && 'randomUUID' in crypto
        ? crypto.randomUUID()
        : Math.random().toString(36).slice(2)
    const watchers = db.channel('vantage-watchers', { config: { presence: { key: presenceKey } } })
    watchers
      .on('presence', { event: 'sync' }, () => {
        if (stopped) return
        const count = Object.keys(watchers.presenceState()).length
        useAppStore.getState().setWatchers(Math.max(1, count))
      })
      .subscribe((status) => {
        if (status === 'SUBSCRIBED' && !stopped) {
          void watchers.track({ since: new Date().toISOString() })
        }
      })
    channels.push(watchers)
  } catch (err) {
    console.warn('[vantage] live push is unavailable; falling back to polling', err)
  }

  // Safety net in case live push drops: a cheap poll of the small tables.
  const poll = setInterval(() => {
    run('feed status', loadStatus)
    run('events', loadEvents)
  }, POLL_MS)

  return () => {
    stopped = true
    clearInterval(poll)
    for (const t of timers.values()) clearTimeout(t)
    timers.clear()
    for (const channel of channels) void db.removeChannel(channel)
  }
}

/** The last hour of positions for one aircraft, oldest first. Empty on any failure. */
export async function fetchAircraftTrail(icao24: string): Promise<TrailPoint[]> {
  const db = getSupabaseBrowser()
  if (!db) return []
  try {
    const { data, error } = await db.rpc('aircraft_trail', { p_icao24: icao24 })
    if (error) throw error
    return ((data ?? []) as { taken_at: string; lon: number; lat: number; alt_m: number | null }[]).map(
      (p) => ({ takenAt: p.taken_at, lon: p.lon, lat: p.lat, altM: p.alt_m }),
    )
  } catch (err) {
    console.warn('[vantage] aircraft trail not loaded', err)
    return []
  }
}
