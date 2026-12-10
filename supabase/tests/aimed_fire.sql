begin;

do $$
declare
  room uuid;
  shooter uuid := gen_random_uuid();
  nearer uuid := gen_random_uuid();
  target uuid := gen_random_uuid();
  far_away uuid := gen_random_uuid();
  now_at timestamptz := clock_timestamp();
  reply jsonb;
begin
  insert into game_private.matches (room_code, host_user_id, status, started_at, next_tick_at)
    values ('AIM222', gen_random_uuid(), 'running', now_at - interval '2 seconds', now_at + interval '200 ms')
    returning id into room;

  insert into game_private.participants (match_id, id, user_id, name, spawn_slot) values
    (room, shooter, gen_random_uuid(), 'Shooter', 0),
    (room, nearer, gen_random_uuid(), 'Nearer', 1),
    (room, target, gen_random_uuid(), 'Target', 2),
    (room, far_away, gen_random_uuid(), 'Far away', 3);
  insert into game_private.active_players (match_id, id, position, charging_since) values
    (room, shooter, extensions.st_makepoint(0, 0), now_at - interval '1 second'),
    (room, nearer, extensions.st_makepoint(1, 0), null),
    (room, target, extensions.st_makepoint(5, 0), null),
    (room, far_away, extensions.st_makepoint(20, 0), null);

  reply := game_private.play(room, shooter, 'release_charge', jsonb_build_object('aimTarget', target), now_at);
  if reply ->> 'ok' is distinct from 'true'
    or (select hp from game_private.active_players where match_id = room and id = target) >= 100
    or (select hp from game_private.active_players where match_id = room and id = nearer) <> 100 then
    raise exception 'Directed fire did not hit the selected in-range rival';
  end if;

  update game_private.active_players set charging_since = now_at - interval '1 second'
    where match_id = room and id = shooter;
  perform game_private.play(room, shooter, 'release_charge', jsonb_build_object('aimTarget', far_away), now_at);
  if (select hp from game_private.active_players where match_id = room and id = nearer) <> 100
    or (select hp from game_private.active_players where match_id = room and id = far_away) <> 100 then
    raise exception 'Out-of-range directed fire must miss';
  end if;
end
$$;

rollback;
