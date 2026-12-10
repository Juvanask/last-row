# Agent responsibilities

Read ARCHITECTURE.md, GAME_RULES.md and TASKS.md before editing. Start each stream from the foundation commit in its own worktree. The integration owner coordinates shared contract changes, dependency files and the root layout. Agree on contract edits first and land them before dependent changes. Keep migrations append-only and never expose privileged keys.

| Stream | Owned files | Responsibility |
| --- | --- | --- |
| Database | `supabase/` | Auth permissions, lobby, RPCs, transaction engine, PostGIS, shield RLS, cascade, cron, Realtime triggers, deterministic SQL and concurrency tests |
| Arena | `src/arena/`, `src/app/arena/` | Projector, spectator synchronization via shared transport, QR display, Three.js scene, SQL effects, sound and winner reveal |
| Controller | `src/controller/`, `src/app/play/` | Anonymous Auth session, QR join, reconnect, touch controls, digital invitations and ghost UI |

The integration owner owns `src/game/`, shared dependencies, end-to-end load scripts and reconciliation between streams. Agents can develop presentation components in parallel. Integrate features against the actual database in phase order. Use independent local Supabase projects or coordinate one shared stack. Use separate Next.js dev ports. Keep fixtures in tests and recordings in the labeled replay path.

Run these commands from the primary checkout after the foundation commit. Each command creates a sibling worktree and a dedicated branch.

```sh
git worktree add -b agent/database ../last-row-db HEAD
git worktree add -b agent/arena ../last-row-arena HEAD
git worktree add -b agent/controller ../last-row-controller HEAD
```

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->
