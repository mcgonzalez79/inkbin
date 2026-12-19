-- Milestone 4: core screens.
--
-- Comics added by hand that no database knows have no row in series, so their
-- collecting goal can't live in user_series. user_manual_series holds it instead,
-- keyed by the series name and run as the owner typed them (lower-cased, "title|run").

create table if not exists public.user_manual_series (
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  key text not null check (length(key) between 1 and 300),
  collecting_goal public.collecting_goal,
  issue_count_override int check (issue_count_override is null or issue_count_override between 1 and 5000),
  notes text,
  created_at timestamptz not null default now(),
  primary key (user_id, key)
);

alter table public.user_manual_series enable row level security;

drop policy if exists "own manual series settings" on public.user_manual_series;
create policy "own manual series settings" on public.user_manual_series
  for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

revoke all on public.user_manual_series from anon;
grant select, insert, update, delete on public.user_manual_series to authenticated;
