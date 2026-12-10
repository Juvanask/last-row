create function public.create_match()
returns jsonb
language plpgsql
security definer
set search_path = ''
set lock_timeout = '2s'
as $$
declare
  actor uuid := game_private.request_user_id();
  match_id uuid;
  code text;
begin
  if actor is null then
    return game_private.error('unauthorized');
  end if;

  -- A double click or a second browser tab should reopen the same match.
  perform pg_advisory_xact_lock(hashtextextended('last-row-host:' || actor::text, 0));

  select id, room_code into match_id, code
  from game_private.matches
  where host_user_id = actor and status in ('lobby', 'running')
  order by created_at desc, id
  limit 1;

  if not found then
    for attempt in 1..8 loop
      code := upper(substr(replace(translate(gen_random_uuid()::text, '01', 'gh'), '-', ''), 1, 6));
      insert into game_private.matches (host_user_id, room_code)
        values (actor, code)
        on conflict (room_code) do nothing
        returning id into match_id;
      if found then exit; end if;
    end loop;

    if match_id is null then
      return game_private.error('conflict');
    end if;
  end if;

  return game_private.ok(jsonb_build_object('matchId', match_id, 'roomCode', code));
end
$$;

grant create on schema public to last_row_engine;
alter function public.create_match() owner to last_row_engine;
revoke create on schema public from last_row_engine;
revoke all on function public.create_match() from public, anon, authenticated;
grant execute on function public.create_match() to authenticated;

notify pgrst, 'reload schema';
