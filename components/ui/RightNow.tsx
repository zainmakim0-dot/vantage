'use client'

// "Right now": a handful of live records worked out from the data already in the browser.
// Every row is a real object on the globe; clicking it flies the camera there and selects it.
import { useMemo } from 'react'
import { useAppStore } from '@/lib/store'
import { useHighlights, ISS_NORAD_ID } from '@/lib/highlights'
import { LAYER_COLORS } from '@/lib/theme'
import { LayerIcon } from '@/lib/icons'
import type { AircraftRow, LayerId, Quake, Selection } from '@/lib/types'
import './right-now.css'

/** Readings past these are a broken sensor, not a record. */
const MAX_SPEED_KMH = 1300
const MAX_ALTITUDE_M = 20_000
const DAY_MS = 24 * 3600_000

const number = new Intl.NumberFormat('en-US')

function ago(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000))
  if (s < 90) return `${s} s ago`
  const min = Math.floor(s / 60)
  if (min < 90) return `${min} min ago`
  const h = Math.floor(min / 60)
  return min % 60 === 0 ? `${h} h ago` : `${h} h ${min % 60} min ago`
}

function latLon(lat: number, lon: number): string {
  return `${Math.abs(lat).toFixed(2)}° ${lat >= 0 ? 'N' : 'S'}, ${Math.abs(lon).toFixed(2)}° ${lon >= 0 ? 'E' : 'W'}`
}

/** The callsign, or the ICAO id when the callsign is blank or filler such as "@@@@@@@@". */
function aircraftName(row: AircraftRow): string {
  const callsign = (row[1] ?? '').trim()
  return /[\p{L}\p{N}]/u.test(callsign) ? callsign : row[0].toUpperCase()
}

function aircraftRecords(rows: AircraftRow[] | undefined): { fastest: AircraftRow | null; highest: AircraftRow | null } {
  let fastest: AircraftRow | null = null
  let highest: AircraftRow | null = null
  for (const row of rows ?? []) {
    if (!Number.isFinite(row[2]) || !Number.isFinite(row[3])) continue
    const kmh = row[5] === null ? NaN : row[5] * 3.6
    if (Number.isFinite(kmh) && kmh > 0 && kmh <= MAX_SPEED_KMH && (fastest === null || kmh > (fastest[5] as number) * 3.6)) fastest = row
    const alt = row[4] === null ? NaN : row[4]
    if (Number.isFinite(alt) && alt > 0 && alt <= MAX_ALTITUDE_M && (highest === null || alt > (highest[4] as number))) highest = row
  }
  return { fastest, highest }
}

function quakeRecords(quakes: Quake[], now: number | null): { strongest: Quake | null; latest: Quake | null } {
  let strongest: Quake | null = null
  let latest: Quake | null = null
  if (now === null) return { strongest, latest }
  for (const quake of quakes) {
    const at = Date.parse(quake.time)
    if (!Number.isFinite(at) || !Number.isFinite(quake.mag) || now - at > DAY_MS || at > now + 60_000) continue
    if (strongest === null || quake.mag > strongest.mag) strongest = quake
    if (latest === null || at > Date.parse(latest.time)) latest = quake
  }
  return { strongest, latest }
}

interface Record_ {
  id: string
  layer: LayerId
  label: string
  /** Shown after the label in quieter ink, e.g. how long ago. */
  when?: string
  name: string | null
  detail?: string
  figure: string | null
  unit: string
  unitBefore?: boolean
  /** Changes when a different object takes the record, so the row can mark the change. */
  holder: string
  target: { lat: number; lon: number; altKm: number; selection: Selection } | null
  tip: string
}

function sameSelection(a: Selection | null, b: Selection): boolean {
  if (a === null || a.kind !== b.kind) return false
  if (a.kind === 'satellite') return b.kind === 'satellite' && a.noradId === b.noradId
  if (a.kind === 'aircraft') return b.kind === 'aircraft' && a.icao24 === b.icao24
  return b.kind === 'quake' && a.id === b.id
}

