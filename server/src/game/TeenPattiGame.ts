import {
  DEFAULT_TEEN_PATTI_SETTINGS,
  TEEN_PATTI_LIMITS,
  TeenPattiEngine,
  describeTeenPattiProgress,
  validateTeenPattiSettings,
  type GameEvent,
  type GameRoomContext,
  type TeenPattiAction,
  type TeenPattiSettings,
  type TeenPattiState,
} from "@stj/shared";
import type { GameAdapter, GameForceOutcome, GameStartOutcome, GameTimeoutOutcome, RoundResult } from "./adapter";

export class TeenPattiGameAdapter implements GameAdapter {
  readonly gameType = "teen-patti" as const;
  readonly displayName = "Teen Patti";

  defaultSettings(): TeenPattiSettings {
    return { ...DEFAULT_TEEN_PATTI_SETTINGS };
  }

  validateSettings(patch: unknown, base: TeenPattiSettings = DEFAULT_TEEN_PATTI_SETTINGS): TeenPattiSettings {
    return validateTeenPattiSettings(patch as Partial<TeenPattiSettings> | undefined, base);
  }

  private engine(state: unknown): TeenPattiEngine {
    return TeenPattiEngine.fromState(state as TeenPattiState);
  }

  createInitial(room: GameRoomContext<TeenPattiSettings>): TeenPattiState {
    return new TeenPattiEngine({
      roomCode: room.code,
      settings: room.settings,
      players: room.seats.map((p) => ({
        id: p.id,
        name: p.name,
        seat: p.seat,
        connected: p.connected,
        isHost: p.isHost,
        sittingOut: p.sittingOut,
        chips: room.settings.buyIn,
      })),
    }).getState();
  }

  sync(room: GameRoomContext<TeenPattiSettings>, state: unknown): TeenPattiState {
    return this.engine(state).syncRoom(room);
  }

  setConnected(state: unknown, playerId: string, connected: boolean): TeenPattiState {
    return this.engine(state).setConnected(playerId, connected);
  }

  setSittingOut(state: unknown, playerId: string, sittingOut: boolean): TeenPattiState {
    return this.engine(state).setSittingOut(playerId, sittingOut);
  }

  setHost(state: unknown, playerId: string): TeenPattiState {
    return this.engine(state).setHost(playerId);
  }

  forceFold(state: unknown, playerId: string, now: number): GameForceOutcome<TeenPattiState, GameEvent> {
    return this.engine(state).forceFold(playerId, now);
  }

  startRound(room: GameRoomContext<TeenPattiSettings>, state: unknown, now: number): GameStartOutcome<TeenPattiState, GameEvent> {
    return this.engine(state).startRound(room, now);
  }

  validateAction(state: unknown, playerId: string, action: unknown, now: number): TeenPattiAction {
    return this.engine(state).validateAction(playerId, action, now);
  }

  applyAction(state: unknown, playerId: string, action: unknown, now: number): TeenPattiState {
    return this.engine(state).applyAction(playerId, action, now);
  }

  applyTimeout(state: unknown, now: number): GameTimeoutOutcome<TeenPattiState, GameEvent> {
    return this.engine(state).applyTimeout(now);
  }

  isRoundActive(state: unknown): boolean {
    return this.engine(state).isRoundActive();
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

  countEligible(room: GameRoomContext<TeenPattiSettings>): number {
    return room.seats.filter((p) => p.connected && !p.sittingOut).length;
  }

  minimumPlayersToStart(): number {
    return TEEN_PATTI_LIMITS.minPlayers;
  }

  getView(state: unknown, viewerId: string) {
    return this.engine(state).getView(viewerId);
  }

  auditSnapshot(state: unknown): Record<string, unknown> {
    return this.engine(state).auditSnapshot();
  }

  describeProgress(before: unknown, after: unknown): GameEvent[] {
    return describeTeenPattiProgress(before as TeenPattiState, after as TeenPattiState);
  }
}
