begin;

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"79b28248-1474-4c99-a7c4-9b1c4c61af25"}', true);

do $$
declare
  first_match jsonb := public.create_match();
  second_match jsonb := public.create_match();
  snapshot jsonb;
begin
  if first_match ->> 'ok' is distinct from 'true' or first_match is distinct from second_match then
    raise exception 'Host must create and reopen the same lobby';
  end if;
  snapshot := public.game_snapshot((first_match -> 'data' ->> 'matchId')::uuid);
  if snapshot #>> '{data,viewer,role}' is distinct from 'host' then
    raise exception 'The lobby creator must own the match';
  end if;
end
$$;

reset role;
rollback;
