import type { GameType } from "@stj/shared";
import type { GameAdapter } from "./adapter";
import { PokerGameAdapter } from "./PokerGame";
import { UnoGameAdapter } from "./UnoGame";
import { RummyGameAdapter } from "./RummyGame";
import { TeenPattiGameAdapter } from "./TeenPattiGame";
import { CallbreakGameAdapter } from "./CallbreakGame";

/** Registry so the room layer can look up a game by `GameType`. */
const adapters: Partial<Record<GameType, () => GameAdapter>> = {
  holdem: () => new PokerGameAdapter(),
  uno: () => new UnoGameAdapter(),
  rummy: () => new RummyGameAdapter(),
  "teen-patti": () => new TeenPattiGameAdapter(),
  callbreak: () => new CallbreakGameAdapter(),
};

export const SUPPORTED_GAME_TYPES: readonly GameType[] = ["holdem", "uno", "rummy", "teen-patti", "callbreak"];

export function isSupportedGameType(value: unknown): value is GameType {
  return typeof value === "string" && Object.hasOwn(adapters, value);
}

export function createGameAdapter(gameType: GameType): GameAdapter {
  const factory = adapters[gameType];
  if (!factory) throw new Error(`No game adapter registered for "${gameType}"`);
  return factory();
}

export function createAllGameAdapters(): Partial<Record<GameType, GameAdapter>> {
  return {
    holdem: new PokerGameAdapter(),
    uno: new UnoGameAdapter(),
    rummy: new RummyGameAdapter(),
    "teen-patti": new TeenPattiGameAdapter(),
    callbreak: new CallbreakGameAdapter(),
  };
}

export * from "./adapter";
export { PokerGameAdapter, UnoGameAdapter, RummyGameAdapter, TeenPattiGameAdapter, CallbreakGameAdapter };
