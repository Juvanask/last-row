# Last Row Standing

A multiplayer battle royale where PostgreSQL owns the game state and the last surviving player row wins.

This phase establishes the Next.js shell, Supabase schema and shared wire contracts. Start with [architecture](ARCHITECTURE.md), [game rules](GAME_RULES.md), [phase gates](TASKS.md) and [worktree ownership](AGENTS.md).

```sh
npm ci
npm run typecheck
npm run build
npm run dev
```

Run the schema smoke test against a disposable local Supabase database with PostGIS. With the Supabase CLI and its container runtime running, reset the local schema and run the SQL file using psql and the local database URL from `supabase status`.

```sh
supabase db reset
psql "$LOCAL_DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/tests/foundation.sql
```