export default function RightNow({ now }: { now: number | null }) {
  const iss = useHighlights((s) => s.iss)
  const lowest = useHighlights((s) => s.lowest)
  const aircraft = useAppStore((s) => s.aircraft)
  const quakes = useAppStore((s) => s.quakes)
  const selection = useAppStore((s) => s.selection)
  const flyTo = useAppStore((s) => s.flyTo)
  const select = useAppStore((s) => s.select)

  const { fastest, highest } = useMemo(() => aircraftRecords(aircraft?.rows), [aircraft])
  // Earthquakes drop out of "the past 24 hours" as time passes, so this follows the minute.
  const minute = now === null ? null : Math.floor(now / 60_000)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const { strongest, latest } = useMemo(() => quakeRecords(quakes, now), [quakes, minute])

  const records: Record_[] = [
    {
      id: 'iss',
      layer: 'satellites',
      label: 'International Space Station',
      name: iss ? latLon(iss.lat, iss.lon) : null,
      detail: iss ? `${number.format(Math.round((iss.speedKmS * 3600) / 10) * 10)} km/h` : undefined,
      figure: iss ? number.format(Math.round(iss.heightKm)) : null,
      unit: 'km',
      holder: 'iss',
      target: iss
        ? { lat: iss.lat, lon: iss.lon, altKm: iss.heightKm, selection: { kind: 'satellite', noradId: ISS_NORAD_ID } }
        : null,
      tip: 'Where the station is this second, its height and its speed, computed in your browser from its orbit.',
    },
    {
      id: 'fastest',
      layer: 'aircraft',
      label: 'Fastest aircraft',
      name: fastest ? aircraftName(fastest) : null,
      detail: fastest ? 'speed at its last report' : undefined,
      figure: fastest ? number.format(Math.round((fastest[5] as number) * 3.6)) : null,
      unit: 'km/h',
      holder: fastest ? fastest[0] : '',
      target: fastest
        ? {
            lat: fastest[3],
            lon: fastest[2],
            altKm: (fastest[4] ?? 0) / 1000,
            selection: { kind: 'aircraft', icao24: fastest[0] },
          }
        : null,
      tip: `The highest speed over the ground among the aircraft being tracked. Reports above ${number.format(MAX_SPEED_KMH)} km/h are treated as faulty and left out.`,
    },
    {
      id: 'highest',
      layer: 'aircraft',
      label: 'Highest aircraft',
      name: highest ? aircraftName(highest) : null,
      detail: highest ? 'altitude at its last report' : undefined,
      figure: highest ? number.format(Math.round(highest[4] as number)) : null,
      unit: 'm',
      holder: highest ? highest[0] : '',
      target: highest
        ? {
            lat: highest[3],
            lon: highest[2],
            altKm: (highest[4] as number) / 1000,
            selection: { kind: 'aircraft', icao24: highest[0] },
          }
        : null,
      tip: `The greatest altitude among the aircraft being tracked. Reports above ${number.format(MAX_ALTITUDE_M)} m are treated as faulty and left out.`,
    },
    {
      id: 'strongest',
      layer: 'quakes',
      label: 'Strongest earthquake, past 24 h',
      name: strongest ? strongest.place : null,
      detail: strongest && now !== null ? ago(now - Date.parse(strongest.time)) : undefined,
      figure: strongest ? strongest.mag.toFixed(1) : null,
      unit: 'M',
      unitBefore: true,
      holder: strongest ? strongest.id : '',
      target: strongest
        ? { lat: strongest.lat, lon: strongest.lon, altKm: 0, selection: { kind: 'quake', id: strongest.id } }
        : null,
      tip: 'The largest magnitude in the USGS list for the past 24 hours.',
    },
    {
      id: 'latest',
      layer: 'quakes',
      label: 'Latest earthquake',
      when: latest && now !== null ? ago(now - Date.parse(latest.time)) : undefined,
      name: latest ? latest.place : null,
      figure: latest ? latest.mag.toFixed(1) : null,
      unit: 'M',
      unitBefore: true,
      holder: latest ? latest.id : '',
      target: latest ? { lat: latest.lat, lon: latest.lon, altKm: 0, selection: { kind: 'quake', id: latest.id } } : null,
      tip: 'The most recent earthquake in the USGS list.',
    },
    {
      id: 'lowest',
      layer: 'satellites',
      label: 'Lowest satellite',
      name: lowest ? lowest.name : null,
      detail: lowest
        ? !lowest.circular
          ? 'at the low point of a stretched orbit'
          : lowest.sinking && lowest.heightKm < 250
            ? 'this low, air drag is pulling it back to Earth'
            : 'skimming the top of the air'
        : undefined,
      figure: lowest ? number.format(Math.round(lowest.heightKm)) : null,
      unit: 'km',
      holder: lowest ? String(lowest.noradId) : '',
      target: lowest
        ? {
            lat: lowest.lat,
            lon: lowest.lon,
            altKm: lowest.heightKm,
            selection: { kind: 'satellite', noradId: lowest.noradId },
          }
        : null,
      tip: 'The satellite with the least height this second. A satellite this low meets enough air to lose height on every lap.',
    },
  ]

  return (
    <section aria-label="Right now" className="vt-rn">
      <div className="vt-events-head">
        <h2>
          <i className="vt-rn-live vt-breathe" aria-hidden />
          Right now
        </h2>
        <p>click one to fly there</p>
      </div>
      <ul className="vt-rn-list">
        {records.map((record) => {
          const target = record.target
          const waiting = target === null
          return (
            <li key={record.id}>
              <button
                type="button"
                className="vt-rn-row"
                disabled={waiting}
                data-current={target !== null && sameSelection(selection, target.selection)}
                title={record.tip}
                style={{ ['--vt-kind' as string]: LAYER_COLORS[record.layer] }}
                onClick={() => {
                  if (!target) return
                  flyTo(target.lat, target.lon, target.altKm)
                  select(target.selection)
                }}
              >
                <span className="vt-rn-mark">
                  <LayerIcon layer={record.layer} size={16} />
                </span>
                <span className="vt-rn-text">
                  <span className="vt-rn-label">
                    {record.label}
                    {record.when && <span className="vt-rn-when vt-semi"> · {record.when}</span>}
                  </span>
                  <span className="vt-rn-line" key={record.holder}>
                    {waiting ? (
                      <span className="vt-rn-detail vt-semi">{now === null || record.layer !== 'quakes' ? 'waiting for data' : 'none in the list'}</span>
                    ) : (
                      <>
                        <b>{record.name}</b>
                        {record.detail && <span className="vt-rn-detail vt-semi"> · {record.detail}</span>}
                      </>
                    )}
                  </span>
                </span>
                <span className={`vt-rn-figure vt-narrow ${waiting ? 'vt-breathe' : ''}`}>
                  {record.figure === null ? (
                    '–'
                  ) : (
                    <>
                      {record.unitBefore && <small>{record.unit}</small>}
                      {record.figure}
                      {!record.unitBefore && <small>{record.unit}</small>}
                    </>
                  )}
                </span>
              </button>
            </li>
          )
        })}
      </ul>
    </section>
  )
}
