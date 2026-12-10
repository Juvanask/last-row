# Last Row Standing

A projector and phone controller for a battle royale whose game engine runs in PostgreSQL.

## Run a match

Start a local Supabase stack with the Supabase CLI and a container runtime, then copy the API URL and publishable key to `.env.local`. For a hosted project, apply the migrations, enable anonymous sign-ins and private Realtime channels, and set its public URL and publishable key.

```sh
supabase start
supabase db reset
cp .env.example .env.local
npm ci
npm run dev -- --hostname 0.0.0.0
```

Open `/host` from the LAN address or deployed origin that phones can reach. Get the host user ID and provision a new match with a privileged SQL session. Enter the returned match UUID and room code on the host page.

```sql
insert into game_private.matches (room_code, host_user_id)
values ('ARENA2', '<host-user-uuid>') returning id;
```

Show the projector QR code and start with at least two players. Phones reconnect by reopening the same link with their existing browser session.

## Simulate and record

Use a disposable local Supabase project. Set `LOCAL_DATABASE_URL` in the shell to let the simulator provision its own host and read the committed replay journal. To fill a projector lobby with bots, use `ROOM_CODE` and start the match from that projector.

```sh
BOTS=30 npm run simulate
BOTS=12 REPLAY_PATH=./demo-replay.json npm run simulate
ROOM_CODE=ARENA2 BOTS=12 npm run simulate
```

The simulator uses separate anonymous sessions, private subscriptions and gameplay RPCs. It checks the winner against the last active row and reports p95 RPC round-trip and frame delivery latency. Use `BOTS=100` to exercise the scaling target. Hosted Auth and Realtime quotas may limit a single machine generating that many connections. For an offline projection, open the saved JSON on `/replay` while serving the app locally.

## Checks

```sh
npm run typecheck
npm run build
psql "$LOCAL_DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/tests/foundation.sql -f supabase/tests/gameplay.sql
npx playwright install chromium
npm run test:browser
```

Run the browser smoke test against the running app and a disposable local Supabase database. It uses privileged setup for a short combat fixture.

See the [architecture](ARCHITECTURE.md), [rules](GAME_RULES.md) and [phase gates](TASKS.md).
