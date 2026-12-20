-- Featured series: the owner picks which series stand in the long box on the home screen.
-- The rest of the box fills with the most recently added series. App-only otherwise.

alter table public.user_series add column if not exists featured boolean not null default false;
alter table public.user_manual_series add column if not exists featured boolean not null default false;
