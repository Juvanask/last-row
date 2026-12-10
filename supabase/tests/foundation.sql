begin;

do $$
declare
  room uuid;
  first_player uuid;
  second_player uuid;
begin
  if has_schema_privilege('authenticated', 'game_private', 'USAGE')
    or has_table_privilege('authenticated', 'game_private.active_players', 'UPDATE')
    or has_table_privilege('anon', 'game_private.participants', 'SELECT') then
    raise exception 'Browser roles have direct state access';
  end if;

  insert into game_private.matches (room_code, host_user_id)
    values ('TEST22', gen_random_uuid()) returning id into room;
  insert into game_private.participants (match_id, user_id, name, spawn_slot)
    values (room, gen_random_uuid(), 'One', 0) returning id into first_player;
  insert into game_private.participants (match_id, user_id, name, spawn_slot)
    values (room, gen_random_uuid(), 'Two', 1) returning id into second_player;

  insert into game_private.active_players (match_id, id, position) values
    (room, first_player, extensions.st_makepoint(1, 0)),
    (room, second_player, extensions.st_makepoint(2, 0));
  update game_private.active_players
    set ally_id = case id when first_player then second_player else first_player end
    where match_id = room;

  delete from game_private.active_players where match_id = room and id = first_player;
  if exists (select from game_private.active_players where match_id = room) then
    raise exception 'Partner survived a cascading delete';
  end if;
  if (select count(*) from game_private.participants where match_id = room) <> 2 then
    raise exception 'Cascading delete removed a durable identity';
  end if;

  delete from game_private.matches where id = room;
end
$$;

rollback;
