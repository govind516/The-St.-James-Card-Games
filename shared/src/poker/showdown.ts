import { compareHands, evaluateCards, type EvaluatedHand } from "../evaluator";
import { rankValue } from "../deck";
import type { ShowdownResult } from "../types";

export interface ShowdownSummary {
  /** True only when at least one contested pot is shared by exactly tied hands. */
  split: boolean;
  /** Players sharing a split pot (empty when the hand was not split). */
  splitWinnerIds: string[];
  /** Players who won at least one contested pot (uncalled excess is not a win). */
  potWinnerIds: string[];
  /** Main-pot winner used for the headline and winning-hand highlight. */
  primaryWinnerId: string | null;
}

/**
 * Summarise a settled Hold'em hand from its showdown evaluation. The payout
 * list also includes returned uncalled excess chips, so it must not be used on
 * its own to decide whether the pot was split — only equal best five-card
 * hands sharing a pot count as a split.
 */
export function summarizeShowdown(
  showdown: ShowdownResult | null,
  fallbackWinnerIds: readonly string[],
): ShowdownSummary {
  const fallback = Array.from(new Set(fallbackWinnerIds));
  if (!showdown || showdown.players.length === 0) {
    return {
      split: fallback.length > 1,
      splitWinnerIds: fallback.length > 1 ? fallback : [],
      potWinnerIds: fallback,
      primaryWinnerId: fallback[0] ?? null,
    };
  }

  const evaluations = new Map<string, EvaluatedHand>();
  for (const player of showdown.players) {
    if (player.bestFive.length < 5) continue;
    try {
      evaluations.set(player.playerId, evaluateCards(player.bestFive));
    } catch {
      /* fall back to payout data below when a hand cannot be re-evaluated */
    }
  }
  if (evaluations.size === 0) {
    return {
      split: fallback.length > 1,
      splitWinnerIds: fallback.length > 1 ? fallback : [],
      potWinnerIds: fallback,
      primaryWinnerId: fallback[0] ?? null,
    };
  }

  const potOutcomes = showdown.pots
    .map((pot) => {
      const eligible = pot.eligiblePlayerIds.filter((id) => evaluations.has(id));
      if (eligible.length === 0) return { eligibleCount: 0, winnerIds: [] as string[] };
      let best = evaluations.get(eligible[0]!)!;
      let winnerIds = [eligible[0]!];
      for (let i = 1; i < eligible.length; i++) {
        const id = eligible[i]!;
        const hand = evaluations.get(id)!;
        const comparison = compareHands(hand, best);
        if (comparison > 0) {
          best = hand;
          winnerIds = [id];
        } else if (comparison === 0) {
          winnerIds.push(id);
        }
      }
      return { eligibleCount: eligible.length, winnerIds };
    })
    .filter((outcome) => outcome.winnerIds.length > 0);

  if (potOutcomes.length === 0) {
    return {
      split: fallback.length > 1,
      splitWinnerIds: fallback.length > 1 ? fallback : [],
      potWinnerIds: fallback,
      primaryWinnerId: fallback[0] ?? null,
    };
  }

  const splitOutcomes = potOutcomes.filter((outcome) => outcome.winnerIds.length > 1);
  const splitWinnerIds = Array.from(new Set(splitOutcomes.flatMap((outcome) => outcome.winnerIds)));
  const contestedWinners = Array.from(
    new Set(
      potOutcomes
        .filter((outcome) => outcome.eligibleCount > 1)
        .flatMap((outcome) => outcome.winnerIds),
    ),
  );
  const potWinnerIds = contestedWinners.length > 0 ? contestedWinners : Array.from(new Set(fallback));
  const primaryWinnerId = potOutcomes[0]!.winnerIds[0] ?? fallback[0] ?? null;

  return {
    split: splitOutcomes.length > 0,
    splitWinnerIds,
    potWinnerIds,
    primaryWinnerId,
  };
}

/** Details of a pot decided by kickers because two hands shared the same made hand. */
export interface ShowdownTiebreak {
  /** Main-pot winner who prevailed only after the kickers were compared. */
  winnerId: string;
  /** Closest beaten opponent in the same pot (the runner-up). */
  runnerUpId: string;
  /** Rank value (2–14) of the winner's card that broke the tie. */
  decidingRank: number;
  /** Spoken name of the deciding card, e.g. "Queen". */
  decidingLabel: string;
  /** Spoken name of the runner-up's card in the same slot, e.g. "Jack". */
  runnerUpLabel: string;
  /** Short explanation, e.g. "Queen kicker beats Jack kicker". */
  detail: string;
}

const RANK_WORD: Record<number, string> = {
  2: "Two",
  3: "Three",
  4: "Four",
  5: "Five",
  6: "Six",
  7: "Seven",
  8: "Eight",
  9: "Nine",
  10: "Ten",
  11: "Jack",
  12: "Queen",
  13: "King",
  14: "Ace",
};

