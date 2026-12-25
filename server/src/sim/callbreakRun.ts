import {
  CALLBREAK_LIMITS,
  CallbreakEngine,
  assertCallbreakInventory,
  callbreakCardKey,
  type CallbreakActionRecord,
  type CallbreakCompletedTrick,
  type CallbreakPublicState,
  type CallbreakSettings,
  type CallbreakState,
  type CallbreakTrickPlay,
  type Card,
  type GameRoomContext,
  type Rank,
  type Suit,
} from "@stj/shared";
import { createRng, type Rng } from "./bots";

export interface CallbreakSimulationOptions {
  /** Total deals to play across all simulated matches. */
  deals: number;
  seed?: number;
  /** Fixed settings; otherwise the harness varies deals-per-match and clocks. */
  settings?: Partial<CallbreakSettings>;
  /** Max matches per simulated room session (each session is a fresh 4-seat table). */
  matchesPerSession?: number;
  maxErrors?: number;
  onProgress?: (done: number, total: number) => void;
}

export interface CallbreakSimulationReport {
  ok: boolean;
  deals: number;
  sessions: number;
  matches: number;
  actions: number;
  bids: number;
  plays: number;
  timeouts: number;
  forceds: number;
  autoActions: number;
  voidedDeals: number;
  completedMatches: number;
  tricks: number;
  totalTenths: number;
  inventoryViolations: number;
  ruleViolations: number;
  outcomeViolations: number;
  stallViolations: number;
  errors: string[];
  elapsedMs: number;
}

const RANK_VALUE: Record<Rank, number> = {
  "2": 2, "3": 3, "4": 4, "5": 5, "6": 6, "7": 7, "8": 8, "9": 9, T: 10, J: 11, Q: 12, K: 13, A: 14,
};

const SUIT_ORDER: readonly Suit[] = ["c", "d", "h", "s"];

function pick<T>(rng: Rng, arr: readonly T[]): T {
  return arr[Math.floor(rng() * arr.length)]!;
}

/** Independent deal score in tenths: met bid = bid + 0.1×overtricks; failed = −bid. */
function independentDealTenths(bid: number, tricks: number): number {
  return tricks >= bid ? bid * 10 + (tricks - bid) : -bid * 10;
}

/** Independent trick winner: a trump (spade) beats everything; else highest of the led suit. */
function independentTrickWinner(plays: readonly CallbreakTrickPlay[], ledSuit: Suit): string {
  const trumps = plays.filter((p) => p.card.suit === "s");
  const pool = trumps.length > 0 ? trumps : plays.filter((p) => p.card.suit === ledSuit);
  let best = pool[0]!;
  for (const p of pool.slice(1)) {
    if (RANK_VALUE[p.card.rank] > RANK_VALUE[best.card.rank]) best = p;
  }
  return best.playerId;
}

/** Legal cards for a hand given the current trick's led suit (follow suit if able; never forced to trump). */
function independentLegalKeys(hand: readonly Card[], ledSuit: Suit | null): string[] {
  const follow = ledSuit ? hand.filter((c) => c.suit === ledSuit) : [];
  return (follow.length > 0 ? follow : hand).map(callbreakCardKey);
}

/** Lowest legal card by rank, then suit order (2♣ low … A♠ high is not relevant; rank dominates). */
function independentLowestLegal(hand: readonly Card[], ledSuit: Suit | null): Card {
  const legalKeys = new Set(independentLegalKeys(hand, ledSuit));
  const legal = hand.filter((c) => legalKeys.has(callbreakCardKey(c)));
  return legal.slice().sort((a, b) => {
    const byRank = RANK_VALUE[a.rank] - RANK_VALUE[b.rank];
    return byRank !== 0 ? byRank : SUIT_ORDER.indexOf(a.suit) - SUIT_ORDER.indexOf(b.suit);
  })[0]!;
}

function sameSet(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const set = new Set(a);
  return b.every((x) => set.has(x));
}

function parseKey(key: string): Card {
  return { rank: key[0] as Rank, suit: key[key.length - 1] as Suit };
}

type Bucket = "inventory" | "rule" | "outcome" | "stall";
type Issue = { bucket: Bucket; message: string };

function makeSettings(rng: Rng, fixed?: Partial<CallbreakSettings>): CallbreakSettings {
  return {
    deals: pick(rng, [1, 2, 3, 5, 5, 7]),
    maxPlayers: 4,
    turnSeconds: pick(rng, [15, 30, 45, 60]),
    ...(fixed ?? {}),
  };
}

