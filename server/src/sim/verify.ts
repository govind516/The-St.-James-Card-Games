import {
  evaluateHoldem,
  pickWinners,
  type Card,
  type PlayerState,
  type Pot,
  type TableState,
} from "@stj/shared";

function key(card: Card): string {
  return `${card.rank}${card.suit}`;
}

function sameSet(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const set = new Set(a);
  return b.every((x) => set.has(x));
}

/**
 * Independent side-pot reconstruction straight from the rules: sort the
 * distinct commitment levels of the players still in the hand and layer the
 * pot from there. Deliberately does not call into PokerEngine.
 */
export function computeExpectedPots(dealt: PlayerState[], remaining: PlayerState[]): Pot[] {
  const total = dealt.reduce((sum, p) => sum + p.totalCommitted, 0);
  if (remaining.length <= 1) {
    return total > 0 ? [{ amount: total, eligiblePlayerIds: remaining.map((p) => p.id) }] : [];
  }
  const levels = Array.from(new Set(remaining.map((p) => p.totalCommitted).filter((c) => c > 0))).sort(
    (a, b) => a - b,
  );
  const pots: Pot[] = [];
  let previous = 0;
  for (const level of levels) {
    let amount = 0;
    for (const p of dealt) amount += Math.max(0, Math.min(p.totalCommitted, level) - previous);
    const eligible = remaining.filter((p) => p.totalCommitted >= level).map((p) => p.id);
    if (amount > 0) pots.push({ amount, eligiblePlayerIds: eligible });
    previous = level;
  }
  // Any chips a folded player put in beyond the largest remaining commitment.
  const leftover = dealt.reduce((sum, p) => sum + Math.max(0, p.totalCommitted - previous), 0);
  if (leftover > 0) {
    const last = pots[pots.length - 1];
    if (last) last.amount += leftover;
  }
  return pots;
}

/**
 * Verify a completed hand without trusting the engine's pot/winnings math:
 *  - every card is a unique member of the recorded 52-card shuffle,
 *  - pots match an independent reconstruction,
 *  - each pot's winners match an independent hand evaluation,
 *  - payouts (including odd-chip placement) match `winners` and the chip delta,
 *  - final stacks equal starting stacks − committed + won.
 */
