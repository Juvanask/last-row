# Game rules

## Match

The match accepts 2–100 players, with 20–30 as the initial venue target. The host starts after a 60-second lobby target. Joining closes once the host starts. A database-assigned spawn slot places each player at radius 24, spaced evenly by slot among the starting roster in join order. All start at 100 HP with cooldowns ready. Reconnecting with the original anonymous Auth session restores the same identity and role. A disconnected player stays in play. A new session has no claim to that player's row.

## Movement and timing

The arena is a flat disc of radius 32 centered at (0, 0) in local units. The joystick supplies a finite vector with magnitude at most 1. At most one movement intent is accepted per player per 200 ms. The latest accepted intent lasts 400 ms. The database integrates at 9 units/sec in 200 ms steps, clips movement at the disc boundary and allows overlap. Clients send zero on release and interpolate confirmed positions. The clock starts at the database's match start timestamp. Every tick uses its scheduled time for simulation. Match actions advance any due ticks before evaluating the action using one database timestamp captured after acquiring the match lock.

## Combat

| Action | Rule |
| --- | --- |
| Charge | Hold to start. Release before 200 ms cancels. Damage ramps from 12 at 200 ms to 40 at 1,600 ms using linear interpolation rounded down. A hold longer than 2,200 ms overheats for 12 self-damage and clears the charge at the first eligible tick or release. |
| Fire | Release locks onto the nearest living non-ally within 15 units. Break distance ties by ascending player UUID. No target still consumes the shot. Any completed shot or overheat starts a 1,250 ms fire cooldown. |
| Shield | Tap for 1,500 ms of immunity to hostile shots with a 7,000 ms cooldown from activation. Blocked shots are spent. Storm, overheat and betrayal can still remove HP. |
| Alliance | One outgoing and one accepted alliance per player. Request an unpaired player within 12 units. The request expires after 10 seconds. Only its recipient can accept or decline. On acceptance both must still be alive, unpaired and in range. Clear all pending requests involving either player on acceptance. Allied shots gain 25% damage rounded down and exclude the partner from targeting. |
| Betray | Break both cascade links before dealing up to 30 damage to the former ally. Heal by HP actually stolen, capped at 100. This consumes the alliance. Both players are barred from forming another alliance for 10 seconds. |
| Cascade | A lethal direct hit, storm tick or overheat deletes the active player row and cascades to its current partner. The partner receives its own elimination event. |

A target with a bounty takes 10 extra damage per unblocked shot after the alliance multiplier. HP never exceeds 100. Apply nonlethal damage via UPDATE and lethal damage via DELETE.

## Storm, ghosts and winner

For 20 seconds the safe radius is 32. It then shrinks linearly to 0 over 130 seconds. After any movement for a simulated second, all active players strictly outside the safe radius take 10 simultaneous damage. Resolve overheat before the storm when both are due. At 150 seconds the storm closes the match regardless of position or HP. Display the first transition to three or fewer survivors as FINAL 3 when at least two survive.

Ghosts may cast one vote each per 15-second window anchored at match start, for any currently living player. After a window closes, the living target with the most votes receives a bounty for the next window. A tie uses lowest player UUID. Expire the previous bounty at the boundary. Resolve storm and eliminations before tallying at a shared timestamp.

After every elimination batch, SELECT the remaining active IDs. If the batch including cascades would remove everyone, preserve the player with highest HP at the start of the batch, breaking ties by lowest UUID. Clear that player's cascade link and its reciprocal before deleting the other rows. The preserved player keeps their pre-batch HP. A final alliance therefore produces one survivor. At the time limit apply the same ranking to the entire remaining roster. The one remaining row wins and stays in the table until match cleanup.

## Input and retry semantics

Room codes are uppercased after trimming. Names are trimmed and must contain 1–20 characters. A returning player keeps the original name and spawn slot. Host viewers use a separate Auth session from players. A match start is immediate once committed. Lobby players have no combat inputs until the start.

Charge can begin only while alive, ready and idle. A release with no charge fails. A short release clears the charge without starting a cooldown. Automatic overheat resolves all players due at the same simulation step as a batch. A shield is active at times strictly earlier than its expiry. For equal timestamps, scheduled work precedes a newly accepted command. A failed or expired invitation can be replaced by a fresh request. The recipient may have multiple incoming invitations.

The database attaches an acceptance timestamp to every movement intent. A tick uses an intent only if it was accepted before that step and remains unexpired at the step time. Within a shared tick, apply movement, overheat, storm then bounty tally. Each elimination batch checks the winner before the next scheduled operation.
