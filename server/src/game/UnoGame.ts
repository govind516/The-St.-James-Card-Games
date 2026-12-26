import {
  DEFAULT_UNO_SETTINGS,
  SettingsError,
  UnoEngine,
  assertUnoInventory,
  describeUnoProgress,
  validateUnoSettings,
  type GameEvent,
  type GameRoomContext,
  type UnoAction,
  type UnoSettings,
  type UnoState,
  type RandomInt,
} from "@stj/shared";
import type {
  GameAdapter,
  GameForceOutcome,
  GameStartOutcome,
  GameTimeoutOutcome,
  RoundResult,
} from "./adapter";

function roomFromState(room: GameRoomContext<UnoSettings> | null, state: UnoState): GameRoomContext<UnoSettings> {
  if (room) return room;
  return {
    code: state.roomCode,
    gameType: "uno",
    hostId: state.players.find((p) => p.isHost)?.id ?? state.players[0]?.id ?? "",
    settings: state.settings,
    seats: state.players.map((p) => ({
      id: p.id,
      name: p.name,
      seat: p.seat,
      isHost: p.isHost,
      connected: p.connected,
      sittingOut: p.sittingOut,
    })),
  };
}

/**
 * Server adapter for UNO. All rules live in the shared pure `UnoEngine`; this
 * class only translates the room-layer contract and guarantees the 108-card
 * inventory invariant after every mutation.
 */
export class UnoGameAdapter implements GameAdapter {
  readonly gameType = "uno" as const;
  readonly displayName = "UNO";
  private readonly rng?: RandomInt;

  constructor(rng?: RandomInt) {
    this.rng = rng;
  }

  defaultSettings(): UnoSettings {
    return { ...DEFAULT_UNO_SETTINGS };
  }

  validateSettings(patch: unknown, base?: UnoSettings): UnoSettings {
    try {
      return validateUnoSettings(patch as Partial<UnoSettings> | undefined | null, base ?? DEFAULT_UNO_SETTINGS);
    } catch (err) {
      if (err instanceof SettingsError) throw err;
      throw new SettingsError(err instanceof Error ? err.message : "Invalid settings");
    }
  }

  private engineFrom(room: GameRoomContext<UnoSettings>, state: unknown): UnoEngine {
    const current = state as UnoState;
    const engine = UnoEngine.fromState(current, this.rng);
    engine.syncRoom({
      code: room.code,
      gameType: "uno",
      hostId: room.hostId,
      settings: room.settings,
      seats: room.seats.map((s) => ({ ...s })),
    });
    return engine;
  }

  createInitial(room: GameRoomContext<UnoSettings>): UnoState {
    const engine = new UnoEngine({
      roomCode: room.code,
      settings: room.settings,
      players: room.seats.map((s) => ({
        id: s.id,
        name: s.name,
        seat: s.seat,
        connected: s.connected,
        isHost: s.isHost,
        sittingOut: s.sittingOut,
      })),
      rng: this.rng,
    });
    const state = engine.syncRoom({
      code: room.code,
      gameType: "uno",
      hostId: room.hostId,
      settings: room.settings,
      seats: room.seats.map((s) => ({ ...s })),
    });
    assertUnoInventory(state);
    return state;
  }

  sync(room: GameRoomContext<UnoSettings>, state: unknown): UnoState {
    const engine = this.engineFrom(room, state);
    const next = engine.syncRoom({
      code: room.code,
      gameType: "uno",
      hostId: room.hostId,
      settings: room.settings,
      seats: room.seats.map((s) => ({ ...s })),
    });
    assertUnoInventory(next);
    return next;
  }

  setConnected(state: unknown, playerId: string, connected: boolean): UnoState {
    const engine = UnoEngine.fromState(state as UnoState, this.rng);
    return engine.setConnected(playerId, connected);
  }

  setSittingOut(state: unknown, playerId: string, sittingOut: boolean): UnoState {
    const engine = UnoEngine.fromState(state as UnoState, this.rng);
    return engine.setSittingOut(playerId, sittingOut);
  }

  setHost(state: unknown, playerId: string): UnoState {
    const engine = UnoEngine.fromState(state as UnoState, this.rng);
    return engine.setHost(playerId);
  }

