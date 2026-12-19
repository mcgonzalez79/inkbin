-- Inkbin foundation schema.
--
-- Shared reference data (series, issues, lookup_cache) is filled by edge
-- functions from Metron and Comic Vine and is read-only to the app.
-- Everything a user owns carries user_id, with row-level security on from day one.
-- See the build spec, "Data model".

-- ---------------------------------------------------------------- types

create type public.collecting_goal as enum ('full_run', 'just_what_i_have');
create type public.box_type as enum ('short_box', 'long_box', 'inbox_bin');
create type public.photo_source as enum ('stock_cover', 'own_photo');
create type public.condition_source as enum ('ai_guess', 'owner');
create type public.value_source as enum ('ai_estimate', 'owner');
create type public.year_source as enum ('printed', 'database', 'owner', 'unverified');
create type public.scan_status as enum ('auto_saved', 'needs_review', 'rejected');
create type public.account_type as enum ('owner', 'demo');
create type public.theme as enum ('device', 'light', 'dark');

-- ---------------------------------------------------------------- shared reference data

-- One run of a title. Wolverine (2020) and Wolverine (2024) are separate rows.
create table public.series (
  id bigint generated always as identity primary key,
  title text not null,
  run text,                       -- start year or volume
  publisher text,
  start_year int,
  end_year int,
  total_issues int,
  ongoing boolean,
  metron_id int unique,
  comicvine_id int unique,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index series_title_idx on public.series (lower(title));

-- One issue of a series, per cover variant and printing.
create table public.issues (
  id bigint generated always as identity primary key,
  series_id bigint not null references public.series (id) on delete cascade,
  issue_number text not null,     -- text: covers #½, #1.MU, #0 and the like
  cover_date text,                -- as printed
  year int,
  variant text,
  printing int not null default 1,
  upc text,                       -- 12-digit UPC plus 5-digit add-on, when known
  genres text[] not null default '{}',
  characters text[] not null default '{}',
  creators jsonb not null default '[]',
  cover_image_url text,
  metron_id int unique,
  comicvine_id int unique,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index issues_series_idx on public.issues (series_id, issue_number);
create index issues_upc_idx on public.issues (upc) where upc is not null;

-- Raw database responses, so the same lookup is never made twice.
create table public.lookup_cache (
  id bigint generated always as identity primary key,
  source text not null check (source in ('metron', 'comicvine')),
  query_key text not null,
  response jsonb not null,
  fetched_at timestamptz not null default now(),
  unique (source, query_key)
);

-- ---------------------------------------------------------------- user-owned data

create table public.boxes (
  id bigint generated always as identity primary key,
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  name text not null,
  type public.box_type not null default 'long_box',
  location text,                  -- shelf or location
  sort_order int not null default 0,
  created_at timestamptz not null default now(),
  unique (id, user_id)            -- lets copies check the box is the same user's
);
create index boxes_user_idx on public.boxes (user_id, sort_order);
-- One inbox bin per user.
create unique index boxes_one_inbox_idx on public.boxes (user_id) where type = 'inbox_bin';

create table public.user_series (
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  series_id bigint not null references public.series (id) on delete cascade,
  collecting_goal public.collecting_goal,  -- null = not set yet
  issue_count_override int,
  notes text,
  created_at timestamptz not null default now(),
  primary key (user_id, series_id)
);

create table public.copies (
  id bigint generated always as identity primary key,
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  issue_id bigint references public.issues (id) on delete restrict,  -- null when not found in any database
  manual_details jsonb,           -- what the owner typed, for comics not found in a database
  box_id bigint,
  photo_path text,
  photo_source public.photo_source,
  condition text,                 -- blank for barcode scans until the owner grades it
  condition_source public.condition_source,
  estimated_value numeric(10, 2),
  value_source public.value_source,
  value_updated_at timestamptz,
  year_source public.year_source,
  year_guess int,
  needs_review boolean not null default false,
  found_in_database boolean not null default false,
  notes text,
  added_at timestamptz not null default now(),
  foreign key (box_id, user_id) references public.boxes (id, user_id) on delete set null (box_id),
  check (issue_id is not null or manual_details is not null)
);
create index copies_user_idx on public.copies (user_id, added_at desc);
create index copies_issue_idx on public.copies (issue_id);
create index copies_review_idx on public.copies (user_id) where needs_review;

create table public.scans (
  id bigint generated always as identity primary key,
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  photo_path text,
  barcode text,
  ai_reading jsonb,
  matched_issue_id bigint references public.issues (id) on delete set null,
  confidence real,
  status public.scan_status not null default 'needs_review',
  created_at timestamptz not null default now()
);
create index scans_user_idx on public.scans (user_id, created_at desc);

-- Keys and preferences. The AI key itself lives in Vault (see user_ai_keys).
create table public.user_settings (
  user_id uuid primary key default auth.uid() references auth.users (id) on delete cascade,
  ai_provider text,
  ai_model text,
  account_type public.account_type not null default 'owner',
  theme public.theme not null default 'device',
  updated_at timestamptz not null default now()
);

-- Pointer to each user's encrypted AI key in Supabase Vault.
-- No client access at all: only edge functions (service role) read or write it.
create table public.user_ai_keys (
  user_id uuid primary key references auth.users (id) on delete cascade,
  vault_secret_id uuid not null,
  key_hint text,                  -- last 4 characters, for the masked display
  updated_at timestamptz not null default now()
);

-- Daily counts for the demo account's lookup cap. Written only by edge functions.
create table public.usage (
  user_id uuid not null references auth.users (id) on delete cascade,
  day date not null default current_date,
  new_lookups int not null default 0,
  ai_scans int not null default 0,
  primary key (user_id, day)
);

-- ---------------------------------------------------------------- row-level security

alter table public.series enable row level security;
alter table public.issues enable row level security;
alter table public.lookup_cache enable row level security;
alter table public.boxes enable row level security;
alter table public.user_series enable row level security;
alter table public.copies enable row level security;
alter table public.scans enable row level security;
alter table public.user_settings enable row level security;
alter table public.user_ai_keys enable row level security;
alter table public.usage enable row level security;

-- Shared reference data: any signed-in user can read; only edge functions write.
create policy "signed-in users read series" on public.series
  for select to authenticated using (true);
create policy "signed-in users read issues" on public.issues
  for select to authenticated using (true);
-- lookup_cache and user_ai_keys: no policies, so no client access.

-- User-owned tables: each user sees and changes only their own rows.
create policy "own boxes" on public.boxes
  for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy "own series settings" on public.user_series
  for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy "own copies" on public.copies
  for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy "own scans" on public.scans
  for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

create policy "read own settings" on public.user_settings
  for select to authenticated using (user_id = (select auth.uid()));
create policy "update own settings" on public.user_settings
  for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

create policy "read own usage" on public.usage
  for select to authenticated using (user_id = (select auth.uid()));

-- Column and table grants on top of RLS.
-- The app never writes shared data, usage, or key pointers.
revoke insert, update, delete on public.series, public.issues, public.lookup_cache, public.usage from anon, authenticated;
revoke all on public.lookup_cache, public.user_ai_keys from anon, authenticated;
-- Settings rows are made by the sign-up trigger; users may change only these columns,
-- so the demo account cannot promote itself to owner.
revoke insert, update, delete on public.user_settings from anon, authenticated;
grant update (ai_provider, ai_model, theme, updated_at) on public.user_settings to authenticated;
-- Nothing is readable while signed out.
revoke all on all tables in schema public from anon;

-- ---------------------------------------------------------------- new users

-- Every new account gets a settings row and an inbox bin.
create function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.user_settings (user_id) values (new.id);
  insert into public.boxes (user_id, name, type, sort_order) values (new.id, 'Inbox', 'inbox_bin', 0);
  return new;
end;
$$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- Keep updated_at current.
create function public.touch_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

create trigger series_touch before update on public.series for each row execute function public.touch_updated_at();
create trigger issues_touch before update on public.issues for each row execute function public.touch_updated_at();
create trigger user_settings_touch before update on public.user_settings for each row execute function public.touch_updated_at();

-- ---------------------------------------------------------------- storage

-- covers: database cover art copied in by edge functions; readable by signed-in users.
-- photos: the owner's own photos, stored under <user_id>/...; private to that user.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values
  ('covers', 'covers', false, 5242880, array['image/jpeg', 'image/png', 'image/webp']),
  ('photos', 'photos', false, 10485760, array['image/jpeg', 'image/png', 'image/webp', 'image/heic'])
on conflict (id) do nothing;

create policy "signed-in users read covers" on storage.objects
  for select to authenticated using (bucket_id = 'covers');

create policy "read own photos" on storage.objects
  for select to authenticated
  using (bucket_id = 'photos' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy "upload own photos" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'photos' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy "update own photos" on storage.objects
  for update to authenticated
  using (bucket_id = 'photos' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy "delete own photos" on storage.objects
  for delete to authenticated
  using (bucket_id = 'photos' and (storage.foldername(name))[1] = (select auth.uid())::text);
