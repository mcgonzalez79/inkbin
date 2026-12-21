-- Milestone 9: Delete all data, and the demo account's reset.
--
-- wipe_user_data removes everything one account owns: comics, scans, boxes (the inbox bin
-- stays), collecting goals, featured series and the wanted list. Shared series and issues
-- are never touched. With p_settings it also clears the AI key pointer and puts the
-- settings back to their defaults (the demo reset). Photos in storage are removed by the
-- caller through the storage API, which a database function can't do.
--
-- delete_my_data is what Settings > Delete all data calls. It refuses the demo account,
-- which Settings doesn't offer it to anyway.
--
-- wipe_user_data is for the demo-reset edge function only (service role).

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

create or replace function public.delete_my_data()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  me uuid := auth.uid();
begin
  if me is null then
    raise exception 'Sign in first.';
  end if;
  if exists (select 1 from public.user_settings where user_id = me and account_type = 'demo') then
    raise exception 'The demo account can''t delete its data. It is reset instead.';
  end if;
  perform public.wipe_user_data(me, false);
end;
$$;

revoke execute on function public.wipe_user_data(uuid, boolean) from public, anon, authenticated;
grant execute on function public.wipe_user_data(uuid, boolean) to service_role;
revoke execute on function public.delete_my_data() from public, anon;
grant execute on function public.delete_my_data() to authenticated;