function checkState(
  state: CallbreakState,
  expectedScores: Record<string, number> | null,
  label: string,
  issues: Issue[],
): void {
  try {
    assertCallbreakInventory(state);
  } catch (err) {
    issues.push({ bucket: "inventory", message: `${label}: ${err instanceof Error ? err.message : String(err)}` });
  }
  const inDeal = state.players.filter((p) => p.inDeal);
  if (state.phase !== "DEAL_VOID" && inDeal.length !== 4) {
    issues.push({ bucket: "rule", message: `${label}: ${inDeal.length} players in deal` });
  }
  const sumTricks = state.players.reduce((sum, p) => sum + p.tricksWon, 0);
  for (const p of state.players) {
    if (expectedScores !== null && p.scoreTenths !== (expectedScores[p.id] ?? 0)) {
      issues.push({
        bucket: "outcome",
        message: `${label}: ${p.id} scoreTenths ${p.scoreTenths} != expected ${expectedScores[p.id] ?? 0}`,
      });
    }
    if (p.forfeited && !p.sittingOut) {
      issues.push({ bucket: "rule", message: `${label}: forfeited ${p.id} not marked sitting out` });
    }
    if (!p.inDeal && p.hand.length > 0) {
      issues.push({ bucket: "rule", message: `${label}: ${p.id} not in deal but holds ${p.hand.length} cards` });
    }
  }
  if (state.actingPlayerId !== state.currentPlayerId) {
    issues.push({ bucket: "rule", message: `${label}: acting ${state.actingPlayerId} != current ${state.currentPlayerId}` });
  }
  if (state.phase === "BIDDING") {
    if (state.trickNumber !== 0 || state.currentTrick.length !== 0 || state.lastTrick !== null) {
      issues.push({ bucket: "rule", message: `${label}: BIDDING with trick state` });
    }
    if (!state.actingPlayerId) issues.push({ bucket: "rule", message: `${label}: BIDDING without an actor` });
    if (state.actionDeadline === null) issues.push({ bucket: "rule", message: `${label}: BIDDING without a deadline` });
    for (const p of state.players) {
      if (!p.inDeal) continue;
      if (p.hand.length !== CALLBREAK_LIMITS.handSize) {
        issues.push({ bucket: "rule", message: `${label}: BIDDING ${p.id} holds ${p.hand.length} cards` });
      }
      if (p.tricksWon !== 0) issues.push({ bucket: "rule", message: `${label}: BIDDING ${p.id} has tricks` });
    }
  } else if (state.phase === "PLAYING") {
    if (!state.actingPlayerId) issues.push({ bucket: "rule", message: `${label}: PLAYING without an actor` });
    if (state.actionDeadline === null) issues.push({ bucket: "rule", message: `${label}: PLAYING without a deadline` });
    if (state.currentTrick.length > 3) {
      issues.push({ bucket: "rule", message: `${label}: currentTrick has ${state.currentTrick.length} plays` });
    }
    if (sumTricks !== state.trickNumber) {
      issues.push({ bucket: "rule", message: `${label}: tricksWon sum ${sumTricks} != trickNumber ${state.trickNumber}` });
    }
    const trickPlayers = new Set(state.currentTrick.map((p) => p.playerId));
    if (trickPlayers.size !== state.currentTrick.length) {
      issues.push({ bucket: "rule", message: `${label}: duplicate player in currentTrick` });
    }
    if (state.currentTrick.length > 0) {
      if (state.ledSuit !== state.currentTrick[0]!.card.suit) {
        issues.push({ bucket: "rule", message: `${label}: ledSuit ${state.ledSuit} != first play suit` });
      }
    } else if (state.ledSuit !== null) {
      issues.push({ bucket: "rule", message: `${label}: ledSuit set on empty trick` });
    }
    for (const p of state.players) {
      if (!p.inDeal) continue;
      if (p.bid === null || p.bid < 1 || p.bid > 13) {
        issues.push({ bucket: "rule", message: `${label}: PLAYING with bid ${String(p.bid)} for ${p.id}` });
      }
      const inTrick = state.currentTrick.some((t) => t.playerId === p.id) ? 1 : 0;
      const expectedHand = 13 - state.trickNumber - inTrick;
      if (p.hand.length !== expectedHand) {
        issues.push({
          bucket: "rule",
          message: `${label}: ${p.id} hand ${p.hand.length} != expected ${expectedHand} at trick ${state.trickNumber}`,
        });
      }
    }
  } else if (state.phase === "DEAL_VOID") {
    if (state.roundResult !== null || state.matchWinnerIds !== null) {
      issues.push({ bucket: "outcome", message: `${label}: voided deal exposes a result` });
    }
    if (state.actingPlayerId !== null || state.actionDeadline !== null) {
      issues.push({ bucket: "rule", message: `${label}: voided deal still has an actor or deadline` });
    }
    if (state.trickNumber !== 0 || state.currentTrick.length !== 0 || state.lastTrick !== null || sumTricks !== 0) {
      issues.push({ bucket: "rule", message: `${label}: voided deal retained trick state` });
    }
    for (const p of state.players) {
      if (p.inDeal || p.hand.length !== 0 || p.bid !== null || p.tricksWon !== 0) {
        issues.push({ bucket: "rule", message: `${label}: voided deal retained per-deal state for ${p.id}` });
      }
    }
  } else if (state.phase === "DEAL_COMPLETE" || state.phase === "MATCH_COMPLETE") {
    if (!state.roundResult) issues.push({ bucket: "outcome", message: `${label}: complete deal without roundResult` });
    if (state.actingPlayerId !== null || state.actionDeadline !== null) {
      issues.push({ bucket: "rule", message: `${label}: complete deal still has an actor or deadline` });
    }
    if (state.trickNumber !== 13 || state.currentTrick.length !== 0) {
      issues.push({ bucket: "rule", message: `${label}: complete deal with ${state.trickNumber} tricks` });
    }
    if (sumTricks !== 13) issues.push({ bucket: "outcome", message: `${label}: tricksWon sum ${sumTricks} != 13` });
    for (const p of state.players) {
      if (p.hand.length !== 0) issues.push({ bucket: "inventory", message: `${label}: ${p.id} still holds cards after deal` });
    }
    if (state.deck.length !== 0) issues.push({ bucket: "inventory", message: `${label}: deck not empty after deal` });
    const expectedPhase = state.roundResult?.matchComplete ? "MATCH_COMPLETE" : "DEAL_COMPLETE";
    if (state.phase !== expectedPhase) {
      issues.push({ bucket: "rule", message: `${label}: phase ${state.phase} != ${expectedPhase}` });
    }
  } else {
    issues.push({ bucket: "rule", message: `${label}: unexpected phase ${state.phase}` });
  }
}

