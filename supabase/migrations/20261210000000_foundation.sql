create schema if not exists extensions;
create extension if not exists postgis with schema extensions;
create schema game_private;
revoke all on schema game_private from public, anon, authenticated;

create table game_private.matches (
  id uuid primary key default gen_random_uuid(),
  room_code text not null unique check (room_code ~ '^[A-Z2-9]{6}$'),
  host_user_id uuid not null,
  status text not null default 'lobby' check (status in ('lobby', 'running', 'finished')),
  created_at timestamptz not null default clock_timestamp(),
  started_at timestamptz,
  finished_at timestamptz,
  next_tick_at timestamptz,
  winner_id uuid,
  bounty_target_id uuid,
  sequence bigint not null default 0 check (sequence >= 0),
  check (
    (status = 'lobby' and started_at is null and next_tick_at is null and finished_at is null and winner_id is null)
    or (status = 'running' and started_at is not null and next_tick_at > started_at and next_tick_at is not null and finished_at is null and winner_id is null)
    or (status = 'finished' and started_at is not null and next_tick_at is null and finished_at >= started_at and finished_at is not null and winner_id is not null)
  )
);

create table game_private.participants (
  match_id uuid not null references game_private.matches on delete cascade,
  id uuid not null default gen_random_uuid(),
  user_id uuid not null,
  name text not null check (char_length(btrim(name)) between 1 and 20),
  spawn_slot smallint not null check (spawn_slot between 0 and 99),
  joined_at timestamptz not null default clock_timestamp(),
  eliminated_at timestamptz,
  primary key (match_id, id),
  unique (match_id, user_id),
  unique (match_id, spawn_slot),
  check (eliminated_at is null or eliminated_at >= joined_at)
);

alter table game_private.matches
  add foreign key (id, winner_id) references game_private.participants (match_id, id),
  add foreign key (id, bounty_target_id) references game_private.participants (match_id, id);

create table game_private.active_players (
  match_id uuid not null,
  id uuid not null,
  hp smallint not null default 100 check (hp between 1 and 100),
  position extensions.geometry(Point, 0) not null
    check (not extensions.st_isempty(position) and extensions.st_dwithin(
      position, extensions.st_setsrid(extensions.st_makepoint(0, 0), 0), 32
    )),
  ally_id uuid check (ally_id <> id),
  move_x double precision not null default 0,
  move_y double precision not null default 0,
  move_received_at timestamptz,
  charging_since timestamptz,
  fire_ready_at timestamptz,
  shield_until timestamptz,
  shield_ready_at timestamptz,
  ally_ready_at timestamptz,
  primary key (match_id, id),
  foreign key (match_id, id) references game_private.participants on delete cascade,
  foreign key (match_id, ally_id) references game_private.active_players on delete cascade,
  unique (match_id, ally_id),
  check (move_x * move_x + move_y * move_y <= 1)
);
create index active_players_position_idx on game_private.active_players using gist (position);

create table game_private.alliance_requests (
  match_id uuid not null,
  id uuid not null default gen_random_uuid(),
  requester_id uuid not null,
  recipient_id uuid not null,
  expires_at timestamptz not null,
  primary key (match_id, id),
  unique (match_id, requester_id),
  foreign key (match_id, requester_id) references game_private.active_players on delete cascade,
  foreign key (match_id, recipient_id) references game_private.active_players on delete cascade,
  check (requester_id <> recipient_id)
);
create index alliance_requests_recipient_idx on game_private.alliance_requests (match_id, recipient_id);

create table game_private.bounty_votes (
  match_id uuid not null,
  voter_id uuid not null,
  target_id uuid not null,
  window_number integer not null check (window_number >= 0),
  primary key (match_id, window_number, voter_id),
  foreign key (match_id, voter_id) references game_private.participants on delete cascade,
  foreign key (match_id, target_id) references game_private.participants on delete cascade,
  check (voter_id <> target_id)
);

create table game_private.command_receipts (
  match_id uuid not null references game_private.matches on delete cascade,
  actor_user_id uuid not null,
  command_id uuid not null,
  input jsonb not null,
  result jsonb not null,
  primary key (match_id, actor_user_id, command_id)
);

create table game_private.events (
  match_id uuid not null references game_private.matches on delete cascade,
  sequence bigint not null check (sequence > 0),
  created_at timestamptz not null default clock_timestamp(),
  payload jsonb not null check (jsonb_typeof(payload) = 'object'),
  primary key (match_id, sequence)
);

alter table game_private.matches enable row level security;
alter table game_private.participants enable row level security;
alter table game_private.active_players enable row level security;
alter table game_private.alliance_requests enable row level security;
alter table game_private.bounty_votes enable row level security;
alter table game_private.command_receipts enable row level security;
alter table game_private.events enable row level security;

revoke all on all tables in schema game_private from public, anon, authenticated;

create table game_private.pending_effects (
  match_id uuid not null references game_private.matches on delete cascade,
  ordinal bigint generated always as identity,
  payload jsonb not null check (jsonb_typeof(payload) = 'object'),
  primary key (match_id, ordinal)
);

alter table game_private.pending_effects enable row level security;
revoke all on game_private.pending_effects from public, anon, authenticated;
