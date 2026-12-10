# Live Earth tracker — design

Date: 2026-12-10. Status: draft for approval. Working name "Vantage"; change freely.

## Intent and why

A hackathon entry, built in a 90-minute window. The rules: start a new public repository today,
push code regularly rather than at the end, and build anything that uses Supabase. Submission is
the GitHub repository plus a link to the running app, so whoever assesses it opens the link on
their own, with no presenter, and reads the repository.

Zain asked for "something really technical and really good" that "tracks something in real
time". Shown four things to track, he picked aircraft with automatic incident spotting and
satellites overhead, "or more, that type of thing", and then said "this is a really good idea,
let's do it" to combining them.

So: one 3D globe showing real things moving around the Earth right now, with the app noticing
unusual events by itself.

Everything marked **(my call)** was decided by Claude, not by him. He has said "whatever you
think is best" about how things get built.

## Goals

- Opening the link shows, within a few seconds and with no sign-in: every active satellite in
  its real position, thousands of aircraft, and recent earthquakes, all moving or pulsing live.
- The app spots events itself and lists them in a live feed: aircraft emergencies, rapid
  descents, satellites passing close to each other, and significant earthquakes.
- Clicking anything explains it: what it is, which way it is heading, and its path. For
  aircraft that means heading and recent trail only; destination and route are out of scope
  (the feed does not carry them).
- "Above me": with location permission, what is overhead right now.
- Supabase is the whole backend: scheduled data collection, storage, event detection for
  aircraft, and live push to every open browser.
- The numbers on screen are honest: each layer shows how fresh its data is, and positions
  estimated between updates are described as estimates.

## Non-goals

- Ships, weather, rocket launches, wildfires. Possible later layers, not in the 90 minutes.
- A time slider to replay the past. Stretch only, after everything else works.
- Accounts, saved places, notifications by email or phone.
- A layout tuned for phones. It must not break on a phone, but it is designed for a laptop.

## Anti-goals (failure even if it "works")

- A blank or frozen globe when someone opens the link days later. Collection must keep running
  unattended, and if a feed stops, the layer says so instead of faking movement.
- Invented data. Nothing is simulated or padded to look busier.
- Looking like a copy of an existing flight or satellite tracker. It needs its own visual
  identity.
- Breaking a data provider's rules. Each has limits (below); exceeding them gets the server's
  address blocked and the layer dies.

## Constraints

- 90 minutes, with no new features after minute 70.
- Backend exists: Supabase cloud project `hackathon` (`tnehmvpwambdjhxnvpkx`), linked from this
  folder. No Docker, so no local database; schema goes up with `npm run db:push`, types refresh
  with `npm run db:types`. `lib/supabase.js` and `lib/supabase-admin.js` exist and are tested.
  The starter `profiles` and `items` tables are unused here and can stay.
- Free plans throughout (Supabase, Vercel, data feeds).
- Node 20 locally.
- The repository is public: no secret may be committed. `.env.local` is ignored already.
- Data feeds, as checked on 2026-12-10:

| Feed | What it gives | Limit that shapes the design |
| --- | --- | --- |
| OpenSky Network `/api/states/all` | About 11,000 aircraft worldwide in one call: id, callsign, position, altitude, speed, heading, climb rate, emergency code | Browsers are blocked from calling it directly, so the server must. Without an account: about one worldwide call every 15 minutes. With a free account: 4,000 credits a day, enough for one every 90 seconds |
| CelesTrak `gp.php?GROUP=active&FORMAT=json` | Orbital elements for every active satellite | One download per data update (every 2 hours). Repeats return an error, and repeated errors get the address blocked. No account needed. Must use JSON, not the older TLE text format, which no longer covers new satellites |
| USGS `all_day.geojson` | Every earthquake in the past day | Updated every minute, no stated limit |

## Known risks and the agreed fallbacks (my calls)

The feed checks on 2026-12-10 were made from the laptop, not from Supabase's servers. Server
addresses are shared with other customers and OpenSky has a history of refusing cloud
providers, so the first job of the data lane is to prove the server functions can reach each
feed. Decide by minute 20; do not keep trying past that.

- **OpenSky refused from a Supabase server function:** move only the fetch to a route in the
  Next.js app on Vercel, still started by the same database schedule and still writing through
  `ingest_aircraft`. If Vercel is refused too, switch the aircraft layer to adsb.lol's
  worldwide military-aircraft call (about 370 aircraft, 500 calls a day without a key, so one
  every 3 minutes) and describe the layer honestly as "military aircraft".
- **CelesTrak refused from a server function:** seed `satellite_catalog` from the laptop and
  keep a `npm run` script to refresh it by hand. Orbital elements stay accurate enough for
  several days.
- **CelesTrak allows one download per two hours per address:** make that one download from the
  laptop at the start of the build, save it as `supabase/seed/satellites.json`, and use that
  file both to seed the table and as the fixture for the satellite lane. Never fetch it in a
  loop or a test.