function checkPrivacy(
  engine: CallbreakEngine,
  state: CallbreakState,
  viewerId: string,
  label: string,
  issues: Issue[],
): CallbreakPublicState {
  const view = engine.getView(viewerId);
  const raw = JSON.stringify(view);
  if (raw.includes("deckOrder")) issues.push({ bucket: "inventory", message: `${label}: view leaks deckOrder` });
  const viewer = state.players.find((p) => p.id === viewerId)!;
  const expectedHand = viewer.inDeal ? viewer.hand.map(callbreakCardKey) : [];
  const gotHand = view.yourHand.map(callbreakCardKey);
  if (expectedHand.join(",") !== gotHand.join(",")) {
    issues.push({ bucket: "inventory", message: `${label}: view for ${viewerId} hand disagrees with state` });
  }
  for (const pub of view.players) {
    if ("hand" in (pub as unknown as Record<string, unknown>)) {
      issues.push({ bucket: "inventory", message: `${label}: public player ${pub.id} exposes a hand field` });
    }
    const full = state.players.find((p) => p.id === pub.id)!;
    if (pub.cardCount !== full.hand.length) {
      issues.push({ bucket: "rule", message: `${label}: cardCount for ${pub.id} disagrees with state` });
    }
  }
  // Undealt cards must never appear anywhere in the serialized view.
  const publicKeys = new Set<string>([
    ...view.yourHand.map(callbreakCardKey),
    ...view.currentTrick.map((p) => callbreakCardKey(p.card)),
    ...(view.lastTrick?.plays ?? []).map((p) => callbreakCardKey(p.card)),
  ]);
  for (const c of state.deck) {
    const key = callbreakCardKey(c);
    if (!publicKeys.has(key) && (raw.includes(`"rank":"${c.rank}","suit":"${c.suit}"`) || raw.includes(`"card":{"rank":"${c.rank}","suit":"${c.suit}"}`))) {
      issues.push({ bucket: "inventory", message: `${label}: view for ${viewerId} leaks an undealt card ${key}` });
      break;
    }
  }
  const isActor = state.actingPlayerId === viewerId;
  const shouldCanBid = state.phase === "BIDDING" && isActor && viewer.inDeal && !viewer.forfeited;
  const shouldCanPlay = state.phase === "PLAYING" && isActor && viewer.inDeal && !viewer.forfeited;
  if (view.canBid !== shouldCanBid) issues.push({ bucket: "rule", message: `${label}: canBid wrong for ${viewerId}` });
  if (view.canPlay !== shouldCanPlay) issues.push({ bucket: "rule", message: `${label}: canPlay wrong for ${viewerId}` });
  if (state.phase === "PLAYING") {
    const expectedLegal = shouldCanPlay ? independentLegalKeys(viewer.hand, state.ledSuit) : [];
    if (!sameSet(expectedLegal, view.legalCardKeys)) {
      issues.push({
        bucket: "rule",
        message: `${label}: legalCardKeys [${view.legalCardKeys.join(",")}] != independent [${expectedLegal.join(",")}]`,
      });
    }
    const mustFollow =
      viewer.inDeal && state.ledSuit !== null && viewer.hand.some((c) => c.suit === state.ledSuit) ? state.ledSuit : null;
    if (view.mustFollowSuit !== mustFollow) {
      issues.push({ bucket: "rule", message: `${label}: mustFollowSuit ${view.mustFollowSuit} != ${mustFollow}` });
    }
  }
  return view;
}

/**
 * Bot-vs-bot Callbreak simulation harness. After every mutation it checks the
 * 52-card inventory (deck + hands + played cards), trick accounting, legal
 * move sets, and personalized-view privacy. It replays every action record
 * through an independent oracle (hands, follow-suit, trick winners, bids,
 * auto-play, tenths scoring, match boundaries) rather than trusting the
 * engine's own summaries.
 */
