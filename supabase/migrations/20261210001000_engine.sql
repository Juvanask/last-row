create role last_row_engine nologin nobypassrls;
create role last_row_hostile nologin nobypassrls;
grant last_row_engine, last_row_hostile to postgres;

grant usage on schema game_private, extensions, auth to last_row_engine;
grant create on schema game_private to last_row_engine, last_row_hostile;
grant create on schema public to last_row_engine;
grant usage on schema game_private to last_row_hostile;
grant execute on function auth.uid() to last_row_engine;
grant select, insert, update, delete on all tables in schema game_private to last_row_engine;
grant usage on all sequences in schema game_private to last_row_engine;

create policy engine_matches on game_private.matches for all to last_row_engine using (true) with check (true);
create policy engine_participants on game_private.participants for all to last_row_engine using (true) with check (true);
create policy engine_players on game_private.active_players for all to last_row_engine using (true) with check (true);
create policy engine_requests on game_private.alliance_requests for all to last_row_engine using (true) with check (true);
create policy engine_votes on game_private.bounty_votes for all to last_row_engine using (true) with check (true);
create policy engine_receipts on game_private.command_receipts for all to last_row_engine using (true) with check (true);
create policy engine_events on game_private.events for all to last_row_engine using (true) with check (true);
create policy engine_pending on game_private.pending_effects for all to last_row_engine using (true) with check (true);

alter table game_private.matches
  add column simulation_at timestamptz,
  add column last_players jsonb not null default '{}'::jsonb,
  add column announced_final_three boolean not null default false;

create index matches_due_tick_idx on game_private.matches (next_tick_at) where status = 'running';

create function game_private.can_take_shot(shield_until timestamptz)
returns boolean language sql stable set search_path = '' as $$
  select shield_until is null or shield_until <=
    coalesce(nullif(current_setting('last_row.action_at', true), '')::timestamptz, statement_timestamp())
$$;

grant select (match_id, id, hp, shield_until), update (hp)
  on game_private.active_players to last_row_hostile;
create policy hostile_read on game_private.active_players for select to last_row_hostile using (true);
create policy hostile_damage on game_private.active_players for update to last_row_hostile
  using (game_private.can_take_shot(shield_until))
  with check (game_private.can_take_shot(shield_until));

create function game_private.shot_update(match_id uuid, player_id uuid, damage integer)
returns integer language plpgsql security definer set search_path = '' as $$
declare
  applied integer;
begin
  update game_private.active_players as p
    set hp = p.hp - damage
    where p.match_id = shot_update.match_id and p.id = player_id and damage > 0 and p.hp > damage
    returning damage into applied;
  return coalesce(applied, 0);
end
$$;
alter function game_private.shot_update(uuid, uuid, integer) owner to last_row_hostile;
revoke all on function game_private.shot_update(uuid, uuid, integer) from public;
grant execute on function game_private.shot_update(uuid, uuid, integer) to last_row_engine;

create function game_private.ok(data jsonb default 'null'::jsonb)
returns jsonb language sql immutable set search_path = '' as $$
  select jsonb_build_object('ok', true, 'data', data)
$$;

create function game_private.error(code text, retry_at timestamptz default null)
returns jsonb language sql stable set search_path = '' as $$
  select jsonb_strip_nulls(jsonb_build_object('ok', false, 'code', code, 'retryAt', retry_at))
$$;

create function game_private.effect(match_id uuid, effect_at timestamptz, kind text, detail jsonb default '{}'::jsonb)
returns void language sql set search_path = '' as $$
  insert into game_private.pending_effects (match_id, payload)
    values (match_id, jsonb_build_object('kind', kind, 'at', effect_at) || detail)
$$;

create function game_private.radius(started_at timestamptz, at_time timestamptz)
returns double precision language sql immutable set search_path = '' as $$
  select 32 * greatest(0, 1 - greatest(0, extract(epoch from (at_time - started_at)) - 20) / 130)
$$;

create function game_private.point_json(point extensions.geometry)
returns jsonb language sql immutable set search_path = '' as $$
  select jsonb_build_object('x', extensions.st_x(point), 'y', extensions.st_y(point))
$$;

