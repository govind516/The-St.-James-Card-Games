import { DEFAULT_RUMMY_SETTINGS, RummyEngine, SettingsError, type GameEvent, type GameRoomContext, type RummyAction, type RummySettings, type RummyState } from "@stj/shared";
import type { GameAdapter, GameForceOutcome, GameStartOutcome, GameTimeoutOutcome, RoundResult } from "./adapter";

export class RummyGameAdapter implements GameAdapter {
  readonly gameType = "rummy" as const;
  readonly displayName = "Rummy";
  defaultSettings(): RummySettings { return { ...DEFAULT_RUMMY_SETTINGS }; }
  validateSettings(patch: unknown, base = DEFAULT_RUMMY_SETTINGS): RummySettings {
    const next = { ...base, ...(patch && typeof patch === "object" ? patch : {}) } as RummySettings;
    if (next.variant !== "basic" && next.variant !== "indian") throw new SettingsError("Choose Basic or Indian Rummy.");
    if (!Number.isInteger(next.maxPlayers) || next.maxPlayers < 2 || next.maxPlayers > 6) throw new SettingsError("Rummy supports 2 to 6 players.");
    if (!Number.isInteger(next.turnSeconds) || next.turnSeconds < 10 || next.turnSeconds > 120) throw new SettingsError("Turn clock must be 10 to 120 seconds.");
    return next;
  }
  private engine(state: unknown) { return RummyEngine.fromState(state as RummyState); }
  createInitial(room: GameRoomContext<RummySettings>): RummyState {
    return { roomCode: room.code, gameType: "rummy", variant: room.settings.variant, roundId: null, roundNumber: 0, phase: "WAITING",
      settings: { ...room.settings }, deck: [], deckOrder: [], discard: [], players: room.seats.map((p) => ({ ...p, forfeited: false, hand: [] })),
      actingPlayerId: null, actionDeadline: null, turnSeq: 0, actionSeq: 0, winnerId: null, lastAction: null, actions: [], startedAt: 0, completedAt: null };
  }
  sync(room: GameRoomContext<RummySettings>, state: unknown) { return this.engine(state).syncRoom(room); }
  setConnected(state: unknown, id: string, value: boolean) { return this.engine(state).setConnected(id, value); }
  setSittingOut(state: unknown, id: string, value: boolean) { return this.engine(state).setSittingOut(id, value); }
  setHost(state: unknown, id: string) { return this.engine(state).setHost(id); }
  forceFold(state: unknown, id: string, now: number): GameForceOutcome<RummyState, GameEvent> { return this.engine(state).forceFold(id, now); }
  startRound(room: GameRoomContext<RummySettings>, state: unknown, now: number): GameStartOutcome<RummyState, GameEvent> { return this.engine(state).startRound(room, now); }
  validateAction(state: unknown, id: string, action: unknown, now: number): RummyAction { return this.engine(state).validateAction(id, action, now); }
  applyAction(state: unknown, id: string, action: unknown, now: number) { return this.engine(state).applyAction(id, action as RummyAction, now); }
  applyTimeout(state: unknown, now: number): GameTimeoutOutcome<RummyState, GameEvent> { return this.engine(state).applyTimeout(now); }
  isRoundActive(state: unknown) { return this.engine(state).isRoundActive(); }
  shouldAutoAdvance(state: unknown) { return this.engine(state).shouldAutoAdvance(); }
  getDeadline(state: unknown) { return this.engine(state).getDeadline(); }
  getActingPlayerId(state: unknown) { return this.engine(state).getActingPlayerId(); }
  getRoundResult(state: unknown): RoundResult | null { return this.engine(state).getRoundResult(); }
  getRoundId(state: unknown) { return this.engine(state).getRoundId(); }
  getRoundNumber(state: unknown) { return this.engine(state).getRoundNumber(); }
  getLastActionRecord(state: unknown) { return this.engine(state).getLastActionRecord(); }
  countEligible(room: GameRoomContext<RummySettings>) { return room.seats.filter((p) => p.connected && !p.sittingOut).length; }
  minimumPlayersToStart() { return 2; }
  getView(state: unknown, id: string) { return this.engine(state).getView(id); }
  auditSnapshot(state: unknown) { return this.engine(state).auditSnapshot(); }
  describeProgress(_before: unknown, _after: unknown) { return []; }
}
