# Vantage

Vantage is one 3D globe showing real things around the Earth right now: every active satellite
at its true height, aircraft in flight over 30 of the world's busy airspaces, and the past
day's earthquakes. It watches that data itself and lists unusual events as they happen:
aircraft emergencies, rapid descents, satellites passing close to each other, and significant
earthquakes.

**Live: https://vantage-sage-mu.vercel.app** (no sign-in; open it and drag the globe)

![Vantage: the globe with satellites, aircraft, earthquakes and the live events feed](docs/screenshot.png)

Supabase is the backend: it collects the data on a schedule, stores it, detects events
and pushes them to every open browser. (One download, the daily satellite catalogue, is
started by Vercel, because CelesTrak refuses Supabase's servers.) Nothing on screen is
simulated or padded. Each layer shows how old its data is, and when a feed stops, the layer
says so instead of faking movement.

## What you can do

- Turn each layer on and off.
- Click a satellite, an aircraft or an earthquake to see what it is. A satellite shows its
  orbit as a line; an aircraft shows its trail over the past hour.
- Click an event in the feed to fly to it.
- Press "Show what is above me" to list the satellites overhead and the aircraft within 100 km.
  Your location stays in the browser tab.
- Read [how it works](https://vantage-sage-mu.vercel.app/about) in plain words.

## How it works

```mermaid
flowchart TB
  subgraph feeds["Public feeds"]
    AC["adsb.fi open data<br/>aircraft, 30 busy regions"]
    US["USGS<br/>past-day earthquakes"]
    CT["CelesTrak<br/>active satellites"]
  end

  subgraph supa["Supabase"]
    CRON["pg_cron + pg_net<br/>schedules, secret from Vault"]
    FA["Edge Function<br/>ingest-aircraft"]
    FQ["Edge Function<br/>ingest-quakes"]
    DB[("Postgres<br/>snapshots, positions, quakes,<br/>satellite catalogue, events, feed status")]
    RT["Realtime<br/>changes + presence"]
  end

  VC["Vercel Cron, once a day<br/>app/api/ingest-satellites"]

  subgraph browser["Each browser"]
    APP["Next.js page<br/>three.js globe"]
    WK["Web Worker<br/>satellite positions (SGP4)<br/>close-pass search"]
  end

  CRON -- "every 30 s" --> FA
  CRON -- "every minute" --> FQ
  AC --> FA
  US --> FQ
  CT --> VC
  FA -- "ingest_aircraft()" --> DB
  FQ -- "ingest_quakes()" --> DB
  VC -- "store_satellites()" --> DB
  DB -- "read-only queries" --> APP
  DB --> RT
  RT -- "new events, fresh-data notices, watcher count" --> APP
  APP <--> WK
```

The split is deliberate. The server does only what a browser cannot: call feeds that block
browsers, respect each provider's limits once for everybody, and keep collecting when nobody
is watching. The heavy maths runs in each browser, so it costs the server nothing:

- **Satellites.** The database holds one row with the orbital elements of every active
  satellite. A Web Worker runs the standard orbit model (SGP4, through `satellite.js`) once a
  second to turn them into positions.
- **Aircraft.** The browser fetches the newest snapshot and, between snapshots, moves each
  aircraft along its reported heading at its reported speed and climb rate. After five minutes
  without a new snapshot the marks are held still and the layer is marked stale.
- **Earthquakes.** Read from the database and drawn as rings sized by magnitude.

Browsers do not receive the large snapshots through the live channel. They watch the small
`feed_status` table, and when it says a layer has new data they fetch that layer.

Each layer has one icon, defined once in `lib/icons.tsx` and reused as inline SVG in the
legend, the detail card and the events feed, and as the outline of the markers on the globe.
Satellites far from the camera stay soft dots and switch to the icon once a point is about 5
pixels wide; earthquake rings take their proportions from the icon but keep a constant line
width on screen. The page loads no images, icons or fonts from any other origin: the Earth
images and the typeface are served with the app, and the only traffic to another address is
Supabase data and live push.

## What each Supabase feature does

| Supabase feature | What it does here |
| --- | --- |
| **Postgres tables** | `aircraft_snapshots` (the newest three collections, one compact JSON array each), `aircraft_positions` (one row per aircraft per snapshot, kept for an hour, for trails), `satellite_catalog` (one row of orbital elements), `quakes` (kept for two days), `events` (one row per detected event, with a unique key so nothing is listed twice), `feed_status` (per layer: when its data was collected, how many items, whether the last attempt worked) |
| **Database functions** | `ingest_aircraft`, `ingest_quakes` and `store_satellites` each store a delivery, detect events and delete old rows in one transaction. `claim_ingest` and `defer_ingest` make sure a provider is never called more often than it allows, even when ticks overlap or a call fails. `aircraft_trail` is the one function visitors may call: one aircraft's past hour, oldest first |
| **Row-level security** | On for every table. Visitors (the public key) can read the six data tables and write to none. The write functions can be run only by the server key. Rows created by the pipeline check are hidden from visitors by the `events` read policy, so a test can never put a fake emergency in someone's feed |
| **Edge Functions** | `ingest-aircraft` and `ingest-quakes` fetch a feed, tidy it and hand it to the database. `ingest-satellites` exists but is not scheduled: CelesTrak refuses Supabase's servers, so that download runs once a day from Vercel instead (see [limits](#limits)). Each one refuses callers that do not send a shared secret |
| **pg_cron + pg_net** | The database starts the functions itself: `ingest-aircraft` every 30 seconds (the function decides whether enough time has passed to fetch), `ingest-quakes` every minute, and an hourly job that trims the schedule's own log |
| **Vault** | Holds the shared secret the schedule sends to the functions. This repository is public, so the secret is in no file here; `scripts/set-cron-secret.mjs` puts it in Vault once |
| **Realtime: database changes** | New rows in `events` and any change to `feed_status` are pushed to every open page. A 30-second poll of those two small tables is the safety net if the live connection drops |
| **Realtime: presence** | Every open page joins one channel; the number of members is the "watching now" count |
| **Generated types** | `npm run db:types` writes `lib/database.types.ts` from the live schema |

The schema is in [`supabase/migrations/`](supabase/migrations), the functions in
[`supabase/functions/`](supabase/functions).

## How events are detected

| Event | Rule | Where it is checked | Listed |
| --- | --- | --- | --- |
| Aircraft emergency | Transponder code 7500 (unlawful interference), 7600 (radio failure) or 7700 (general emergency) | Database, on every aircraft snapshot | Once per aircraft per day (UTC) |
| Rapid descent | Higher than 3,000 m and sinking between 40 and 100 m/s in two snapshots in a row (no more than 4 minutes apart), with at least 1,500 m of height actually lost between them. Faster than 100 m/s is treated as a bad reading and ignored | Database, on every aircraft snapshot | Once per aircraft per 6-hour block (UTC) |
| Significant earthquake | Magnitude 4.5 or more | Database, on every earthquake update | Once per earthquake |
| Satellite close pass | Two satellites within 10 km of each other right now. Pairs from the same launch are ignored, and so are pairs moving at under 0.1 km/s relative to each other (docked, in formation, or sharing a slot) | Each browser, every 2 seconds, using a 10 km grid so it never compares every pair | Once per pair per hour; at most one new pass, the closest, every 20 seconds |

Aircraft and earthquake events are written to `events` and pushed to every browser. Close
passes are worked out in each browser from the same orbital data, so every visitor sees the
same ones; they are not stored, because browsers have no write access.

## Data sources, their limits, and how the app stays inside them

| Source | Used for | The provider's limit | What the app does |
| --- | --- | --- | --- |
| [adsb.fi](https://adsb.fi) open data, `/api/v3/lat/…/lon/…/dist/250` | **The aircraft source in use.** It has no worldwide call, so the function asks for a 250-nautical-mile circle around each of 30 busy airspaces | One request per second | One request every 1.1 seconds, 30 per sweep, one sweep per 85 seconds. A "slow down" answer stops the sweep at once and pauses collection for 5 minutes |
| [adsb.lol](https://www.adsb.lol) `/v2/mil` | Fallback, not in use: military aircraft worldwide (a few hundred) | 500 calls a day without a key | One call per 175 seconds (494 a day). A "slow down" answer pauses collection for 15 minutes |
| [OpenSky Network](https://opensky-network.org) `/api/states/all` | Built, not in use: every aircraft worldwide in one call | Browsers are blocked. Without an account, about one worldwide call per 15 minutes; with a free account, 4,000 credits a day at 4 per call | One call per 85 seconds with an account, per 15 minutes without. A "slow down" answer is obeyed for as long as OpenSky asks (2 minutes to 1 hour) |
| [CelesTrak](https://celestrak.org) `gp.php?GROUP=active&FORMAT=json` | Orbital elements for every active satellite | One download per data update (every 2 hours). Repeats are refused, and repeated refusals get the address blocked | One download a day, started by Vercel Cron (`vercel.json`, in the hour after 09:00 UTC). The attempt is recorded first, so a second call inside 2 h 5 min does nothing; a refused download is not retried; fewer than 10,000 satellites is treated as a bad download and the stored catalogue is kept. Never in a loop or a test. A copy is committed as `supabase/seed/satellites.json` and used as the test fixture |
| [USGS](https://earthquake.usgs.gov/earthquakes/feed/v1.0/geojson.php) `all_day.geojson` | Every earthquake in the past day | Updated once a minute; no stated limit | One call per minute |

Every fetch is recorded in the database *before* it is made, so overlapping ticks and failed
calls also wait out the full gap. Aircraft positions more than 60 seconds old at collection
time are dropped, because they are too old to move forward honestly.

**Which aircraft source is running: adsb.fi, 30 regions.** The app was designed around
OpenSky's single worldwide call. OpenSky refuses requests from cloud servers: it did not
answer Supabase's Edge Functions, and it did not answer a route built for it in the Next.js
app on Vercel either (`app/api/ingest-aircraft`, still in the repository, not the active
source). So the Edge Function sweeps adsb.fi's open data instead: 30 circles of 250 nautical
miles (463 km) over busy airspaces on every continent except Africa and Antarctica,
merged into one snapshot about every 90 seconds. That was about 5,600 aircraft when measured
on 2026-12-10; the number follows the time of day. Aircraft outside the circles, over oceans
and remote regions, are not shown.

A sweep takes about half a minute, so each aircraft is moved along its heading at its
reported speed from the moment it was last seen to one common moment for the snapshot (an
estimate of a few kilometres at most). If fewer than half the regions answer, the sweep counts
as failed and the layer says so. The source is one setting (`AIRCRAFT_SOURCE`); the line
under the aircraft count names the source of the last good update, and the layer is labelled
"military aircraft" if the fallback is ever switched on.

## Accuracy check

The app's position for the International Space Station was compared with an independent live
source. The difference was **0.21 km**.

How it was measured, once: the app's own orbit code and the same orbital elements as the live
catalogue were evaluated for the exact second of one reading from
[wheretheiss.at](https://wheretheiss.at) (2026-12-10 22:50:20 UTC, station at
419 km). The two positions were 0.21 km apart in three dimensions. The comparison ran the
app's code outside the browser. It is one reading, not a statistic. The card you see on screen
a few seconds later shows a different place, because the station moves 7.7 km every second.

Satellite positions are a model's output, not a measurement. With fresh orbital elements the
model is typically within a few kilometres; the error grows as the elements age, and the
line under the satellite count shows their age.

## Run it locally

You need Node 20 or newer and a Supabase project. There is no local database: everything
talks to the cloud project.

```bash
npm install
cp .env.example .env.local    # then fill it in from your Supabase project's API settings
```

Add one more line to `.env.local`: `INGEST_SECRET=` followed by a random string of 24
characters or more (`openssl rand -hex 32` makes one). It is the shared secret the database
schedule sends to the ingest functions.

To see the globe against a project that already has data, that is enough:

```bash
npm run dev                   # http://localhost:3000
```

To build the backend in your own project:

```bash
npm run db:push               # create the tables, functions, policies and schedules
npx supabase functions deploy --no-verify-jwt --use-api --yes   # deploy the three ingest functions
npx supabase secrets set INGEST_SECRET=<same value as .env.local> SB_SECRET_KEY=<your secret key> AIRCRAFT_SOURCE=adsbfi-regions
node --env-file=.env.local scripts/set-cron-secret.mjs   # put the shared secret in Vault; schedules start working
npm run seed:satellites       # load the committed satellite catalogue
npm run check:pipeline        # check the whole pipeline against the live project
```

The functions are deployed without Supabase's own caller check because each one checks the
shared secret itself; `--use-api` builds them without Docker.

Before `db:push`, change the project address in `private.call_ingest` in
`supabase/migrations/20261210020000_schedules.sql` to your own; it is written out in full
there. `AIRCRAFT_SOURCE` can also be `adsblol-mil` (military aircraft only) or `opensky`, which needs
`OPENSKY_CLIENT_ID` and `OPENSKY_CLIENT_SECRET` and a host OpenSky will answer.

The satellite catalogue refreshes itself once the app is deployed on Vercel: `vercel.json`
asks Vercel Cron to call `/api/ingest-satellites` once a day (on the Hobby plan, some time in
the hour after 09:00 UTC). The Vercel project needs `SUPABASE_URL`, `SUPABASE_SECRET_KEY` and
a `CRON_SECRET` (a random string of 16 characters or more) as Production environment
variables, set before the deployment is built; Vercel sends `CRON_SECRET` with each scheduled
call and the route refuses every other caller. `vercel crons run /api/ingest-satellites`
starts a run by hand.

`npm run seed:satellites -- --fetch` is the by-hand alternative: it downloads a fresh
catalogue from CelesTrak on your own machine first. Run it at most once every two hours.

`npm run check:pipeline` checks that the functions refuse callers without the secret, that a
new aircraft snapshot arrives and `feed_status` follows it, that a fake emergency and a fake
rapid descent each produce exactly one event even when sent twice, that `aircraft_trail`
returns rows oldest first, that earthquakes ingest without duplicate events, that the
satellite catalogue is stored, and that a visitor can read every table and write to none.
It passed 8 of 8 against the live project on 2026-12-10 at 23:08 UTC (run with `-- --no-wait`),
on the adsb.fi source and the current rapid-descent rule, with 5,593 aircraft in the snapshot.

### Where things are

| Path | What is there |
| --- | --- |
| `supabase/migrations/` | Tables, policies, database functions, schedules |
| `supabase/functions/` | The three ingest Edge Functions |
| `app/`, `components/` | The page, the globe and the interface |
| `app/api/ingest-aircraft/` | An OpenSky fetch built for Vercel. OpenSky refuses Vercel's servers too, so it is not in use |
| `app/api/ingest-satellites/`, `vercel.json` | The daily satellite catalogue download and the Vercel Cron entry that starts it |
| `workers/` | The satellite worker: positions, orbit lines, close passes |
| `lib/` | Shared data shapes, the app store, the live-data loader, the layer icons, the aircraft and earthquake layers |
| `scripts/` | Seeding, the Vault secret, and the pipeline check |
| `docs/superpowers/specs/` | The design this was built from |

## Limits

Built in a 90-minute hackathon window. What it does not do, or does only roughly:

- **Aircraft are not worldwide.** The layer covers 30 circles of 463 km over busy airspaces,
  about 5,600 aircraft, not the 10,000 or more that a worldwide feed reports. Oceans, Africa and remote
  regions are empty on the globe because they are not collected, not because nothing flies
  there. The worldwide feed the app was designed for, OpenSky, refuses cloud servers.
- **Aircraft move in straight lines between snapshots.** A turn made since the last snapshot
  is not visible until the next one arrives.
- **No routes or destinations.** The feeds do not carry them. An aircraft's card shows its
  heading and its trail over the past hour, nothing about where it is going.
- **The satellite catalogue is refreshed once a day, not every two hours.** CelesTrak answers
  403 to Supabase's servers, so the `ingest-satellites` Edge Function is not scheduled; a
  route in the Next.js app downloads the catalogue instead, started once a day by Vercel Cron
  (the Hobby plan allows no more). Vercel does not retry a failed run, so a refused download
  waits for the next day. Orbital elements stay usable for several days, and positions are
  computed live from them, so the legend gives their age as plain information and only marks
  the layer stale after 3 days. `npm run seed:satellites -- --fetch` still refreshes it by hand.
- **Close passes are estimates, not collision warnings.** The distance inherits the error of
  both satellites' modelled positions. They are also not stored: someone who opens the page
  later does not see passes from before they arrived.
- **Events are as reported.** A transponder code set by mistake is listed like a real one, on
  the first snapshot that shows it. Rapid descents are stricter: the first rule (one snapshot
  sinking faster than 30 m/s) listed bad readings, such as an airliner "sinking 164 m/s", so it
  was replaced by the two-snapshot rule above and the events it had raised were deleted. The
  price is that shorter or slower descents are not listed.
- **Designed for a laptop.** On a phone the panels collapse and everything works, but the
  layout is not tuned for it.
- **The automated check covers the data pipeline, not the interface.** The globe and panels
  were checked by hand.

## Credits

- Aircraft data: [adsb.fi](https://adsb.fi) open data. Fallbacks in the code, not in use:
  [adsb.lol](https://www.adsb.lol) (Open Database License) and
  [The OpenSky Network](https://opensky-network.org).
- Satellite orbital elements: [CelesTrak](https://celestrak.org), maintained by Dr T.S. Kelso.
- Earthquakes: [USGS Earthquake Hazards Program](https://earthquake.usgs.gov/earthquakes/feed/v1.0/geojson.php),
  public domain.
- Earth images: from the [three-globe](https://github.com/vasturiano/three-globe) project's
  example images (MIT licensed, by Vasco Asturiano), NASA Blue Marble and night-lights imagery.
- Built with [Supabase](https://supabase.com), [Next.js](https://nextjs.org),
  [three.js](https://threejs.org) and [satellite.js](https://github.com/shashwatak/satellite-js).
