begin;

do $$
declare
  room uuid;
  host uuid := gen_random_uuid();
  actor_a uuid := gen_random_uuid();
  actor_b uuid := gen_random_uuid();
  actor_c uuid := gen_random_uuid();
  actor_d uuid := gen_random_uuid();
  player_a uuid;
  player_b uuid;
  player_c uuid;
  player_d uuid;
  start_command uuid := gen_random_uuid();
  join_command uuid := gen_random_uuid();
  move_command uuid := gen_random_uuid();
  request_id uuid;
  t timestamptz;
  start_time timestamptz;
  answer jsonb;
  effect_data jsonb;
begin
  if has_function_privilege('anon', 'public.join_match(text,text,uuid)', 'execute')
    or not has_function_privilege('authenticated', 'public.join_match(text,text,uuid)', 'execute')
    or has_function_privilege('authenticated', 'game_private.command(uuid,uuid,text,jsonb)', 'execute')
    or has_function_privilege('last_row_hostile', 'game_private.play(uuid,uuid,text,jsonb,timestamptz)', 'execute') then
    raise exception 'Unexpected RPC role grants';
  end if;
  insert into game_private.matches(room_code, host_user_id) values ('PLAY22', host) returning id into room;

  perform set_config('request.jwt.claim.sub', actor_a::text, true);
  if public.start_match(room, start_command) ->> 'code' <> 'unauthorized' then
    raise exception 'Guest could start the match';
  end if;
  answer := public.join_match(' play22 ', ' One ', join_command);
  player_a := (answer #>> '{data,playerId}')::uuid;
  if player_a is null
    or public.join_match('PLAY22', 'One', join_command) <> answer
    or public.join_match('PLAY22', 'Changed', join_command) ->> 'code' <> 'idempotency_conflict'
    or public.join_match('PLAY22', 'Different', gen_random_uuid()) <> answer then
    raise exception 'Join failed, was not idempotent, or allowed renaming: %', answer;
  end if;
  perform set_config('request.jwt.claim.sub', actor_b::text, true);
  player_b := (public.join_match('PLAY22', 'Two', gen_random_uuid()) #>> '{data,playerId}')::uuid;
  perform set_config('request.jwt.claim.sub', actor_c::text, true);
  player_c := (public.join_match('PLAY22', 'Three', gen_random_uuid()) #>> '{data,playerId}')::uuid;
  perform set_config('request.jwt.claim.sub', actor_d::text, true);
  player_d := (public.join_match('PLAY22', 'Four', gen_random_uuid()) #>> '{data,playerId}')::uuid;
  if not game_private.can_receive_frame('match:' || room)
    or game_private.can_receive_frame('match:000000000000000000000000000000000000')
    or public.game_snapshot(room) #>> '{data,viewer,playerId}' <> player_d::text then
    raise exception 'Snapshot or authorized Realtime membership failed';
  end if;
  perform set_config('request.jwt.claim.sub', gen_random_uuid()::text, true);
  if game_private.can_receive_frame('match:' || room)
    or public.game_snapshot(room) ->> 'code' <> 'unauthorized' then
    raise exception 'Outsider could read private match data';
  end if;

  perform set_config('request.jwt.claim.sub', host::text, true);
  answer := public.start_match(room, start_command);
  if answer ->> 'ok' <> 'true' or answer <> public.start_match(room, start_command) then
    raise exception 'Start failed: %', answer;
  end if;
  select started_at into start_time from game_private.matches where id = room;
  if (select count(*) from game_private.active_players
      where match_id = room and abs(extensions.st_distance(position, extensions.st_makepoint(0, 0)) - 24) < 0.001) <> 4 then
    raise exception 'Incorrect spawn positions';
  end if;

  perform set_config('request.jwt.claim.sub', actor_a::text, true);
  answer := public.move_intent(room, move_command, 1, 0);
  if answer ->> 'ok' <> 'true'
    or public.move_intent(room, move_command, 1, 0) <> answer
    or public.move_intent(room, move_command, 0, 1) ->> 'code' <> 'idempotency_conflict'
    or public.move_intent(room, gen_random_uuid(), 1, 1) ->> 'code' <> 'invalid_input'
    or public.move_intent(room, gen_random_uuid(), 'NaN', 0) ->> 'code' <> 'invalid_input' then
    raise exception 'Invalid movement or command replay accepted: %', answer;
  end if;
  update game_private.active_players set move_received_at = start_time + interval '10 ms'
    where match_id = room and id = player_a;
  t := start_time + interval '200 ms';
  perform game_private.advance(room, t);
  if (select abs(extensions.st_x(position) - 25.8) from game_private.active_players
      where match_id = room and id = player_a) > 0.001 then
    raise exception 'Movement did not use the scheduled tick';
  end if;

  -- Controlled positions and explicit logical timestamps avoid sleeps.
  update game_private.active_players
    set position = case id when player_a then extensions.st_makepoint(0, 0)
      when player_b then extensions.st_makepoint(1, 0)
      when player_c then extensions.st_makepoint(2, 0) else extensions.st_makepoint(24, 0) end
    where match_id = room;

  if game_private.play(room, player_b, 'activate_shield', '{}', t) ->> 'ok' <> 'true'
    or game_private.play(room, player_a, 'begin_charge', '{}', t) ->> 'ok' <> 'true'
    or game_private.play(room, player_a, 'release_charge', '{}', t + interval '300 ms') ->> 'ok' <> 'true' then
    raise exception 'Shield or charge actions failed';
  end if;
  select payload into effect_data from game_private.pending_effects
    where match_id = room and payload ->> 'kind' = 'shot' order by ordinal desc limit 1;
  if effect_data ->> 'blocked' <> 'true' or effect_data ->> 'damage' <> '0' then
    raise exception 'RLS did not block nonlethal damage: %', effect_data;
  end if;
  update game_private.active_players set hp = 10,
    shield_until = t + interval '4 seconds' where match_id = room and id = player_b;
  perform game_private.play(room, player_a, 'begin_charge', '{}', t + interval '2 seconds');
  perform game_private.play(room, player_a, 'release_charge', '{}', t + interval '2500 ms');
  if (select hp from game_private.active_players where match_id = room and id = player_b) is distinct from 10 then
    raise exception 'Shielded player failed to block a lethal shot';
  end if;

  if game_private.play(room, player_b, 'request_alliance', jsonb_build_object('target', player_c), t) ->> 'ok' <> 'true' then
    raise exception 'Invitation failed';
  end if;
  select id into request_id from game_private.alliance_requests where match_id = room;
  if game_private.play(room, player_a, 'respond_alliance', jsonb_build_object('request', request_id, 'accept', true), t) ->> 'code' <> 'not_found'
    or game_private.play(room, player_c, 'respond_alliance', jsonb_build_object('request', request_id, 'accept', true), t) ->> 'ok' <> 'true' then
    raise exception 'Alliance authorization or acceptance failed';
  end if;
  set constraints all immediate;
  set constraints all deferred;

  update game_private.active_players set hp = 50 where match_id = room and id = player_c;
  perform game_private.play(room, player_c, 'betray_ally', '{}', t + interval '4 seconds');
  if (select hp from game_private.active_players where match_id = room and id = player_c) is distinct from 60
    or exists (select from game_private.active_players where match_id = room and id = player_b)
    or (select eliminated_at from game_private.participants where match_id = room and id = player_b) is null then
    raise exception 'Betrayal failed to break links, steal HP, or retain the ghost';
  end if;
  perform set_config('request.jwt.claim.sub', actor_b::text, true);
  if public.game_snapshot(room) #>> '{data,viewer,role}' <> 'ghost' then
    raise exception 'Reconnecting ghost lost its identity';
  end if;
  if game_private.play(room, player_b, 'vote_bounty', jsonb_build_object('target', player_c), t + interval '5 seconds') ->> 'ok' <> 'true'
    or game_private.play(room, player_b, 'vote_bounty', jsonb_build_object('target', player_a), t + interval '5 seconds') ->> 'code' <> 'conflict' then
    raise exception 'Ghost vote failed or duplicate accepted';
  end if;
  perform game_private.simulate_step(room, start_time + interval '15 seconds');
  if (select bounty_target_id from game_private.matches where id = room) is distinct from player_c then
    raise exception 'Bounty tally failed';
  end if;

  -- Storm updates apply through shields. The final alliance keeps one row.
  update game_private.active_players set hp = 10, position = extensions.st_makepoint(32, 0)
    where match_id = room and id = player_d;
  perform game_private.simulate_step(room, start_time + interval '30 seconds');
  if exists (select from game_private.active_players where match_id = room and id = player_d) then
    raise exception 'Storm failed to eliminate an outside row';
  end if;
  update game_private.active_players
    set ally_id = case id when player_a then player_c else player_a end
    where match_id = room;
  perform game_private.eliminate(room, array[player_a], start_time + interval '31 seconds', 'overheat');
  perform game_private.flush_frame(room, start_time + interval '31 seconds');
  if (select winner_id from game_private.matches where id = room) is distinct from player_a
    or (select count(*) from game_private.active_players where match_id = room) <> 1
    or (select count(*) from game_private.participants where match_id = room and eliminated_at is not null) <> 3
    or not exists (select from game_private.events where match_id = room and payload #>> '{match,status}' = 'finished') then
    raise exception 'Final alliance did not preserve exactly one qualifying winner';
  end if;
end
$$;

rollback;
