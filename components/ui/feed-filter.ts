// Keeps the "Spotted automatically" feed varied. Thousands of satellites of one fleet pass each
// other all day, so those rows used to crowd out everything else. A pass is listed only when
// it is unusually tight or involves two different operators, at most one per minute, and never
// two in a row.
// Alerts and earthquakes are never dropped.
import type { FeedEvent } from '@/lib/types'

const TIGHT_KM = 5
const ONE_PASS_PER_MS = 60_000

/** "STARLINK-1234" and "STARLINK-31007" share an operator; "COSMOS 2251" and "IRIDIUM 33" do not. */
function firstWord(name: string): string {
  return (/[\p{L}\p{N}]+/u.exec(name)?.[0] ?? '').toUpperCase()
}

function passWorthListing(event: FeedEvent): boolean {
  const km = Number(/(\d+(?:\.\d+)?)\s?km apart/.exec(event.detail)?.[1])
  if (Number.isFinite(km) && km < TIGHT_KM) return true
  const names = /^[^:]*:\s*(.+) and (.+)$/.exec(event.title)
  if (!names) return false
  const a = firstWord(names[1])
  const b = firstWord(names[2])
  return a !== '' && b !== '' && a !== b
}

/** `events` is newest first, as the store holds it; the result keeps that order. */
export function variedFeed(events: FeedEvent[]): FeedEvent[] {
  // Oldest first, so the pass kept for each minute is the first one seen and never changes.
  const minutes = new Set<number>()
  const kept = new Set<string>()
  for (let i = events.length - 1; i >= 0; i--) {
    const event = events[i]
    if (event.kind !== 'close_pass' || !passWorthListing(event)) continue
    const minute = Math.floor(Date.parse(event.at) / ONE_PASS_PER_MS)
    if (minutes.has(minute)) continue
    minutes.add(minute)
    kept.add(event.id)
  }
  // Never two pass rows in a row: of a run of passes only the newest is shown, so a page left
  // open does not slowly fill with them again.
  const shown: FeedEvent[] = []
  for (const event of events) {
    if (event.kind === 'close_pass') {
      if (!kept.has(event.id)) continue
      if (shown.length > 0 && shown[shown.length - 1].kind === 'close_pass') continue
    }
    shown.push(event)
  }
  return shown
}
