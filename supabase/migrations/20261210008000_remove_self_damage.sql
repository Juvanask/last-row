-- A stale or overheld charge still expires and enters cooldown.
-- It never damages the player who is charging.
do $$
declare
  fire text := pg_get_functiondef('game_private.play(uuid,uuid,text,jsonb,timestamptz)'::regprocedure);
  tick text := pg_get_functiondef('game_private.simulate_step(uuid,timestamptz)'::regprocedure);
  fire_damage text := $body$    perform game_private.eliminate(room,
        case when p.hp <= 12 then array[p.id] else '{}'::uuid[] end,
        at_time, 'overheat', null,
        case when p.hp > 12 then array[p.id] else '{}'::uuid[] end, 12);$body$;
  tick_damage text := '    perform game_private.eliminate(room, lethal, at_time, ''overheat'', null, nonlethal, 12);';
begin
  if strpos(fire, fire_damage) = 0 or strpos(tick, tick_damage) = 0 then
    raise exception 'Expected overheat damage calls were not found';
  end if;
  execute replace(fire, fire_damage, '');
  execute replace(tick, tick_damage, '');
end
$$;