- **No OpenSky credentials at the start of the build:** build everything for the 90-second
  schedule anyway and read the credentials from secrets, so the layer comes alive when they are
  added. Until then the aircraft layer shows its age and is marked stale; nothing is faked.

## Approaches considered

1. **Server collects, browser computes (chosen, my call).** Supabase collects aircraft and
   earthquakes on a schedule and stores orbital elements. Each browser works out satellite
   positions itself from those elements many times a second, and moves aircraft smoothly
   between snapshots using their speed and heading. Stays inside every feed limit, and the
   heavy maths costs nothing on the server.
2. **Browser fetches everything directly.** No backend work, but OpenSky blocks browsers, the
   limits would apply per visitor, and Supabase would be decoration. Rejected.
3. **Server computes everything and streams positions.** Fourteen thousand satellite positions
   a second through a free-plan database is wasteful and would hit limits. Rejected.

Trade-off accepted: aircraft positions are up to 90 seconds old and estimated in between. The
screen says so.

## What gets built

### The page

One page, `/`, full-screen globe. `/about` explains how it works and credits the data sources.

```
┌──────────────────────────────────────────────────────────────────────────┐
│ VANTAGE                                   14,212 sats · 10,018 aircraft  │
│ ┌────────────┐                                          ┌───────────────┐│
│ │ Layers     │                                          │ LIVE EVENTS   ││
│ │ ☑ Satellites│             .  ·   .                    │ ▸ 7700 UAL231 ││
│ │ ☑ Aircraft │          ·  (  globe  )  ·               │   emergency   ││
│ │ ☑ Quakes   │             ·   .  ·                     │ ▸ M5.1 Chile  ││
│ │ [Above me] │                                          │ ▸ Close pass  ││
│ └────────────┘                                          │   4.2 km      ││
│                                                         └───────────────┘│
│ Satellites: computed live · Aircraft: 40 s old · Quakes: 20 s old · 3 👁 │
└──────────────────────────────────────────────────────────────────────────┘
```

- **Globe:** dark Earth, satellites as points at their true height (so the low-orbit shell and
  the distant ring of geostationary satellites are visible), aircraft as small heading-aligned
  marks near the surface, earthquakes as rings sized by magnitude that pulse when new.
- **Layers panel:** switch each layer on and off; "Above me".
- **Live events:** newest first; clicking one flies the camera to it.
- **Status strip:** how old each layer's data is, and how many people are watching.
- **Detail card:** opens when something is clicked.
  - Satellite: name, owner or group if known, height, speed, and its orbit drawn as a line.
  - Aircraft: callsign, height, speed, climb rate, emergency code, and its trail over the past
    hour.
  - Earthquake: magnitude, place, depth, time, link to the USGS page.

### Event detection

| Event | Where it is detected | Rule (my call, builder may tune) |
| --- | --- | --- |
| Aircraft emergency | Database, on each aircraft snapshot | Emergency code 7500, 7600 or 7700 |
| Rapid descent | Database, on each aircraft snapshot | Above 3,000 m and sinking faster than 30 m/s |
| Significant earthquake | Database, on each earthquake update | Magnitude 4.5 or more |
| Satellite close pass | Each browser | Two satellites within 10 km of each other right now, ignoring pairs that fly together permanently (same launch, such as space-station modules) |

Database events go in an `events` table, once each (a key such as `emergency:<aircraft id>:<day>`
prevents repeats), and are pushed live to every browser. Close passes are worked out in the
browser from the same orbital data, so every visitor sees the same ones; they are merged into
the feed on screen and not written to the database, because browsers get no write access.

### Supabase side

Tables (public schema, readable by anyone, writable only by the server):

- `aircraft_snapshots` — one row per collection: `taken_at`, `aircraft_count`, and a compact
  JSON array of airborne aircraft. Keep the latest three. This is what browsers fetch.
- `aircraft_positions` — one row per aircraft per snapshot (`icao24`, `taken_at`, position,
  altitude, speed, heading, climb rate, emergency code, callsign), indexed by aircraft and
  time. Keep one hour. This is what trails are read from.
- `satellite_catalog` — one row: `fetched_at` and the orbital elements as JSON.
- `quakes` — one row per earthquake, keyed by the USGS id. Keep two days.
- `events` — `kind`, `title`, `detail`, position, `ref` (aircraft or earthquake id),
  `happened_at`, and a unique `dedupe_key`.
- `feed_status` — one row per layer: `updated_at`, `item_count`, `ok`, `note`. Browsers watch
  this for changes instead of receiving the large snapshots through the live channel.

Database functions (server only): `ingest_aircraft(jsonb)` writes the snapshot, the per-aircraft
rows and any aircraft events in one transaction and prunes old rows; `ingest_quakes(jsonb)`
upserts earthquakes and adds events; `store_satellites(jsonb)` replaces the catalog. A public
read function `aircraft_trail(icao24)` returns one aircraft's past hour.

Server functions (Supabase Edge Functions), each started by a schedule inside the database
(`pg_cron` calling `pg_net`):