create function game_private.players_payload(room uuid)
returns jsonb language sql stable set search_path = '' as $$
  select coalesce(jsonb_object_agg(p.id, jsonb_build_object(
    'id', p.id, 'name', i.name, 'position', game_private.point_json(p.position),
    'hp', p.hp, 'allyId', p.ally_id, 'shieldUntil', p.shield_until,
    'chargingSince', p.charging_since
  )), '{}'::jsonb)
  from game_private.active_players p
  join game_private.participants i using (match_id, id)
  where p.match_id = room
$$;

create function game_private.match_payload(m game_private.matches)
returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'status', m.status, 'startedAt', m.started_at, 'winnerId', m.winner_id,
    'stormRadius', game_private.radius(m.started_at, m.simulation_at),
    'bountyTargetId', m.bounty_target_id
  )
$$;

create function game_private.flush_frame(room uuid, at_time timestamptz)
returns void language plpgsql set search_path = '' as $$
declare
  m game_private.matches;
  current_players jsonb := game_private.players_payload(room);
  changes jsonb;
  removals jsonb;
  effects jsonb;
begin
  select * into m from game_private.matches where id = room;
  select coalesce(jsonb_agg(value order by key), '[]'::jsonb) into changes
    from jsonb_each(current_players) where value is distinct from m.last_players -> key;
  select coalesce(jsonb_agg(key order by key), '[]'::jsonb) into removals
    from jsonb_object_keys(m.last_players) keys(key) where not current_players ? key;
  with drained as (
    delete from game_private.pending_effects where match_id = room returning ordinal, payload
  )
  select coalesce(jsonb_agg(payload order by ordinal), '[]'::jsonb) into effects from drained;
  if changes = '[]' and removals = '[]' and effects = '[]' then
    -- Once the storm starts shrinking, publish its clock even on idle ticks.
    if m.status <> 'running' or m.simulation_at <= m.started_at + interval '20 seconds' then
      return;
    end if;
  end if;
  update game_private.matches set sequence = sequence + 1, last_players = current_players
    where id = room returning * into m;
  insert into game_private.events (match_id, sequence, payload) values (room, m.sequence,
    jsonb_build_object(
      'version', 1, 'matchId', room, 'sequence', m.sequence::text,
      'serverTime', at_time, 'match', game_private.match_payload(m),
      'upsert', changes, 'remove', removals, 'effects', effects
    ));
end
$$;

create function game_private.track_elimination()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  update game_private.participants
    set eliminated_at = coalesce(nullif(current_setting('last_row.elimination_at', true), '')::timestamptz, clock_timestamp())
    where match_id = old.match_id and id = old.id and eliminated_at is null;
  return old;
end
$$;

create trigger track_elimination after delete on game_private.active_players
for each row execute function game_private.track_elimination();

create function game_private.check_mutual_alliance()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if exists (
    select from game_private.active_players a
    left join game_private.active_players b on b.match_id = a.match_id and b.id = a.ally_id
    where a.match_id = new.match_id and a.id = new.id
      and ((a.ally_id is not null and b.ally_id is distinct from a.id)
        or exists (select from game_private.active_players c
          where c.match_id = a.match_id and c.ally_id = a.id and c.id is distinct from a.ally_id))
  ) then
    raise exception 'Alliances require reciprocal links' using errcode = '23514';
  end if;
  return null;
end
$$;

create constraint trigger check_mutual_alliance
after insert or update of ally_id on game_private.active_players
deferrable initially deferred for each row execute function game_private.check_mutual_alliance();

create function game_private.finish_if_needed(room uuid, at_time timestamptz)
returns void language plpgsql set search_path = '' as $$
declare
  survivors uuid[];
begin
  select array_agg(id order by id) into survivors from game_private.active_players where match_id = room;
  if cardinality(survivors) = 1 then
    update game_private.matches set status = 'finished', winner_id = survivors[1],
      finished_at = at_time, simulation_at = at_time, next_tick_at = null, bounty_target_id = null
      where id = room and status = 'running';
    if found then
      perform game_private.effect(room, at_time, 'winner', jsonb_build_object('playerId', survivors[1]));
    end if;
  elsif cardinality(survivors) between 2 and 3 then
    update game_private.matches set announced_final_three = true where id = room and not announced_final_three;
    if found then
      perform game_private.effect(room, at_time, 'final_three');
    end if;
  end if;
end
$$;

-- Damage callers must hold the match row lock. Classify all victims before cascading.
create function game_private.eliminate(
  room uuid, direct_ids uuid[], at_time timestamptz, cause text, source_id uuid default null,
  damaged_ids uuid[] default '{}'::uuid[], damage integer default 0
)
returns uuid language plpgsql set search_path = '' as $$
declare
  victim_ids uuid[];
  survivor_id uuid;
  victim record;
