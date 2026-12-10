import type { Frame, Snapshot } from "./contracts";

export function applyFrame(snapshot: Snapshot, frame: Frame): Snapshot {
  const players = new Map(snapshot.players.map((player) => [player.id, player]));
  for (const player of frame.upsert) players.set(player.id, player);
  for (const id of frame.remove) players.delete(id);

  let viewer = snapshot.viewer;
  if (viewer.role === "player" && frame.remove.includes(viewer.playerId)) {
    viewer = { role: "ghost", playerId: viewer.playerId, votedWindow: null };
  }
  return {
    ...snapshot,
    players: [...players.values()],
    viewer,
    match: frame.match,
    sequence: frame.sequence,
    serverTime: frame.serverTime,
  };
}
