/**
 * Explicit finite state machine for one UNO round.
 * DEALING -> AWAITING_PLAY -> (AWAITING_WILD_COLOR | AWAITING_UNO_CHALLENGE) -> ROUND_COMPLETE.
 * Every phase change goes through assertUnoTransition; illegal edges throw.
 */
import type { UnoPhase } from "../types";

export const UNO_PHASE_TRANSITIONS: Readonly<Record<UnoPhase, readonly UnoPhase[]>> = Object.freeze({
  WAITING: Object.freeze(["DEALING"] as UnoPhase[]),
  DEALING: Object.freeze(["AWAITING_PLAY", "AWAITING_WILD_COLOR"] as UnoPhase[]),
  AWAITING_PLAY: Object.freeze([
    "AWAITING_PLAY",
    "AWAITING_WILD_COLOR",
    "AWAITING_UNO_CHALLENGE",
    "ROUND_COMPLETE",
  ] as UnoPhase[]),
  AWAITING_WILD_COLOR: Object.freeze([
    "AWAITING_PLAY",
    "AWAITING_UNO_CHALLENGE",
    "ROUND_COMPLETE",
  ] as UnoPhase[]),
  AWAITING_UNO_CHALLENGE: Object.freeze(["AWAITING_PLAY"] as UnoPhase[]),
  ROUND_COMPLETE: Object.freeze(["WAITING", "DEALING"] as UnoPhase[]),
});

export class IllegalUnoTransitionError extends Error {
  readonly from: UnoPhase;
  readonly to: UnoPhase;
  constructor(from: UnoPhase, to: UnoPhase) {
    super(`Illegal UNO phase transition: ${from} -> ${to}`);
    this.name = "IllegalUnoTransitionError";
    this.from = from;
    this.to = to;
  }
}

export function canUnoTransition(from: UnoPhase, to: UnoPhase): boolean {
  return UNO_PHASE_TRANSITIONS[from]?.includes(to) ?? false;
}

export function assertUnoTransition(from: UnoPhase, to: UnoPhase): void {
  if (!canUnoTransition(from, to)) throw new IllegalUnoTransitionError(from, to);
}