begin
  if coalesce(cardinality(direct_ids), 0) = 0 then
    update game_private.active_players set hp = hp - damage
      where match_id = room and id = any(damaged_ids);
    return null;
  end if;

  select array_agg(p.id) into victim_ids from game_private.active_players p
    where p.match_id = room and (p.id = any(direct_ids) or p.ally_id = any(direct_ids));

  if not exists (select from game_private.active_players where match_id = room and not id = any(victim_ids)) then
    select id into survivor_id from game_private.active_players where match_id = room
      order by hp desc, id limit 1;
    update game_private.active_players set ally_id = null
      where match_id = room and (id = survivor_id or ally_id = survivor_id);
    victim_ids := array_remove(victim_ids, survivor_id);
    direct_ids := array_remove(direct_ids, survivor_id);
    damaged_ids := array_remove(damaged_ids, survivor_id);
  end if;

  for victim in
    select id, position from game_private.active_players
      where match_id = room and id = any(victim_ids)
      order by (id = any(direct_ids)) desc, id
  loop
    perform game_private.effect(room, at_time, 'eliminated', jsonb_build_object(
      'playerId', victim.id, 'position', game_private.point_json(victim.position),
      'cause', case when victim.id = any(direct_ids) then cause else 'cascade' end,
      'sourceId', source_id
    ));
  end loop;

  perform set_config('last_row.elimination_at', at_time::text, true);
  delete from game_private.active_players where match_id = room and id = any(direct_ids);
  -- If the preserved player was a direct victim, its broken bond leaves
  -- one partner to remove explicitly.
  delete from game_private.active_players where match_id = room and id = any(victim_ids);
  perform set_config('last_row.elimination_at', '', true);
  update game_private.active_players set hp = hp - damage
    where match_id = room and id = any(damaged_ids);

  update game_private.matches set bounty_target_id = null
    where id = room and bounty_target_id = any(victim_ids);
  perform game_private.finish_if_needed(room, at_time);
  return survivor_id;
end
$$;

create function game_private.simulate_step(room uuid, at_time timestamptz)
returns void language plpgsql set search_path = '' as $$
declare
  m game_private.matches;
  elapsed_steps integer;
  center extensions.geometry := extensions.st_makepoint(0, 0);
  safe_radius double precision;
  lethal uuid[];
  nonlethal uuid[];
  affected uuid[];
  who uuid;
begin
  update game_private.matches set simulation_at = at_time, next_tick_at = at_time + interval '200 ms'
    where id = room returning * into m;
  elapsed_steps := (extract(epoch from at_time - m.started_at) * 5)::integer;

  with targets as (
    select id, extensions.st_translate(position, move_x * 1.8, move_y * 1.8) as next_position
    from game_private.active_players
    where match_id = room and (move_x <> 0 or move_y <> 0)
      and move_received_at < at_time and move_received_at + interval '400 ms' > at_time
  ), bounds as (
    select id, next_position, extensions.st_distance(next_position, center) as distance from targets
  )
  update game_private.active_players p
    set position = case when b.distance <= 32 then b.next_position
      else extensions.st_scale(b.next_position, 31.999999999 / b.distance, 31.999999999 / b.distance)
    end
    from bounds b where p.match_id = room and p.id = b.id;

  select array_agg(id order by id), array_agg(id) filter (where hp <= 12),
    array_agg(id) filter (where hp > 12)
    into affected, lethal, nonlethal
    from game_private.active_players where match_id = room and charging_since < at_time - interval '2200 ms';
  if affected is not null then
    update game_private.active_players set charging_since = null, fire_ready_at = at_time + interval '1250 ms'
      where match_id = room and id = any(affected);
    foreach who in array affected loop
      perform game_private.effect(room, at_time, 'overheated', jsonb_build_object('playerId', who));
    end loop;
    perform game_private.eliminate(room, lethal, at_time, 'overheat', null, nonlethal, 12);
  end if;

  if (select status from game_private.matches where id = room) <> 'running' then
    return;
  end if;

  if elapsed_steps >= 750 then
    select array_agg(id) into lethal from game_private.active_players where match_id = room;
    perform game_private.eliminate(room, lethal, at_time, 'timeout');
    return;
  end if;

  if elapsed_steps % 5 = 0 then
    safe_radius := game_private.radius(m.started_at, at_time);
    select array_agg(id) filter (where hp <= 10), array_agg(id) filter (where hp > 10)
      into lethal, nonlethal
      from game_private.active_players
      where match_id = room and not extensions.st_dwithin(position, center, safe_radius);
    perform game_private.eliminate(room, lethal, at_time, 'storm', null, nonlethal, 10);
  end if;

  if elapsed_steps % 75 = 0 and (select status from game_private.matches where id = room) = 'running' then
    select v.target_id into who
      from game_private.bounty_votes v
      join game_private.active_players p on p.match_id = v.match_id and p.id = v.target_id
      where v.match_id = room and v.window_number = elapsed_steps / 75 - 1
      group by v.target_id order by count(*) desc, v.target_id limit 1;
    update game_private.matches set bounty_target_id = who where id = room;
    if m.bounty_target_id is distinct from who then
      perform game_private.effect(room, at_time, 'bounty', jsonb_build_object('targetId', who));
    end if;
  end if;
