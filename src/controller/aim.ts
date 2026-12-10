import type { PlayerState, Point } from "@/game/contracts";

export function pickTarget(player: PlayerState, players: PlayerState[], direction: Point | null) {
  let closest: PlayerState | null = null;
  let bestDistance = Infinity;
  let bestAlignment = -1;
  const strength = direction ? Math.hypot(direction.x, direction.y) : 0;

  for (const other of players) {
    if (other.id === player.id || other.id === player.allyId) continue;
    const x = other.position.x - player.position.x;
    const y = other.position.y - player.position.y;
    const distance = Math.hypot(x, y);
    if (distance > 15) continue;
    const alignment = direction && strength > 0
      ? distance === 0 ? 1 : (x * direction.x + y * direction.y) / (distance * strength)
      : 1;
    if (alignment < Math.cos(Math.PI / 5) || alignment < bestAlignment) continue;
    if (alignment === bestAlignment && (distance > bestDistance
      || (distance === bestDistance && closest && other.id > closest.id))) continue;
    closest = other;
    bestAlignment = alignment;
    bestDistance = distance;
  }
  return closest;
}
