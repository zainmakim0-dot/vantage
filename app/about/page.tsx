import type { Metadata } from 'next'
import Link from 'next/link'
import { jost } from '@/components/ui/font'
import { LAYER_COLORS } from '@/lib/theme'
import '@/components/ui/hud.css'

export const metadata: Metadata = {
  title: 'How Vantage works',
  description:
    'Where the satellites, aircraft and earthquakes on the Vantage globe come from, how unusual events are spotted, and what is measured and what is estimated.',
}

const FLOW: { title: string; body: string }[] = [
  {
    title: 'Public feeds',
    body: 'adsb.fi for aircraft, the CelesTrak satellite catalogue and the USGS earthquake feed.',
  },
  {
    title: 'Scheduled server functions',
    body: 'The database starts a Supabase Edge Function on a timer. Each one fetches a feed no more often than its provider allows.',
  },
  {
    title: 'Postgres',
    body: 'One database function stores each delivery, checks it for unusual events and deletes what is too old, in a single transaction.',
  },
  {
    title: 'Live push',
    body: 'New events and "this layer has fresh data" notices are pushed to every open page over Supabase Realtime.',
  },
  {
    title: 'Your browser',
    body: 'Draws the globe, and does the heavy maths itself: satellite positions, close passes and aircraft movement between updates.',
  },
]

const RULES: { event: string; rule: string; where: string; repeats: string }[] = [
  {
    event: 'Aircraft emergency',
    rule: 'The aircraft is sending transponder code 7500 (unlawful interference), 7600 (radio failure) or 7700 (general emergency).',
    where: 'Database, on every aircraft update',
    repeats: 'Once per aircraft per day (UTC)',
  },
  {
    event: 'Rapid descent',
    rule: 'Higher than 3,000 m and sinking between 40 and 100 m/s in two updates in a row, with at least 1,500 m of height actually lost between them. One reading alone is not enough, and anything faster than 100 m/s is treated as a bad reading.',
    where: 'Database, on every aircraft update',
    repeats: 'Once per aircraft per 6-hour block (UTC)',
  },
  {
    event: 'Significant earthquake',
    rule: 'Magnitude 4.5 or more.',
    where: 'Database, on every earthquake update',
    repeats: 'Once per earthquake',
  },
  {
    event: 'Satellite close pass',
    rule: 'Two satellites within 10 km of each other right now. Pairs from the same launch are ignored, and so are pairs moving at under 0.1 km/s relative to each other (docked, flying in formation or sharing a slot).',
    where: 'Your browser, every 2 seconds',
    repeats: 'Once per pair per hour; at most one new pass, the closest, every 20 seconds',
  },
]

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="mt-14">
      <h2 className="text-[24px] leading-tight font-light">{title}</h2>
      <div className="mt-4 space-y-4 text-[17px] leading-[1.6] text-[var(--vt-ink-2)]">{children}</div>
    </section>
  )
}

const strong = 'font-normal text-[var(--vt-ink)]'
const link = 'text-[var(--vt-ink)] underline underline-offset-2'