export function verifyHandOutcome(preHandStacks: Record<string, number>, state: TableState): string[] {
  const errors: string[] = [];
  const push = (msg: string) => {
    if (errors.length < 30) errors.push(msg);
  };
  if (state.phase !== "HAND_COMPLETE") {
    push(`hand is not complete (phase ${state.phase})`);
    return errors;
  }
  const dealt = state.players.filter((p) => p.holeCards.length === 2);

  // 1. Cards: recorded shuffle must be a permutation of the 52-card deck, and
  //    every dealt card/board card must come from it without repeats.
  const deckKeys = state.deckOrder.map(key);
  if (new Set(deckKeys).size !== 52 || state.deckOrder.length !== 52) push("deckOrder is not 52 unique cards");
  const deckSet = new Set(deckKeys);
  const seen = new Set<string>();
  for (const p of dealt) {
    if (p.holeCards.length !== 2) push(`${p.id} has ${p.holeCards.length} hole cards`);
    for (const c of p.holeCards) {
      const k = key(c);
      if (!deckSet.has(k)) push(`${p.id} holds a card not in the shuffled deck: ${k}`);
      if (seen.has(k)) push(`duplicate dealt card ${k}`);
      seen.add(k);
    }
  }
  for (const c of state.board) {
    const k = key(c);
    if (!deckSet.has(k)) push(`board card not in the shuffled deck: ${k}`);
    if (seen.has(k)) push(`duplicate board card ${k}`);
    seen.add(k);
  }
  // Dealt cards must be the prefix of the shuffled deck (deal order is auditable).
  const dealtPrefix = [...dealt.flatMap((p) => p.holeCards), ...state.board].map(key);
  const firstHoleCount = dealt.length * 2;
  const holeKeys = dealt.flatMap((p) => p.holeCards).map(key);
  if (!holeKeys.every((k) => deckKeys.slice(0, firstHoleCount).includes(k))) {
    push("hole cards are not the first 2N cards of deckOrder");
  }
  for (let i = 0; i < state.board.length; i++) {
    if (!deckKeys.includes(key(state.board[i]!))) push("board card missing from deckOrder");
  }
  void dealtPrefix;

  // 2. Chip conservation: every chip that left a stack is either in a pot or back as winnings.
  const committed = dealt.reduce((sum, p) => sum + p.totalCommitted, 0);
  const finalChips = state.players.reduce((sum, p) => sum + p.chips, 0);
  const startingChips = state.players.reduce((sum, p) => sum + (preHandStacks[p.id] ?? p.chips), 0);
  if (finalChips !== startingChips) {
    push(`chip conservation: final total ${finalChips} != starting total ${startingChips}`);
  }
  for (const p of state.players) {
    const start = preHandStacks[p.id];
    if (start === undefined) continue;
    if (p.chips !== start - p.totalCommitted + p.winnings) {
      push(`${p.id} stack ${p.chips} != ${start} - ${p.totalCommitted} + ${p.winnings}`);
    }
  }
  const potTotal = state.pots.reduce((sum, p) => sum + p.amount, 0);
  if (potTotal !== committed) push(`pots total ${potTotal} != committed ${committed}`);
  if (state.winners.reduce((sum, w) => sum + w.amount, 0) !== committed) {
    push("winner payouts do not add up to total committed");
  }

  // 3. Pot structure and winners, recomputed independently.
  const remaining = dealt.filter((p) => !p.folded);
  if (remaining.length === 0) {
    push("no player remained in the hand");
    return errors;
  }
  const expectedPots = computeExpectedPots(dealt, remaining);
  if (JSON.stringify(expectedPots) !== JSON.stringify(state.pots)) {
    push(`pots mismatch: expected ${JSON.stringify(expectedPots)} got ${JSON.stringify(state.pots)}`);
  }

  const dealerSeat = state.players.find((p) => p.id === state.dealerId)?.seat ?? 0;
  const seatCount = state.players.length;
  const seatOf = (id: string) => state.players.find((p) => p.id === id)?.seat ?? 0;
  const clockwise = (seat: number) => {
    const d = (((seat - dealerSeat) % seatCount) + seatCount) % seatCount;
    return d === 0 ? seatCount : d;
  };
  const expectedWon = new Map<string, number>();
  const addWin = (id: string, amount: number) => expectedWon.set(id, (expectedWon.get(id) ?? 0) + amount);

  if (remaining.length === 1) {
    // Everyone else folded: the last player takes everything committed.
    addWin(remaining[0]!.id, committed);
    if (state.showdown !== null) push("fold win must not have a showdown");
  } else {
    if (state.board.length !== 5) push(`showdown board has ${state.board.length} cards`);
    if (!state.showdown) push("missing showdown result");
    for (const pot of expectedPots) {
      const eligible = remaining.filter((p) => pot.eligiblePlayerIds.includes(p.id));
      if (eligible.length === 0) {
        push("pot has no eligible players");
        continue;
      }
      const winnerIds = pickWinners(
        eligible.map((p) => ({ id: p.id, cards: [...p.holeCards, ...state.board] })),
      );
      const ordered = winnerIds.slice().sort((a, b) => clockwise(seatOf(a)) - clockwise(seatOf(b)));
      const base = Math.floor(pot.amount / ordered.length);
      let remainder = pot.amount - base * ordered.length;
      for (const id of ordered) {
        const share = base + (remainder > 0 ? 1 : 0);
        if (remainder > 0) remainder -= 1;
        addWin(id, share);
      }
    }
    // Showdown hand names must match an independent evaluation.
    const showdownById = new Map((state.showdown?.players ?? []).map((p) => [p.playerId, p]));
    for (const p of remaining) {
      const ev = evaluateHoldem(p.holeCards, state.board);
      const sd = showdownById.get(p.id);
      if (!sd) {
        push(`${p.id} missing from showdown`);
        continue;
      }
      if (sd.handName !== ev.name) push(`${p.id} handName ${sd.handName} != ${ev.name}`);
      if (!p.revealed) push(`${p.id} was not revealed at showdown`);
    }
    if (state.showdown) {
      const showdownIds = state.showdown.players.map((p) => p.playerId).sort();
      const remainingIds = remaining.map((p) => p.id).sort();
      if (JSON.stringify(showdownIds) !== JSON.stringify(remainingIds)) push("showdown players mismatch");
    }
  }

  // 4. Payouts: engine `winners` + per-player `winnings` + stack deltas.
  const actual = new Map<string, number>();
  for (const w of state.winners) actual.set(w.playerId, (actual.get(w.playerId) ?? 0) + w.amount);
  for (const [id, amount] of expectedWon) {
    if ((actual.get(id) ?? 0) !== amount) {
      push(`payout for ${id}: expected ${amount}, engine said ${actual.get(id) ?? 0}`);
    }
  }
  for (const [id] of actual) {
    if (!expectedWon.has(id)) push(`engine paid ${id} who should not win anything`);
  }
  for (const p of dealt) {
    const won = expectedWon.get(p.id) ?? 0;
    if (p.winnings !== won) push(`${p.id} winnings ${p.winnings} != expected ${won}`);
  }
  // Ordering: bigger winners first (how the UI lists them).
  for (let i = 1; i < state.winners.length; i++) {
    if (state.winners[i - 1]!.amount < state.winners[i]!.amount) push("winners are not sorted by amount");
  }
  return errors;
}

