# Delivery phases

| Phase | Scope | Gate before the next phase |
| --- | --- | --- |
| 1 | Foundation, schema and contracts | Next.js production build, TypeScript and migration smoke test |
| 2 | Anonymous Auth, QR lobby and start | Real sessions join, duplicate joins return the same ID, reconnect restores identity and only host starts |
| 3 | Authoritative movement, combat and elimination | Deterministic fake-clock SQL tests in a private harness, overlapping fires, repeat commands and atomic rollback |
| 4 | Realtime sync | Private subscribe permissions, browser publish denied, sequence gap and reconnect recovery |
| 5 | Cinematic arena | Real match effects, projection rehearsal and frame profiling |
| 6 | Mobile controller | Touch-only play on iOS and Android with release, interruption and background recovery |
| 7 | Shields, alliances, betrayal and storm | Role-level shield checks, same-match FK cascade, unlinked betrayal and clock recovery |
| 8 | Ghosts and winner | Persistent ghost identity, uniqueness and ties in voting, final pair and all-lethal batches, final SELECT |
| 9 | Load, security and polish | Real anonymous clients at 20, 30 and 100, record lock waits, p95 action and frame latency, reconnects and quota pressure. Rehearse local bot mode and authentic replay. |

For 30 players, target p95 action latency below 250 ms and p95 frame delivery below 500 ms on the demo network. Measure separately from rendering. Treat 100 players as a scaling test. Bot commands use the same endpoints and authority as phones.
