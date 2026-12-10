-- Live Earth: tables anyone can read and only the server can write, plus the ingest functions.

-- ---------------------------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------------------------

-- One row holding every active satellite's orbital elements.
-- data = array of [name, noradId, objectId, epochIso, meanMotion, eccentricity, inclinationDeg,
--                  raanDeg, argPericenterDeg, meanAnomalyDeg, bstar, meanMotionDot, meanMotionDdot]
create table public.satellite_catalog (
  id int primary key default 1 check (id = 1),
  fetched_at timestamptz not null,
  count int not null,
  data jsonb not null
);

-- One row per collection. Browsers fetch the newest.
-- data = array of [icao24, callsign, lon, lat, altM, velocityMs, trackDeg, verticalRateMs, squawk]
create table public.aircraft_snapshots (
  id bigint generated always as identity primary key,
  taken_at timestamptz not null,
  aircraft_count int not null,
  data jsonb not null
);
create index aircraft_snapshots_taken_at_idx on public.aircraft_snapshots (taken_at desc);

-- One row per aircraft per snapshot, kept for an hour. Trails are read from here.
create table public.aircraft_positions (
  icao24 text not null,
  taken_at timestamptz not null,
  lon double precision not null,
  lat double precision not null,
  alt_m real,
  velocity_ms real,
  track_deg real,
  vertical_rate_ms real,
  squawk text,
  callsign text,
  primary key (icao24, taken_at)
);
create index aircraft_positions_taken_at_idx on public.aircraft_positions (taken_at);

create table public.quakes (
  id text primary key, -- USGS event id
  mag real,
  place text,
  "time" timestamptz not null,
  lon double precision not null,
  lat double precision not null,
  depth_km real,
  url text
);
create index quakes_time_idx on public.quakes ("time" desc);

create table public.events (
  id bigint generated always as identity primary key,
  kind text not null check (kind in ('aircraft_emergency', 'rapid_descent', 'quake')),
  title text not null,
  detail text,
  lon double precision,
  lat double precision,
  alt_m real,
  ref text, -- icao24 or USGS id
  happened_at timestamptz not null,
  dedupe_key text not null unique
);
create index events_happened_at_idx on public.events (happened_at desc);

create table public.feed_status (
  layer text primary key check (layer in ('aircraft', 'satellites', 'quakes')),
  updated_at timestamptz, -- when the data currently stored was collected
  item_count int,
  ok boolean not null default true,
  note text
);

-- Server only: when each feed was last attempted, so overlapping ticks and failures cannot
-- make the server call a provider more often than it allows.
create table public.ingest_claims (
  layer text primary key,
  attempted_at timestamptz not null
);

-- ---------------------------------------------------------------------------------------------
-- Access: anyone reads, nobody but the server writes
-- ---------------------------------------------------------------------------------------------

alter table public.satellite_catalog enable row level security;
alter table public.aircraft_snapshots enable row level security;
alter table public.aircraft_positions enable row level security;
alter table public.quakes enable row level security;
alter table public.events enable row level security;
alter table public.feed_status enable row level security;
alter table public.ingest_claims enable row level security;

revoke all on table
  public.satellite_catalog, public.aircraft_snapshots, public.aircraft_positions,
  public.quakes, public.events, public.feed_status, public.ingest_claims
from public, anon, authenticated;

grant select on table
  public.satellite_catalog, public.aircraft_snapshots, public.aircraft_positions,
  public.quakes, public.events, public.feed_status
to anon, authenticated;

grant all on table
  public.satellite_catalog, public.aircraft_snapshots, public.aircraft_positions,
  public.quakes, public.events, public.feed_status, public.ingest_claims
to service_role;

create policy "anyone can read" on public.satellite_catalog for select to anon, authenticated using (true);
create policy "anyone can read" on public.aircraft_snapshots for select to anon, authenticated using (true);
create policy "anyone can read" on public.aircraft_positions for select to anon, authenticated using (true);
create policy "anyone can read" on public.quakes for select to anon, authenticated using (true);
create policy "anyone can read" on public.feed_status for select to anon, authenticated using (true);

-- Rows written by the pipeline check (ref starts with "test-") are never shown or pushed to
-- visitors, so running the check cannot put a fake emergency in anyone's feed.
create policy "anyone can read real events" on public.events for select to anon, authenticated
  using (ref is null or ref not like 'test-%');

-- Live push for the two small tables.
alter publication supabase_realtime add table public.events, public.feed_status;

-- ---------------------------------------------------------------------------------------------
-- Server-only functions
-- ---------------------------------------------------------------------------------------------

-- True (and records the attempt) only if the last attempt for this layer is old enough.
create function public.claim_ingest(p_layer text, p_min_gap_seconds int)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.ingest_claims as c (layer, attempted_at)
  values (p_layer, now())
  on conflict (layer) do update set attempted_at = now()
    where c.attempted_at <= now() - make_interval(secs => p_min_gap_seconds);
  return found;
end;
$$;

