alter table game_private.participants
  add column character text check (character in ('volt', 'nova', 'flux', 'ember', 'pulse', 'orbit'));

create or replace function game_private.players_payload(room uuid)
returns jsonb language sql stable set search_path = '' as $$
  select coalesce(jsonb_object_agg(p.id, jsonb_build_object(
    'id', p.id, 'name', i.name, 'character', i.character,
    'position', game_private.point_json(p.position), 'hp', p.hp,
    'allyId', p.ally_id, 'shieldUntil', p.shield_until, 'chargingSince', p.charging_since
  )), '{}'::jsonb)
  from game_private.active_players p
  join game_private.participants i using (match_id, id)
  where p.match_id = room
$$;

create function public.join_match_character(
  p_room_code text, p_name text, p_command_id uuid, p_character text
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  reply jsonb;
  room uuid;
  player uuid;
begin
  if p_character is null or p_character not in ('volt', 'nova', 'flux', 'ember', 'pulse', 'orbit') then
    return game_private.error('invalid_input');
  end if;

  reply := public.join_match(p_room_code, p_name, p_command_id);
  if reply ->> 'ok' = 'true' then
    room := (reply #>> '{data,matchId}')::uuid;
    player := (reply #>> '{data,playerId}')::uuid;
    -- join_match still holds the match lock. Keep the first selection on retry.
    update game_private.participants p
    set character = p_character
    where p.match_id = room and p.id = player and p.character is null
      and exists (select from game_private.matches m where m.id = room and m.status = 'lobby');
    if found then perform game_private.flush_frame(room, clock_timestamp()); end if;
  end if;
  return reply;
end
$$;

grant create on schema public to last_row_engine;
alter function public.join_match_character(text, text, uuid, text) owner to last_row_engine;
revoke create on schema public from last_row_engine;
revoke all on function public.join_match_character(text, text, uuid, text) from public, anon, authenticated;
grant execute on function public.join_match_character(text, text, uuid, text) to authenticated;

notify pgrst, 'reload schema';
