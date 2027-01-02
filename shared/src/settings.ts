import { DEFAULT_SETTINGS, LIMITS, type RoomSettings } from "./types";

export class SettingsError extends Error {
  readonly code = "INVALID_SETTINGS";
  constructor(message: string) {
    super(message);
    this.name = "SettingsError";
  }
}

function intInRange(name: string, value: unknown, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isInteger(value)) {
    throw new SettingsError(`${name} must be a whole number`);
  }
  if (value < min || value > max) {
    throw new SettingsError(`${name} must be between ${min} and ${max}`);
  }
  return value;
}

function boolField(name: string, value: unknown): boolean {
  if (typeof value !== "boolean") throw new SettingsError(`${name} must be on or off`);
  return value;
}

/**
 * Validates and merges a settings patch. Used by the charter screen before
 * room creation and by the server on every create/update — the server never
 * trusts the client's numbers.
 */
export function validateSettings(
  patch: Partial<RoomSettings> | undefined | null,
  base: RoomSettings = DEFAULT_SETTINGS,
): RoomSettings {
  if (patch != null && (typeof patch !== "object" || Array.isArray(patch))) {
    throw new SettingsError("Settings must be an object");
  }
  const p = patch ?? {};
  const merged: RoomSettings = {
    buyIn: p.buyIn !== undefined ? p.buyIn : base.buyIn,
    smallBlind: p.smallBlind !== undefined ? p.smallBlind : base.smallBlind,
    bigBlind: p.bigBlind !== undefined ? p.bigBlind : base.bigBlind,
    maxPlayers: p.maxPlayers !== undefined ? p.maxPlayers : base.maxPlayers,
    turnSeconds: p.turnSeconds !== undefined ? p.turnSeconds : base.turnSeconds,
    autoRebuy: p.autoRebuy !== undefined ? p.autoRebuy : base.autoRebuy,
  };
  const buyIn = intInRange("Buy-in", merged.buyIn, LIMITS.minBuyIn, LIMITS.maxBuyIn);
  const smallBlind = intInRange("Small blind", merged.smallBlind, 1, 100_000);
  const bigBlind = intInRange("Big blind", merged.bigBlind, 1, 200_000);
  if (bigBlind < smallBlind) throw new SettingsError("Big blind must be at least the small blind");
  if (bigBlind > buyIn) throw new SettingsError("Buy-in must cover the big blind");
  const maxPlayers = intInRange("Capacity", merged.maxPlayers, LIMITS.minPlayers, LIMITS.maxPlayers);
  const turnSeconds = intInRange("Turn clock", merged.turnSeconds, LIMITS.minTurnSeconds, LIMITS.maxTurnSeconds);
  const autoRebuy = boolField("Auto re-buy", merged.autoRebuy);
  return { buyIn, smallBlind, bigBlind, maxPlayers, turnSeconds, autoRebuy };
}
