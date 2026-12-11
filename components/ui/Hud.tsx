'use client'

// Everything drawn over the globe. It is laid out as a chart legend in the margins rather than
// as boxes: the name and one line per layer on the left (count, freshness, click to hide),
// what the app has spotted on the right, the selected object's card beside the legend.
// The overlay never takes pointer input itself, so the globe stays draggable between the words.
import Link from 'next/link'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useAppStore } from '@/lib/store'
import { LAYER_COLORS } from '@/lib/theme'
import { LayerIcon } from '@/lib/icons'
import type { AboveItem, EventKind, FeedEvent, FeedStatus, LayerId, Quake, Selection } from '@/lib/types'
import { face } from './font'
import { variedFeed } from './feed-filter'
import RightNow from './RightNow'
import './hud.css'

/**
 * Older than this, a layer is called stale. Satellite positions are worked out in the browser
 * every second from orbit data that stays good for days, so only its age in days is a problem.
 */
const STALE_AFTER_MS: Record<LayerId, number> = {
  satellites: 3 * 24 * 3600_000,
  aircraft: 5 * 60_000,
  quakes: 5 * 60_000,
}

const KINDS: Record<EventKind, { label: string; color: string; alert: boolean }> = {
  aircraft_emergency: { label: 'Aircraft emergency', color: LAYER_COLORS.alert, alert: true },
  rapid_descent: { label: 'Rapid descent', color: LAYER_COLORS.alert, alert: true },
  quake: { label: 'Earthquake', color: LAYER_COLORS.quakes, alert: false },
  close_pass: { label: 'Two satellites passing each other', color: LAYER_COLORS.satellites, alert: false },
}

/** The opening holds at least this long so the first numbers can be read arriving. */
const OPENING_MIN_MS = 2600
/** ...and never longer than this, whatever the network does. */
const OPENING_MAX_MS = 9000

const number = new Intl.NumberFormat('en-US')

/** "35 s", "4 min", "2 h 10 min", "3 d". */
function span(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000))
  if (s < 90) return `${s} s`
  const min = Math.floor(s / 60)
  if (min < 90) return `${min} min`
  const h = Math.floor(min / 60)
  if (h < 48) return min % 60 === 0 ? `${h} h` : `${h} h ${min % 60} min`
  return `${Math.floor(h / 24)} d`
}

