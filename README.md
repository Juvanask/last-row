<p align="center">
  <img src="last-row-cover.png" alt="Last Row Standing, a live PostgreSQL battle royale. Neon player pillars stand in a shrinking arena." width="100%" />
</p>

# Last Row Standing

**One projector. A room full of phones. One surviving PostgreSQL row.**

Scan into a live 3D arena and your phone becomes a controller. On the big screen, you’re a glowing pillar whose height is your health. Charge a shot, outrun the storm, or make an alliance and put your row on the line for someone else.

**[Host a live match](https://last-row.vercel.app/host)** · [Open the phone controller](https://last-row.vercel.app/play) · [Play a recorded match](https://last-row.vercel.app/replay)

> **Hackathon voters:** Scan the QR at our demo and play a round. If you’d come back for a rematch, vote for **Last Row Standing** on the event ballot.

## Play in three steps

| Projector | Phones | Start |
| :--- | :--- | :--- |
| Open the [Host Console](https://last-row.vercel.app/host) and click **Create Match**. | Scan the room QR, enter a handle, and choose a pilot. Rotate your phone for two-thumb play. | With at least **two players** in the lobby, click **Start match**. You have **2:30** to be the last row standing. |

- **Move and shoot.** Use the left joystick to move. Hold **Fire** to charge, drag toward a rival on the minimap, then release. Hold and release without dragging for auto-aim.
- **Block or make a deal.** Tap **Shield** to stop hostile shots briefly. Link up for stronger attacks, but if your ally falls, the database can delete your row too.
- **Stay involved as a ghost.** Eliminated players can vote a bounty onto a survivor while the storm closes.

Use a separate browser session to join as a player on the host’s device. For example, keep the projector in your normal browser and join in a private window.

## The database is the game engine

| What you see | What PostgreSQL does |
| :--- | :--- |
| A new pillar appears | `INSERT` creates a durable player identity and an active row. |
| A laser lands or a shield blocks it | A transaction resolves charge, cooldown, and damage. Row-level security enforces shields against hostile HP updates. |
| Two allied pillars collapse | `DELETE` removes the eliminated row. `ON DELETE CASCADE` can take its partner with it. |
| A ghost votes while the storm closes | The player’s identity survives the active row. PostGIS checks who’s inside the safe zone. |
| The winner fills the screen | `SELECT` finds the final active row. Supabase Realtime carries committed match frames to the projector and phones. |

```mermaid
flowchart LR
    P["Phone controller"] -->|Move, aim, shield| S["Supabase RPC"]
    S --> D[("PostgreSQL + PostGIS")]
    D -->|Committed frames| R["Private Realtime"]
    R --> A["3D projector"]
    R --> P
```

PostgreSQL owns the clock and the rules for combat, alliances, and elimination. Next.js, TypeScript, Tailwind CSS, and React Three Fiber turn those database events into a playable match. [Architecture](ARCHITECTURE.md) · [Exact game rules](GAME_RULES.md)

## Run locally

You’ll need Node.js, the Supabase CLI, and a supported container runtime. Start the local stack, then use its project URL and publishable key in `.env.local`.

```sh
npm ci
supabase start
supabase db reset
cp -n .env.example .env.local
npm run dev -- --hostname 0.0.0.0
```

Open `/host` from an address the phones can reach. For a fresh hosted database, apply the [migrations](supabase/migrations), enable anonymous sign-ins and private Realtime, and set the two `NEXT_PUBLIC_SUPABASE_*` variables in the frontend deployment. The hosted projector generates its join QR from the public site address.

<details>
<summary><strong>Run bots, capture a replay, or check the build</strong></summary>

Use a disposable local Supabase project. Set `LOCAL_DATABASE_URL` for the simulator to provision a host and export its committed event journal.

```sh
BOTS=30 npm run simulate
BOTS=12 REPLAY_PATH=./demo-replay.json npm run simulate
ROOM_CODE=ARENA2 BOTS=12 npm run simulate
```

Open the exported JSON on `/replay`. Bots use separate anonymous sessions, private subscriptions, and the gameplay RPCs. The simulator checks the winner against the last active row and reports p95 action and frame latency. A 24-bot match finished against embedded PostgreSQL and PostGIS through a test transport. Hosted 100-player capacity is a target to verify.

```sh
npm run typecheck
npm run build
for test in supabase/tests/*.sql; do
  psql "$LOCAL_DATABASE_URL" -v ON_ERROR_STOP=1 -f "$test" || break
done
npx playwright install chromium
npm run test:browser
```

Run the browser smoke test against a running app and a disposable Supabase database. [Phase gates](TASKS.md)

</details>
