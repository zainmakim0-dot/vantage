-- Schedules: the database itself starts the ingest Edge Functions (pg_cron calling pg_net).
--
-- The functions only accept callers that send a shared secret. This repository is public, so the
-- secret is NOT in this file: it lives in Supabase Vault under the name "ingest_secret" and is put
-- there once with `node --env-file=.env.local scripts/set-cron-secret.mjs`.

create extension if not exists pg_cron with schema pg_catalog;
create extension if not exists pg_net with schema extensions;

create schema if not exists private;
revoke all on schema private from public, anon, authenticated;

-- Server only: store (or replace) the shared secret in Vault.
create function public.set_ingest_secret(p_secret text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
begin
  if p_secret is null or length(p_secret) < 24 then
    raise exception 'set_ingest_secret: secret is too short';
  end if;
  select id into v_id from vault.secrets where name = 'ingest_secret';
  if v_id is null then
    perform vault.create_secret(p_secret, 'ingest_secret', 'Shared secret sent to the ingest Edge Functions');
  else
    perform vault.update_secret(v_id, p_secret);
  end if;
end;
$$;

revoke execute on function public.set_ingest_secret(text) from public, anon, authenticated;
grant execute on function public.set_ingest_secret(text) to service_role;

-- Starts one ingest function. p_target is a function name, or a full https URL if the fetch has
-- to run somewhere else. Does nothing until the secret has been stored.
create function private.call_ingest(p_target text)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_secret text;
  v_request bigint;
begin
  select decrypted_secret into v_secret from vault.decrypted_secrets where name = 'ingest_secret';
  if v_secret is null then
    return null;
  end if;
  select net.http_post(
    url := case when p_target like 'https://%' then p_target
                else 'https://tnehmvpwambdjhxnvpkx.supabase.co/functions/v1/' || p_target end,
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-ingest-secret', v_secret),
    body := '{}'::jsonb,
    timeout_milliseconds := 55000
  ) into v_request;
  return v_request;
end;
$$;

revoke execute on function private.call_ingest(text) from public, anon, authenticated;

-- Aircraft: tick every 30 seconds; the function itself enforces the gap its data source allows.
select cron.schedule('ingest-aircraft', '30 seconds', $$select private.call_ingest('ingest-aircraft')$$);

-- Earthquakes: every minute, matching how often USGS updates the feed.
select cron.schedule('ingest-quakes', '* * * * *', $$select private.call_ingest('ingest-quakes')$$);

-- Satellites are deliberately not scheduled: CelesTrak answers 403 to Supabase's servers
-- (checked 2026-12-10), and repeating a refused download risks a block. The catalogue is loaded
-- from a laptop with `npm run seed:satellites -- --fetch`. To try the server route again:
--   select cron.schedule('ingest-satellites', '0 */3 * * *', $$select private.call_ingest('ingest-satellites')$$);

-- Keep the schedule's own log small.
select cron.schedule('prune-cron-log', '17 * * * *',
  $$delete from cron.job_run_details where end_time < now() - interval '6 hours'$$);