-- Push the next allowed attempt further out (used when a provider says "slow down").
create function public.defer_ingest(p_layer text, p_seconds int)
returns void
language sql
security definer
set search_path = ''
as $$
  insert into public.ingest_claims as c (layer, attempted_at)
  values (p_layer, now() + make_interval(secs => p_seconds))
  on conflict (layer) do update set attempted_at = excluded.attempted_at;
$$;

-- Mark a layer as failing without touching the age of the data it still holds.
create function public.report_feed_failure(p_layer text, p_note text)
returns void
language sql
security definer
set search_path = ''
as $$
  insert into public.feed_status as f (layer, ok, note)
  values (p_layer, false, left(p_note, 300))
  on conflict (layer) do update set ok = false, note = excluded.note
    where f.ok is distinct from false or f.note is distinct from excluded.note;
$$;

-- p = { "taken_at": iso, "aircraft": [[icao24, callsign, lon, lat, altM, velocityMs, trackDeg,
--        verticalRateMs, squawk], ...], "note": text, "test": bool }
-- With "test": true only the per-aircraft rows and events are written (no snapshot, no pruning,
-- no feed_status change), so the pipeline check can exercise event detection on fake input.
create function public.ingest_aircraft(p jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_taken timestamptz := coalesce((p ->> 'taken_at')::timestamptz, now());
  v_data jsonb := coalesce(p -> 'aircraft', '[]'::jsonb);
  v_test boolean := coalesce((p ->> 'test')::boolean, false);
  v_count int := jsonb_array_length(v_data);
  v_emergencies int := 0;
  v_descents int := 0;
begin
  if not v_test then
    insert into public.aircraft_snapshots (taken_at, aircraft_count, data)
    values (v_taken, v_count, v_data);
  end if;

  create temporary table _aircraft on commit drop as
  select distinct on (icao24) *
  from (
    select
      lower(e ->> 0) as icao24,
      nullif(btrim(e ->> 1), '') as callsign,
      (e ->> 2)::double precision as lon,
      (e ->> 3)::double precision as lat,
      (e ->> 4)::real as alt_m,
      (e ->> 5)::real as velocity_ms,
      (e ->> 6)::real as track_deg,
      (e ->> 7)::real as vertical_rate_ms,
      nullif(e ->> 8, '') as squawk
    from jsonb_array_elements(v_data) as e
  ) rows
  where icao24 is not null and lon is not null and lat is not null;

  insert into public.aircraft_positions
    (icao24, taken_at, lon, lat, alt_m, velocity_ms, track_deg, vertical_rate_ms, squawk, callsign)
  select icao24, v_taken, lon, lat, alt_m, velocity_ms, track_deg, vertical_rate_ms, squawk, callsign
  from _aircraft
  on conflict (icao24, taken_at) do nothing;

  -- Emergency transponder codes: once per aircraft per UTC day.
  insert into public.events (kind, title, detail, lon, lat, alt_m, ref, happened_at, dedupe_key)
  select
    'aircraft_emergency',
    'Emergency ' || squawk || ': ' || coalesce(callsign, upper(icao24)),
    case squawk
      when '7500' then 'Transponder code 7500 (unlawful interference)'
      when '7600' then 'Transponder code 7600 (radio failure)'
      else 'Transponder code 7700 (general emergency)'
    end || coalesce(' at ' || to_char(round(alt_m), 'FM999,999') || ' m', ''),
    lon, lat, alt_m, icao24, v_taken,
    'emergency:' || icao24 || ':' || to_char(v_taken at time zone 'utc', 'YYYY-MM-DD')
  from _aircraft
  where squawk in ('7500', '7600', '7700')
  on conflict (dedupe_key) do nothing;
  get diagnostics v_emergencies = row_count;

  -- Rapid descent: above 3,000 m and sinking faster than 30 m/s; once per aircraft per hour.
  insert into public.events (kind, title, detail, lon, lat, alt_m, ref, happened_at, dedupe_key)
  select
    'rapid_descent',
    'Rapid descent: ' || coalesce(callsign, upper(icao24)),
    'Sinking ' || round(abs(vertical_rate_ms)) || ' m/s at ' || to_char(round(alt_m), 'FM999,999') || ' m',
    lon, lat, alt_m, icao24, v_taken,
    'descent:' || icao24 || ':' || to_char(v_taken at time zone 'utc', 'YYYY-MM-DD"T"HH24')
  from _aircraft
  where alt_m > 3000 and vertical_rate_ms < -30
  on conflict (dedupe_key) do nothing;
  get diagnostics v_descents = row_count;

  if not v_test then
    delete from public.aircraft_snapshots
    where id not in (select id from public.aircraft_snapshots order by taken_at desc, id desc limit 3);

    delete from public.aircraft_positions where taken_at < now() - interval '1 hour';

    insert into public.feed_status as f (layer, updated_at, item_count, ok, note)
    values ('aircraft', v_taken, v_count, true, p ->> 'note')
    on conflict (layer) do update
      set updated_at = excluded.updated_at, item_count = excluded.item_count, ok = true, note = excluded.note;
  end if;

  return jsonb_build_object(
    'taken_at', v_taken, 'aircraft', v_count,
    'emergency_events', v_emergencies, 'descent_events', v_descents, 'test', v_test);
end;
$$;

-- p = { "quakes": [{ "id", "mag", "place", "time" (iso), "lon", "lat", "depth_km", "url" }, ...] }
create function public.ingest_quakes(p jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count int := 0;
  v_events int := 0;
begin
  create temporary table _quakes on commit drop as
  select distinct on (id) *
  from (
    select
      q ->> 'id' as id,
      (q ->> 'mag')::real as mag,
      q ->> 'place' as place,
      (q ->> 'time')::timestamptz as "time",
      (q ->> 'lon')::double precision as lon,
      (q ->> 'lat')::double precision as lat,
      (q ->> 'depth_km')::real as depth_km,
      q ->> 'url' as url
    from jsonb_array_elements(coalesce(p -> 'quakes', '[]'::jsonb)) as q
  ) rows
  where id is not null and "time" is not null and lon is not null and lat is not null;

  insert into public.quakes as k (id, mag, place, "time", lon, lat, depth_km, url)
  select id, mag, place, "time", lon, lat, depth_km, url from _quakes
  on conflict (id) do update
    set mag = excluded.mag, place = excluded.place, "time" = excluded."time", lon = excluded.lon,
        lat = excluded.lat, depth_km = excluded.depth_km, url = excluded.url
    where (k.mag, k.place, k."time", k.lon, k.lat, k.depth_km, k.url)
      is distinct from
      (excluded.mag, excluded.place, excluded."time", excluded.lon, excluded.lat, excluded.depth_km, excluded.url);
  select count(*) into v_count from _quakes;

  insert into public.events (kind, title, detail, lon, lat, alt_m, ref, happened_at, dedupe_key)
  select
    'quake',
    'M' || to_char(mag, 'FM90.0') || ' earthquake: ' || coalesce(place, 'location not given'),
    'Depth ' || coalesce(round(depth_km)::text || ' km', 'unknown'),
    lon, lat, null, id, "time",
    'quake:' || id
  from _quakes
  where mag >= 4.5
  on conflict (dedupe_key) do nothing;
  get diagnostics v_events = row_count;

  delete from public.quakes where "time" < now() - interval '2 days';

  if not coalesce((p ->> 'test')::boolean, false) then
    insert into public.feed_status as f (layer, updated_at, item_count, ok, note)
    values ('quakes', now(), v_count, true, p ->> 'note')
    on conflict (layer) do update
      set updated_at = excluded.updated_at, item_count = excluded.item_count, ok = true, note = excluded.note;
  end if;

  return jsonb_build_object('quakes', v_count, 'quake_events', v_events);
end;
$$;

-- p = { "fetched_at": iso, "rows": [[...], ...] }
create function public.store_satellites(p jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_rows jsonb := p -> 'rows';
  v_fetched timestamptz := coalesce((p ->> 'fetched_at')::timestamptz, now());
  v_count int;
begin
  if v_rows is null or jsonb_typeof(v_rows) <> 'array' then
    raise exception 'store_satellites: "rows" must be an array';
  end if;
  v_count := jsonb_array_length(v_rows);
  -- A short list means a bad download; keep the catalogue we already have.
  if v_count < 1000 then
    raise exception 'store_satellites: only % rows, refusing to replace the catalogue', v_count;
  end if;

  insert into public.satellite_catalog as c (id, fetched_at, count, data)
  values (1, v_fetched, v_count, v_rows)
  on conflict (id) do update
    set fetched_at = excluded.fetched_at, count = excluded.count, data = excluded.data;

  insert into public.feed_status as f (layer, updated_at, item_count, ok, note)
  values ('satellites', v_fetched, v_count, true, p ->> 'note')
  on conflict (layer) do update
    set updated_at = excluded.updated_at, item_count = excluded.item_count, ok = true, note = excluded.note;

  return jsonb_build_object('satellites', v_count, 'fetched_at', v_fetched);
end;
$$;

revoke execute on function
  public.claim_ingest(text, int), public.defer_ingest(text, int),
  public.report_feed_failure(text, text), public.ingest_aircraft(jsonb),
  public.ingest_quakes(jsonb), public.store_satellites(jsonb)
from public, anon, authenticated;

grant execute on function
  public.claim_ingest(text, int), public.defer_ingest(text, int),
  public.report_feed_failure(text, text), public.ingest_aircraft(jsonb),
  public.ingest_quakes(jsonb), public.store_satellites(jsonb)
to service_role;

-- ---------------------------------------------------------------------------------------------
-- Public read function: one aircraft's past hour, oldest first
-- ---------------------------------------------------------------------------------------------

create function public.aircraft_trail(p_icao24 text)
returns table (taken_at timestamptz, lon double precision, lat double precision, alt_m real)
language sql
stable
set search_path = ''
as $$
  select p.taken_at, p.lon, p.lat, p.alt_m
  from public.aircraft_positions p
  where p.icao24 = lower(p_icao24) and p.taken_at >= now() - interval '1 hour'
  order by p.taken_at asc;
$$;

revoke execute on function public.aircraft_trail(text) from public;
grant execute on function public.aircraft_trail(text) to anon, authenticated, service_role;
