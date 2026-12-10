'use client'

// Everything drawn over the globe: top bar, layers, live events, detail card, status strip.
// The overlay never takes pointer input itself, so the globe stays draggable between panels.
import Link from 'next/link'
import { useEffect, useRef, useState } from 'react'
import { useAppStore } from '@/lib/store'
import { LAYER_COLORS } from '@/lib/theme'
import type { AboveItem, EventKind, FeedEvent, FeedStatus, LayerId, Selection } from '@/lib/types'
import { jost } from './font'
import './hud.css'

const LAYERS: { id: LayerId; name: string; how: string }[] = [
  { id: 'satellites', name: 'Satellites', how: 'Points at their true height' },
  { id: 'aircraft', name: 'Aircraft', how: 'Marks pointing along their heading' },
  { id: 'quakes', name: 'Earthquakes', how: 'Rings sized by magnitude, past day' },
]

/** Older than this, a layer is called stale. */
const STALE_AFTER_MS: Record<LayerId, number> = {
  satellites: 12 * 3600_000,
  aircraft: 5 * 60_000,
  quakes: 5 * 60_000,
}

const KINDS: Record<EventKind, { label: string; color: string; alert: boolean }> = {
  aircraft_emergency: { label: 'Emergency', color: LAYER_COLORS.alert, alert: true },
  rapid_descent: { label: 'Rapid descent', color: LAYER_COLORS.alert, alert: true },
  quake: { label: 'Earthquake', color: LAYER_COLORS.quakes, alert: false },
  close_pass: { label: 'Close pass', color: LAYER_COLORS.satellites, alert: false },
}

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

