begin;

insert into game_private.matches (room_code, host_user_id)
values ('CAST22', '9a02e413-cd3b-4937-8e5d-bb0425970aac');

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"599ea976-ea55-4262-af1e-f38a2c5f1445"}', true);

do $$
declare
  command_id uuid := gen_random_uuid();
  joined jsonb;
  snapshot jsonb;
begin
  if public.join_match_character('CAST22', 'Pilot', command_id, 'unknown') ->> 'code'
    is distinct from 'invalid_input' then
    raise exception 'Unknown characters must be rejected';
  end if;
  joined := public.join_match_character('CAST22', 'Pilot', command_id, 'nova');
  if joined ->> 'ok' is distinct from 'true' then
    raise exception 'Character join failed: %', joined;
  end if;
  if public.join_match_character('CAST22', 'Pilot', command_id, 'flux') is distinct from joined then
    raise exception 'A retried character join changed the player identity';
  end if;
  snapshot := public.game_snapshot((joined #>> '{data,matchId}')::uuid);
  if snapshot #>> '{data,players,0,character}' is distinct from 'nova' then
    raise exception 'The first character choice must appear in the snapshot';
  end if;
end
$$;

reset role;
rollback;