export async function runCallbreakSimulation(options: CallbreakSimulationOptions): Promise<CallbreakSimulationReport> {
  const startedAt = Date.now();
  const rng = createRng(options.seed ?? 0xca11b4ea);
  const maxErrors = options.maxErrors ?? 30;
  const report: CallbreakSimulationReport = {
    ok: true,
    deals: 0,
    sessions: 0,
    matches: 0,
    actions: 0,
    bids: 0,
    plays: 0,
    timeouts: 0,
    forceds: 0,
    autoActions: 0,
    voidedDeals: 0,
    completedMatches: 0,
    tricks: 0,
    totalTenths: 0,
    inventoryViolations: 0,
    ruleViolations: 0,
    outcomeViolations: 0,
    stallViolations: 0,
    errors: [],
    elapsedMs: 0,
  };
  const record = (bucket: Bucket, message: string) => {
    report.ok = false;
    if (bucket === "inventory") report.inventoryViolations += 1;
    else if (bucket === "rule") report.ruleViolations += 1;
    else if (bucket === "outcome") report.outcomeViolations += 1;
    else report.stallViolations += 1;
    if (report.errors.length < maxErrors) report.errors.push(message);
  };
  const flush = (issues: Issue[], prefix: string) => {
    for (const issue of issues.splice(0)) record(issue.bucket, `[${prefix}] ${issue.message}`);
  };

  const targetDeals = options.deals;
  let dealsDone = 0;
  let sessionIndex = 0;
  const matchesPerSession = options.matchesPerSession ?? 3;

  while (dealsDone < targetDeals && report.errors.length < maxErrors) {
    sessionIndex += 1;
    report.sessions += 1;
    const settings = makeSettings(rng, options.settings);
    const roomCode = `CBS${String(sessionIndex).padStart(3, "0")}`;
    const seats = Array.from({ length: 4 }, (_, seat) => ({
      id: `c${sessionIndex}p${seat + 1}`,
      name: `Bot ${seat + 1}`,
      seat,
    }));
    const room: GameRoomContext<CallbreakSettings> = {
      code: roomCode,
      gameType: "callbreak",
      hostId: seats[0]!.id,
      settings,
      seats: seats.map((p) => ({ ...p, isHost: p.seat === 0, connected: true, sittingOut: false })),
    };
    const engine = new CallbreakEngine({
      roomCode,
      settings,
      players: seats,
      rng: (n) => Math.floor(rng() * n),
    });
    let now = 2_000_000 + sessionIndex * 500_000;
    let expectedScores: Record<string, number> = Object.fromEntries(seats.map((s) => [s.id, 0]));
    let matchesPlayed = 0;

    while (dealsDone < targetDeals && matchesPlayed < matchesPerSession) {
      // ----- Host deals the next deal (or starts a new match) -----
      const beforeStart = engine.getState();
      now += 700;
      const startOutcome = engine.startRound(room, now);
      const prefixBase = `${roomCode} deal ${beforeStart.dealNumber + 1}`;
      if (!startOutcome.started) {
        record("rule", `[${roomCode}] startRound failed: ${startOutcome.reason}`);
        break;
      }
      const dealStart = engine.getState();
      const issues: Issue[] = [];
      const newMatch = beforeStart.phase === "WAITING" || beforeStart.phase === "MATCH_COMPLETE";
      if (newMatch) {
        matchesPlayed += 1;
        report.matches += 1;
        expectedScores = Object.fromEntries(seats.map((s) => [s.id, 0]));
        if (dealStart.matchNumber !== beforeStart.matchNumber + 1) {
          record("rule", `[${prefixBase}] new match number ${dealStart.matchNumber} != ${beforeStart.matchNumber + 1}`);
        }
        if (dealStart.matchDeal !== 1) record("rule", `[${prefixBase}] new match dealt at matchDeal ${dealStart.matchDeal}`);
        for (const p of dealStart.players) {
          if (p.scoreTenths !== 0) record("outcome", `[${prefixBase}] scores not reset for new match`);
          if (p.lastDealTenths !== 0) record("rule", `[${prefixBase}] lastDealTenths not reset for new match`);
        }
      } else {
        if (dealStart.matchNumber !== beforeStart.matchNumber) record("rule", `[${prefixBase}] match number changed mid-match`);
        if (dealStart.matchDeal !== beforeStart.matchDeal + 1) {
          record("rule", `[${prefixBase}] matchDeal ${dealStart.matchDeal} != ${beforeStart.matchDeal + 1}`);
        }
      }
      if (dealStart.dealNumber !== beforeStart.dealNumber + 1) {
        record("rule", `[${prefixBase}] dealNumber ${dealStart.dealNumber} != ${beforeStart.dealNumber + 1}`);
      }
      if (dealStart.dealerId === beforeStart.dealerId) {
        record("rule", `[${prefixBase}] dealer did not rotate from ${String(beforeStart.dealerId)}`);
      }
      const ordered = dealStart.players.slice().sort((a, b) => a.seat - b.seat);
      const dealerIdx = ordered.findIndex((p) => p.id === dealStart.dealerId);
      const firstExpected = ordered[(dealerIdx + 1) % 4]!;
      if (dealStart.phase !== "BIDDING" || dealStart.actingPlayerId !== firstExpected.id) {
        record("rule", `[${prefixBase}] first bidder ${String(dealStart.actingPlayerId)} != ${firstExpected.id}`);
      }
      for (const p of dealStart.players) {
        if (p.bid !== null || p.hand.length !== 13 || p.tricksWon !== 0) {
          record("rule", `[${prefixBase}] stale per-deal fields at deal start for ${p.id}`);
        }
      }
      checkState(dealStart, expectedScores, "after deal", issues);
      for (const p of dealStart.players) checkPrivacy(engine, dealStart, p.id, `deal-start view ${p.id}`, issues);
      flush(issues, prefixBase);

      const prefix = `${roomCode} deal ${String(dealStart.dealNumber).padStart(3, "0")}`;

      // ----- Independent oracle state for this deal -----
      const trackedHands: Record<string, Card[]> = Object.fromEntries(
        dealStart.players.map((p) => [p.id, p.hand.map((c) => ({ rank: c.rank, suit: c.suit }))]),
      );
      const trackedBids: Record<string, number | null> = Object.fromEntries(dealStart.players.map((p) => [p.id, null]));
      const trackedTricks: Record<string, number> = Object.fromEntries(dealStart.players.map((p) => [p.id, 0]));
      let trackedTrickPlays: CallbreakTrickPlay[] = [];
      let trackedLedSuit: Suit | null = null;
      let trackedLastTrick: CallbreakCompletedTrick | null = null;

      /** Replay every action record produced by the last mutation through the oracle. */
      const replayNewActions = (
        before: CallbreakState,
        after: CallbreakState,
        submitted?: { type: "bid"; playerId: string; bid: number } | { type: "play"; playerId: string; cardKey: string },
      ): void => {
        const newRecords: CallbreakActionRecord[] = after.actions.slice(before.actions.length);
        if (newRecords.length === 0) {
          issues.push({ bucket: "stall", message: `mutation produced no action record (${after.phase})` });
          return;
        }
        if (newRecords[0]!.seq !== before.actionSeq + 1) {
          issues.push({ bucket: "stall", message: `first new record seq ${newRecords[0]!.seq} != ${before.actionSeq + 1}` });
        }
        for (let i = 1; i < newRecords.length; i++) {
          if (newRecords[i]!.seq !== newRecords[i - 1]!.seq + 1) {
            issues.push({ bucket: "stall", message: `non-contiguous action seq at ${newRecords[i]!.seq}` });
          }
        }
        const lastRecord = newRecords[newRecords.length - 1]!;
        if (!after.lastAction || after.lastAction.seq !== lastRecord.seq || after.lastAction.type !== lastRecord.type) {
          issues.push({ bucket: "rule", message: `lastAction does not match the newest action record` });
        }
        newRecords.forEach((rec, index) => {
          if (rec.dealId !== after.dealId) issues.push({ bucket: "rule", message: `action record dealId ${rec.dealId} != ${after.dealId}` });
          const recPlayer = after.players.find((p) => p.id === rec.playerId);
          if (!recPlayer) {
            issues.push({ bucket: "rule", message: `action record for unknown player ${rec.playerId}` });
            return;
          }
          if (index === 0 && submitted) {
            if (rec.playerId !== submitted.playerId) {
              issues.push({ bucket: "rule", message: `first action record is for ${rec.playerId}, not submitter ${submitted.playerId}` });
            }
            if (rec.type !== submitted.type) {
              issues.push({ bucket: "rule", message: `submitted ${submitted.type} recorded as ${rec.type}` });
            }
            if (submitted.type === "play" && (!rec.card || callbreakCardKey(rec.card) !== submitted.cardKey)) {
              issues.push({ bucket: "rule", message: `submitted card ${submitted.cardKey} recorded as ${rec.card ? callbreakCardKey(rec.card) : "null"}` });
            }
            if (submitted.type === "bid" && rec.bid !== submitted.bid) {
              issues.push({ bucket: "rule", message: `submitted bid ${submitted.bid} recorded as ${String(rec.bid)}` });
            }
          }
          if (index > 0 && (rec.type === "bid" || rec.type === "play")) {
            issues.push({ bucket: "rule", message: `unexpected voluntary ${rec.type} record from ${rec.playerId} inside a single action` });
          }
          // ----- Bid records -----
          if (rec.card === null) {
            if (rec.type === "bid" || rec.type === "timeout" || rec.type === "auto") {
              if (rec.bid === null || !Number.isInteger(rec.bid) || rec.bid < 1 || rec.bid > 13) {
                issues.push({ bucket: "rule", message: `bid record has invalid bid ${String(rec.bid)}` });
                return;
              }
              if (trackedBids[rec.playerId] !== null) {
                issues.push({ bucket: "rule", message: `${rec.playerId} recorded a second bid` });
              }
              if ((rec.type === "timeout" || rec.type === "auto") && rec.bid !== 1) {
                issues.push({ bucket: "rule", message: `${rec.type} bid for ${rec.playerId} was ${rec.bid}, expected 1` });
              }
              trackedBids[rec.playerId] = rec.bid;
              report.bids += 1;
            } else if (rec.type === "forced") {
              if (!recPlayer.forfeited) issues.push({ bucket: "rule", message: `forced record for ${rec.playerId} but not forfeited` });
            } else {
              issues.push({ bucket: "rule", message: `unexpected card-less record type ${rec.type}` });
            }
            return;
          }
          // ----- Card records -----
          if (rec.type === "bid" || rec.type === "forced") {
            issues.push({ bucket: "rule", message: `${rec.type} record unexpectedly carries a card` });
            return;
          }
          const hand = trackedHands[rec.playerId]!;
          const card = rec.card;
          const key = callbreakCardKey(card);
          const handIdx = hand.findIndex((c) => callbreakCardKey(c) === key);
          if (handIdx < 0) {
            issues.push({ bucket: "inventory", message: `${rec.playerId} played ${key} which is not in the oracle hand` });
            return;
          }
          const ledBefore: Suit | null = trackedTrickPlays.length > 0 ? trackedLedSuit : null;
          const legalBefore = independentLegalKeys(hand, ledBefore);
          if (!legalBefore.includes(key)) {
            issues.push({
              bucket: "rule",
              message: `${rec.playerId} played ${key} off-suit while holding ${String(ledBefore)} (legal: ${legalBefore.join(",")})`,
            });
          }
          if (rec.type === "timeout" || rec.type === "auto") {
            const expectedLowest = independentLowestLegal(hand, ledBefore);
            if (callbreakCardKey(expectedLowest) !== key) {
              issues.push({
                bucket: "rule",
                message: `${rec.type} play by ${rec.playerId} was ${key}, expected lowest legal ${callbreakCardKey(expectedLowest)}`,
              });
            }
            report.autoActions += 1;
          }
          hand.splice(handIdx, 1);
          if (trackedTrickPlays.length === 0) {
            trackedLedSuit = card.suit;
            if (trackedLastTrick && rec.playerId !== trackedLastTrick.winnerId) {
              issues.push({
                bucket: "rule",
                message: `trick ${trackedLastTrick.trickNumber + 1} led by ${rec.playerId}, not previous winner ${trackedLastTrick.winnerId}`,
              });
            }
          }
          if (trackedTrickPlays.some((p) => p.playerId === rec.playerId)) {
            issues.push({ bucket: "rule", message: `${rec.playerId} appears twice in one trick` });
          }
          trackedTrickPlays.push({ playerId: rec.playerId, card: { rank: card.rank, suit: card.suit } });
          report.plays += 1;
          if (trackedTrickPlays.length === 4) {
            const ledSuit = trackedTrickPlays[0]!.card.suit;
            const winnerId = independentTrickWinner(trackedTrickPlays, ledSuit);
            trackedTricks[winnerId] = (trackedTricks[winnerId] ?? 0) + 1;
            trackedLastTrick = {
              trickNumber: (trackedLastTrick?.trickNumber ?? 0) + 1,
              ledSuit,
              plays: trackedTrickPlays.map((p) => ({ playerId: p.playerId, card: { ...p.card } })),
              winnerId,
            };
            trackedTrickPlays = [];
            trackedLedSuit = null;
          }
        });
        // ----- Compare oracle projections with the engine state -----
        for (const p of after.players) {
          const expectedHandKeys = trackedHands[p.id]!.map(callbreakCardKey);
          if (p.hand.map(callbreakCardKey).join(",") !== expectedHandKeys.join(",")) {
            issues.push({ bucket: "inventory", message: `hand of ${p.id} disagrees with oracle after actions` });
          }
          if (p.bid !== trackedBids[p.id]) {
            issues.push({ bucket: "rule", message: `bid of ${p.id} is ${String(p.bid)}, oracle ${String(trackedBids[p.id])}` });
          }
          if (p.tricksWon !== trackedTricks[p.id]) {
            issues.push({ bucket: "outcome", message: `tricksWon of ${p.id} is ${p.tricksWon}, oracle ${trackedTricks[p.id]}` });
          }
        }
        const engineTrickKeys = after.currentTrick.map((p) => `${p.playerId}:${callbreakCardKey(p.card)}`).join(",");
        const oracleTrickKeys = trackedTrickPlays.map((p) => `${p.playerId}:${callbreakCardKey(p.card)}`).join(",");
        if (engineTrickKeys !== oracleTrickKeys) {
          issues.push({ bucket: "rule", message: `currentTrick [${engineTrickKeys}] != oracle [${oracleTrickKeys}]` });
        }
        if (after.ledSuit !== trackedLedSuit) {
          issues.push({ bucket: "rule", message: `ledSuit ${String(after.ledSuit)} != oracle ${String(trackedLedSuit)}` });
        }
        const engineLast = after.lastTrick;
        const lastOk =
          (engineLast === null && trackedLastTrick === null) ||
          (engineLast !== null &&
            trackedLastTrick !== null &&
            engineLast.trickNumber === trackedLastTrick.trickNumber &&
            engineLast.winnerId === trackedLastTrick.winnerId &&
            engineLast.ledSuit === trackedLastTrick.ledSuit &&
            engineLast.plays.map((p) => `${p.playerId}:${callbreakCardKey(p.card)}`).join(",") ===
              trackedLastTrick.plays.map((p) => `${p.playerId}:${callbreakCardKey(p.card)}`).join(","));
        if (!lastOk) issues.push({ bucket: "outcome", message: `lastTrick disagrees with the oracle's most recent trick` });
        if (after.trickNumber !== (trackedLastTrick?.trickNumber ?? 0)) {
          issues.push({ bucket: "rule", message: `trickNumber ${after.trickNumber} != oracle ${trackedLastTrick?.trickNumber ?? 0}` });
        }
        // A live trick must be led by the previous winner.
        if (after.phase === "PLAYING" && after.currentTrick.length === 0 && trackedLastTrick && after.actingPlayerId !== trackedLastTrick.winnerId) {
          issues.push({ bucket: "rule", message: `trick winner ${trackedLastTrick.winnerId} does not lead next (actor ${String(after.actingPlayerId)})` });
        }
        if (after.phase === "PLAYING" && after.currentTrick.length > 0) {
          const lastPlay = after.currentTrick[after.currentTrick.length - 1]!;
          const nextActor = after.actingPlayerId;
          // The next actor must not already have played in the current trick.
          if (nextActor && after.currentTrick.some((p) => p.playerId === nextActor)) {
            issues.push({ bucket: "rule", message: `next actor ${nextActor} already played in the current trick` });
          }
          void lastPlay;
        }
      };

      let guard = 0;
      // ----- Play the deal -----
      while (engine.isRoundActiveState()) {
        if (guard++ > 300) {
          record("stall", `[${prefix}] deal exceeded 300 actions`);
          break;
        }
        const before = engine.getState();
        if (before.actingPlayerId && before.players.find((p) => p.id === before.actingPlayerId)!.forfeited) {
          record("rule", `[${prefix}] acting player ${before.actingPlayerId} is forfeited`);
          break;
        }
        const actorId = before.actingPlayerId!;
        const actor = before.players.find((p) => p.id === actorId)!;

        // Check every personalized view before the mutation.
        let actorView: CallbreakPublicState | null = null;
        for (const p of before.players) {
          const v = checkPrivacy(engine, before, p.id, `before ${actorId} acts view ${p.id}`, issues);
          if (p.id === actorId) actorView = v;
        }
        flush(issues, prefix);

        // Random voluntary exit (leave / grace expiry) of any player still in the deal.
        if (rng() < 0.012) {
          const candidates = before.players.filter((p) => p.inDeal && !p.forfeited);
          const target = pick(rng, candidates);
          const outcome = engine.forceFold(target.id, now);
          report.forceds += 1;
          const after = engine.getState();
          if (!outcome.changed) record("rule", `[${prefix}] forceFold(${target.id}) reported no change`);
          const targetAfter = after.players.find((p) => p.id === target.id)!;
          if (!targetAfter.forfeited || !targetAfter.sittingOut) {
            record("rule", `[${prefix}] forceFold(${target.id}) did not mark forfeited/sittingOut`);
          }
          if (!engine.isRoundVoided() || after.roundResult !== null || after.phase !== "DEAL_VOID") {
            record("outcome", `[${prefix}] mid-deal departure did not void the deal cleanly`);
          }
          for (const p of after.players) {
            if (p.scoreTenths !== expectedScores[p.id]) {
              record("outcome", `[${prefix}] voided deal changed ${p.id}'s score from ${expectedScores[p.id]} to ${p.scoreTenths}`);
            }
            if (p.inDeal || p.hand.length !== 0 || p.bid !== null || p.tricksWon !== 0) {
              record("rule", `[${prefix}] voided deal left per-deal state on ${p.id}`);
            }
          }
          checkState(after, expectedScores, `after voided deal (${target.id} left)`, issues);
          flush(issues, prefix);
          break;
        }

        // Clock expiry path.
        if (rng() < 0.04) {
          const timeout = engine.applyTimeout(now + 5);
          const after = engine.getState();
          report.timeouts += 1;
          if (timeout.playerId !== actorId) record("rule", `[${prefix}] timeout player ${timeout.playerId} != ${actorId}`);
          // The timeout record leads the new records; house auto-actions for
          // forfeited players may legitimately follow it in the same mutation.
          const timeoutRecord = after.actions[before.actions.length];
          if (!timeoutRecord || timeoutRecord.type !== "timeout" || timeoutRecord.playerId !== actorId) {
            record("rule", `[${prefix}] timeout did not record a timeout for ${actorId}`);
          }
          replayNewActions(before, after);
          if (before.phase === "BIDDING") {
            if (timeout.autoAction !== "bid" || timeout.autoAmount !== 1) {
              record("rule", `[${prefix}] timeout bid metadata wrong: ${timeout.autoAction}/${timeout.autoAmount}`);
            }
          } else if (timeout.autoAction !== "play") {
            record("rule", `[${prefix}] timeout play metadata wrong: ${timeout.autoAction}`);
          }
          now += 50;
          checkState(after, engine.isRoundActiveState() ? expectedScores : null, `after timeout(${actorId})`, issues);
          for (const p of after.players) checkPrivacy(engine, after, p.id, `after timeout view ${p.id}`, issues);
          flush(issues, prefix);
          continue;
        }

        if (before.phase === "BIDDING") {
          if (actor.bid !== null) record("rule", `[${prefix}] actor ${actorId} already bid ${actor.bid}`);
          if (!actorView?.canBid) record("rule", `[${prefix}] view says ${actorId} cannot bid during BIDDING`);
          const bid = 1 + Math.floor(rng() * 13);
          now += 80 + Math.floor(rng() * 700);
          try {
            engine.applyAction(actorId, { dealId: before.dealId, type: "bid", bid }, now);
          } catch (err) {
            record("rule", `[${prefix}] bid ${bid} by ${actorId} rejected: ${err instanceof Error ? err.message : String(err)}`);
            break;
          }
          report.actions += 1;
          const after = engine.getState();
          replayNewActions(before, after, { type: "bid", playerId: actorId, bid });
          if (after.phase === "PLAYING") {
            if (!Object.values(trackedBids).every((b) => b !== null)) {
              record("rule", `[${prefix}] play started with pending bids`);
            }
            // With no forfeited seats, the opening leader must be left of the dealer.
            // (A forfeited opening leader has already auto-played by the time the
            // mutation returns; the oracle still verifies their card and seat.)
            const anyForfeited = after.players.some((p) => p.inDeal && p.forfeited);
            if (!anyForfeited && after.actingPlayerId !== firstExpected.id) {
              record("rule", `[${prefix}] play started with ${String(after.actingPlayerId)} instead of ${firstExpected.id}`);
            }
          }
          checkState(after, expectedScores, `after bid ${bid} by ${actorId}`, issues);
          for (const p of after.players) checkPrivacy(engine, after, p.id, `after bid view ${p.id}`, issues);
          flush(issues, prefix);
          continue;
        }

        // PLAYING: choose a legal card straight from the personalized view.
        const view = actorView;
        if (!view) {
          record("rule", `[${prefix}] no view for actor ${actorId}`);
          break;
        }
        const viewExpected = independentLegalKeys(actor.hand, before.ledSuit);
        if (!sameSet(viewExpected, view.legalCardKeys)) {
          record("rule", `[${prefix}] legal cards offered to ${actorId} differ from the follow-suit rule`);
          break;
        }
        // A small chance to slip in a card from outside the legal set and confirm it is rejected.
        if (rng() < 0.02) {
          const allKeys = actor.hand.map(callbreakCardKey);
          const illegalKey = allKeys.find((k) => !view.legalCardKeys.includes(k));
          if (illegalKey) {
            const stateBefore = engine.getState();
            let rejected = false;
            try {
              engine.applyAction(actorId, { dealId: before.dealId, type: "play", card: parseKey(illegalKey) }, now + 10);
            } catch (err) {
              rejected = err instanceof Error && (err as { code?: string }).code === "MUST_FOLLOW_SUIT";
            }
            if (!rejected) {
              record("rule", `[${prefix}] illegal off-suit play ${illegalKey} by ${actorId} was not rejected with MUST_FOLLOW_SUIT`);
            }
            if (JSON.stringify(stateBefore) !== JSON.stringify(engine.getState())) {
              record("rule", `[${prefix}] rejected illegal play mutated state`);
            }
          }
        }
        const cardKey = pick(rng, view.legalCardKeys);
        now += 80 + Math.floor(rng() * 900);
        try {
          engine.applyAction(actorId, { dealId: before.dealId, type: "play", card: parseKey(cardKey) }, now);
        } catch (err) {
          record("rule", `[${prefix}] legal play ${cardKey} by ${actorId} rejected: ${err instanceof Error ? err.message : String(err)}`);
          break;
        }
        report.actions += 1;
        const after = engine.getState();
        replayNewActions(before, after, { type: "play", playerId: actorId, cardKey });
        checkState(after, engine.isRoundActiveState() ? expectedScores : null, `after play ${cardKey} by ${actorId}`, issues);
        for (const p of after.players) checkPrivacy(engine, after, p.id, `after play view ${p.id}`, issues);
        flush(issues, prefix);
      }

      // ----- Deal complete: independently verify scoring and match state -----
      const final = engine.getState();
      if (final.phase === "DEAL_VOID") {
        report.voidedDeals += 1;
        if (final.roundResult !== null || engine.getRoundResult() !== null) {
          record("outcome", `[${prefix}] voided deal exposed a round result`);
        }
        for (const p of final.players) {
          if (p.scoreTenths !== expectedScores[p.id]) {
            record("outcome", `[${prefix}] voided deal did not preserve ${p.id}'s cumulative score`);
          }
        }
        const voidIssues: Issue[] = [];
        checkState(final, expectedScores, "after voided deal", voidIssues);
        flush(voidIssues, prefix);
        // A live room would wait for the fourth ready seat. End this simulated
        // session here so the next generated session starts with four seats.
        matchesPlayed = matchesPerSession;
        continue;
      }
      if (final.phase !== "DEAL_COMPLETE" && final.phase !== "MATCH_COMPLETE") {
        record("outcome", `[${prefix}] deal ended in phase ${final.phase}`);
        break;
      }
      const result = engine.getRoundResult();
      const summary = engine.getRoundSummary();
      if (!result || !summary) {
        record("outcome", `[${prefix}] completed deal has no round result`);
        break;
      }
      const finalIssues: Issue[] = [];

      // Oracle final checks. (The oracle fields are mutated inside the replay
      // closure above, so read them through a widened alias.)
      const oracleLastTrick = trackedLastTrick as CallbreakCompletedTrick | null;
      if (trackedTrickPlays.length !== 0) finalIssues.push({ bucket: "rule", message: `oracle still has ${trackedTrickPlays.length} uncompleted trick plays` });
      if (!oracleLastTrick || oracleLastTrick.trickNumber !== 13) {
        finalIssues.push({ bucket: "outcome", message: `oracle completed ${oracleLastTrick?.trickNumber ?? 0} tricks, expected 13` });
      }
      for (const p of final.players) {
        if (trackedHands[p.id]!.length !== 0) {
          finalIssues.push({ bucket: "inventory", message: `oracle hand for ${p.id} still holds ${trackedHands[p.id]!.length} cards` });
        }
        if (trackedBids[p.id] === null) {
          finalIssues.push({ bucket: "rule", message: `oracle has no bid for ${p.id}` });
        }
      }
      if (final.phase === "DEAL_COMPLETE" || final.phase === "MATCH_COMPLETE") {
        flush(finalIssues, prefix);
      }

      for (const p of final.players.filter((x) => x.inDeal)) {
        const bid = trackedBids[p.id]!;
        const tricks = trackedTricks[p.id] ?? 0;
        const tenths = independentDealTenths(bid, tricks);
        expectedScores[p.id] = (expectedScores[p.id] ?? 0) + tenths;
        if (p.bid !== bid) record("outcome", `[${prefix}] ${p.id} bid ${String(p.bid)} != oracle ${bid}`);
        if (p.tricksWon !== tricks) record("outcome", `[${prefix}] ${p.id} tricksWon ${p.tricksWon} != oracle ${tricks}`);
        if (p.scoreTenths !== expectedScores[p.id]) {
          record("outcome", `[${prefix}] ${p.id} scoreTenths ${p.scoreTenths} != oracle ${expectedScores[p.id]}`);
        }
        if (p.lastDealTenths !== tenths) {
          record("outcome", `[${prefix}] ${p.id} lastDealTenths ${p.lastDealTenths} != oracle ${tenths}`);
        }
        if (result.bids[p.id] !== bid) record("outcome", `[${prefix}] result.bids[${p.id}] ${String(result.bids[p.id])} != oracle ${bid}`);
        if (result.tricks[p.id] !== tricks) record("outcome", `[${prefix}] result.tricks[${p.id}] ${result.tricks[p.id]} != oracle ${tricks}`);
        if (result.dealScoresTenths[p.id] !== tenths) {
          record("outcome", `[${prefix}] result.dealScoresTenths[${p.id}] ${String(result.dealScoresTenths[p.id])} != oracle ${tenths}`);
        }
        if (Math.abs(result.dealScores[p.id]! - tenths / 10) > 1e-9) {
          record("outcome", `[${prefix}] result.dealScores[${p.id}] ${result.dealScores[p.id]} != oracle ${tenths / 10}`);
        }
        if (result.scoresTenths[p.id] !== expectedScores[p.id]) {
          record("outcome", `[${prefix}] result.scoresTenths[${p.id}] ${String(result.scoresTenths[p.id])} != oracle ${expectedScores[p.id]}`);
        }
        if (Math.abs(result.scores[p.id]! - expectedScores[p.id]! / 10) > 1e-9) {
          record("outcome", `[${prefix}] result.scores[${p.id}] ${result.scores[p.id]} != oracle ${expectedScores[p.id]! / 10}`);
        }
      }
      if (Object.keys(result.dealScoresTenths).length !== 4) {
        record("outcome", `[${prefix}] dealScoresTenths has ${Object.keys(result.dealScoresTenths).length} keys, expected 4`);
      }
      const inDealIds = final.players.filter((p) => p.inDeal).map((p) => p.id);
      const maxDeal = Math.max(...inDealIds.map((id) => result.dealScoresTenths[id] ?? NaN));
      const expectedDealWinners = inDealIds.filter((id) => result.dealScoresTenths[id] === maxDeal).sort();
      if (result.dealWinnerIds.slice().sort().join(",") !== expectedDealWinners.join(",")) {
        record("outcome", `[${prefix}] dealWinnerIds [${result.dealWinnerIds}] != [${expectedDealWinners}]`);
      }
      if (result.dealId !== final.dealId || result.dealNumber !== final.dealNumber || result.matchDeal !== final.matchDeal) {
        record("outcome", `[${prefix}] result ids disagree with state`);
      }
      if (result.matchNumber !== final.matchNumber || result.dealsTotal !== settings.deals) {
        record("outcome", `[${prefix}] result match metadata wrong`);
      }
      const expectedMatchComplete = final.matchDeal >= settings.deals;
      if (result.matchComplete !== expectedMatchComplete) {
        record("outcome", `[${prefix}] matchComplete ${result.matchComplete} != ${expectedMatchComplete}`);
      }
      report.totalTenths += inDealIds.reduce((sum, id) => sum + (result.dealScoresTenths[id] ?? 0), 0);
      if (summary.handId !== result.dealId || summary.handNumber !== result.dealNumber || summary.matchComplete !== result.matchComplete) {
        record("outcome", `[${prefix}] round summary metadata disagrees with result`);
      }
      const topScore = Math.max(...inDealIds.map((id) => expectedScores[id] ?? 0));
      const expectedLeaders = inDealIds.filter((id) => expectedScores[id] === topScore).sort();
      const expectedSummaryWinners = expectedMatchComplete ? expectedLeaders : expectedDealWinners;
      const summaryWinnerIds = summary.winners.map((w) => w.playerId).sort();
      if (summaryWinnerIds.join(",") !== expectedSummaryWinners.join(",")) {
        record("outcome", `[${prefix}] summary winners [${summaryWinnerIds}] != [${expectedSummaryWinners}]`);
      }
      if (result.matchComplete) {
        if (!result.matchWinnerIds || result.matchWinnerIds.slice().sort().join(",") !== expectedLeaders.join(",")) {
          record("outcome", `[${prefix}] matchWinnerIds [${String(result.matchWinnerIds)}] != leaders [${expectedLeaders}]`);
        }
        if (!final.matchWinnerIds || final.matchWinnerIds.slice().sort().join(",") !== expectedLeaders.join(",")) {
          record("outcome", `[${prefix}] state.matchWinnerIds [${String(final.matchWinnerIds)}] != leaders [${expectedLeaders}]`);
        }
        if (summary.winners.some((w) => Math.abs(w.amount - (expectedScores[w.playerId] ?? 0) / 10) > 1e-9)) {
          record("outcome", `[${prefix}] match summary winner amounts disagree with cumulative scores`);
        }
        report.completedMatches += 1;
      } else if (result.matchWinnerIds !== null || final.matchWinnerIds !== null) {
        record("outcome", `[${prefix}] unfinished match has matchWinnerIds`);
      }
      // Validate full state & views with the updated cumulative scores.
      checkState(final, expectedScores, "deal complete", finalIssues);
      for (const p of final.players) checkPrivacy(engine, final, p.id, `deal-complete view ${p.id}`, finalIssues);
      flush(finalIssues, prefix);

      report.deals += 1;
      report.tricks += 13;
      dealsDone += 1;
      options.onProgress?.(dealsDone, targetDeals);
      if (dealsDone % 25 === 0) await new Promise<void>((resolve) => setImmediate(resolve));
      if (report.errors.length >= maxErrors) break;
    }
  }

  report.elapsedMs = Date.now() - startedAt;
  return report;
}

