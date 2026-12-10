-- Hosted Supabase may reserve the ability to grant USAGE on auth.
-- Read the verified request subject supplied by PostgREST and Realtime.
create function game_private.request_user_id()
returns uuid language sql stable set search_path = '' as $$
  select coalesce(
    nullif(current_setting('request.jwt.claim.sub', true), ''),
    nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub'
  )::uuid
$$;

revoke all on function game_private.request_user_id() from public, anon, authenticated;
grant execute on function game_private.request_user_id() to last_row_engine;

-- Replace only the identity lookup. Preserve existing function owners,
-- execution grants and security settings on already deployed projects.
do $$
declare
  routine regprocedure;
  definition text;
begin
  foreach routine in array array[
    'public.join_match(text,text,uuid)'::regprocedure,
    'public.game_snapshot(uuid)'::regprocedure,
    'public.tick_match(uuid)'::regprocedure,
    'game_private.command(uuid,uuid,text,jsonb)'::regprocedure,
    'game_private.can_receive_frame(text)'::regprocedure
  ]
  loop
    definition := pg_get_functiondef(routine);
    execute replace(definition, 'auth.uid()', 'game_private.request_user_id()');
  end loop;
end
$$;
