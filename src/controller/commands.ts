import { runRpc } from "@/game/client";
import type { ErrorCode, Rpc } from "@/game/contracts";

type PlayerCommand = Exclude<keyof Rpc, "start_solo" | "create_match" | "join_match" | "join_match_character" | "game_snapshot" | "tick_match" | "start_match">;

export function commandId() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function sendCommand<Name extends PlayerCommand>(
  name: Name,
  matchId: string,
  input: Omit<Rpc[Name]["args"], "p_match_id" | "p_command_id">,
) {
  const args = { ...input, p_match_id: matchId, p_command_id: commandId() } as Rpc[Name]["args"];
  return runRpc(name, args);
}

export const errorMessage: Record<ErrorCode, string> = {
  unauthorized: "Could not join. If you are hosting, open the join link in a private tab or on another device.",
  not_found: "That room or player is no longer available.",
  invalid_input: "Check the room code and handle.",
  wrong_phase: "That action is unavailable at this stage.",
  room_full: "This room is full.",
  too_few_players: "The match needs more players.",
  not_alive: "Your row was eliminated.",
  not_ghost: "Bounty votes open after elimination.",
  cooldown: "Recharging. Try again in a moment.",
  rate_limited: "Wait a moment and try again.",
  out_of_range: "Move closer to that player.",
  conflict: "That action is no longer available.",
  idempotency_conflict: "Please try again.",
  catching_up: "Game clock syncing. Try again in a moment.",
};
