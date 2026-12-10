-- Rapid-descent events were dominated by false alarms: single bad readings (a civil jet "sinking
-- 164 m/s") and one-snapshot spikes from manoeuvring military jets. New rule: an aircraft above
-- 3,000 m must report sinking between 40 and 100 m/s in TWO consecutive snapshots (the previous
-- one no more than 4 minutes old) AND must actually have lost at least 1,500 m between them.
-- At most one such event per aircraft per 6 hours.
--
-- Also here: filler callsigns such as "@@@@@@@@" count as no callsign, and a failure report can
-- no longer mark a layer failed while fresh data is still arriving (it also keeps the description
-- of the data source in the note).

create or replace function public.ingest_aircraft(p jsonb)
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
      -- a callsign with no letter or digit is filler, not a name
      case when btrim(e ->> 1) ~ '[A-Za-z0-9]' then btrim(e ->> 1) end as callsign,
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

  -- Rapid descent: sinking 40 to 100 m/s above 3,000 m in two consecutive snapshots, with at
  -- least 1,500 m of height really lost between them. Once per aircraft per 6 hours.
  insert into public.events (kind, title, detail, lon, lat, alt_m, ref, happened_at, dedupe_key)
  select
    'rapid_descent',
    'Rapid descent: ' || coalesce(a.callsign, upper(a.icao24)),
    'Sinking ' || round(abs(a.vertical_rate_ms)) || ' m/s at ' || to_char(round(a.alt_m), 'FM999,999')
      || ' m, down ' || to_char(round(prev.alt_m - a.alt_m), 'FM999,999') || ' m since the last update',
    a.lon, a.lat, a.alt_m, a.icao24, v_taken,
    'descent:' || a.icao24 || ':' || to_char(v_taken at time zone 'utc', 'YYYY-MM-DD') || ':'
      || (extract(hour from v_taken at time zone 'utc')::int / 6)
  from (
    select * from _aircraft
    where alt_m > 3000 and vertical_rate_ms < -40 and vertical_rate_ms >= -100
  ) a
  cross join lateral (
    -- the snapshot just before this one for the same aircraft
    select pp.taken_at, pp.alt_m, pp.vertical_rate_ms
    from public.aircraft_positions pp
    where pp.icao24 = a.icao24 and pp.taken_at < v_taken
    order by pp.taken_at desc
    limit 1
  ) prev
  where prev.taken_at >= v_taken - interval '4 minutes'
    and prev.vertical_rate_ms < -40 and prev.vertical_rate_ms >= -100
    and prev.alt_m - a.alt_m >= 1500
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

-- Mark a layer as failing without touching the age of the data it still holds.
create or replace function public.report_feed_failure(p_layer text, p_note text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row public.feed_status%rowtype;
  v_source text;
  v_note text;
begin
  select * into v_row from public.feed_status where layer = p_layer;
  if not found then
    insert into public.feed_status (layer, ok, note)
    values (p_layer, false, left('last attempt failed: ' || p_note, 300));
    return;
  end if;

  -- Fresh data is still arriving, so this failure is a one-off or comes from a source that is
  -- not the active one. Do not mark the layer failed.
  if v_row.ok and v_row.updated_at > now() - interval '4 minutes' then
    return;
  end if;

  -- Keep the description of the source so a visitor still knows what the stored data is.
  v_source := nullif(split_part(coalesce(v_row.note, ''), '; last attempt failed', 1), '');
  if v_source like 'last attempt failed%' then
    v_source := null;
  end if;
  v_note := left(coalesce(v_source || '; ', '') || 'last attempt failed: ' || p_note, 300);

  update public.feed_status
  set ok = false, note = v_note
  where layer = p_layer and (ok is distinct from false or note is distinct from v_note);
end;
$$;

-- Events raised under the old rule.
delete from public.events where kind = 'rapid_descent';