export default function About() {
  return (
    <div className={`vt ${jost.className} page-scroll flex-1 bg-[#04060a]`}>
      <main className="mx-auto max-w-[46rem] px-5 pt-8 pb-24 md:px-8 md:pt-12">
        <Link href="/" className="text-[14px] underline underline-offset-2">
          Back to the globe
        </Link>

        <h1 className="mt-10 text-[40px] leading-[1.1] font-light md:text-[52px]">How Vantage works</h1>
        <p className="mt-5 text-[19px] leading-[1.55] text-[var(--vt-ink-2)]">
          Vantage is one globe showing real things around the Earth at this moment:{' '}
          <span style={{ color: LAYER_COLORS.satellites }}>every active satellite</span>,{' '}
          <span style={{ color: LAYER_COLORS.aircraft }}>aircraft in flight</span> and{' '}
          <span style={{ color: LAYER_COLORS.quakes }}>the past day&rsquo;s earthquakes</span>. It also
          watches that data for unusual events and lists them as they happen. Nothing on it is
          simulated or padded. When a feed stops, the layer says so and stops moving.
        </p>

        <Section title="Where the data goes">
          <ol className="!mt-6 border-l border-[var(--vt-line)]">
            {FLOW.map((step, i) => (
              <li key={step.title} className="relative pb-6 pl-7 last:pb-0">
                <span
                  aria-hidden
                  className="absolute top-[7px] left-[-5px] h-[9px] w-[9px] rounded-full border border-[var(--vt-ink-2)] bg-[#04060a]"
                />
                <h3 className={`text-[17px] ${strong}`}>
                  {i + 1}. {step.title}
                </h3>
                <p className="text-[16px] leading-[1.55]">{step.body}</p>
              </li>
            ))}
          </ol>
          <p>
            The split is deliberate. The server only does what a browser cannot: call feeds that
            block browsers, respect each provider&rsquo;s limits once for everybody, and keep
            collecting when nobody is watching. Working out where 17,000 satellites are, many
            times a minute, costs the server nothing because each browser does it for itself.
          </p>
          <p>
            Browsers can read every table and write to none. The page uses a public, read-only
            key; row-level security in the database enforces it.
          </p>
        </Section>

        <Section title="The three layers">
          <p>
            <span className={strong} style={{ color: LAYER_COLORS.satellites }}>
              Satellites.
            </span>{' '}
            CelesTrak publishes orbital elements for every active satellite: six numbers that
            describe an orbit, plus a drag term. Your browser runs the standard orbit model (SGP4,
            through the satellite.js library) in a background worker to turn those into a position
            for each satellite once a second, and draws each one at its true height. That is why
            you can see the dense shell of low orbits and the distant ring of geostationary
            satellites. The catalogue is downloaded again once a day by the server that hosts this
            page, because CelesTrak refuses requests from Supabase&rsquo;s servers.
          </p>
          <p>
            <span className={strong} style={{ color: LAYER_COLORS.aircraft }}>
              Aircraft.
            </span>{' '}
            A server function collects a snapshot of airborne aircraft about every 90 seconds: id,
            callsign, position, height, speed, heading, climb rate and transponder code. The data
            is adsb.fi&rsquo;s open feed, which has no worldwide call, so the function asks for a
            circle of 463 km around each of 30 busy airspaces and merges the answers. That is
            several thousand aircraft, not all of them: oceans, Africa and remote regions are
            empty on the globe because they are not collected. The app was designed for the
            OpenSky Network&rsquo;s worldwide feed, but OpenSky refuses requests from cloud
            servers, both Supabase&rsquo;s and Vercel&rsquo;s. The status beside the globe always
            names the source in use.
          </p>
          <p>
            <span className={strong} style={{ color: LAYER_COLORS.quakes }}>
              Earthquakes.
            </span>{' '}
            A server function reads the USGS past-day feed every minute. Each earthquake is a ring
            sized by magnitude.
          </p>
        </Section>

        <Section title="How events are spotted">
          <p>These are the exact rules. Nobody curates the feed by hand.</p>
          <div className="!mt-6 space-y-6">
            {RULES.map((r) => (
              <div key={r.event} className="border-t border-[var(--vt-line)] pt-4">
                <h3 className={`text-[18px] ${strong}`}>{r.event}</h3>
                <p className="mt-1 text-[16px] leading-[1.55]">{r.rule}</p>
                <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-5 gap-y-1 text-[14px]">
                  <dt className="text-[var(--vt-ink-3)]">Checked</dt>
                  <dd>{r.where}</dd>
                  <dt className="text-[var(--vt-ink-3)]">Listed</dt>
                  <dd>{r.repeats}</dd>
                </dl>
              </div>
            ))}
          </div>
          <p>
            Aircraft and earthquake events are written to the database once and pushed to every
            open page. Close passes are worked out in each browser from the same orbital data, so
            every visitor sees the same ones; they are not stored, because browsers have no write
            access.
          </p>
        </Section>

        <Section title="What is measured and what is estimated">
          <p>
            <span className={strong}>Measured, shown as reported.</span> An aircraft&rsquo;s
            height, speed, heading and transponder code, as it last reported them. An earthquake&rsquo;s
            magnitude, place, depth and time. USGS revises earthquakes after first publishing them;
            the app follows the revisions.
          </p>
          <p>
            <span className={strong}>Estimated.</span> Satellite positions come from a model, not a
            measurement. With fresh orbital elements the model is typically within a few kilometres,
            and the error grows as the elements age. The line under the satellite count shows how old they are.
            Checked once against an independent source: for the same second, the app&rsquo;s
            position for the International Space Station was 0.21 km from the one reported by
            wheretheiss.at (10 December 2026).
          </p>
          <p>
            <span className={strong}>Estimated.</span> Collecting the 30 regions takes about half a
            minute, so each aircraft is first moved to one common moment for the snapshot. Between
            snapshots each aircraft is moved
            along its last reported heading at its last reported speed and climb rate. A turn made
            since the last snapshot is not visible until the next one. After five minutes without
            a new snapshot the marks are held still and the layer is marked stale.
          </p>
          <p>
            <span className={strong}>Estimated.</span> Close-pass distances inherit the error of
            both satellite positions. A listed close pass means the public orbit data puts two
            satellites near each other. It is not a collision warning; operators use far more
            precise tracking for that.
          </p>
          <p>
            <span className={strong}>Not known.</span> Where an aircraft is going. The feeds carry no
            route or destination, so the app shows heading and recent trail only.
          </p>
        </Section>

        <Section title="Data sources and credits">
          <ul className="space-y-4">
            <li>
              <a className={link} href="https://adsb.fi" target="_blank" rel="noopener noreferrer">
                adsb.fi open data
              </a>
              : aircraft positions gathered by a volunteer network of receivers. The aircraft
              source in use.
            </li>
            <li>
              <a className={link} href="https://www.adsb.lol" target="_blank" rel="noopener noreferrer">
                adsb.lol
              </a>{' '}
              and{' '}
              <a className={link} href="https://opensky-network.org" target="_blank" rel="noopener noreferrer">
                The OpenSky Network
              </a>
              : the code can also read these, but neither is in use.
            </li>
            <li>
              <a className={link} href="https://celestrak.org" target="_blank" rel="noopener noreferrer">
                CelesTrak
              </a>
              : orbital elements for active satellites, maintained by Dr T.S. Kelso.
            </li>
            <li>
              <a
                className={link}
                href="https://earthquake.usgs.gov/earthquakes/feed/v1.0/geojson.php"
                target="_blank"
                rel="noopener noreferrer"
              >
                USGS Earthquake Hazards Program
              </a>
              : the past-day earthquake feed, in the public domain.
            </li>
            <li>
              Earth images: from the{' '}
              <a
                className={link}
                href="https://github.com/vasturiano/three-globe"
                target="_blank"
                rel="noopener noreferrer"
              >
                three-globe
              </a>{' '}
              project&rsquo;s example images, NASA Blue Marble and night-lights imagery.
            </li>
          </ul>
          <p>
            Built with Supabase (Postgres, Edge Functions, scheduled jobs, Realtime), Next.js,
            three.js and satellite.js. The code is public at{' '}
            <a
              className={link}
              href="https://github.com/zainmakim0-dot/vantage"
              target="_blank"
              rel="noopener noreferrer"
            >
              github.com/zainmakim0-dot/vantage
            </a>
            .
          </p>
        </Section>
      </main>
    </div>
  )
}