end
$$;

create function game_private.advance(room uuid, through_time timestamptz)
returns boolean language plpgsql set search_path = '' as $$
declare
  tick_at timestamptz;
begin
  for step in 1..25 loop
    select next_tick_at into tick_at from game_private.matches where id = room;
    if tick_at is null or tick_at > through_time then
      return true;
    end if;
    perform game_private.simulate_step(room, tick_at);
    perform game_private.flush_frame(room, tick_at);
  end loop;
  select next_tick_at into tick_at from game_private.matches where id = room;
  return tick_at is null or tick_at > through_time;
end
$$;

create function public.join_match(p_room_code text, p_name text, p_command_id uuid)
returns jsonb language plpgsql security definer
set search_path = '' set timezone = 'UTC' set lock_timeout = '750ms' as $$
declare
  actor uuid := auth.uid();
  m game_private.matches;
  identity game_private.participants;
  receipt game_private.command_receipts;
  canonical_input jsonb := jsonb_build_object('action', 'join', 'name', btrim(p_name));
  reply jsonb;
  at_time timestamptz;
  slot smallint;
begin
  if actor is null then return game_private.error('unauthorized'); end if;
  if p_command_id is null or p_name is null or char_length(btrim(p_name)) not between 1 and 20 then
    return game_private.error('invalid_input');
  end if;
  select * into m from game_private.matches where room_code = upper(btrim(p_room_code)) for update;
  if not found then return game_private.error('not_found'); end if;
  if m.host_user_id = actor then return game_private.error('unauthorized'); end if;

  select * into receipt from game_private.command_receipts
    where match_id = m.id and actor_user_id = actor and command_id = p_command_id;
  if found then
    if receipt.input <> canonical_input then return game_private.error('idempotency_conflict'); end if;
    return receipt.result;
  end if;

  select * into identity from game_private.participants where match_id = m.id and user_id = actor;
  if found then
    reply := game_private.ok(jsonb_build_object('matchId', m.id, 'playerId', identity.id));
  elsif m.status <> 'lobby' then
    reply := game_private.error('wrong_phase');
  else
    select count(*) into slot from game_private.participants where match_id = m.id;
    if slot >= 100 then
      reply := game_private.error('room_full');
    else
      at_time := clock_timestamp();
      insert into game_private.participants (match_id, user_id, name, spawn_slot, joined_at)
        values (m.id, actor, btrim(p_name), slot, at_time) returning * into identity;
      insert into game_private.active_players (match_id, id, position)
        values (m.id, identity.id, extensions.st_makepoint(0, 0));
      perform game_private.effect(m.id, at_time, 'joined', jsonb_build_object('playerId', identity.id));
      perform game_private.flush_frame(m.id, at_time);
      reply := game_private.ok(jsonb_build_object('matchId', m.id, 'playerId', identity.id));
    end if;
  end if;

  insert into game_private.command_receipts (match_id, actor_user_id, command_id, input, result)
    values (m.id, actor, p_command_id, canonical_input, reply);
  return reply;
end
$$;

create function public.game_snapshot(p_match_id uuid)
returns jsonb language plpgsql stable security definer
set search_path = '' set timezone = 'UTC' as $$
declare
  actor uuid := auth.uid();
  at_time timestamptz := statement_timestamp();
  m game_private.matches;
  identity game_private.participants;
  player game_private.active_players;
  players jsonb;
  invitations jsonb;
  viewer jsonb;
  voted_window integer;