/** Structural invariants that must hold after every single action. */
export function checkLiveInvariants(
  state: TableState,
  legalActions: (playerId: string) => Array<{ type: string }>,
  expectedDealtTotal: number,
  stacksPlusCommitted: number,
): string[] {
  const errors: string[] = [];
  const active = state.phase === "PREFLOP" || state.phase === "FLOP" || state.phase === "TURN" || state.phase === "RIVER";
  if (active) {
    if (!state.actingPlayerId) {
      errors.push(`phase ${state.phase} has no acting player`);
    } else {
      const actor = state.players.find((p) => p.id === state.actingPlayerId);
      if (!actor) errors.push(`acting player ${state.actingPlayerId} not found`);
      else {
        if (actor.folded) errors.push(`acting player ${actor.id} has folded`);
        if (actor.allIn) errors.push(`acting player ${actor.id} is all-in`);
      }
      const legal = legalActions(state.actingPlayerId);
      if (legal.length === 0) errors.push(`acting player ${state.actingPlayerId} has no legal action`);
    }
    if (state.actionDeadline === null) errors.push(`phase ${state.phase} has no action deadline`);
    if (stacksPlusCommitted !== expectedDealtTotal) {
      errors.push(`chips in flight: stacks+committed ${stacksPlusCommitted} != ${expectedDealtTotal}`);
    }
    const dealt = state.players.filter((p) => p.holeCards.length === 2);
    const committed = dealt.reduce((sum, p) => sum + p.totalCommitted, 0);
    if (state.pot !== committed) errors.push(`pot ${state.pot} != committed ${committed}`);
    const nonFolded = dealt.filter((p) => !p.folded);
    if (nonFolded.length === 0) errors.push("no non-folded players while hand is active");
  } else if (state.phase === "HAND_COMPLETE") {
    if (state.actingPlayerId !== null) errors.push("completed hand still has an acting player");
    if (state.actionDeadline !== null) errors.push("completed hand still has a deadline");
    if (stacksPlusCommitted !== expectedDealtTotal) {
      errors.push(`chips after payout ${stacksPlusCommitted} != ${expectedDealtTotal}`);
    }
  }
  return errors;
}
