alter table game_private.matches add column solo_owner uuid;
alter table game_private.participants add column is_bot boolean not null default false;
create unique index one_running_solo_match_per_player
  on game_private.matches (solo_owner) where solo_owner is not null and status = 'running';

create or replace function game_private.match_payload(m game_private.matches)
returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'status', m.status, 'startedAt', m.started_at, 'winnerId', m.winner_id,
    'stormRadius', game_private.radius(m.started_at, m.simulation_at),
    'bountyTargetId', m.bounty_target_id, 'solo', m.solo_owner is not null
  )
$$;

create function public.start_solo(p_name text, p_character text)
returns jsonb language plpgsql security definer set search_path = '' set timezone = 'UTC'
set lock_timeout = '2s' as $$
declare
  actor uuid := game_private.request_user_id();
  name text := btrim(coalesce(nullif(btrim(p_name), ''), 'Pilot'));
  room uuid;
  code text;
  at_time timestamptz;
  roster text[] := array['BOT Vex', 'BOT Kilo', 'BOT Nyx', 'BOT Sable'];
  skins text[] := array['nova', 'flux', 'ember', 'orbit'];
  seat integer;
  row_id uuid;
begin
  if actor is null then return game_private.error('unauthorized'); end if;
  if char_length(name) > 20 or p_character is null
    or p_character not in ('volt','nova','flux','ember','pulse','orbit') then
    return game_private.error('invalid_input');
  end if;
  perform pg_advisory_xact_lock(hashtextextended('last-row-solo:' || actor::text, 0));
  select id, room_code into room, code from game_private.matches
    where solo_owner = actor and status = 'running';
  if found then
    return game_private.ok(jsonb_build_object('matchId', room, 'roomCode', code));
  end if;

  at_time := clock_timestamp();
  for attempt in 1..8 loop
    code := upper(substr(translate(gen_random_uuid()::text, '01', 'gh'), 1, 6));
    -- The human is a player. A synthetic host ID keeps host-only RPCs separate.
    insert into game_private.matches (
      room_code, host_user_id, solo_owner, status, started_at, simulation_at, next_tick_at
    ) values (code, gen_random_uuid(), actor, 'running', at_time, at_time, at_time + interval '200 ms')
    on conflict (room_code) do nothing returning id into room;
    if found then exit; end if;
  end loop;
  if room is null then return game_private.error('conflict'); end if;

  for seat in 0..4 loop
    insert into game_private.participants (match_id, user_id, name, spawn_slot, joined_at, character, is_bot)
      values (room, case when seat = 0 then actor else gen_random_uuid() end,
        case when seat = 0 then name else roster[seat] end, seat, at_time,
        case when seat = 0 then p_character else skins[seat] end, seat <> 0)
      returning id into row_id;
    insert into game_private.active_players (match_id, id, hp, position)
      values (room, row_id, case when seat = 0 then 100 else 75 end,
        extensions.st_makepoint(11 * cos(2 * pi() * seat / 5), 11 * sin(2 * pi() * seat / 5)));
  end loop;

  perform game_private.effect(room, at_time, 'started');
  perform game_private.flush_frame(room, at_time);
  return game_private.ok(jsonb_build_object('matchId', room, 'roomCode', code));
end
$$;

create function game_private.play_solo_bots(room uuid, at_time timestamptz)
returns void language plpgsql set search_path = '' as $$
declare
  m game_private.matches;
  bot record;
  enemy record;
  invitation uuid;
  dx double precision;
  dy double precision;
  distance double precision;
  step_number integer;
  safe_radius double precision;
begin
  select * into m from game_private.matches where id = room;
  if m.solo_owner is null or m.status <> 'running' then return; end if;
  step_number := round(extract(epoch from at_time - m.started_at) * 5);
  safe_radius := game_private.radius(m.started_at, at_time);

  for bot in
    select a.*, p.spawn_slot from game_private.active_players a
      join game_private.participants p using (match_id, id)
      where a.match_id = room and p.is_bot order by p.spawn_slot
  loop
    if (select status from game_private.matches where id = room) <> 'running' then return; end if;
    if not exists (select from game_private.active_players where match_id = room and id = bot.id) then continue; end if;

    if step_number % 5 = bot.spawn_slot then
      select r.id into invitation from game_private.alliance_requests r
        where r.match_id = room and r.recipient_id = bot.id and r.expires_at > at_time
        order by expires_at limit 1;
      if found then
        perform game_private.play(room, bot.id, 'respond_alliance',
          jsonb_build_object('request', invitation, 'accept', true), at_time);
        continue;
      end if;
    end if;

    select a.id, a.position, a.charging_since into enemy
      from game_private.active_players a
      where a.match_id = room and a.id <> bot.id and a.id is distinct from bot.ally_id
      order by extensions.st_distance(bot.position, a.position), a.id limit 1;
    if not found then continue; end if;
    dx := extensions.st_x(enemy.position) - extensions.st_x(bot.position);
    dy := extensions.st_y(enemy.position) - extensions.st_y(bot.position);
    distance := sqrt(dx * dx + dy * dy);

    if bot.charging_since is not null then
      if at_time - bot.charging_since >= interval '600 ms' + bot.spawn_slot * interval '100 ms' then
        perform game_private.play(room, bot.id, 'release_charge', '{}'::jsonb, at_time);
      end if;
    elsif distance <= 15 and step_number % 6 = bot.spawn_slot then
      perform game_private.play(room, bot.id, 'begin_charge', '{}'::jsonb, at_time);
    elsif distance <= 15 and enemy.charging_since is not null and step_number % 8 = bot.spawn_slot then
      perform game_private.play(room, bot.id, 'activate_shield', '{}'::jsonb, at_time);
    end if;

    -- Head inward near the storm. Otherwise pursue or circle opponents.
    if not extensions.st_dwithin(bot.position, extensions.st_makepoint(0, 0), greatest(1, safe_radius - 3)) then
      dx := -extensions.st_x(bot.position);
      dy := -extensions.st_y(bot.position);
    elsif distance < 8 then
      dx := -dy;
      dy := extensions.st_x(enemy.position) - extensions.st_x(bot.position);
    end if;
    distance := greatest(1, sqrt(dx * dx + dy * dy));
    perform game_private.play(room, bot.id, 'move_intent',
      jsonb_build_object('x', dx * 0.67 / distance, 'y', dy * 0.67 / distance), at_time);
  end loop;
end
$$;

create or replace function game_private.advance(room uuid, through_time timestamptz)
returns boolean language plpgsql set search_path = '' as $$
declare
  tick_at timestamptz;
  solo_match boolean;
begin
  select solo_owner is not null into solo_match from game_private.matches where id = room;
  for step in 1..25 loop
    select next_tick_at into tick_at from game_private.matches where id = room;
    if tick_at is null or tick_at > through_time then return true; end if;
    perform game_private.simulate_step(room, tick_at);
    if solo_match then perform game_private.play_solo_bots(room, tick_at); end if;
    perform game_private.flush_frame(room, tick_at);
  end loop;
  select next_tick_at into tick_at from game_private.matches where id = room;
  return tick_at is null or tick_at > through_time;
end
$$;

grant create on schema public to last_row_engine;
alter function public.start_solo(text, text) owner to last_row_engine;
revoke create on schema public from last_row_engine;
revoke all on function public.start_solo(text, text) from public, anon, authenticated;
grant execute on function public.start_solo(text, text) to authenticated;
revoke all on function game_private.play_solo_bots(uuid, timestamptz) from public, anon, authenticated;
grant execute on function game_private.play_solo_bots(uuid, timestamptz) to last_row_engine;
notify pgrst, 'reload schema';