interface TiebreakOrder {
  /** Ranks in the evaluator's comparison order (pair rank first, then kickers, …). */
  order: number[];
  /** First index whose card counts only as a kicker, not as a category-defining rank. */
  kickerFrom: number;
}

/**
 * Re-order a five-card hand the way Hold'em compares it: category-defining
 * ranks first, kickers after. Returns null for categories that have no
 * kickers (straights, full houses): there a rank difference is a different
 * hand and identical ranks are an exact split.
 */
function tiebreakOrder(evaluation: EvaluatedHand): TiebreakOrder | null {
  const ranks = evaluation.bestFive.map((c) => rankValue(c.rank)).sort((a, b) => b - a);
  const counts = new Map<number, number>();
  for (const r of ranks) counts.set(r, (counts.get(r) ?? 0) + 1);
  const withCount = (n: number): number[] =>
    [...counts.entries()]
      .filter(([, count]) => count === n)
      .map(([rank]) => rank)
      .sort((a, b) => b - a);
  switch (evaluation.category) {
    case "high_card":
    case "flush":
      return { order: ranks, kickerFrom: 1 };
    case "pair": {
      const [pair] = withCount(2);
      return { order: [pair!, ...withCount(1)], kickerFrom: 1 };
    }
    case "two_pair": {
      const [high, low] = withCount(2);
      return { order: [high!, low!, ...withCount(1)], kickerFrom: 2 };
    }
    case "three_of_a_kind": {
      const [trips] = withCount(3);
      return { order: [trips!, ...withCount(1)], kickerFrom: 1 };
    }
    case "four_of_a_kind": {
      const [quads] = withCount(4);
      return { order: [quads!, ...withCount(1)], kickerFrom: 1 };
    }
    case "straight":
    case "straight_flush":
    case "royal_flush":
    case "full_house":
      return null;
  }
}

/**
 * Detect a main pot decided on kickers: the winner and the runner-up share the
 * same hand category and the same category-defining ranks (e.g. both hold a
 * pair of Kings), and the first differing card is a kicker. Returns null for
 * clear wins, split pots, and ties decided by a category-defining rank.
 */
export function showdownTiebreak(showdown: ShowdownResult | null): ShowdownTiebreak | null {
  if (!showdown || showdown.players.length < 2) return null;

  const evaluated = new Map<string, EvaluatedHand>();
  for (const player of showdown.players) {
    if (player.bestFive.length < 5) continue;
    try {
      evaluated.set(player.playerId, evaluateCards(player.bestFive));
    } catch {
      /* ignore malformed hands; the payout data still drives the result */
    }
  }

  const mainPot = showdown.pots[0];
  const eligible = (mainPot ? mainPot.eligiblePlayerIds : showdown.players.map((p) => p.playerId)).filter((id) =>
    evaluated.has(id),
  );
  if (eligible.length < 2) return null;

  let best = evaluated.get(eligible[0]!)!;
  let leaders = [eligible[0]!];
  for (const id of eligible.slice(1)) {
    const hand = evaluated.get(id)!;
    const comparison = compareHands(hand, best);
    if (comparison > 0) {
      best = hand;
      leaders = [id];
    } else if (comparison === 0) {
      leaders.push(id);
    }
  }
  // An exact tie for the main pot is a split, not a tie-break.
  if (leaders.length !== 1) return null;
  const winnerId = leaders[0]!;
  const winnerHand = evaluated.get(winnerId)!;

  let runnerUpId: string | null = null;
  let runnerUpHand: EvaluatedHand | null = null;
  for (const id of eligible) {
    if (id === winnerId) continue;
    const hand = evaluated.get(id)!;
    if (!runnerUpHand || compareHands(hand, runnerUpHand) > 0) {
      runnerUpId = id;
      runnerUpHand = hand;
    }
  }
  if (!runnerUpId || !runnerUpHand) return null;
  if (winnerHand.category !== runnerUpHand.category) return null;

  const winnerOrder = tiebreakOrder(winnerHand);
  const runnerUpOrder = tiebreakOrder(runnerUpHand);
  if (!winnerOrder || !runnerUpOrder) return null;

  let decidingIndex = -1;
  const slots = Math.max(winnerOrder.order.length, runnerUpOrder.order.length);
  for (let i = 0; i < slots; i++) {
    if ((winnerOrder.order[i] ?? 0) !== (runnerUpOrder.order[i] ?? 0)) {
      decidingIndex = i;
      break;
    }
  }
  if (decidingIndex < winnerOrder.kickerFrom) return null;

  const decidingRank = winnerOrder.order[decidingIndex]!;
  const runnerUpRank = runnerUpOrder.order[decidingIndex]!;
  const decidingLabel = RANK_WORD[decidingRank] ?? String(decidingRank);
  const runnerUpLabel = RANK_WORD[runnerUpRank] ?? String(runnerUpRank);
  return {
    winnerId,
    runnerUpId,
    decidingRank,
    decidingLabel,
    runnerUpLabel,
    detail: `${decidingLabel} kicker beats ${runnerUpLabel} kicker`,
  };
}
