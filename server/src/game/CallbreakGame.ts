import {
  CALLBREAK_LIMITS,
  CallbreakEngine,
  DEFAULT_CALLBREAK_SETTINGS,
  describeCallbreakProgress,
  validateCallbreakSettings,
  type CallbreakAction,
  type CallbreakSettings,
  type CallbreakState,
  type GameEvent,
  type GameRoomContext,
} from "@stj/shared";
import type { GameAdapter, GameForceOutcome, GameStartOutcome, GameTimeoutOutcome, RoundResult } from "./adapter";

export class CallbreakGameAdapter implements GameAdapter {
  readonly gameType = "callbreak" as const;
  readonly displayName = "Callbreak";

  defaultSettings(): CallbreakSettings {
    return { ...DEFAULT_CALLBREAK_SETTINGS };
  }

  validateSettings(patch: unknown, base: CallbreakSettings = DEFAULT_CALLBREAK_SETTINGS): CallbreakSettings {
    return validateCallbreakSettings(patch as Partial<CallbreakSettings> | undefined, base);
  }

  private engine(state: unknown): CallbreakEngine {
    return CallbreakEngine.fromState(state as CallbreakState);
  }

  createInitial(room: GameRoomContext<CallbreakSettings>): CallbreakState {
    return new CallbreakEngine({
      roomCode: room.code,
      settings: room.settings,
      players: room.seats.map((p) => ({
        id: p.id,
        name: p.name,
        seat: p.seat,
        connected: p.connected,
        isHost: p.isHost,
        sittingOut: p.sittingOut,
      })),
    }).getState();
  }

  sync(room: GameRoomContext<CallbreakSettings>, state: unknown): CallbreakState {
    return this.engine(state).syncRoom(room);
  }

  setConnected(state: unknown, playerId: string, connected: boolean): CallbreakState {
    return this.engine(state).setConnected(playerId, connected);
  }

  setSittingOut(state: unknown, playerId: string, sittingOut: boolean): CallbreakState {
    return this.engine(state).setSittingOut(playerId, sittingOut);
  }

  setHost(state: unknown, playerId: string): CallbreakState {
    return this.engine(state).setHost(playerId);
  }

  forceFold(state: unknown, playerId: string, now: number): GameForceOutcome<CallbreakState, GameEvent> {
    return this.engine(state).forceFold(playerId, now);
  }

  startRound(room: GameRoomContext<CallbreakSettings>, state: unknown, now: number): GameStartOutcome<CallbreakState, GameEvent> {
    return this.engine(state).startRound(room, now);
  }

  validateAction(state: unknown, playerId: string, action: unknown, now: number): CallbreakAction {
    return this.engine(state).validateAction(playerId, action, now);
  }

  applyAction(state: unknown, playerId: string, action: unknown, now: number): CallbreakState {
    return this.engine(state).applyAction(playerId, action, now);
  }

  applyTimeout(state: unknown, now: number): GameTimeoutOutcome<CallbreakState, GameEvent> {
    return this.engine(state).applyTimeout(now);
  }

  isRoundActive(state: unknown): boolean {
    return this.engine(state).isRoundActive();
  }

  isRoundVoided(state: unknown): boolean {
    return this.engine(state).isRoundVoided();
  }

  shouldAutoAdvance(): boolean {
    return false;
  }

  getDeadline(state: unknown): number | null {
    return this.engine(state).getDeadline();
  }

  getActingPlayerId(state: unknown): string | null {
    return this.engine(state).getActingPlayerId();
  }

  getRoundResult(state: unknown): RoundResult | null {
    return this.engine(state).getRoundSummary();
  }

  getRoundId(state: unknown): string | null {
    return this.engine(state).getRoundId();
  }

  getRoundNumber(state: unknown): number {
    return this.engine(state).getRoundNumber();
  }

  getLastActionRecord(state: unknown): unknown {
    return this.engine(state).getLastActionRecord();
  }

  countEligible(room: GameRoomContext<CallbreakSettings>): number {
    return room.seats.filter((p) => p.connected && !p.sittingOut).length;
  }

  minimumPlayersToStart(): number {
    return CALLBREAK_LIMITS.players;
  }

  getView(state: unknown, viewerId: string) {
    return this.engine(state).getView(viewerId);
  }

  auditSnapshot(state: unknown): Record<string, unknown> {
    return this.engine(state).auditSnapshot();
  }

  describeProgress(before: unknown, after: unknown): GameEvent[] {
    return describeCallbreakProgress(before as CallbreakState, after as CallbreakState);
  }
}