/** The aircraft source says in its note what it covers; the interface repeats it, never more. */
function useAircraftSource(): { militaryOnly: boolean; credit: string } {
  const note = useAppStore((s) => s.feed.aircraft.note) ?? ''
  return {
    militaryOnly: /military/i.test(note),
    credit: /adsb\.lol/i.test(note) ? 'adsb.lol' : 'OpenSky Network',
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
// Small marks. Each layer and each event kind has its own shape, so colour is never the only cue.
// --------------------------------------------------------------------------------------------

function LayerMark({ layer, on }: { layer: LayerId; on: boolean }) {
  const color = LAYER_COLORS[layer]
  const common = { width: 14, height: 14, viewBox: '0 0 14 14', 'aria-hidden': true } as const
  if (layer === 'satellites')
    return (
      <svg {...common}>
        <circle cx="7" cy="7" r="3" fill={on ? color : 'none'} stroke={color} strokeWidth="1" />
      </svg>
    )
  if (layer === 'aircraft')
    return (
      <svg {...common}>
        <path d="M7 1.5 11 12 7 9.6 3 12Z" fill={on ? color : 'none'} stroke={color} strokeWidth="1" strokeLinejoin="round" />
      </svg>
    )
  return (
    <svg {...common}>
      <circle cx="7" cy="7" r="5.5" fill="none" stroke={color} strokeWidth="1" opacity={on ? 1 : 0.6} />
      <circle cx="7" cy="7" r="2" fill={on ? color : 'none'} stroke={color} strokeWidth="1" />
    </svg>
  )
}

function KindMark({ kind }: { kind: EventKind }) {
  const color = KINDS[kind].color
  const common = { width: 16, height: 16, viewBox: '0 0 16 16', 'aria-hidden': true } as const
  if (kind === 'aircraft_emergency')
    return (
      <svg {...common}>
        <path d="M8 2 14.5 13.5h-13Z" fill={color} />
      </svg>
    )
  if (kind === 'rapid_descent')
    return (
      <svg {...common}>
        <path d="M3 3.5 8 8.5l5-5M3 8.5l5 5 5-5" fill="none" stroke={color} strokeWidth="1.6" />
      </svg>
    )
  if (kind === 'quake')
    return (
      <svg {...common}>
        <circle cx="8" cy="8" r="6.2" fill="none" stroke={color} strokeWidth="1" />
        <circle cx="8" cy="8" r="2.4" fill={color} />
      </svg>
    )
  return (
    <svg {...common}>
      <circle cx="5" cy="8" r="2.2" fill={color} />
      <circle cx="11.5" cy="8" r="2.2" fill="none" stroke={color} strokeWidth="1.2" />
    </svg>
  )
}

// --------------------------------------------------------------------------------------------
// Top bar
// --------------------------------------------------------------------------------------------

function TopBar({ now }: { now: number | null }) {
  const satellites = useAppStore((s) => s.catalog?.rows.length ?? null)
  const aircraft = useAppStore((s) => s.aircraft?.rows.length ?? null)
  const quakes = useAppStore((s) => s.quakes)
  const { militaryOnly } = useAircraftSource()
  const quakesToday =
    now === null ? null : quakes.filter((q) => now - Date.parse(q.time) <= 24 * 3600_000).length

  const counts: { layer: LayerId; value: number | null; label: string }[] = [
    { layer: 'satellites', value: satellites, label: 'satellites' },
    { layer: 'aircraft', value: aircraft, label: militaryOnly ? 'military aircraft' : 'aircraft' },
    { layer: 'quakes', value: quakesToday, label: 'earthquakes in 24 h' },
  ]

  return (
    <header className="vt-top flex flex-wrap items-start justify-between gap-x-8 gap-y-2 px-4 pt-3 pb-6 md:px-6 md:pt-5">
      <div className="max-w-[30rem]">
        <h1 className="text-[22px] leading-none font-light tracking-[0.34em] uppercase md:text-[26px]">
          Vantage
        </h1>
        <p className="mt-2 text-[13px] leading-snug text-[var(--vt-ink-2)] md:text-[14px]">
          Every active satellite, {militaryOnly ? 'military aircraft in flight' : 'the aircraft in the air'}{' '}
          and the past day&rsquo;s earthquakes, where they are right now. Unusual events are flagged
          as they happen. Drag to turn, scroll to zoom, click anything.
        </p>
      </div>
      <dl className="flex gap-5 md:gap-8">
        {counts.map((c) => (
          <div key={c.layer} className="flex flex-col-reverse">
            <dt className="text-[11px] text-[var(--vt-ink-2)] md:text-[12px]">{c.label}</dt>
            <dd
              className="text-[20px] leading-tight font-light md:text-[28px]"
              style={{ color: LAYER_COLORS[c.layer] }}
            >
              {c.value === null ? '–' : number.format(c.value)}
            </dd>
          </div>
        ))}
      </dl>
    </header>
  )
}

// --------------------------------------------------------------------------------------------
// Layers and "Above me"
// --------------------------------------------------------------------------------------------

type Locating = 'idle' | 'asking' | 'refused' | 'failed' | 'unsupported'

function AboveList({ title, items, onPick }: { title: string; items: AboveItem[]; onPick: (i: AboveItem) => void }) {
  return (
    <div className="mt-3">
      <h3 className="text-[12px] text-[var(--vt-ink-2)]">
        {title} ({items.length})
      </h3>
      {items.length === 0 ? (
        <p className="mt-1 text-[13px] text-[var(--vt-ink-3)]">None right now.</p>
      ) : (
        <ul className="vt-scroll mt-1 max-h-[9.5rem]">
          {items.map((item) => (
            <li key={item.id}>
              <button
                type="button"
                onClick={() => onPick(item)}
                className="vt-row flex w-full items-baseline justify-between gap-3 px-1 py-[3px] text-left"
              >
                <span className="min-w-0">
                  <span className="block truncate text-[13px]">{item.label}</span>
                  <span className="block truncate text-[12px] text-[var(--vt-ink-3)]">{item.detail}</span>
                </span>
                <span className="shrink-0 text-[12px] text-[var(--vt-ink-2)]">
                  {number.format(Math.round(item.distanceKm))} km
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

function LayersPanel({ className }: { className: string }) {
  const visible = useAppStore((s) => s.visible)
  const toggleLayer = useAppStore((s) => s.toggleLayer)
  const observer = useAppStore((s) => s.observer)
  const setObserver = useAppStore((s) => s.setObserver)
  const flyTo = useAppStore((s) => s.flyTo)
  const select = useAppStore((s) => s.select)
  const aboveSatellites = useAppStore((s) => s.aboveSatellites)
  const aboveAircraft = useAppStore((s) => s.aboveAircraft)
  const [locating, setLocating] = useState<Locating>('idle')
  const { militaryOnly } = useAircraftSource()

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

  function clear() {
    setObserver(null)
    setLocating('idle')
  }

  return (
    <section aria-label="Layers" className={`vt-panel vt-scroll px-4 py-3 ${className}`}>
      <h2 className="text-[13px] font-normal text-[var(--vt-ink-2)]">Layers</h2>
      <ul className="mt-1">
        {LAYERS.map((layer) => {
          const on = visible[layer.id]
          return (
            <li key={layer.id}>
              <button
                type="button"
                role="switch"
                aria-checked={on}
                onClick={() => toggleLayer(layer.id)}
                className="vt-row -mx-1 flex w-[calc(100%+0.5rem)] items-center gap-3 px-1 py-[6px] text-left"
              >
                <LayerMark layer={layer.id} on={on} />
                <span className={`min-w-0 flex-1 ${on ? '' : 'opacity-45'}`}>
                  <span className="block text-[15px] leading-tight">{layer.name}</span>
                  <span className="block text-[12px] text-[var(--vt-ink-3)]">
                    {layer.id === 'aircraft' && militaryOnly ? `Military only. ${layer.how}` : layer.how}
                  </span>
                </span>
                <span className="text-[12px] text-[var(--vt-ink-2)]">{on ? 'Shown' : 'Hidden'}</span>
              </button>
            </li>
          )
        })}
      </ul>

      <div className="mt-3 border-t border-[var(--vt-line)] pt-3">
        {observer === null ? (
          <>
            <button
              type="button"
              onClick={locate}
              disabled={locating === 'asking'}
              className="w-full border border-[rgba(233,238,244,0.34)] px-3 py-[7px] text-[14px] font-normal hover:bg-[rgba(233,238,244,0.08)] disabled:opacity-60"
            >
              {locating === 'asking' ? 'Waiting for your browser…' : 'Show what is above me'}
            </button>
            {locating === 'idle' && (
              <p className="mt-2 text-[12px] leading-snug text-[var(--vt-ink-3)]">
                Asks your browser for your location. It is used in this tab only and never sent to
                us.
              </p>
            )}
            {locating === 'refused' && (
              <p className="mt-2 text-[12px] leading-snug text-[var(--vt-ink-2)]">
                Your browser did not share a location, so there is nothing to list. Everything else
                works without it. To try again, allow location for this site in the address bar,
                then press the button.
              </p>
            )}
            {locating === 'failed' && (
              <p className="mt-2 text-[12px] leading-snug text-[var(--vt-ink-2)]">
                Your browser could not work out where you are. Press the button to try again.
              </p>
            )}
            {locating === 'unsupported' && (
              <p className="mt-2 text-[12px] leading-snug text-[var(--vt-ink-2)]">
                This browser cannot share a location, so &ldquo;above me&rdquo; is not available
                here.
              </p>
            )}
          </>
        ) : (
          <>
            <div className="flex items-baseline justify-between gap-3">
              <h2 className="text-[13px] font-normal text-[var(--vt-ink-2)]">
                Above {Math.abs(observer.lat).toFixed(1)}°{observer.lat >= 0 ? 'N' : 'S'},{' '}
                {Math.abs(observer.lon).toFixed(1)}°{observer.lon >= 0 ? 'E' : 'W'}
              </h2>
              <button type="button" onClick={clear} className="text-[12px] underline underline-offset-2">
                Clear my location
              </button>
            </div>
            <AboveList
              title="Satellites 10° or more above the horizon"
              items={aboveSatellites}
              onPick={(item) => select(item.selection)}
            />
            <AboveList
              title="Aircraft within 100 km"
              items={aboveAircraft}
              onPick={(item) => select(item.selection)}
            />
          </>
        )}
      </div>
    </section>
  )
}

// --------------------------------------------------------------------------------------------
// Live events
// --------------------------------------------------------------------------------------------

function EventsPanel({ className, now }: { className: string; now: number | null }) {
  const events = useAppStore((s) => s.events)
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

  return (
    <section aria-label="Live events" className={`vt-panel flex min-h-0 flex-col ${className}`}>
      <div className="flex items-baseline justify-between gap-3 px-4 pt-3 pb-2">
        <h2 className="text-[13px] font-normal text-[var(--vt-ink-2)]">Live events</h2>
        <span className="text-[12px] text-[var(--vt-ink-3)]">spotted automatically, newest first</span>
      </div>
      {events.length === 0 ? (
        <p className="flex items-center gap-2 px-4 pb-4 text-[14px] text-[var(--vt-ink-2)]">
          <span className="vt-breathe inline-block h-[6px] w-[6px] rounded-full bg-[var(--vt-ink-2)]" />
          Watching. Nothing unusual right now.
        </p>
      ) : (
        <ul className="vt-scroll min-h-0 flex-1 pb-1">
          {events.map((event) => {
            const kind = KINDS[event.kind]
            return (
              <li key={event.id}>
                <button
                  type="button"
                  onClick={() => open(event)}
                  title="Fly to this event"
                  className={`vt-row flex w-full gap-3 border-l-2 py-2 pr-4 pl-[14px] text-left ${
                    fresh.has(event.id) ? 'vt-fresh' : ''
                  }`}
                  style={{
                    borderLeftColor: kind.alert ? kind.color : 'transparent',
                    ['--vt-kind' as string]: kind.color,
                  }}
                >
                  <span className="mt-[3px] shrink-0">
                    <KindMark kind={event.kind} />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-baseline justify-between gap-3">
                      <span
                        className={`text-[12px] ${kind.alert ? 'font-medium' : 'font-normal'}`}
                        style={{ color: kind.color }}
                      >
                        {kind.label}
                      </span>
                      <span className="shrink-0 text-[12px] text-[var(--vt-ink-3)]">
                        {now === null ? '' : `${span(now - Date.parse(event.at))} ago`}
                      </span>
                    </span>
                    <span className="block text-[14px] leading-snug font-normal">{event.title}</span>
                    {event.detail && (
                      <span className="block text-[13px] leading-snug text-[var(--vt-ink-2)]">
                        {event.detail}
                      </span>
                    )}
                  </span>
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

function DetailCard({ className }: { className: string }) {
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
  const color = LAYER_COLORS[what.layer]

  return (
    <section
      aria-label={`${what.name} details`}
      className={`vt-panel vt-scroll px-4 py-3 ${className}`}
      style={{ borderTopColor: color }}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-[12px] font-normal" style={{ color }}>
            {what.name}
          </p>
          <h2 className="text-[19px] leading-tight font-normal break-words">
            {detail ? detail.title : selectionName(selection)}
          </h2>
          {!detail && <p className="mt-1 text-[13px] text-[var(--vt-ink-2)]">Reading its details…</p>}
          {detail?.subtitle && (
            <p className="mt-[2px] text-[13px] text-[var(--vt-ink-2)]">{detail.subtitle}</p>
          )}
        </div>
        <button
          type="button"
          onClick={() => select(null)}
          aria-label="Close details"
          className="-mt-1 -mr-2 shrink-0 px-2 py-1 text-[13px] text-[var(--vt-ink-2)] hover:text-[var(--vt-ink)]"
        >
          Close
        </button>
      </div>

      {detail && (
        <>
          {detail.rows.length > 0 && (
            <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-5 gap-y-[5px] text-[14px]">
              {detail.rows.map((row) => (
                <div key={row.label} className="contents">
                  <dt className="text-[var(--vt-ink-2)]">{row.label}</dt>
                  <dd className="text-right font-normal break-words">{row.value}</dd>
                </div>
              ))}
            </dl>
          )}
          {detail.note && (
            <p className="mt-3 text-[12px] leading-snug text-[var(--vt-ink-3)]">{detail.note}</p>
          )}
          {detail.link && (
            <a
              href={detail.link.href}
              target="_blank"
              rel="noopener noreferrer"
              className="mt-3 inline-block text-[13px] underline underline-offset-2"
            >
              {detail.link.label}
            </a>
          )}
        </>
      )}
    </section>
  )
}

// --------------------------------------------------------------------------------------------
// Status strip: how old each layer's data is, honestly
// --------------------------------------------------------------------------------------------

function layerStatus(status: FeedStatus, now: number | null) {
  const updated = status.updatedAt === null ? null : Date.parse(status.updatedAt)
  if (updated === null || Number.isNaN(updated)) {
    // Nothing received yet. Only call it a failure if the server said so.
    return { stale: status.note !== null, fill: 0, text: status.note ?? 'waiting for data', more: '' }
  }
  if (now === null) return { stale: false, fill: 0, text: '', more: '' }
  const age = Math.max(0, now - updated)
  const tooOld = age > STALE_AFTER_MS[status.layer]
  const stale = tooOld || !status.ok
  let text =
    status.layer === 'satellites'
      ? `positions computed live, orbit data ${span(age)} old`
      : `${span(age)} old`
  if (stale) {
    const reason = !status.ok && status.note ? status.note : 'no fresh update is arriving'
    text += ` · stale: ${reason}`
    if (status.layer === 'aircraft') text += ' · marks are held still'
    if (status.layer === 'satellites') text += ' · positions drift as orbit data ages'
  }
  // The source's own description of what it carries; shown where there is room for it.
  const more = !stale && status.note ? status.note : ''
  return { stale, fill: Math.min(1, age / STALE_AFTER_MS[status.layer]), text, more }
}

function StatusStrip({ now }: { now: number | null }) {
  const feed = useAppStore((s) => s.feed)
  const watchers = useAppStore((s) => s.watchers)
  const { credit } = useAircraftSource()

  return (
    <footer
      className="vt-panel flex flex-wrap items-center gap-x-6 gap-y-1 px-4 py-2 text-[12px] md:px-6"
      style={{ borderBottom: 'none' }}
    >
      {LAYERS.map((layer) => {
        const status = layerStatus(feed[layer.id], now)
        const color = status.stale ? LAYER_COLORS.alert : LAYER_COLORS[layer.id]
        return (
          <span
            key={layer.id}
            className="flex w-full items-baseline gap-2 sm:w-auto sm:items-center"
            title={status.more || status.text}
          >
            {/* The line fills as the data ages towards the point where it counts as stale. */}
            <span className="relative hidden h-px w-9 bg-[rgba(233,238,244,0.2)] sm:block" aria-hidden>
              <span
                className="absolute top-[-1px] left-0 h-[3px]"
                style={{ width: `${Math.max(6, status.fill * 100)}%`, background: color }}
              />
            </span>
            <span style={{ color }}>{layer.name}</span>
            <span className={status.stale ? 'text-[var(--vt-ink)]' : 'text-[var(--vt-ink-2)]'}>
              {status.text}
              {status.more && <span className="hidden text-[var(--vt-ink-3)] 2xl:inline"> · {status.more}</span>}
            </span>
          </span>
        )
      })}
      <span className="flex items-center gap-x-5 gap-y-1 text-[var(--vt-ink-2)] md:ml-auto">
        {watchers > 0 && <span>{number.format(watchers)} watching now</span>}
        <span className="hidden text-[var(--vt-ink-3)] lg:inline">
          Data: {credit}, CelesTrak, USGS
        </span>
        <Link href="/about" className="text-[var(--vt-ink)] underline underline-offset-2">
          How it works
        </Link>
      </span>
    </footer>
  )
}

// --------------------------------------------------------------------------------------------

export default function Hud() {
  const now = useNow()
  const eventCount = useAppStore((s) => s.events.length)
  // On a phone the two side panels start closed so the globe is visible; one opens at a time.
  const [phonePanel, setPhonePanel] = useState<'layers' | 'events' | null>(null)
  const tab = (panel: 'layers' | 'events', label: string) => (
    <button
      type="button"
      aria-expanded={phonePanel === panel}
      onClick={() => setPhonePanel(phonePanel === panel ? null : panel)}
      className={`vt-panel px-3 py-[6px] text-[13px] ${phonePanel === panel ? 'font-normal' : 'text-[var(--vt-ink-2)]'}`}
    >
      {label}
    </button>
  )

  return (
    <div className={`vt ${jost.className} pointer-events-none fixed inset-0 z-10 flex flex-col`}>
      <TopBar now={now} />

      <div className="-mt-3 flex gap-2 px-4 md:hidden">
        {tab('layers', 'Layers')}
        {tab('events', eventCount > 0 ? `Live events (${eventCount})` : 'Live events')}
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-3 px-4 py-3 md:grid md:grid-cols-[minmax(0,300px)_1fr_minmax(0,340px)] md:grid-rows-[minmax(0,1fr)_auto] md:px-6 md:pt-0 md:pb-4">
        <LayersPanel
          className={`max-h-[42vh] md:col-start-1 md:row-span-2 md:row-start-1 md:block md:max-h-full md:self-start ${
            phonePanel === 'layers' ? 'block' : 'hidden'
          }`}
        />
        <EventsPanel
          now={now}
          className={`max-h-[42vh] md:col-start-3 md:row-span-2 md:row-start-1 md:flex md:max-h-full md:self-start ${
            phonePanel === 'events' ? 'flex' : 'hidden'
          }`}
        />
        {/* Beside the layers panel, not under it, so "above me" lists and a card fit together. */}
        <DetailCard className="mt-auto max-h-[40vh] md:col-start-2 md:row-start-2 md:mt-0 md:max-h-[60vh] md:w-[320px] md:justify-self-start" />
      </div>

      <StatusStrip now={now} />
    </div>
  )
}
