import type {
  GameEngine,
  GameEvent,
  GameForceOutcome,
  GameRoomContext,
  GameRoundSummary,
  GameStartOutcome,
  GameTimeoutOutcome,
} from "@stj/shared";

/**
 * Server-side view of the shared `GameEngine` contract. Concrete games
 * (Poker, UNO) implement it and are registered in `game/index.ts`; the room
 * layer is intentionally ignorant of every game-specific rule.
 */
export type GameAdapter = GameEngine<any, any, any, any, RoundResult, GameEvent>;

/** Generic round summary persisted by the repository and written to the ledger. */
export type RoundResult = GameRoundSummary;

export type {
  GameEvent,
  GameEngine,
  GameForceOutcome,
  GameRoomContext,
  GameRoundSummary,
  GameStartOutcome,
  GameTimeoutOutcome,
};
