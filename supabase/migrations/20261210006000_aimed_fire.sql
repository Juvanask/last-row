-- Reuse the live combat implementation and its existing range, shield and
-- elimination checks. Explicit aim may miss, while the original RPC auto-aims.
do $$
declare
  definition text := pg_get_functiondef('game_private.play(uuid,uuid,text,jsonb,timestamptz)'::regprocedure);
  original text := 'and extensions.st_dwithin(p.position, other.position, 15)';
  aimed text := original || E'\n        and (not (args ? ''aimTarget'') or other.id = (args ->> ''aimTarget'')::uuid)';
begin
  if strpos(definition, original) = 0 then
    raise exception 'Expected fire range predicate was not found';
  end if;
  execute replace(definition, original, aimed);
end
$$;

create function public.release_charge_aimed(p_match_id uuid, p_command_id uuid, p_target_id uuid)
returns jsonb language sql security definer set search_path = '' as $$
  select game_private.command(
    p_match_id, p_command_id, 'release_charge', jsonb_build_object('aimTarget', p_target_id)
  )
$$;

grant create on schema public to last_row_engine;
alter function public.release_charge_aimed(uuid, uuid, uuid) owner to last_row_engine;
revoke create on schema public from last_row_engine;
revoke all on function public.release_charge_aimed(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.release_charge_aimed(uuid, uuid, uuid) to authenticated;
notify pgrst, 'reload schema';