begin
  if actor is null then return game_private.error('unauthorized'); end if;
  select * into m from game_private.matches where id = p_match_id;
  if not found then return game_private.error('not_found'); end if;
  if actor = m.host_user_id then
    viewer := jsonb_build_object('role', 'host');
  else
    select * into identity from game_private.participants where match_id = m.id and user_id = actor;
    if not found then return game_private.error('unauthorized'); end if;
    select * into player from game_private.active_players where match_id = m.id and id = identity.id;
    if found then
      select coalesce(jsonb_agg(jsonb_build_object(
        'id', r.id, 'requesterId', r.requester_id, 'recipientId', r.recipient_id, 'expiresAt', r.expires_at
      ) order by r.expires_at, r.id), '[]'::jsonb) into invitations
        from game_private.alliance_requests r
        where r.match_id = m.id and identity.id in (r.requester_id, r.recipient_id) and r.expires_at > at_time;
      viewer := jsonb_build_object(
        'role', 'player', 'playerId', identity.id, 'invitations', invitations,
        'fireReadyAt', player.fire_ready_at, 'shieldReadyAt', player.shield_ready_at,
        'allyReadyAt', player.ally_ready_at
      );
    else
      select max(window_number) into voted_window from game_private.bounty_votes
        where match_id = m.id and voter_id = identity.id;
      viewer := jsonb_build_object('role', 'ghost', 'playerId', identity.id, 'votedWindow', voted_window);
    end if;
  end if;

  select coalesce(jsonb_agg(value order by key), '[]'::jsonb) into players
    from jsonb_each(game_private.players_payload(m.id));
  return game_private.ok(jsonb_build_object(
    'version', 1, 'matchId', m.id, 'sequence', m.sequence::text, 'serverTime', at_time,
    'match', game_private.match_payload(m), 'players', players, 'viewer', viewer
  ));
end
$$;

create function public.tick_match(p_match_id uuid)
returns jsonb language plpgsql security definer
set search_path = '' set timezone = 'UTC' set lock_timeout = '750ms' as $$
declare
  actor uuid := auth.uid();
  m game_private.matches;
begin
  if actor is null then return game_private.error('unauthorized'); end if;
  if not exists (
    select from game_private.matches where id = p_match_id and host_user_id = actor
    union all
    select from game_private.participants where match_id = p_match_id and user_id = actor
  ) then return game_private.error('unauthorized'); end if;

  select * into m from game_private.matches where id = p_match_id for update;
  if not found then return game_private.error('not_found'); end if;
  return game_private.ok(jsonb_build_object('caughtUp', game_private.advance(m.id, clock_timestamp())));
end
$$;

create function game_private.play(
  room uuid, player_id uuid, action text, args jsonb, at_time timestamptz
)
returns jsonb language plpgsql set search_path = '' as $$
declare
  m game_private.matches;
  p game_private.active_players;
  target game_private.active_players;
  invitation game_private.alliance_requests;
  target_id uuid;
  elapsed_ms numeric;
  damage integer;
  damage_applied integer := 0;
  blocked boolean := false;
  x double precision;
  y double precision;
