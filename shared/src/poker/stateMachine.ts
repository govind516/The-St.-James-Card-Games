/**
 * Explicit finite state machine for a Hold'em hand.
 * Every phase change in the engine goes through `transitionPhase`, which
 * refuses any edge not listed here. An invalid transition is structurally
 * impossible rather than "just something that shouldn't happen".
 */
import type { HandPhase } from "../types";

export const PHASE_TRANSITIONS: Readonly<Record<HandPhase, readonly HandPhase[]>> = Object.freeze({
  WAITING: Object.freeze(["PREFLOP"] as HandPhase[]),
  PREFLOP: Object.freeze(["FLOP", "SHOWDOWN", "HAND_COMPLETE"] as HandPhase[]),
  FLOP: Object.freeze(["TURN", "SHOWDOWN", "HAND_COMPLETE"] as HandPhase[]),
  TURN: Object.freeze(["RIVER", "SHOWDOWN", "HAND_COMPLETE"] as HandPhase[]),
  RIVER: Object.freeze(["SHOWDOWN", "HAND_COMPLETE"] as HandPhase[]),
  SHOWDOWN: Object.freeze(["HAND_COMPLETE"] as HandPhase[]),
  HAND_COMPLETE: Object.freeze(["WAITING", "PREFLOP"] as HandPhase[]),
});

export class IllegalTransitionError extends Error {
  readonly from: HandPhase;
  readonly to: HandPhase;
  constructor(from: HandPhase, to: HandPhase) {
    super(`Illegal hand phase transition: ${from} -> ${to}`);
    this.name = "IllegalTransitionError";
    this.from = from;
    this.to = to;
  }
}

export function canTransition(from: HandPhase, to: HandPhase): boolean {
  return PHASE_TRANSITIONS[from]?.includes(to) ?? false;
}

export function assertTransition(from: HandPhase, to: HandPhase): void {
  if (!canTransition(from, to)) throw new IllegalTransitionError(from, to);
}

export function nextStreet(phase: HandPhase): HandPhase | null {
  switch (phase) {
    case "PREFLOP":
      return "FLOP";
    case "FLOP":
      return "TURN";
    case "TURN":
      return "RIVER";
    default:
      return null;
  }
}

export function isBettingPhase(phase: HandPhase): boolean {
  return phase === "PREFLOP" || phase === "FLOP" || phase === "TURN" || phase === "RIVER";
}