  forceFold(state: unknown, playerId: string, now: number): GameForceOutcome<UnoState, GameEvent> {
    const engine = UnoEngine.fromState(state as UnoState, this.rng);
    const outcome = engine.forceFold(playerId, now);
    const next = engine.getState();
    assertUnoInventory(next);
    return { state: next, changed: outcome.changed, events: outcome.events };
  }

  startRound(room: GameRoomContext<UnoSettings>, state: unknown, now: number): GameStartOutcome<UnoState, GameEvent> {
    const engine = UnoEngine.fromState(state as UnoState, this.rng);
    const outcome = engine.startRound(
      {
        code: room.code,
        gameType: "uno",
        hostId: room.hostId,
        settings: room.settings,
        seats: room.seats.map((s) => ({ ...s })),
      },
      now,
    );
    const next = engine.getState();
    assertUnoInventory(next);
    return { state: next, started: outcome.started, reason: outcome.reason, events: outcome.events };
  }

  validateAction(state: unknown, playerId: string, action: unknown, now: number): UnoAction {
    const engine = UnoEngine.fromState(state as UnoState, this.rng);
    return engine.validateAction(playerId, action, now);
  }

  applyAction(state: unknown, playerId: string, action: unknown, now: number): UnoState {
    const engine = UnoEngine.fromState(state as UnoState, this.rng);
    const next = engine.applyAction(playerId, action, now);
    assertUnoInventory(next);
    return next;
  }

  applyTimeout(state: unknown, now: number): GameTimeoutOutcome<UnoState, GameEvent> {
    const engine = UnoEngine.fromState(state as UnoState, this.rng);
    const outcome = engine.applyTimeout(now);
    const next = engine.getState();
    assertUnoInventory(next);
    return {
      state: next,
      playerId: outcome.playerId,
      events: outcome.events,
      autoAction: outcome.autoAction,
      autoAmount: outcome.autoAmount ?? 0,
    };
  }

  isRoundActive(state: unknown): boolean {
    const phase = (state as UnoState | null)?.phase;
    return phase === "AWAITING_PLAY" || phase === "AWAITING_WILD_COLOR" || phase === "AWAITING_UNO_CHALLENGE";
  }

  shouldAutoAdvance(state: unknown): boolean {
    const s = state as UnoState | null;
    if (!s) return false;
    const result = s.roundResult;
    if (!result) return false;
    return result.autoNextRound === true && s.matchWinnerId === null;
  }

  getDeadline(state: unknown): number | null {
    const s = state as UnoState | null;
    if (!s) return null;
    if (!this.isRoundActive(s)) return null;
    return s.actionDeadline;
  }

  getActingPlayerId(state: unknown): string | null {
    const engine = UnoEngine.fromState(state as UnoState, this.rng);
    return engine.getActingPlayerId();
  }

  getRoundResult(state: unknown): RoundResult | null {
    const engine = UnoEngine.fromState(state as UnoState, this.rng);
    return engine.getRoundSummary();
  }

  getRoundId(state: unknown): string | null {
    return (state as UnoState | null)?.roundId ?? null;
  }

  getRoundNumber(state: unknown): number {
    return (state as UnoState | null)?.roundNumber ?? 0;
  }

  getLastActionRecord(state: unknown): unknown {
    return (state as UnoState | null)?.lastAction ?? null;
  }

  countEligible(room: GameRoomContext<UnoSettings>, _state: unknown): number {
    return room.seats.filter((s) => s.connected && !s.sittingOut).length;
  }

  minimumPlayersToStart(): number { return 2; }

  getView(state: unknown, viewerId: string): unknown {
    const engine = UnoEngine.fromState(state as UnoState, this.rng);
    return engine.getView(viewerId);
  }

  auditSnapshot(state: unknown): Record<string, unknown> {
    const engine = UnoEngine.fromState(state as UnoState, this.rng);
    const snapshot = engine.auditSnapshot();
    const s = state as UnoState;
    return {
      ...snapshot,
      roundId: s.roundId,
      roundNumber: s.roundNumber,
      gameType: "uno",
    };
  }

  describeProgress(beforeRaw: unknown, afterRaw: unknown): GameEvent[] {
    return describeUnoProgress(beforeRaw as UnoState, afterRaw as UnoState);
  }
}