begin
  select * into m from game_private.matches where id = room;
  if m.status <> 'running' then return game_private.error('wrong_phase'); end if;
  select * into p from game_private.active_players where match_id = room and id = player_id;

  if action = 'vote_bounty' then
    if found then return game_private.error('not_ghost'); end if;
    target_id := (args ->> 'target')::uuid;
    if not exists (select from game_private.active_players where match_id = room and id = target_id) then
      return game_private.error('not_found');
    end if;
    insert into game_private.bounty_votes (match_id, voter_id, target_id, window_number)
      values (room, player_id, target_id, floor(extract(epoch from at_time - m.started_at) / 15))
      on conflict do nothing;
    if not found then return game_private.error('conflict'); end if;
    return game_private.ok();
  end if;

  if not found then return game_private.error('not_alive'); end if;
  case action
  when 'move_intent' then
    x := (args ->> 'x')::double precision;
    y := (args ->> 'y')::double precision;
    if x is null or y is null or not (x between -1 and 1 and y between -1 and 1) then
      return game_private.error('invalid_input');
    end if;
    -- Ignore inputs that are far below joystick precision and whose squares
    -- could underflow PostgreSQL's float multiplication.
    if abs(x) < 1e-12 then x := 0; end if;
    if abs(y) < 1e-12 then y := 0; end if;
    if x*x + y*y > 1 then return game_private.error('invalid_input'); end if;
    if at_time < p.move_received_at + interval '200 ms' then
      return game_private.error('rate_limited', p.move_received_at + interval '200 ms');
    end if;
    update game_private.active_players set move_x = x, move_y = y, move_received_at = at_time
      where match_id = room and id = p.id;

  when 'begin_charge' then
    if p.charging_since is not null then return game_private.error('conflict'); end if;
    if at_time < p.fire_ready_at then return game_private.error('cooldown', p.fire_ready_at); end if;
    update game_private.active_players set charging_since = at_time where match_id = room and id = p.id;
    perform game_private.effect(room, at_time, 'charged', jsonb_build_object('playerId', p.id));

  when 'release_charge' then
    if p.charging_since is null then return game_private.error('conflict'); end if;
    elapsed_ms := extract(epoch from at_time - p.charging_since) * 1000;
    update game_private.active_players set charging_since = null,
      fire_ready_at = case when elapsed_ms >= 200 then at_time + interval '1250 ms' else fire_ready_at end
      where match_id = room and id = p.id;
    if elapsed_ms < 200 then return game_private.ok(); end if;
    if elapsed_ms > 2200 then
      perform game_private.effect(room, at_time, 'overheated', jsonb_build_object('playerId', p.id));
      perform game_private.eliminate(room,
        case when p.hp <= 12 then array[p.id] else '{}'::uuid[] end,
        at_time, 'overheat', null,
        case when p.hp > 12 then array[p.id] else '{}'::uuid[] end, 12);
      return game_private.ok();
    end if;

    select other.* into target from game_private.active_players other
      where other.match_id = room and other.id <> p.id and other.id is distinct from p.ally_id
        and extensions.st_dwithin(p.position, other.position, 15)
      order by extensions.st_distance(p.position, other.position), other.id limit 1;
    if found then
      damage := 12 + floor((least(elapsed_ms, 1600) - 200) * 28 / 1400);
      if p.ally_id is not null then damage := damage * 5 / 4; end if;
      if target.id = m.bounty_target_id then damage := damage + 10; end if;

      perform set_config('last_row.action_at', at_time::text, true);
      if target.hp > damage then
        damage_applied := game_private.shot_update(room, target.id, damage);
        blocked := damage_applied = 0;
      elsif game_private.can_take_shot(target.shield_until) then
        damage_applied := target.hp;
      else
        blocked := true;
      end if;
      perform set_config('last_row.action_at', '', true);
    end if;
    perform game_private.effect(room, at_time, 'shot', jsonb_build_object(
      'playerId', p.id, 'targetId', target.id, 'damage', damage_applied, 'blocked', blocked));
    if damage_applied > 0 and damage_applied = target.hp then
      perform game_private.eliminate(room, array[target.id], at_time, 'shot', p.id);
    end if;

  when 'activate_shield' then
    if at_time < p.shield_ready_at then return game_private.error('cooldown', p.shield_ready_at); end if;
    update game_private.active_players set shield_until = at_time + interval '1500 ms',
      shield_ready_at = at_time + interval '7 seconds' where match_id = room and id = p.id;
    perform game_private.effect(room, at_time, 'shielded', jsonb_build_object('playerId', p.id));

  when 'request_alliance' then
    target_id := (args ->> 'target')::uuid;
    if target_id = p.id then return game_private.error('invalid_input'); end if;
    select * into target from game_private.active_players where match_id = room and id = target_id;
    if not found then return game_private.error('not_found'); end if;
    if p.ally_id is not null or target.ally_id is not null then return game_private.error('conflict'); end if;
    if at_time < greatest(p.ally_ready_at, target.ally_ready_at) then
      return game_private.error('cooldown', greatest(p.ally_ready_at, target.ally_ready_at));
    end if;
    if not extensions.st_dwithin(p.position, target.position, 12) then
      return game_private.error('out_of_range');
    end if;
    delete from game_private.alliance_requests where match_id = room and requester_id = p.id and expires_at <= at_time;
    insert into game_private.alliance_requests (match_id, requester_id, recipient_id, expires_at)
      values (room, p.id, target.id, at_time + interval '10 seconds') on conflict do nothing;
    if not found then return game_private.error('conflict'); end if;

  when 'respond_alliance' then
    if args ->> 'accept' is null then return game_private.error('invalid_input'); end if;
    select * into invitation from game_private.alliance_requests
      where match_id = room and id = (args ->> 'request')::uuid and recipient_id = p.id and expires_at > at_time;
    if not found then return game_private.error('not_found'); end if;
    delete from game_private.alliance_requests where match_id = room and id = invitation.id;
    if not (args ->> 'accept')::boolean then return game_private.ok(); end if;

    select * into target from game_private.active_players where match_id = room and id = invitation.requester_id;
    if not found then return game_private.error('not_found'); end if;
    if p.ally_id is not null or target.ally_id is not null then return game_private.error('conflict'); end if;
    if at_time < greatest(p.ally_ready_at, target.ally_ready_at) then
      return game_private.error('cooldown', greatest(p.ally_ready_at, target.ally_ready_at));
    end if;
    if not extensions.st_dwithin(p.position, target.position, 12) then
      return game_private.error('out_of_range');
    end if;
    update game_private.active_players set ally_id = case when id = p.id then target.id else p.id end
      where match_id = room and id in (p.id, target.id);
    delete from game_private.alliance_requests where match_id = room
      and (requester_id in (p.id, target.id) or recipient_id in (p.id, target.id));
    perform game_private.effect(room, at_time, 'allied', jsonb_build_object('playerId', p.id, 'partnerId', target.id));

  when 'betray_ally' then
    select * into target from game_private.active_players where match_id = room and id = p.ally_id;
    if not found then return game_private.error('conflict'); end if;
    damage := least(30, target.hp);
    update game_private.active_players set ally_id = null, ally_ready_at = at_time + interval '10 seconds',
      hp = case when id = p.id then least(100, hp + damage) else hp end
      where match_id = room and id in (p.id, target.id);
    perform game_private.effect(room, at_time, 'betrayed', jsonb_build_object('playerId', p.id, 'partnerId', target.id));
    if target.hp <= 30 then
      perform game_private.eliminate(room, array[target.id], at_time, 'betrayal', p.id);
    else
      update game_private.active_players set hp = hp - damage where match_id = room and id = target.id;
    end if;
  else
    return game_private.error('invalid_input');
  end case;
  return game_private.ok();
