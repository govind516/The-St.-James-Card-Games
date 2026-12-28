import type { AnyRoomSettings, ChatMessage, GameType, RoomStatus } from "@stj/shared";

/** A seated player in a room (generic lobby shape; chips live in the game). */
export interface RoomSeat {
  id: string;
  name: string;
  seat: number;
  /** Secret resume token — never included in public room state or other players' views. */
  token: string;
  isHost: boolean;
  connected: boolean;
  sittingOut: boolean;
  joinedAt: number;
  disconnectedAt: number | null;
  graceUntil: number | null;
  socketId: string | null;
}

/** A joiner waiting for a seat at the next hand (or just watching). */
export interface RoomSpectator {
  id: string;
  name: string;
  token: string;
  joinedAt: number;
  connected: boolean;
  disconnectedAt: number | null;
  graceUntil: number | null;
  socketId: string | null;
}

/** Complete server-side room state. Stored in Redis (or memory in dev/tests). */
export interface RoomRuntime {
  code: string;
  gameType: GameType;
  hostId: string;
  status: RoomStatus;
  /** Game-specific settings (narrowed by `gameType`). */
  settings: AnyRoomSettings;
  createdAt: number;
  updatedAt: number;
  version: number;
  seats: RoomSeat[];
  spectators: RoomSpectator[];
  chat: ChatMessage[];
  /**
   * Authoritative game snapshot (opaque to the room layer). The field name
   * `poker` is kept as the persisted slot for backward compatibility with
   * Phase 1 snapshots/tests; UNO and future games store their state here too.
   * Typed `any` only so existing Phase 1 tests referencing `.poker` keep
   * compiling unmodified.
   */
  poker: any | null;
  /** Deprecated legacy field; kept null because only the host starts rounds. */
  nextHandAt: number | null;
  /** Player ids removed mid-hand that must be dropped from the engine between hands. */
  pendingRemovals: string[];
  /** Last hand id whose completion was persisted and announced. */
  lastFinalizedHandId: string | null;
  lastActivityAt: number;
  closed: boolean;
}

export interface RoomEvent {
  type: "room_updated" | "room_deleted";
  code: string;
  version: number;
  origin: string;
  /** Earliest pending deadline for the room (epoch ms), or null when nothing is scheduled. */
  dueAt?: number | null;
}

export interface CreateRoomOutcome {
  room: RoomRuntime;
  playerId: string;
  token: string;
}

export interface JoinRoomOutcome {
  room: RoomRuntime;
  playerId: string;
  token: string;
  spectator: boolean;
}