/** The current time, ticking once a second. Null until mounted so server and browser agree. */
function useNow(): number | null {
  const [now, setNow] = useState<number | null>(null)
  useEffect(() => {
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  return now
}

/**
 * A real count, shown rolling to its new value when it changes. Nothing is shown until the
 * first real value exists; the roll only ever runs between values the store actually held.
 */
function useRolling(value: number | null): number | null {
  const [shown, setShown] = useState<number | null>(value)
  const last = useRef(0)
  useEffect(() => {
    if (value === null) {
      setShown(null)
      return
    }
    const from = last.current
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    if (still || from === value || document.hidden) {
      last.current = value
      setShown(value)
      return
    }
    const began = performance.now()
    const length = from === 0 ? 1500 : 700
    let frame = 0
    const step = (t: number) => {
      const k = Math.min(1, Math.max(0, (t - began) / length))
      const eased = 1 - Math.pow(1 - k, 4)
      const v = Math.round(from + (value - from) * eased)
      last.current = v
      setShown(v)
      if (k < 1) frame = requestAnimationFrame(step)
    }
    frame = requestAnimationFrame(step)
    return () => cancelAnimationFrame(frame)
  }, [value])
  return shown
}

let lastGoodAircraftNote = ''

/** The aircraft source says in its note what it covers; the interface repeats it, never more. */
function useAircraftSource(): { militaryOnly: boolean; credit: string; coverage: string } {
  const status = useAppStore((s) => s.feed.aircraft)
  // Only a healthy update describes the aircraft on screen. When an update fails its note is
  // the error, so the description from the last healthy update is kept instead.
  if (status.ok && status.note) lastGoodAircraftNote = status.note
  const note = lastGoodAircraftNote
  const named = /adsb\.[a-z]+/i.exec(note)?.[0].toLowerCase() ?? (/opensky/i.test(note) ? 'OpenSky Network' : null)
  return {
    militaryOnly: /military/i.test(note),
    // Until a healthy update names its source, every source the server may use is credited.
    credit: named ?? 'OpenSky Network, adsb.fi or adsb.lol',
    // What the source itself says it covers, shown as written so the count is not over-read.
    coverage: note,
  }
}

function selectionForEvent(event: FeedEvent): Selection | null {
  if (event.ref === null) return null
  if (event.kind === 'quake') return { kind: 'quake', id: event.ref }
  if (event.kind === 'close_pass') {
    const noradId = Number(event.ref)
    return Number.isFinite(noradId) ? { kind: 'satellite', noradId } : null
  }
  return { kind: 'aircraft', icao24: event.ref }
}

// --------------------------------------------------------------------------------------------
// Marks. Each layer and each event kind has its own shape, so colour is never the only cue.
// --------------------------------------------------------------------------------------------

function LayerMark({ layer, on = true }: { layer: LayerId; on?: boolean }) {
  // The one icon for this layer (lib/icons): the same outline the globe draws.
  return (
    <span className="vt-layer-mark" style={{ color: LAYER_COLORS[layer], opacity: on ? 1 : 0.45 }}>
      <LayerIcon layer={layer} size={16} />
    </span>
  )
}

function KindMark({ kind }: { kind: EventKind }) {
  const common = { width: 22, height: 22, viewBox: '0 0 16 16', 'aria-hidden': true } as const
  if (kind === 'aircraft_emergency')
    return (
      <svg {...common}>
        <path d="M8 1.6 14.8 13.8H1.2Z" fill="currentColor" />
      </svg>
    )
  if (kind === 'rapid_descent')
    return (
      <svg {...common}>
        <path d="M3 2.8 8 7.8l5-5M3 8.2l5 5 5-5" fill="none" stroke="currentColor" strokeWidth="1.7" />
      </svg>
    )
  if (kind === 'quake') return <LayerIcon layer="quakes" size={22} />
  return <LayerIcon layer="satellites" size={22} />
}

// --------------------------------------------------------------------------------------------
// Legend: one line per layer. The count, the switch and the freshness are the same object.
// --------------------------------------------------------------------------------------------

const HELD: Record<LayerId, { thing: string; whenStale: string }> = {
  satellites: { thing: 'Orbits', whenStale: 'so positions have drifted' },
  aircraft: { thing: 'Positions', whenStale: 'held still' },
  quakes: { thing: 'List', whenStale: 'so recent ones may be missing' },
}

/**
 * One plain sentence about how fresh a layer is. The server's own note is never printed when
 * an update failed (it is an error message); it goes in `more`, which is shown as a tooltip.
 * `dataAt` is the time stamped on the data itself, when the store holds one; it beats the
 * feed's last-attempt time.
 */
function layerStatus(status: FeedStatus, now: number | null, dataAt: string | null) {
  const at = dataAt ?? status.updatedAt
  const updated = at === null ? null : Date.parse(at)
  const more = status.note ?? ''
  if (updated === null || Number.isNaN(updated)) {
    // Nothing received yet. Only call it a failure if the server said so.
    const refused = status.note !== null
    return {
      stale: false,
      failed: refused,
      fill: 0,
      text: refused ? 'Feed not answering. Nothing to show yet.' : 'waiting for data',
      short: refused ? 'feed not answering' : 'waiting',
      more,
    }
  }
  if (now === null) return { stale: false, failed: false, fill: 0, text: '\u00a0', short: '\u00a0', more }
  const age = Math.max(0, now - updated)
  // Stale means too old to trust. A failed update with recent data on screen is said plainly
  // but is not called stale.
  const stale = age > STALE_AFTER_MS[status.layer]
  const failed = !status.ok && !stale
  const held = HELD[status.layer]
  const cause = status.ok ? 'No fresh update' : 'Feed not answering'
  // Orbit data ages over days, so past the first hours its age is given in whole hours.
  const orbitAge = age >= 90 * 60_000 && age < 48 * 3600_000 ? `${Math.floor(age / 3600_000)} h` : span(age)
  let text =
    status.layer === 'satellites'
      ? `positions computed live, orbit data from ${orbitAge} ago`
      : status.layer === 'aircraft'
        ? `positions ${span(age)} old`
        : `list ${span(age)} old`
  // The same fact in the few words a phone has room for.
  let short = status.layer === 'satellites' ? `live, orbits ${orbitAge} old` : `${span(age)} old`
  if (stale) {
    short = `stale, ${span(age)} old`
    text = `${cause}. ${held.thing} from ${span(age)} ago, ${held.whenStale}.`
  } else if (failed) {
    short = `feed down, ${span(age)} old`
    text = `Feed not answering. Showing ${held.thing.toLowerCase()} from ${span(age)} ago.`
  }
  return { stale, failed, fill: Math.min(1, age / STALE_AFTER_MS[status.layer]), text, short, more }
}

function LayerLine({
  layer,
  count,
  name,
  shortName = name,
  coverage = '',
  now,
}: {
  layer: LayerId
  count: number | null
  name: string
  shortName?: string
  /** The source's own description of what it covers, shown under a healthy layer. */
  coverage?: string
  now: number | null
}) {
  const on = useAppStore((s) => s.visible[layer])
  const toggleLayer = useAppStore((s) => s.toggleLayer)
  const status = useAppStore((s) => s.feed[layer])
  const shown = useRolling(count)
  const dataAt = useAppStore((s) =>
    layer === 'aircraft' ? (s.aircraft?.takenAt ?? null) : layer === 'satellites' ? (s.catalog?.fetchedAt ?? null) : null,
  )
  const state = layerStatus(status, now, dataAt)

  const verb = on ? 'Hide' : 'Show'

  // The line is a plain list item; the one real control in it is the Hide / Show button, whose
  // hit area is stretched over the whole line in CSS, so a click anywhere toggles exactly once.
  return (
    <li
      className="vt-layer"
      data-on={on}
      data-stale={state.stale}
      data-failed={state.failed}
      style={{ ['--vt-layer' as string]: LAYER_COLORS[layer] }}
    >
      <LayerMark layer={layer} on={on} />
      <span className={`vt-layer-count vt-narrow ${shown === null ? 'vt-breathe' : ''}`}>
        {shown === null ? '–' : number.format(shown)}
      </span>
      <span className="vt-layer-text">
        <span className="vt-layer-name">
          <span className="vt-roomy">{name}</span>
          <span className="vt-tight">{shortName}</span>
        </span>
        <span className="vt-layer-age vt-semi">
          <span className="vt-roomy">
            {state.text}
            {coverage && !state.stale && !state.failed && <span className="vt-layer-cover">{coverage}</span>}
          </span>
          <span className="vt-tight">{state.short}</span>
        </span>
        <span className="vt-layer-ctl vt-semi">
          <button
            type="button"
            aria-pressed={on}
            aria-label={`${verb} ${name}`}
            title={`${verb} ${name} on the globe${state.more ? `. The feed reports: ${state.more}` : ''}`}
            onClick={() => toggleLayer(layer)}
            className="vt-layer-toggle"
          >
            <EyeIcon off={!on} />
            {verb}
          </button>
          {!on && <span className="vt-layer-hidden">Hidden</span>}
        </span>
      </span>
      <span className="vt-gauge" aria-hidden>
        <span style={{ width: `${state.fill * 100}%` }} />
      </span>
    </li>
  )
}

/** An eye for "shown on the globe", struck through for "hidden". Drawn here, nothing loaded. */
function EyeIcon({ off }: { off: boolean }) {
  return (
    <svg width={15} height={15} viewBox="0 0 16 16" aria-hidden fill="none" stroke="currentColor" strokeWidth="1.3">
      <path d="M1.4 8S3.9 3.7 8 3.7 14.6 8 14.6 8 12.1 12.3 8 12.3 1.4 8 1.4 8Z" strokeLinejoin="round" />
      <circle cx="8" cy="8" r="1.9" fill={off ? 'none' : 'currentColor'} stroke={off ? 'currentColor' : 'none'} />
      {off && <path d="M2.6 13.4 13.4 2.6" strokeWidth="1.5" strokeLinecap="round" />}
    </svg>
  )
}

function Head({ now }: { now: number | null }) {
  const satellites = useAppStore((s) => s.catalog?.rows.length ?? null)
  const aircraft = useAppStore((s) => s.aircraft?.rows.length ?? null)
  const quakes = useAppStore((s) => s.quakes)
  const quakesKnown = useAppStore((s) => s.feed.quakes.updatedAt !== null || s.quakes.length > 0)
  const { militaryOnly, coverage } = useAircraftSource()
  const quakesToday =
    now === null || !quakesKnown ? null : quakes.filter((q) => now - Date.parse(q.time) <= 24 * 3600_000).length

  // The how-to line leaves once the visitor has shown they know how.
  const [used, setUsed] = useState(false)
  useEffect(() => {
    const done = () => setUsed(true)
    window.addEventListener('pointerdown', done, { once: true })
    window.addEventListener('wheel', done, { once: true, passive: true })
    return () => {
      window.removeEventListener('pointerdown', done)
      window.removeEventListener('wheel', done)
    }
  }, [])

  return (
    <header className="vt-head">
      <h1 className="vt-name vt-wide">Vantage</h1>
      <p className="vt-what">
        Every active satellite, {militaryOnly ? 'military aircraft in flight' : 'aircraft in flight'} and
        the past day&rsquo;s earthquakes, where they are right now.
      </p>
      <p className="vt-hint" data-used={used}>
        Drag to turn, scroll to zoom, click anything.
      </p>
      <ul className="vt-legend" aria-label="Layers">
        <LayerLine layer="satellites" count={satellites} name="satellites" now={now} />
        <LayerLine
          layer="aircraft"
          count={aircraft}
          name={militaryOnly ? 'military aircraft' : 'aircraft'}
          coverage={coverage}
          now={now}
        />
        <LayerLine layer="quakes" count={quakesToday} name="earthquakes, past 24 h" shortName="quakes, 24 h" now={now} />
      </ul>
    </header>
  )
}

// --------------------------------------------------------------------------------------------
// Above me
// --------------------------------------------------------------------------------------------

type Locating = 'idle' | 'asking' | 'refused' | 'failed' | 'unsupported'

function AboveList({ title, items, onPick }: { title: string; items: AboveItem[]; onPick: (i: AboveItem) => void }) {
  return (
    <>
      <h3>
        {title}: {items.length}
      </h3>
      {items.length > 0 && (
        <ul className="vt-scroll vt-above-list">
          {items.map((item) => (
            <li key={item.id}>
              <button type="button" onClick={() => onPick(item)} className="vt-above-row">
                <span className="vt-above-label">{item.label}</span>
                <span className="vt-above-km vt-semi">{number.format(Math.round(item.distanceKm))} km</span>
                <span className="vt-above-detail vt-semi">{item.detail}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </>
  )
}

function AboveMe() {
  const observer = useAppStore((s) => s.observer)
  const setObserver = useAppStore((s) => s.setObserver)
  const flyTo = useAppStore((s) => s.flyTo)
  const select = useAppStore((s) => s.select)
  const aboveSatellites = useAppStore((s) => s.aboveSatellites)
  const aboveAircraft = useAppStore((s) => s.aboveAircraft)
  const [locating, setLocating] = useState<Locating>('idle')

  function locate() {
    if (typeof navigator === 'undefined' || !('geolocation' in navigator)) {
      setLocating('unsupported')
      return
    }
    setLocating('asking')
    navigator.geolocation.getCurrentPosition(
      (position) => {
        const { latitude, longitude } = position.coords
        setObserver({ lat: latitude, lon: longitude })
        flyTo(latitude, longitude)
        setLocating('idle')
      },
      (error) => setLocating(error.code === error.PERMISSION_DENIED ? 'refused' : 'failed'),
      { enableHighAccuracy: false, timeout: 12_000, maximumAge: 10 * 60_000 },
    )
  }

  if (observer !== null)
    return (
      <section aria-label="Above me" className="vt-above vt-after">
        <div className="vt-above-head">
          <h2>
            Above {Math.abs(observer.lat).toFixed(1)}°{observer.lat >= 0 ? 'N' : 'S'}, {Math.abs(observer.lon).toFixed(1)}°
            {observer.lon >= 0 ? 'E' : 'W'}
          </h2>
          <button
            type="button"
            className="vt-link"
            onClick={() => {
              setObserver(null)
              setLocating('idle')
            }}
          >
            Forget my location
          </button>
        </div>
        <div className="vt-above-lists">
          <AboveList
            title="Satellites 10° or more above the horizon"
            items={aboveSatellites}
            onPick={(item) => select(item.selection)}
          />
          <AboveList title="Aircraft within 100 km" items={aboveAircraft} onPick={(item) => select(item.selection)} />
        </div>
      </section>
    )

  return (
    <section aria-label="Above me" className="vt-above vt-after">
      <button type="button" onClick={locate} disabled={locating === 'asking'} className="vt-button">
        <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden>
          <circle cx="7" cy="7" r="2" fill="currentColor" />
          <path d="M7 0v3.4M7 10.6V14M0 7h3.4M10.6 7H14" stroke="currentColor" strokeWidth="1.2" />
        </svg>
        {locating === 'asking' ? 'Waiting for your browser…' : 'Show what is above me'}
      </button>
      {locating === 'idle' && (
        <p className="vt-small">Asks your browser where you are. The answer stays in this tab and is never sent to us.</p>
      )}
      {locating === 'refused' && (
        <p className="vt-small" data-tone="plain">
          Your browser did not share a location, so there is nothing to list. Everything else works without it. To try
          again, allow location for this site in the address bar, then press the button.
        </p>
      )}
      {locating === 'failed' && (
        <p className="vt-small" data-tone="plain">
          Your browser could not work out where you are. Press the button to try again.
        </p>
      )}
      {locating === 'unsupported' && (
        <p className="vt-small" data-tone="plain">
          This browser cannot share a location, so &ldquo;above me&rdquo; is not available here.
        </p>
      )}
    </section>
  )
}

// --------------------------------------------------------------------------------------------
// Events: what the app spotted by itself
// --------------------------------------------------------------------------------------------

/** Alerts newer than this are counted in the heading. */
const RECENT_ALERT_MS = 15 * 60_000

/** The reading that leads a row: magnitude, emergency code or miss distance when known. */
function eventLead(event: FeedEvent, quakes: Quake[]): { figure: string; unit: string; before: boolean } | null {
  if (event.kind === 'quake') {
    const quake = quakes.find((q) => q.id === event.ref)
    const mag = quake && Number.isFinite(quake.mag) ? quake.mag : Number(/\bM\s?(\d+(?:\.\d+)?)/.exec(event.title)?.[1])
    return Number.isFinite(mag) ? { figure: mag.toFixed(1), unit: 'M', before: true } : null
  }
  if (event.kind === 'aircraft_emergency') {
    const code = /\b7[567]00\b/.exec(`${event.title} ${event.detail}`)?.[0]
    return code ? { figure: code, unit: '', before: false } : null
  }
  if (event.kind === 'close_pass') {
    const km = Number(/(\d+(?:\.\d+)?)\s?km/.exec(`${event.detail} ${event.title}`)?.[1])
    return Number.isFinite(km) ? { figure: km < 10 ? km.toFixed(1) : String(Math.round(km)), unit: 'km', before: false } : null
  }
  return null
}

/** Titles arrive as "Rapid descent: BULLY37"; the kind is already shown, so keep what follows. */
function eventTitle(event: FeedEvent): string {
  const rest = event.title.replace(/^[^:]{1,28}:\s+/, '')
  // Some transponders send filler such as "@@@@@@@@" where the callsign should be.
  if (rest.length > 0 && !/[\p{L}\p{N}]/u.test(rest)) return 'No readable callsign'
  return rest.length > 0 ? rest : event.title
}

function Events({ now }: { now: number | null }) {
  const allEvents = useAppStore((s) => s.events)
  // Satellite passes are thinned out so they do not crowd out everything else.
  const events = useMemo(() => variedFeed(allEvents), [allEvents])
  const quakes = useAppStore((s) => s.quakes)
  const flyTo = useAppStore((s) => s.flyTo)
  const select = useAppStore((s) => s.select)

  // Rows already on screen when the first batch loaded stay quiet; later arrivals mark themselves.
  const known = useRef<Set<string> | null>(null)
  const [fresh, setFresh] = useState<Set<string>>(new Set())
  useEffect(() => {
    if (known.current === null) {
      if (events.length > 0) known.current = new Set(events.map((e) => e.id))
      return
    }
    const arrived = events.filter((e) => !known.current!.has(e.id)).map((e) => e.id)
    if (arrived.length === 0) return
    for (const id of arrived) known.current.add(id)
    setFresh((previous) => new Set([...previous, ...arrived]))
  }, [events])

  function open(event: FeedEvent) {
    flyTo(event.lat, event.lon, event.altKm)
    const selection = selectionForEvent(event)
    if (selection) select(selection)
  }

  const alertsNow =
    now === null ? 0 : events.filter((e) => KINDS[e.kind].alert && now - Date.parse(e.at) <= RECENT_ALERT_MS).length

  return (
    <section aria-label="Spotted automatically" className="vt-events">
      <div className="vt-events-head">
        <h2>Spotted automatically</h2>
        {alertsNow > 0 ? (
          <p data-alert="true">
            {alertsNow} {alertsNow === 1 ? 'alert' : 'alerts'} in the past 15 min
          </p>
        ) : (
          <p>{events.length > 0 ? 'newest first' : ''}</p>
        )}
      </div>
      {events.length === 0 ? (
        <p className="vt-quiet">
          <i className="vt-breathe" />
          Watching. Nothing unusual right now.
        </p>
      ) : (
        <ul className="vt-events-list vt-scroll">
          {events.map((event) => {
            const kind = KINDS[event.kind]
            const lead = eventLead(event, quakes)
            return (
              <li key={event.id}>
                <button
                  type="button"
                  onClick={() => open(event)}
                  title="Fly to this and select it"
                  className="vt-event"
                  data-alert={kind.alert}
                  data-fresh={fresh.has(event.id)}
                  style={{ ['--vt-kind' as string]: kind.color }}
                >
                  <span className="vt-event-lead vt-narrow">
                    {lead === null ? (
                      <KindMark kind={event.kind} />
                    ) : (
                      <>
                        {lead.before && lead.unit && <small>{lead.unit}</small>}
                        {lead.figure}
                        {!lead.before && lead.unit && <small>{lead.unit}</small>}
                      </>
                    )}
                  </span>
                  <span>
                    <span className="vt-event-kind">{kind.label}</span>
                    <span className="vt-event-title">{eventTitle(event)}</span>
                    {event.detail && <span className="vt-event-detail vt-semi">{event.detail}</span>}
                  </span>
                  <span className="vt-event-age vt-semi">{now === null ? '' : `${span(now - Date.parse(event.at))} ago`}</span>
                </button>
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}

// --------------------------------------------------------------------------------------------
// Detail card
// --------------------------------------------------------------------------------------------

const SELECTION_NAMES: Record<Selection['kind'], { name: string; layer: LayerId }> = {
  satellite: { name: 'Satellite', layer: 'satellites' },
  aircraft: { name: 'Aircraft', layer: 'aircraft' },
  quake: { name: 'Earthquake', layer: 'quakes' },
}

function selectionName(selection: Selection): string {
  if (selection.kind === 'satellite') return `Catalogue number ${selection.noradId}`
  if (selection.kind === 'aircraft') return selection.icao24.toUpperCase()
  return 'Earthquake'
}

function DetailCard() {
  const selection = useAppStore((s) => s.selection)
  const detail = useAppStore((s) => s.detail)
  const select = useAppStore((s) => s.select)

  useEffect(() => {
    if (selection === null) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') select(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [selection, select])

  if (selection === null) return null
  const what = SELECTION_NAMES[selection.kind]
  const key = selection.kind === 'satellite' ? selection.noradId : selection.kind === 'aircraft' ? selection.icao24 : selection.id

  return (
    <section
      key={`${selection.kind}:${key}`}
      aria-label={`${what.name} details`}
      className="vt-detail vt-scroll"
      style={{ ['--vt-layer' as string]: LAYER_COLORS[what.layer] }}
    >
      <div className="vt-detail-top">
        <div style={{ minWidth: 0 }}>
          <p className="vt-detail-kind">
            <LayerMark layer={what.layer} />
            {what.name}
          </p>
          <h2>{detail ? detail.title : selectionName(selection)}</h2>
          {!detail && <p className="vt-detail-sub">Reading its details…</p>}
          {detail?.subtitle && <p className="vt-detail-sub">{detail.subtitle}</p>}
        </div>
        <button type="button" onClick={() => select(null)} aria-label="Dismiss details" title="Dismiss (Esc)" className="vt-close">
          Dismiss
        </button>
      </div>

      {detail && (
        <>
          {detail.rows.length > 0 && (
            <dl>
              {detail.rows.map((row) => (
                <div key={row.label} style={{ display: 'contents' }}>
                  <dt className="vt-semi">{row.label}</dt>
                  <dd>{row.value}</dd>
                </div>
              ))}
            </dl>
          )}
          {detail.note && <p className="vt-detail-note">{detail.note}</p>}
          {detail.link && (
            <a href={detail.link.href} target="_blank" rel="noopener noreferrer">
              {detail.link.label}
            </a>
          )}
        </>
      )}
    </section>
  )
}

// --------------------------------------------------------------------------------------------
// Foot: the time, who else is here, where the data comes from
// --------------------------------------------------------------------------------------------

function Foot({ now }: { now: number | null }) {
  const watchers = useAppStore((s) => s.watchers)
  const { credit } = useAircraftSource()
  return (
    <footer className="vt-foot vt-after">
      <span className="vt-foot-clock">{now === null ? ' ' : `${new Date(now).toISOString().slice(11, 19)} UTC`}</span>
      {watchers > 0 && (
        <span>
          {number.format(watchers)} {watchers === 1 ? 'person' : 'people'} watching now
        </span>
      )}
      <span className="vt-semi">Data: {credit}, CelesTrak, USGS</span>
      <Link href="/about">How it works</Link>
    </footer>
  )
}

// --------------------------------------------------------------------------------------------

type Sheet = 'events' | 'above'

export default function Hud() {
  const now = useNow()

  // Opening: the name and the three counts stand alone while the first real numbers arrive.
  // It ends when the satellite catalogue is in (or has failed), and at once if the visitor
  // reaches for the globe.
  const satellitesIn = useAppStore(
    (s) => s.catalog !== null || (s.feed.satellites.updatedAt === null && s.feed.satellites.note !== null),
  )
  const [phase, setPhase] = useState<'opening' | 'settled'>('opening')
  const mounted = useRef<number | null>(null)
  useEffect(() => {
    if (mounted.current === null) mounted.current = performance.now()
    if (phase === 'settled') return
    const settle = () => setPhase('settled')
    const elapsed = performance.now() - mounted.current
    const timer = setTimeout(settle, Math.max(0, (satellitesIn ? OPENING_MIN_MS : OPENING_MAX_MS) - elapsed))
    window.addEventListener('pointerdown', settle)
    window.addEventListener('wheel', settle, { passive: true })
    window.addEventListener('keydown', settle)
    return () => {
      clearTimeout(timer)
      window.removeEventListener('pointerdown', settle)
      window.removeEventListener('wheel', settle)
      window.removeEventListener('keydown', settle)
    }
  }, [satellitesIn, phase])

  // On a phone the events and "above me" share one sheet above the bottom bar.
  const [sheet, setSheet] = useState<Sheet | null>(null)
  const eventCount = useAppStore((s) => variedFeed(s.events).length)
  const anyAlert = useAppStore((s) => s.events.some((e) => KINDS[e.kind].alert))
  const selection = useAppStore((s) => s.selection)
  useEffect(() => {
    // Picking something closes the sheet so its card and the globe are both visible.
    if (selection !== null) setSheet(null)
  }, [selection])

  const tab = (id: Sheet, label: string, count?: number, alert?: boolean) => (
    <button type="button" className="vt-tab" aria-expanded={sheet === id} onClick={() => setSheet(sheet === id ? null : id)}>
      {label}
      {count !== undefined && count > 0 && <b data-alert={alert}>{count}</b>}
    </button>
  )

  return (
    <div
      className={`vt vt-hud ${face.className}`}
      data-phase={phase}
      data-sheet={sheet ?? undefined}
      style={{ ['--vt-alert' as string]: LAYER_COLORS.alert }}
    >
      <div className="vt-scrim" aria-hidden />

      <div className="vt-left">
        <Head now={now} />
        <AboveMe />
      </div>

      <DetailCard />

      <div className="vt-right vt-after">
        <RightNow now={now} />
        <Events now={now} />
      </div>

      <div className="vt-spacer" aria-hidden />
      <nav className="vt-tabs vt-after" aria-label="Panels">
        {tab('events', 'Spotted', eventCount, anyAlert)}
        {tab('above', 'Above me')}
      </nav>

      <Foot now={now} />
    </div>
  )
}
