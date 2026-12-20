-- Milestone 8: comics the owner picks by hand for the Wanted list (a wish list).
--
-- Gaps in full runs are still worked out by the app and never stored. This table holds only
-- the comics picked with a Want button: one issue of a series, from a series page, the
-- wanted list or a Type and tap result. The app hides a want once a matching copy is owned
-- and then deletes it.
--
-- series_key is the app's own key for the series: "s:<series id>" for a database series,
-- "m:<title>|<run>" (lower-cased) for one typed by hand. title and run are kept so the list
-- reads well before any copy of the series is owned.

create table if not exists public.wanted_comics (
  id bigint generated always as identity primary key,
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  series_key text not null check (length(series_key) between 3 and 310),
  series_id bigint references public.series (id) on delete set null,
  issue_id bigint references public.issues (id) on delete set null,
  title text not null check (length(title) between 1 and 200),
  run text not null default '' check (length(run) <= 100),
  issue text not null check (length(issue) between 1 and 20),
  variant text not null default '' check (length(variant) <= 200),
  note text check (note is null or length(note) <= 500),
  created_at timestamptz not null default now(),
  unique (user_id, series_key, issue, variant)
);

create index if not exists wanted_comics_user on public.wanted_comics (user_id);

alter table public.wanted_comics enable row level security;

drop policy if exists "own wanted comics" on public.wanted_comics;
create policy "own wanted comics" on public.wanted_comics
  for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

revoke all on public.wanted_comics from anon;
grant select, insert, update, delete on public.wanted_comics to authenticated;
