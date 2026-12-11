begin;

do $$
declare
  actor uuid := gen_random_uuid();
  room uuid;
  result jsonb;
  snapshot jsonb;
  started timestamptz;
begin
  if has_function_privilege('anon', 'public.start_solo(text,text)', 'execute') then
    raise exception 'Unauthenticated clients can create solo matches';
  end if;
  perform set_config('request.jwt.claims', jsonb_build_object('sub', actor)::text, true);
  set local role authenticated;
  result := public.start_solo('Solo tester', 'volt');
  room := (result #>> '{data,matchId}')::uuid;
  if room is null or public.start_solo('Solo tester', 'volt') is distinct from result then
    raise exception 'Solo match creation or reconnect failed: %', result;
  end if;

  snapshot := public.game_snapshot(room);
  if snapshot #>> '{data,match,solo}' is distinct from 'true'
    or snapshot #>> '{data,viewer,role}' is distinct from 'player'
    or jsonb_array_length(snapshot #> '{data,players}') is distinct from 5 then
    raise exception 'Solo must start with a playable human and four bots';
  end if;

  perform set_config('request.jwt.claims', jsonb_build_object('sub', gen_random_uuid())::text, true);
  if public.game_snapshot(room) ->> 'code' is distinct from 'unauthorized'
    or public.tick_match(room) ->> 'code' is distinct from 'unauthorized' then
    raise exception 'An unrelated player accessed the solo match';
  end if;
  reset role;

  select started_at into started from game_private.matches where id = room for update;
  if not game_private.advance(room, started + interval '4 seconds') then
    raise exception 'Solo simulation did not catch up';
  end if;
  if not exists (
    select from game_private.active_players p
    join game_private.participants d using (match_id, id)
    where p.match_id = room and d.is_bot and p.move_received_at > started
  ) or not exists (
    select from game_private.events e
    cross join lateral jsonb_array_elements(e.payload -> 'effects') effect
    where e.match_id = room and effect ->> 'kind' = 'shot'
  ) then
    raise exception 'Bots must move and fire through the match simulation';
  end if;
end
$$;

rollback;
