-- Featured series, and the inbox "Leave them there" mark. The owner picks which series stand in the long box on the home screen.
-- The rest of the box fills with the most recently added series. App-only otherwise.

alter table public.user_series add column if not exists featured boolean not null default false;
alter table public.user_manual_series add column if not exists featured boolean not null default false;

-- "Leave them there" on the inbox bin line of Needs a look: the newest inbox comic the owner
-- has seen, so the line stays hidden on every device until newer comics arrive.
alter table public.user_settings add column if not exists inbox_seen bigint not null default 0;
grant update (inbox_seen) on public.user_settings to authenticated;
