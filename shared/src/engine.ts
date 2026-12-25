/**
 * Generic game-engine contract shared by the server room layer and every game
 * implementation (Poker, UNO and Rummy). The room/lobby layer
 * (codes, seats, host controls, reconnect grace, chat, locks, timers) only
 * talks to this interface and never imports a concrete game's engine.
 */
import type { GameType } from "./types";

/** A non-player table announcement produced by a game (dealer/system chat). */
export interface GameEvent {
  kind: "dealer" | "system";
  text: string;
}

/** Seat snapshot the room layer hands to a game when syncing its lobby. */
export interface GameSeatContext {
  id: string;
  name: string;
  seat: number;
  isHost: boolean;
  connected: boolean;
  sittingOut: boolean;
}

/** Room snapshot visible to a game engine (structural subset of RoomRuntime). */
export interface GameRoomContext<TSettings = unknown> {
  code: string;
  gameType: GameType;
  hostId: string;
  settings: TSettings;
  seats: readonly GameSeatContext[];
}

export interface GameStartOutcome<TState, TEvent = GameEvent> {
  state: TState;
  started: boolean;
  reason?: string;
  events: TEvent[];
}

export interface GameTimeoutOutcome<TState, TEvent = GameEvent> {
  state: TState;
  /** Player whose clock/window expired. */
  playerId: string;
  events: TEvent[];
  /** Short audit label (`check`, `fold`, `draw`, `auto_color`, …). */
  autoAction?: string;
  autoAmount?: number;
}

export interface GameForceOutcome<TState, TEvent = GameEvent> {
  state: TState;
  changed: boolean;
  events: TEvent[];
}

/**
 * Generic round/hand summary used by persistence and the public ledger.
 * Poker fills board/pots/showdown; UNO fills the generic winner/points fields.
 */
export interface GameRoundSummary {
  handId: string;
  handNumber: number;
  board: unknown[];
  pots: unknown[];
  winners: Array<{ playerId: string; amount: number }>;
  showdown: unknown | null;
  totalPot: number;
  actions: unknown[];
  completedAt: number | null;
  /** Whether this game's multi-round match would normally continue. */
  autoNextRound?: boolean;
  /** True once a multi-round match (UNO points play) is finished. */
  matchComplete?: boolean;
  /** Game-specific payload carried through to the audit log. */
  game?: Record<string, unknown>;
}

/**
 * One game's complete implementation. `TState` is the private authoritative
 * snapshot persisted in Redis/Postgres; `TView` is the personalized broadcast
 * shape sent to one client; `TAction` is the game's validated player action.
 */
export interface GameEngine<
  TSettings = unknown,
  TState = unknown,
  TAction = unknown,
  TView = unknown,
  TRoundResult extends GameRoundSummary = GameRoundSummary,
  TEvent = GameEvent,
> {
  readonly gameType: GameType;
  /** Human-readable name for health/log output. */
  readonly displayName: string;

  /* ----- room creation / settings ----- */
  defaultSettings(): TSettings;
  validateSettings(patch: unknown, base?: TSettings): TSettings;

  /* ----- lobby lifecycle: join / leave / reconnect ----- */
  /** Fresh idle state for a newly created room. */
  createInitial(room: GameRoomContext<TSettings>): TState;
  /**
   * Align the game's lobby snapshot with the room's seats and settings.
   * Must be a no-op while a round is in progress.
   */
  sync(room: GameRoomContext<TSettings>, state: TState): TState;
  /** Connection flag; safe to call mid-round. */
  setConnected(state: TState, playerId: string, connected: boolean): TState;
  /** Sitting-out flag; safe to call mid-round. */
  setSittingOut(state: TState, playerId: string, sittingOut: boolean): TState;
  setHost(state: TState, playerId: string): TState;
  /**
   * Forfeit a player's current round (leaving / grace expiry). Between rounds
   * this only marks them sitting out.
   */
  forceFold(state: TState, playerId: string, now: number): GameForceOutcome<TState, TEvent>;
  /** True when a game-specific departure rule voided the active round without scoring it. */
  isRoundVoided?(state: TState): boolean;

  /* ----- round lifecycle / turn + action validation ----- */
  startRound(room: GameRoomContext<TSettings>, state: TState, now: number): GameStartOutcome<TState, TEvent>;
  /** Validate a raw player action without mutating state; throws IllegalActionError. */
  validateAction(state: TState, playerId: string, action: unknown, now: number): TAction;
  /** Re-validate and apply a player action, returning the next state. */
  applyAction(state: TState, playerId: string, action: unknown, now: number): TState;
  applyTimeout(state: TState, now: number): GameTimeoutOutcome<TState, TEvent>;
  isRoundActive(state: TState): boolean;
  shouldAutoAdvance(state: TState): boolean;
  getDeadline(state: TState): number | null;
  getActingPlayerId(state: TState): string | null;
  /** Round-complete event summary, or null while no round has completed. */
  getRoundResult(state: TState): TRoundResult | null;
  /** Current/last round identifier (`<code>-H0001`, UNO round id, …). */
  getRoundId(state: TState): string | null;
  /** Number of rounds/hands dealt so far (0 before the first deal). */
  getRoundNumber(state: TState): number;
  /** A compact action record for the audit log, if the last action produced one. */
  getLastActionRecord(state: TState): unknown;
  /** Seated players who are connected, not sitting out and able to play. */
  countEligible(room: GameRoomContext<TSettings>, state: TState): number;
  /** Minimum number of connected, non-sitting-out seats required to deal. */
  minimumPlayersToStart(): number;

  /* ----- broadcast shape ----- */
  /** Personalized state projection for one viewer (never leaks hidden information). */
  getView(state: TState, viewerId: string): TView;

  /* ----- audit / announcements ----- */
  /** Private snapshot for the replayable round-start audit event. */
  auditSnapshot(state: TState): Record<string, unknown>;
  describeProgress(before: TState, after: TState): TEvent[];
}
