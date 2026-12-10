# Last Row Standing architecture

PostgreSQL owns every transition. Next.js serves the lobby, phone controller and projector. Browser clients use Supabase Auth, database RPC and private Realtime Broadcast. A projector or local process may wake a database tick. The database alone computes its schedule and results. The foundation migration creates storage and denies browser access. Later migrations will add the RPC implementations, grants, policies, triggers and schedule.

## Storage and authority

| Relation in `game_private` | Purpose |
| --- | --- |
| matches | Room code, host capability bound to Auth UUID, lifecycle, database clock, winner, event sequence |
| participants | Durable per-match public ID, Auth binding, name, elimination time |
| active_players | One row per living player, PostGIS point, HP, movement intent, cooldowns and symmetric same-match ally FK |
| alliance_requests | Expiring invitation with active-row endpoints |
| bounty_votes | One vote per ghost per window, retained through active-row deletion |
| command_receipts | Unique per actor and command UUID, records canonical input and committed result |
| events | Ordered effect frames with sanitized payloads, suitable for replay |

Use a dedicated NOLOGIN, non-owner, NOBYPASSRLS executor. Revoke browser table privileges and grant authenticated callers EXECUTE only on explicitly exposed public RPCs. Revoke PUBLIC execution in every RPC migration. SECURITY DEFINER functions use a fixed empty search path, qualified objects and a restricted owner. Each identifies callers with `auth.uid()`, verifies membership or host capability and scopes all IDs to the match. Keep match IDs, Auth UIDs and public player IDs distinct. A trusted operator provisions the host's match. The QR carries only the room code. Never expose a privileged credential to any browser.

Use persistent RLS with restricted database roles. Hostile HP writes run under a dedicated shield-filtered role using a fixed policy and database time. It has no unfiltered write policy and no membership in the engine role. Give it only required read access and the HP column update grant. Use the same shield predicate for lethal shots before engine DELETE under the match lock. SQL effects report checked outcomes. An RLS-filtered UPDATE may affect zero rows. A dynamic DDL policy per player would create catalog contention and would be ineffective if executed by a bypass role. Add role-level SQL tests for UPDATE and lethal-shot authorization.

## Transactions and timing

All writers, including cron, first lock the match row. Use bounded lock waits and bounded tick catch-up per invocation. Drain additional backlog with tick calls before accepting new actions. Check successful and rejected command receipts before attempting side effects. A UUID reused with different arguments returns `idempotency_conflict`. Use server time after the lock, and treat expected rule failures as data so tick progress and shield-block events can commit. Transport or SQL failures roll back. Use the same match lock for sequence allocation, damage, pair link edits, pre-delete classification and winner selection. Batch direct victims and inspect the complete cascade set under the lock before DELETE. An active-row DELETE trigger marks the durable participant eliminated, including cascaded rows. Resolution emits a cause per deletion. Trigger assertions enforce mutual links at commit.

The 5 Hz tick has database-owned due times. A member or the host can wake it, with only the host normally polling. Advance time in order through due ticks regardless of wake frequency. Use pg_cron for a one-second recovery sweep where second intervals are supported and minute-level retention. Check the deployed scheduler before the event. Timestamp rules and lazy catch-up make extra wakes ineffective for accelerating time. A host outage can delay delivery while clients and cron recover. PostGIS uses local planar coordinates with SRID 0, GiST and ST_DWithin for spatial filtering and ST_Translate for position integration.

## RPC and Realtime contracts

The canonical names, arguments, result codes, snapshot shape and effect union live in `src/game/contracts.ts`. Expose one function per named RPC, without overloads. Command argument names map directly to PostgREST JSON keys. Use RFC 3339 UTC timestamps and lowercase UUIDs. Encode stream sequence as a decimal string to preserve bigint precision. Snapshot authorization is participant or host. Generate the snapshot and its sequence watermark from one consistent database view.

One private topic per match, `match:<uuid>`, with the Broadcast event `frame`. Authorize participant or host subscriptions via Realtime RLS. Deny browser publish. Send one ordered frame per tick with movement deltas and buffered effects. Effects carry stable order and causal timestamps. Allocate contiguous sequence IDs under the match lock. Increment the stream only when a frame is persisted. Use database Broadcast from a frame insert trigger with a durable event journal. A delivery failure can recover from snapshots. Show SQL as sanitized operation labels derived from real committed effects, with player names rendered as text.

Subscribe first and buffer frames until the snapshot arrives. Apply only frames after the watermark, deduplicate and resnapshot on gaps or reconnect. Snapshot reconciliation also updates phone-specific data such as pending invitations and cooldowns. An asynchronous refresh is required on relevant public state transitions. Keep private cooldowns and Auth data out of shared frames. Interpolate 150–250 ms behind the database at render time. Use instancing for pillars and pooled bursts. Budget outbound fanout and compare 30 and 100 clients against actual quotas. At 5 Hz and 100 subscribers, one frame can imply roughly 500 deliveries/sec. Tune per-role interest and frame cadence before promising 100-seat hosted operation.

## Demo path

Use an isolated local Supabase stack on a preflighted laptop. Run bots through actual anonymous sessions and the same RPCs as phones. Keep a 60-second recording made from a verified real match as a labeled replay for venue outages. No replay path writes game state. Preflight LAN access, sound unlock and readable projector overlays.

References: [Supabase Realtime Authorization](https://supabase.com/docs/guides/realtime/authorization), [Database Broadcast](https://supabase.com/docs/guides/realtime/broadcast).

Use a transactional queue for effects between frames. Drain it in sequence order when persisting the frame, in the same transaction. Coalesce multiple state changes to one final upsert per changed player. Flush lobby joins and the final winner even though the normal simulation ticks only run during play. Controllers poll their private snapshot at a low cadence during play for invitations and vote receipts and refresh immediately on critical effects. Transient backlog returns `catching_up` without reserving its command UUID.
