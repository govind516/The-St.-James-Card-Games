/**
 * Legacy generic game-engine contract. Current game adapters share the newer
 * lifecycle interface in `engine.ts` and keep room orchestration game-agnostic.
 */
import type { GameType } from "./types";

export interface GameTransition<TView, TEvent = unknown> {
  ok: boolean;
  /** Human-readable description of what happened, for logs/chat. */
  summary: string;
  /** Events produced by the transition (dealing, street, showdown…). */
  events: TEvent[];
  /** Personalized views to re-emit after the transition. */
  view?: TView;
}

export interface GameEngineAdapter<TView, TAction, TEvent = unknown> {
  readonly gameType: GameType;
  /** Start the next round/hand; returns false if not enough eligible players. */
  startRound(now: number): boolean;
  applyPlayerAction(playerId: string, action: TAction, now: number): GameTransition<TView, TEvent>;
  applyTimeout(now: number): GameTransition<TView, TEvent>;
  getView(playerId: string): TView;
  isRoundActive(): boolean;
  isRoundComplete(): boolean;
  /** Persistable snapshot of the engine. */
  snapshot(): unknown;
}
