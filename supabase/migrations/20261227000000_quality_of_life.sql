-- Milestone 10.8 (Quality of life): box notes, label colors, pinned boxes and key issues.
--
-- Boxes: notes, a label color, pinned (shown right under the inbox bin) and is_default (the
-- box new scans go into; one per account at most). The existing row-level security covers them.
--
-- Copies: is_key marks a key issue, with a short reason in key_reason. Null means nobody has
-- said; false means the owner took the mark off, so a later suggestion never puts it back.
--
-- wipe_user_data (Delete all data, and the demo reset) keeps the inbox bin, so it now also
-- clears what the owner wrote on it.
--
-- Safe to run again.

alter table public.boxes add column if not exists notes text
  check (notes is null or length(notes) <= 2000);
alter table public.boxes add column if not exists label_color text
  check (label_color is null or label_color in ('red', 'orange', 'yellow', 'green', 'blue', 'purple', 'brown', 'black'));
alter table public.boxes add column if not exists pinned boolean not null default false;
alter table public.boxes add column if not exists is_default boolean not null default false;
create unique index if not exists boxes_one_default_idx on public.boxes (user_id) where is_default;

alter table public.copies add column if not exists is_key boolean;
alter table public.copies add column if not exists key_reason text
  check (key_reason is null or length(key_reason) <= 200);

create or replace function public.wipe_user_data(p_user uuid, p_settings boolean default false)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from public.scans where user_id = p_user;
  delete from public.copies where user_id = p_user;
  delete from public.wanted_comics where user_id = p_user;
  delete from public.user_series where user_id = p_user;
  delete from public.user_manual_series where user_id = p_user;
  delete from public.boxes where user_id = p_user and type <> 'inbox_bin';
  update public.boxes set location = null, notes = null, label_color = null, pinned = false, is_default = false
    where user_id = p_user;
  -- One inbox bin per account, as new accounts get.
  insert into public.boxes (user_id, name, type, sort_order)
  select p_user, 'Inbox', 'inbox_bin', 0
  where not exists (select 1 from public.boxes where user_id = p_user and type = 'inbox_bin');
  update public.user_settings set inbox_seen = 0 where user_id = p_user;
  if p_settings then
    delete from public.user_ai_keys where user_id = p_user;
    update public.user_settings
      set ai_provider = null, ai_model = null, theme = 'device'
      where user_id = p_user;
  end if;
end;
$$;

revoke execute on function public.wipe_user_data(uuid, boolean) from public, anon, authenticated;
grant execute on function public.wipe_user_data(uuid, boolean) to service_role;
