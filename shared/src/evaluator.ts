/**
 * Hand evaluator. Ranking logic is delegated to the vetted `pokersolver`
 * library (well-known open-source evaluator with its own test suite); this
 * module only adapts our Card type to/from it and exposes a serializable
 * result. Every comparison — including wheel straights, flush kickers and
 * exact split-pot ties — goes through the library, never through ad-hoc code.
 */
import pokersolver from "pokersolver";
import type { Card, Rank, Suit } from "./types";
import { RANKS, cardToString } from "./deck";

const { Hand } = pokersolver;

export type HandCategory =
  | "high_card"
  | "pair"
  | "two_pair"
  | "three_of_a_kind"
  | "straight"
  | "flush"
  | "full_house"
  | "four_of_a_kind"
  | "straight_flush"
  | "royal_flush";

export interface EvaluatedHand {
  category: HandCategory;
  /** 1 = high card … 9 = straight flush / royal flush (pokersolver rank). */
  categoryRank: number;
  /** e.g. "Full House" */
  name: string;
  /** e.g. "Full House, Kings over Tens" / "Flush, Ace High" */
  description: string;
  /** Best five cards of the seven (or fewer) supplied. */
  bestFive: Card[];
}

const solverByEval = new WeakMap<EvaluatedHand, InstanceType<typeof Hand>>();

const NAME_TO_CATEGORY: Record<string, HandCategory> = {
  "High Card": "high_card",
  Pair: "pair",
  "Two Pair": "two_pair",
  "Three of a Kind": "three_of_a_kind",
  Straight: "straight",
  Flush: "flush",
  "Full House": "full_house",
  "Four of a Kind": "four_of_a_kind",
  "Straight Flush": "straight_flush",
  "Royal Flush": "royal_flush",
};

function fromSolverCard(input: { value: number | string; suit: string }): Card {
  // pokersolver exposes values as 'A','K','Q','J','T','2'..'9' and uses '1'
  // for an ace playing low (the wheel). Normalise both to our Rank type.
  const raw = String(input.value).toUpperCase();
  const rank = (raw === "1" ? "A" : raw) as Rank;
  const suit = String(input.suit).toLowerCase() as Suit;
  if (!RANKS.includes(rank)) throw new Error(`evaluator: unexpected card value ${input.value}`);
  return { rank, suit };
}

function assertSane(cards: readonly Card[]): void {
  if (cards.length < 5 || cards.length > 7) {
    throw new Error(`evaluator: expected 5-7 cards, got ${cards.length}`);
  }
  const seen = new Set<string>();
  for (const c of cards) {
    const key = cardToString(c);
    if (seen.has(key)) throw new Error(`evaluator: duplicate card ${key}`);
    seen.add(key);
  }
}

function solve(cards: readonly Card[]): { solved: InstanceType<typeof Hand>; result: EvaluatedHand } {
  assertSane(cards);
  const solved = Hand.solve(cards.map((c) => cardToString(c)));
  const rawName = solved.name;
  const category: HandCategory =
    rawName === "Straight Flush" && solved.descr.startsWith("Royal Flush")
      ? "royal_flush"
      : (NAME_TO_CATEGORY[rawName] ?? "high_card");
  const bestFive = solved.cards.map((c) => fromSolverCard(c));
  const result: EvaluatedHand = {
    category,
    categoryRank: solved.rank,
    name: category === "royal_flush" ? "Royal Flush" : rawName,
    description: solved.descr,
    bestFive,
  };
  solverByEval.set(result, solved);
  return { solved, result };
}

/** Evaluate any 5, 6 or 7 cards. */
export function evaluateCards(cards: readonly Card[]): EvaluatedHand {
  return solve(cards).result;
}

/** Evaluate a Hold'em hand: 2 hole cards + 3–5 board cards. */
export function evaluateHoldem(hole: readonly Card[], board: readonly Card[]): EvaluatedHand {
  if (hole.length !== 2) throw new Error(`evaluator: expected 2 hole cards, got ${hole.length}`);
  if (board.length < 3 || board.length > 5) {
    throw new Error(`evaluator: expected 3-5 board cards, got ${board.length}`);
  }
  return evaluateCards([...hole, ...board]);
}

/** Positive when `a` beats `b`, negative when `b` beats `a`, 0 on an exact tie. */
export function compareHands(a: EvaluatedHand, b: EvaluatedHand): number {
  const sa = solverByEval.get(a);
  const sb = solverByEval.get(b);
  if (!sa || !sb) throw new Error("compareHands: hands were not produced by evaluateCards");
  if (sa.rank !== sb.rank) return sa.rank - sb.rank;
  const winners = Hand.winners([sa, sb]);
  if (winners.length === 2) return 0;
  return winners[0] === sa ? 1 : -1;
}

export interface HandEntry {
  id: string;
  cards: readonly Card[];
}

/**
 * Returns the ids of every tied winner among the supplied 5–7 card hands.
 * Order follows the input order. Uses pokersolver's `Hand.winners`.
 */
export function pickWinners(entries: readonly HandEntry[]): string[] {
  if (entries.length === 0) throw new Error("pickWinners: no entries");
  if (entries.length === 1) return [entries[0]!.id];
  const solved = entries.map((e) => solve(e.cards).solved);
  const winning = new Set(Hand.winners(solved));
  const out: string[] = [];
  entries.forEach((entry, i) => {
    if (winning.has(solved[i]!)) out.push(entry.id);
  });
  return out;
}

export function isValidHandRank(rank: number): boolean {
  return Number.isInteger(rank) && rank >= 1 && rank <= 9;
}