| Function | Schedule | Does |
| --- | --- | --- |
| `ingest-aircraft` | ticks every 30 seconds, fetches only if 90 seconds have passed since the last snapshot | Calls OpenSky with the account credentials, drops aircraft on the ground, calls `ingest_aircraft`. The database schedule cannot express 90 seconds directly, and fetching every minute would exceed the daily allowance |
| `ingest-quakes` | every minute | Fetches the USGS past-day feed, calls `ingest_quakes` |
| `ingest-satellites` | every 3 hours | Fetches CelesTrak once, calls `store_satellites`. On any error it stops and records the failure in `feed_status`; it never retries |

Live push: changes to `events` and `feed_status`. Presence on one channel for the watcher count.

Secrets (OpenSky credentials, the Supabase secret key) live in Supabase function secrets and
`.env.local`, never in the repository.

### Browser side

- On load: fetch the satellite catalog, the latest aircraft snapshot, today's earthquakes and
  recent events; then subscribe to `events` and `feed_status`. When `feed_status` says a layer
  has new data, fetch it.
- Satellites: positions are calculated from the orbital elements with the standard orbit model
  (SGP4, via the `satellite.js` library) in a background worker about once a second, and moved
  smoothly in between. The close-pass search runs in the same worker every few seconds using a
  grid so it does not compare every pair.
- Aircraft: between snapshots each one is advanced along its heading at its reported speed and
  climb rate. After five minutes without a new snapshot they stop moving and the status strip
  shows the layer as stale.
- "Above me": satellites above the visitor's horizon and aircraft within 100 km, listed
  nearest first and highlighted on the globe.

## How it gets made (all my calls)

- Next.js (App Router) with Tailwind, in this folder, deployed to Vercel.
- Globe drawn with three.js (the `globe.gl` wrapper is fine if it speeds things up), with
  satellites and aircraft as single batched point clouds so tens of thousands of objects stay
  smooth.
- `@supabase/supabase-js` in the browser with the publishable key; no sign-in.
- Look: near-black background, thin light type, one colour per layer, restrained. Own identity,
  not a copy of an existing tracker.
- Commits are small and pushed after each working piece, with messages that say what changed.
- The README is part of the product: what it is, a screenshot, how the data flows (diagram),
  which Supabase features do what, the data sources and their terms, and the accuracy check
  below.

## Checks before calling it done

- **Satellite accuracy, as a number for the README:** the app's position for the International
  Space Station compared with an independent live source at the same moment; report the
  difference in kilometres.
- A script against the live project: after `ingest-aircraft` runs there is a new snapshot with
  more than 3,000 aircraft and `feed_status` is updated; running it twice does not duplicate
  events; an emergency code in test input produces exactly one event; a visitor can read every
  table and cannot write to any; `aircraft_trail` returns rows in time order.
- By hand on the deployed link in a fresh browser window: all three layers appear within five
  seconds; an aircraft's mark keeps moving between snapshots and does not jump far when the next
  one arrives; a new event row appears in the feed without a refresh; clicking each kind of
  object opens the right card; switching a layer off removes it.
- With the laptop's network off for a moment: the status strip marks layers as stale.

## Time and team

| Minutes | Work |
| --- | --- |
| 0–5 | Create the public repository, push the backend starter. |
| 5–20 | Lead: create the Next.js app, first deploy, write the shared pieces, hand out lanes. |
| 20–70 | Four agents in parallel, each owning its own files. Lead merges and pushes. |
| 70–80 | Lead only: polish, README, screenshot. |
| 80–90 | Freeze. Final deploy, run the checks on the live link, submit. |

Lanes:

1. **Data pipeline** — tables, database functions, the three server functions, schedules,
   secrets, types, and the check script. Owns `supabase/` and `scripts/`.
2. **Globe and satellites** — the globe itself, the satellite worker, orbit lines, close-pass
   detection. Owns `components/globe/`, `lib/satellites/`, `workers/`.
3. **Aircraft and earthquakes** — both layers, movement between snapshots, trails, "Above me".
   Owns `lib/aircraft/`, `lib/quakes/`, `components/layers/`.
4. **Interface and write-up** — layers panel, events feed, status strip, detail card, `/about`,
   README. Owns `components/ui/`, `app/about/`, `README.md`.

Shared pieces written by the lead in minutes 5–20 so the lanes fit together: the data shapes
(TypeScript types for a satellite, an aircraft, an earthquake, an event), a small store that
holds live data and selection, and the interface a layer uses to add itself to the globe.

## Needed from Zain before the clock

- A free OpenSky Network account and its API client credentials. Without them aircraft update
  every 15 minutes instead of every 90 seconds.
- Being logged in to Vercel on this machine.

## Left to the builder

- Exact visual design, colours, type and animation.
- The compact format of the aircraft snapshot and the exact table columns.
- Whether to use `globe.gl` or plain three.js.
- Thresholds for rapid descent and close passes, and the grid size for the close-pass search.
- How "Above me" asks for and handles a refused location permission.
- What to cut first if time runs short: "Above me", then orbit lines, then trails.
