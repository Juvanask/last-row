-- Defense-in-depth keeps client publish unavailable even if public Realtime
-- channels are enabled in a project's dashboard.
create function game_private.can_receive_frame(topic_name text)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select
    from game_private.matches m
    where m.id = case when topic_name ~ '^match:[a-f0-9-]{36}$'
      and substring(topic_name from 7) ~ '^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$'
      then substring(topic_name from 7)::uuid end
    and (m.host_user_id = auth.uid() or exists (
      select from game_private.participants p where p.match_id = m.id and p.user_id = auth.uid()
    ))
  )
$$;

grant create on schema game_private to last_row_engine;
alter function game_private.can_receive_frame(text) owner to last_row_engine;
revoke create on schema game_private from last_row_engine;
revoke all on function game_private.can_receive_frame(text) from public, anon, authenticated;
grant execute on function game_private.can_receive_frame(text) to authenticated;

create policy last_row_receive_frame on realtime.messages for select to authenticated
  using (realtime.messages.extension = 'broadcast' and game_private.can_receive_frame(realtime.topic()));
create policy last_row_limit_frame_membership on realtime.messages as restrictive for select to authenticated
  using (realtime.topic() not like 'match:%' or
    (realtime.messages.extension = 'broadcast' and game_private.can_receive_frame(realtime.topic())));
create policy last_row_no_anon_frame on realtime.messages as restrictive for select to anon
  using (realtime.topic() not like 'match:%');
create policy last_row_no_client_publish on realtime.messages as restrictive for insert to authenticated, anon
  with check (realtime.topic() not like 'match:%');

create function game_private.broadcast_frame()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  begin
    perform realtime.send(new.payload, 'frame', 'match:' || new.match_id, true);
  exception when others then
    -- A snapshot still recovers the frame's state if Realtime rejects delivery.
    raise warning 'Last Row Standing frame broadcast failed (%)', sqlstate;
  end;
  return new;
end
$$;

revoke all on function game_private.broadcast_frame() from public, anon, authenticated;
create trigger broadcast_frame after insert on game_private.events
  for each row execute function game_private.broadcast_frame();

create function game_private.recover_ticks()
returns void language plpgsql set search_path = '' set timezone = 'UTC' as $$
declare
  room uuid;
begin
  for room in
    select id from game_private.matches
    where status = 'running' and next_tick_at <= clock_timestamp() - interval '1 second'
    order by next_tick_at limit 10 for update skip locked
  loop
    perform game_private.advance(room, clock_timestamp());
  end loop;
end
$$;

grant create on schema game_private to last_row_engine;
alter function game_private.recover_ticks() owner to last_row_engine;
revoke create on schema game_private from last_row_engine;
revoke all on function game_private.recover_ticks() from public, anon, authenticated;

do $$
begin
  if exists (select from pg_catalog.pg_available_extensions where name = 'pg_cron') then
    create extension if not exists pg_cron;
    begin
      perform cron.schedule('last-row-recover', '1 second', 'select game_private.recover_ticks()');
    exception when invalid_parameter_value or internal_error then
      perform cron.schedule('last-row-recover', '* * * * *', 'select game_private.recover_ticks()');
    end;
  end if;
end
$$;
