import { SettingsError } from "../settings";
import type { UnoSettings } from "../types";

export const DEFAULT_UNO_SETTINGS: UnoSettings = {
  stacking: false,
  jumpIn: false,
  mustCallUno: true,
  unoPenaltyCards: 2,
  unoChallengeSeconds: 3,
  maxPlayers: 4,
  turnSeconds: 30,
  playToPoints: false,
  targetPoints: 500,
};

export const UNO_SETTING_OPTIONS = {
  capacities: [2, 3, 4, 5, 6, 7, 8, 9, 10],
  turnClocks: [15, 30, 45, 60],
  targetPoints: [200, 300, 500],
} as const;

export const UNO_LIMITS = {
  minPlayers: 2,
  maxPlayers: 10,
  minTurnSeconds: 5,
  maxTurnSeconds: 120,
  minPenaltyCards: 1,
  maxPenaltyCards: 6,
  minChallengeSeconds: 1,
  maxChallengeSeconds: 10,
  minTargetPoints: 50,
  maxTargetPoints: 5000,
} as const;

function asBool(name: string, value: unknown): boolean {
  if (typeof value !== "boolean") throw new SettingsError(`${name} must be on or off`);
  return value;
}

function intInRange(name: string, value: unknown, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isInteger(value)) {
    throw new SettingsError(`${name} must be a whole number`);
  }
  if (value < min || value > max) throw new SettingsError(`${name} must be between ${min} and ${max}`);
  return value;
}

/** Validate + merge UNO house rules; the server never trusts client values. */
export function validateUnoSettings(
  patch: Partial<UnoSettings> | undefined | null,
  base: UnoSettings = DEFAULT_UNO_SETTINGS,
): UnoSettings {
  if (patch != null && (typeof patch !== "object" || Array.isArray(patch))) {
    throw new SettingsError("Settings must be an object");
  }
  const p = (patch ?? {}) as Record<string, unknown>;
  const pick = <K extends keyof UnoSettings>(key: K): unknown => (p[key] !== undefined ? p[key] : base[key]);
  const merged: UnoSettings = {
    stacking: asBool("Stacking draw cards", pick("stacking")),
    jumpIn: asBool("Jump-in", pick("jumpIn")),
    mustCallUno: asBool("Must-call-UNO", pick("mustCallUno")),
    unoPenaltyCards: intInRange("UNO penalty cards", pick("unoPenaltyCards"), UNO_LIMITS.minPenaltyCards, UNO_LIMITS.maxPenaltyCards),
    unoChallengeSeconds: intInRange("UNO challenge window", pick("unoChallengeSeconds"), UNO_LIMITS.minChallengeSeconds, UNO_LIMITS.maxChallengeSeconds),
    maxPlayers: intInRange("Capacity", pick("maxPlayers"), UNO_LIMITS.minPlayers, UNO_LIMITS.maxPlayers),
    turnSeconds: intInRange("Turn clock", pick("turnSeconds"), UNO_LIMITS.minTurnSeconds, UNO_LIMITS.maxTurnSeconds),
    playToPoints: asBool("Play to points", pick("playToPoints")),
    targetPoints: intInRange("Target points", pick("targetPoints"), UNO_LIMITS.minTargetPoints, UNO_LIMITS.maxTargetPoints),
  };
  return merged;
}
