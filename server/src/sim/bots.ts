import type { GameAction, LegalAction } from "@stj/shared";

export interface Persona {
  name: string;
  /** Weight for folding when facing a bet. */
  fold: number;
  /** Weight for calling. */
  call: number;
  /** Weight for betting/raising. */
  raise: number;
  /** Extra weight for shoving all-in. */
  shove: number;
}

export const PERSONAS: readonly Persona[] = [
  { name: "rock", fold: 0.55, call: 0.35, raise: 0.5, shove: 0.02 },
  { name: "calling station", fold: 0.06, call: 0.95, raise: 0.12, shove: 0.015 },
  { name: "maniac", fold: 0.02, call: 0.5, raise: 0.7, shove: 0.22 },
  { name: "balanced", fold: 0.22, call: 0.6, raise: 0.32, shove: 0.05 },
  { name: "short-stack shover", fold: 0.1, call: 0.45, raise: 0.4, shove: 0.35 },
  { name: "trapper", fold: 0.18, call: 0.75, raise: 0.22, shove: 0.08 },
];

export type Rng = () => number;

export function createRng(seed: number): Rng {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export type BotDecision = { type: GameAction["type"]; amount?: number };

/**
 * Pick a legal action using persona weights plus a little randomness.
 * Exercised for every decision: the simulator never invents an action that
 * the engine did not list as legal.
 */
export function chooseBotAction(
  legal: readonly LegalAction[],
  persona: Persona,
  rng: Rng,
  facingBet: boolean,
  potSize: number,
): BotDecision {
  if (legal.length === 0) throw new Error("chooseBotAction: no legal actions");
  const weights = legal.map((action) => {
    switch (action.type) {
      case "fold":
        return facingBet ? persona.fold : 0;
      case "check":
        return 1.2;
      case "call":
        return persona.call;
      case "bet":
      case "raise":
        return persona.raise * (potSize > 400 ? 0.7 : 1);
      case "allin":
        return persona.shove + (action.amount <= 60 ? 0.25 : 0);
      default:
        return 0;
    }
  });
  let total = weights.reduce((s, w) => s + w, 0);
  if (total <= 0) {
    const fallback = legal.find((a) => a.type === "check") ?? legal.find((a) => a.type === "fold") ?? legal[0]!;
    return toDecision(fallback, rng);
  }
  let roll = rng() * total;
  let picked = legal[legal.length - 1]!;
  for (let i = 0; i < legal.length; i++) {
    roll -= weights[i]!;
    if (roll <= 0) {
      picked = legal[i]!;
      break;
    }
  }
  return toDecision(picked, rng);
}

function toDecision(action: LegalAction, rng: Rng): BotDecision {
  if (action.type === "bet" || action.type === "raise") {
    const roll = rng();
    if (roll < 0.55) return { type: action.type, amount: action.min };
    if (roll < 0.85) {
      const span = action.max - action.min;
      const amount = action.min + Math.floor(rng() * (span + 1));
      return { type: action.type, amount: Math.min(action.max, Math.max(action.min, amount)) };
    }
    return { type: action.type, amount: action.max };
  }
  return { type: action.type };
}
