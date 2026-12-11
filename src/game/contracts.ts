import type { Character } from "./row-style";

export type UUID = string;
export type Instant = string;
export type Sequence = `${bigint}`;
export type Point = { x: number; y: number };
export type MatchStatus = "lobby" | "running" | "finished";
export type EliminationCause = "shot" | "storm" | "cascade" | "betrayal" | "overheat" | "timeout";

export interface PlayerState {
  id: UUID;
  name: string;
  character?: Character | null;
  position: Point;
  hp: number;
  allyId: UUID | null;
  shieldUntil: Instant | null;
  chargingSince: Instant | null;
}

export interface MatchState {
  solo?: boolean;
  status: MatchStatus;
  startedAt: Instant | null;
  winnerId: UUID | null;
  stormRadius: number;
  bountyTargetId: UUID | null;
}

export interface Invitation {
  id: UUID;
  requesterId: UUID;
  recipientId: UUID;
  expiresAt: Instant;
}

export type Viewer =
  | { role: "host" }
  | {
      role: "player";
      playerId: UUID;
      invitations: Invitation[];
      fireReadyAt: Instant | null;
      shieldReadyAt: Instant | null;
      allyReadyAt: Instant | null;
    }
  | { role: "ghost"; playerId: UUID; votedWindow: number | null };

export interface Snapshot {
  version: 1;
  matchId: UUID;
  sequence: Sequence;
  serverTime: Instant;
  match: MatchState;
  players: PlayerState[];
  viewer: Viewer;
}

export type Effect = { at: Instant } & (
  | { kind: "joined"; playerId: UUID }
  | { kind: "started" | "final_three" }
  | { kind: "charged" | "shielded" | "overheated"; playerId: UUID }
  | { kind: "shot"; playerId: UUID; targetId: UUID | null; damage: number; blocked: boolean }
  | { kind: "allied" | "betrayed"; playerId: UUID; partnerId: UUID }
  | { kind: "eliminated"; playerId: UUID; position: Point; cause: EliminationCause; sourceId: UUID | null }
  | { kind: "bounty"; targetId: UUID | null }
  | { kind: "winner"; playerId: UUID }
);

export interface Frame {
  version: 1;
  matchId: UUID;
  sequence: Sequence;
  serverTime: Instant;
  match: MatchState;
  upsert: PlayerState[];
  remove: UUID[];
  effects: Effect[];
}

export type ErrorCode =
  | "unauthorized" | "not_found" | "invalid_input" | "wrong_phase"
  | "room_full" | "too_few_players" | "not_alive" | "not_ghost"
  | "cooldown" | "rate_limited" | "out_of_range" | "conflict"
  | "idempotency_conflict" | "catching_up";

export type Result<Data> =
  | { ok: true; data: Data }
  | { ok: false; code: ErrorCode; retryAt?: Instant };

type MatchArgs = { p_match_id: UUID };
type CommandArgs = MatchArgs & { p_command_id: UUID };
type Command<Args = object> = {
  args: CommandArgs & Args;
  result: Result<null>;
};

export interface Rpc {
  start_solo: {
    args: { p_name: string; p_character: Character };
    result: Result<{ matchId: UUID; roomCode: string }>;
  };
  create_match: {
    args: Record<string, never>;
    result: Result<{ matchId: UUID; roomCode: string }>;
  };
  join_match: {
    args: { p_room_code: string; p_name: string; p_command_id: UUID };
    result: Result<{ matchId: UUID; playerId: UUID }>;
  };
  join_match_character: {
    args: Rpc["join_match"]["args"] & { p_character: Character };
    result: Rpc["join_match"]["result"];
  };
  game_snapshot: { args: MatchArgs; result: Result<Snapshot> };
  tick_match: { args: MatchArgs; result: Result<{ caughtUp: boolean }> };
  start_match: Command;
  move_intent: Command<{ p_x: number; p_y: number }>;
  begin_charge: Command;
  release_charge: Command;
  release_charge_aimed: Command<{ p_target_id: UUID | null }>;
  activate_shield: Command;
  request_alliance: Command<{ p_target_id: UUID }>;
  respond_alliance: Command<{ p_request_id: UUID; p_accept: boolean }>;
  betray_ally: Command;
  vote_bounty: Command<{ p_target_id: UUID }>;
}

export const FRAME_EVENT = "frame";
export const matchTopic = (matchId: UUID) => `match:${matchId}`;