end
$$;

create function game_private.command(
  room uuid, command_id uuid, action text, args jsonb default '{}'::jsonb
)
returns jsonb language plpgsql security definer
set search_path = '' set timezone = 'UTC' set lock_timeout = '750ms' as $$
declare
  actor uuid := auth.uid();
  m game_private.matches;
  player_id uuid;
  receipt game_private.command_receipts;
  input jsonb := args || jsonb_build_object('action', action);
  reply jsonb;
  at_time timestamptz;
  roster_size integer;
begin
  if actor is null then return game_private.error('unauthorized'); end if;
  if command_id is null or room is null then return game_private.error('invalid_input'); end if;
  if not exists (
    select from game_private.matches where id = room and host_user_id = actor
    union all
    select from game_private.participants where match_id = room and user_id = actor
  ) then return game_private.error('unauthorized'); end if;

  select * into m from game_private.matches where id = room for update;
  if not found then return game_private.error('not_found'); end if;
  if action = 'start_match' then
    if m.host_user_id <> actor then return game_private.error('unauthorized'); end if;
  else
    select id into player_id from game_private.participants where match_id = room and user_id = actor;
    if not found then return game_private.error('unauthorized'); end if;
  end if;

  select * into receipt from game_private.command_receipts cr
    where cr.match_id = room and cr.actor_user_id = actor and cr.command_id = command.command_id;
  if found then
    if receipt.input <> input then return game_private.error('idempotency_conflict'); end if;
    return receipt.result;
  end if;

  at_time := clock_timestamp();
  if action = 'start_match' then
    select count(*) into roster_size from game_private.active_players where match_id = room;
    if m.status <> 'lobby' then
      reply := game_private.error('wrong_phase');
    elsif roster_size < 2 then
      reply := game_private.error('too_few_players');
    else
      update game_private.matches set status = 'running', started_at = at_time, simulation_at = at_time,
        next_tick_at = at_time + interval '200 ms' where id = room;
      update game_private.active_players p set position = extensions.st_makepoint(
        24 * cos(2 * pi() * i.spawn_slot / roster_size),
        24 * sin(2 * pi() * i.spawn_slot / roster_size))
        from game_private.participants i where p.match_id = room and i.match_id = room and i.id = p.id;
      perform game_private.effect(room, at_time, 'started');
      perform game_private.finish_if_needed(room, at_time);
      perform game_private.flush_frame(room, at_time);
      reply := game_private.ok();
    end if;
  else
    if not game_private.advance(room, at_time) then return game_private.error('catching_up'); end if;
    reply := game_private.play(room, player_id, action, args, at_time);
    if m.status = 'running' and (select status from game_private.matches where id = room) = 'finished' then
      perform game_private.flush_frame(room, at_time);
    end if;
  end if;

  insert into game_private.command_receipts (match_id, actor_user_id, command_id, input, result)
    values (room, actor, command_id, input, reply);
  return reply;
