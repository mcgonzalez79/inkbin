-- Milestone 2: database lookup (Metron, then Comic Vine).
--
-- 1. Issues can hold one row per cover variant and printing of the same
--    database issue, so the single-column unique ids become (id, variant, printing).
-- 2. A shared rate limiter for outside APIs, so parallel lookups stay under
--    Metron's 20 requests a minute and Comic Vine's 200 per resource per hour.
-- 3. The demo account's daily cap on new lookups.
-- Only edge functions (service role) can use any of this.

-- ---------------------------------------------------------------- variants

alter table public.issues drop constraint if exists issues_metron_id_key;
alter table public.issues drop constraint if exists issues_comicvine_id_key;

create unique index issues_metron_variant_idx
  on public.issues (metron_id, variant, printing) nulls not distinct
  where metron_id is not null;
create unique index issues_comicvine_variant_idx
  on public.issues (comicvine_id, variant, printing) nulls not distinct
  where comicvine_id is not null;

-- ---------------------------------------------------------------- rate limiting

-- One row per outside request, kept for a day. key is e.g. 'metron' or 'comicvine:issues'.
create table public.api_calls (
  id bigint generated always as identity primary key,
  key text not null,
  at timestamptz not null default clock_timestamp()
);
create index api_calls_key_at_idx on public.api_calls (key, at);

-- Set when a service answers "slow down" (HTTP 429 with Retry-After).
create table public.api_blocks (
  key text primary key,
  until timestamptz not null
);

alter table public.api_calls enable row level security;
alter table public.api_blocks enable row level security;
revoke all on public.api_calls, public.api_blocks from anon, authenticated;

-- Claims one request slot for key under every limit given, as
-- [{"seconds": 60, "max": 18}, ...] (a sliding window each).
-- Returns 0 when the slot is taken, or the seconds to wait before trying again.
create function public.take_api_call(p_key text, p_limits jsonb)
returns int
language plpgsql
security definer
set search_path = ''
as $$
declare
  now_ts timestamptz := clock_timestamp();
  lim jsonb;
  win interval;
  used int;
  oldest timestamptz;
  wait_s int := 0;
  blocked timestamptz;
begin
  -- One caller at a time per key, so two lookups can't both take the last slot.
  perform pg_advisory_xact_lock(hashtext('inkbin_api:' || p_key));

  select until into blocked from public.api_blocks where key = p_key;
  if blocked is not null and blocked > now_ts then
    return greatest(1, ceil(extract(epoch from blocked - now_ts))::int);
  end if;

  for lim in select * from jsonb_array_elements(p_limits) loop
    win := make_interval(secs => (lim ->> 'seconds')::int);
    select count(*), min(at) into used, oldest
      from public.api_calls where key = p_key and at > now_ts - win;
    if used >= (lim ->> 'max')::int then
      -- Wait until enough of the window's calls age out.
      select at into oldest from public.api_calls
        where key = p_key and at > now_ts - win
        order by at
        offset used - (lim ->> 'max')::int limit 1;
      wait_s := greatest(wait_s, 1, ceil(extract(epoch from oldest + win - now_ts))::int);
    end if;
  end loop;

  if wait_s > 0 then
    return wait_s;
  end if;

  insert into public.api_calls (key, at) values (p_key, now_ts);
  -- Tidy up now and then.
  if random() < 0.02 then
    delete from public.api_calls where at < now_ts - interval '2 days';
  end if;
  return 0;
end;
$$;

-- Records a "slow down" answer so every lookup waits it out.
create function public.block_api(p_key text, p_seconds int)
returns void
language sql
security definer
set search_path = ''
as $$
  insert into public.api_blocks (key, until)
  values (p_key, clock_timestamp() + make_interval(secs => greatest(p_seconds, 1)))
  on conflict (key) do update set until = greatest(public.api_blocks.until, excluded.until);
$$;

-- ---------------------------------------------------------------- demo cap

-- Counts one new (uncached) lookup for today, unless the cap is reached.
-- Returns false when the cap is reached.
create function public.count_new_lookup(p_user uuid, p_cap int)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  counted int;
begin
  insert into public.usage as u (user_id, day, new_lookups)
  values (p_user, current_date, 1)
  on conflict (user_id, day) do update set new_lookups = u.new_lookups + 1
    where u.new_lookups < p_cap
  returning new_lookups into counted;
  return counted is not null and counted <= p_cap;
end;
$$;

revoke execute on function public.take_api_call(text, jsonb) from public, anon, authenticated;
revoke execute on function public.block_api(text, int) from public, anon, authenticated;
revoke execute on function public.count_new_lookup(uuid, int) from public, anon, authenticated;
grant execute on function public.take_api_call(text, jsonb) to service_role;
grant execute on function public.block_api(text, int) to service_role;
grant execute on function public.count_new_lookup(uuid, int) to service_role;