/** Exported for tests: sanity-check the simulator's independent scoring and trick oracles. */
export function callbreakOracleFacts(): {
  scores: Array<{ bid: number; tricks: number; tenths: number }>;
  trickWinners: Array<{ plays: CallbreakTrickPlay[]; ledSuit: Suit; winner: string }>;
  limits: typeof CALLBREAK_LIMITS;
} {
  const plays = (spec: Array<[string, Card]>): CallbreakTrickPlay[] => spec.map(([playerId, card]) => ({ playerId, card }));
  return {
    scores: [
      { bid: 2, tricks: 2, tenths: 20 },
      { bid: 2, tricks: 5, tenths: 23 },
      { bid: 4, tricks: 3, tenths: -40 },
      { bid: 1, tricks: 0, tenths: -10 },
    ],
    trickWinners: [
      {
        plays: plays([
          ["a", { rank: "A", suit: "h" }],
          ["b", { rank: "2", suit: "s" }],
          ["c", { rank: "K", suit: "h" }],
          ["d", { rank: "Q", suit: "c" }],
        ]),
        ledSuit: "h",
        winner: "b",
      },
      {
        plays: plays([
          ["a", { rank: "T", suit: "c" }],
          ["b", { rank: "K", suit: "c" }],
          ["c", { rank: "A", suit: "d" }],
          ["d", { rank: "9", suit: "c" }],
        ]),
        ledSuit: "c",
        winner: "b",
      },
    ],
    limits: CALLBREAK_LIMITS,
  };
}