end
$$;

create function public.start_match(p_match_id uuid, p_command_id uuid)
returns jsonb language sql security definer set search_path = '' as $$
  select game_private.command(p_match_id, p_command_id, 'start_match')
$$;

create function public.move_intent(p_match_id uuid, p_command_id uuid, p_x double precision, p_y double precision)
returns jsonb language sql security definer set search_path = '' as $$
  select game_private.command(p_match_id, p_command_id, 'move_intent', jsonb_build_object('x', p_x, 'y', p_y))
$$;

create function public.begin_charge(p_match_id uuid, p_command_id uuid)
returns jsonb language sql security definer set search_path = '' as $$
  select game_private.command(p_match_id, p_command_id, 'begin_charge')
$$;

create function public.release_charge(p_match_id uuid, p_command_id uuid)
returns jsonb language sql security definer set search_path = '' as $$
  select game_private.command(p_match_id, p_command_id, 'release_charge')
$$;

create function public.activate_shield(p_match_id uuid, p_command_id uuid)
returns jsonb language sql security definer set search_path = '' as $$
  select game_private.command(p_match_id, p_command_id, 'activate_shield')
$$;

create function public.request_alliance(p_match_id uuid, p_command_id uuid, p_target_id uuid)
returns jsonb language sql security definer set search_path = '' as $$
  select game_private.command(p_match_id, p_command_id, 'request_alliance', jsonb_build_object('target', p_target_id))
$$;

create function public.respond_alliance(p_match_id uuid, p_command_id uuid, p_request_id uuid, p_accept boolean)
returns jsonb language sql security definer set search_path = '' as $$
  select game_private.command(p_match_id, p_command_id, 'respond_alliance', jsonb_build_object('request', p_request_id, 'accept', p_accept))
$$;

create function public.betray_ally(p_match_id uuid, p_command_id uuid)
returns jsonb language sql security definer set search_path = '' as $$
  select game_private.command(p_match_id, p_command_id, 'betray_ally')
$$;

create function public.vote_bounty(p_match_id uuid, p_command_id uuid, p_target_id uuid)
returns jsonb language sql security definer set search_path = '' as $$
  select game_private.command(p_match_id, p_command_id, 'vote_bounty', jsonb_build_object('target', p_target_id))
$$;

-- Record owner and grants explicitly, including every exposed RPC.
do $$
declare
  f record;
begin
  for f in
    select n.nspname as schema_name, p.proname, pg_get_function_identity_arguments(p.oid) as args
    from pg_catalog.pg_proc p join pg_catalog.pg_namespace n on n.oid = p.pronamespace
    where (n.nspname = 'game_private' and p.proname <> 'shot_update')
      or (n.nspname = 'public' and p.proname in (
        'join_match', 'game_snapshot', 'tick_match', 'start_match', 'move_intent',
        'begin_charge', 'release_charge', 'activate_shield', 'request_alliance',
        'respond_alliance', 'betray_ally', 'vote_bounty'
      ))
  loop
    execute format('alter function %I.%I(%s) owner to last_row_engine', f.schema_name, f.proname, f.args);
    execute format('revoke all on function %I.%I(%s) from public, anon, authenticated', f.schema_name, f.proname, f.args);
    if f.schema_name = 'public' then
      execute format('grant execute on function %I.%I(%s) to authenticated', f.schema_name, f.proname, f.args);
    end if;
  end loop;
end
$$;

grant execute on function game_private.can_take_shot(timestamptz) to last_row_hostile;
revoke create on schema game_private from last_row_engine, last_row_hostile;
revoke create on schema public from last_row_engine;
