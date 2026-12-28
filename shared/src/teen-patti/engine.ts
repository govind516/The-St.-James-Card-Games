import {
  IllegalActionError,
  type ActionErrorCode,
} from "../poker/engine";
import { SettingsError } from "../settings";
import {
  createDeck,
  rankValue,
  secureRandomInt,
  shuffleDeck,
  SUIT_SYMBOL,
  type RandomInt,
} from "../deck";
import type {
  GameEvent,
  GameForceOutcome,
  GameRoomContext,
  GameRoundSummary,
  GameStartOutcome,
  GameTimeoutOutcome,
} from "../engine";
import type {
  Card,
  Rank,
  TeenPattiAction,
  TeenPattiActionRecord,
  TeenPattiActionType,
  TeenPattiHandResult,
  TeenPattiPhase,
  TeenPattiPlayerState,
  TeenPattiPublicPlayer,
  TeenPattiPublicState,
  TeenPattiRoundResult,
  TeenPattiSettings,
  TeenPattiShowdown,
  TeenPattiSideShow,
  TeenPattiSideShowRequest,
  TeenPattiState,
} from "../types";
import { DEFAULT_TEEN_PATTI_SETTINGS } from "../types";

export { DEFAULT_TEEN_PATTI_SETTINGS };

export const TEEN_PATTI_LIMITS = {
  minPlayers: 2,
  maxPlayers: 6,
  minBoot: 1,
  maxBoot: 10_000,
  minBuyIn: 100,
  maxBuyIn: 1_000_000,
  minTurnSeconds: 5,
  maxTurnSeconds: 120,
  /** Maximum number of raises in one hand. */
  maxRaises: 3,
  handSize: 3,
  deckSize: 52,
} as const;

export const TEEN_PATTI_SETTING_OPTIONS = {
  buys: [500, 1000, 2000, 5000],
  boots: [5, 10, 20, 50],
  chaalLimits: [80, 160, 320, 640],
  capacities: [2, 3, 4, 5, 6],
  turnClocks: [15, 30, 45, 60],
} as const;

function intInRange(name: string, value: unknown, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isInteger(value)) {
    throw new SettingsError(`${name} must be a whole number`);
  }
  if (value < min || value > max) throw new SettingsError(`${name} must be between ${min} and ${max}`);
  return value;
}

/** Validate + merge Teen Patti house settings; the server never trusts client values. */
export function validateTeenPattiSettings(
  patch: Partial<TeenPattiSettings> | undefined | null,
  base: TeenPattiSettings = DEFAULT_TEEN_PATTI_SETTINGS,
): TeenPattiSettings {
  if (patch != null && (typeof patch !== "object" || Array.isArray(patch))) {
    throw new SettingsError("Settings must be an object");
  }
  const p = (patch ?? {}) as Record<string, unknown>;
  const pick = <K extends keyof TeenPattiSettings>(key: K): unknown => (p[key] !== undefined ? p[key] : base[key]);
  const merged: TeenPattiSettings = {
    boot: intInRange("Boot", pick("boot"), TEEN_PATTI_LIMITS.minBoot, TEEN_PATTI_LIMITS.maxBoot),
    buyIn: intInRange("Buy-in", pick("buyIn"), TEEN_PATTI_LIMITS.minBuyIn, TEEN_PATTI_LIMITS.maxBuyIn),
    chaalLimit: intInRange("Chaal limit", pick("chaalLimit"), TEEN_PATTI_LIMITS.minBoot, TEEN_PATTI_LIMITS.maxBuyIn),
    maxPlayers: intInRange("Capacity", pick("maxPlayers"), TEEN_PATTI_LIMITS.minPlayers, TEEN_PATTI_LIMITS.maxPlayers),
    turnSeconds: intInRange(
      "Turn clock",
      pick("turnSeconds"),
      TEEN_PATTI_LIMITS.minTurnSeconds,
      TEEN_PATTI_LIMITS.maxTurnSeconds,
    ),
  };
  if (merged.buyIn < merged.boot) throw new SettingsError("Buy-in must cover the boot");
  if (merged.chaalLimit < merged.boot) throw new SettingsError("Chaal limit must be at least the boot");
  return merged;
}

/* ------------------------------------------------------------------ */
/* Hand evaluation                                                     */
/* ------------------------------------------------------------------ */

export type TeenPattiCategory = "high_card" | "pair" | "colour" | "sequence" | "pure_sequence" | "trail";

const CATEGORY_ORDER: Record<TeenPattiCategory, number> = {
  high_card: 0,
  pair: 1,
  colour: 2,
  sequence: 3,
  pure_sequence: 4,
  trail: 5,
};

const CATEGORY_LABEL: Record<TeenPattiCategory, string> = {
  high_card: "High Card",
  pair: "Pair",
  colour: "Colour",
  sequence: "Sequence",
  pure_sequence: "Pure Sequence",
  trail: "Trail",
};

const RANK_LABEL: Record<Rank, string> = {
  "2": "Two",
  "3": "Three",
  "4": "Four",
  "5": "Five",
  "6": "Six",
  "7": "Seven",
  "8": "Eight",
  "9": "Nine",
  T: "Ten",
  J: "Jack",
  Q: "Queen",
  K: "King",
  A: "Ace",
};

const RANK_SHORT: Record<Rank, string> = {
  "2": "2",
  "3": "3",
  "4": "4",
  "5": "5",
  "6": "6",
  "7": "7",
  "8": "8",
  "9": "9",
  T: "10",
  J: "J",
  Q: "Q",
  K: "K",
  A: "A",
};

export interface TeenPattiHandValue {
  category: TeenPattiCategory;
  /** Display name, e.g. "Pure Sequence". */
  name: string;
  /** Comparable tiebreak values (first element is the primary rank). */
  tiebreak: number[];
  description: string;
}

function isStraight(sortedAsc: number[]): { straight: boolean; high: number } {
  if (sortedAsc.length !== 3) return { straight: false, high: 0 };
  const [a, b, c] = sortedAsc as [number, number, number];
  if (b === a + 1 && c === b + 1) return { straight: true, high: c };
  // A-2-3 is the lowest straight (high card 3; below 2-3-4 which is high 4).
  if (a === 2 && b === 3 && c === 14) return { straight: true, high: 3 };
  return { straight: false, high: 0 };
}

/**
 * Canonical 3-card Teen Patti hand ranking:
 * Trail > Pure Sequence > Sequence > Colour > Pair > High Card.
 * A-K-Q is the highest sequence and A-2-3 the lowest; otherwise ace is high.
 * Suits never break ties.
 */
export function evaluateTeenPattiHand(cards: readonly Card[]): TeenPattiHandValue {
  if (cards.length !== 3) throw new Error(`Teen Patti hands have exactly 3 cards (got ${cards.length})`);
  const values = cards.map((c) => rankValue(c.rank));
  const sortedDesc = values.slice().sort((a, b) => b - a);
  const sortedAsc = sortedDesc.slice().reverse();
  const counts = new Map<number, number>();
  for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1);
  const flush = cards.every((c) => c.suit === cards[0]!.suit);
  const straight = isStraight(sortedAsc);
  const label = (v: number): string => RANK_LABEL[(Object.keys(RANK_LABEL) as Rank[]).find((r) => rankValue(r) === v) ?? "A"];

  if (counts.size === 1) {
    const v = sortedDesc[0]!;
    return {
      category: "trail",
      name: "Trail",
      tiebreak: [v],
      description: `Trail of ${label(v)}s`,
    };
  }
  if (straight.straight && flush) {
    const high = straight.high;
    const seq =
      high === 3
        ? "A-2-3"
        : `${RANK_SHORT[rankFromValue(high)]}-${RANK_SHORT[rankFromValue(high - 1)]}-${RANK_SHORT[rankFromValue(high - 2)]}`;
    return {
      category: "pure_sequence",
      name: "Pure Sequence",
      tiebreak: [high],
      description: `Pure Sequence ${seq} (${SUIT_SYMBOL[cards[0]!.suit]})`,
    };
  }
  if (straight.straight) {
    const high = straight.high;
    return {
      category: "sequence",
      name: "Sequence",
      tiebreak: [high],
      description: `Sequence ${RANK_SHORT[rankFromValue(high)]}-high`,
    };
  }
  if (flush) {
    return {
      category: "colour",
      name: "Colour",
      tiebreak: sortedDesc,
      description: `Colour ${SUIT_SYMBOL[cards[0]!.suit]} (${sortedDesc.map((v) => RANK_SHORT[rankFromValue(v)]).join("-")})`,
    };
  }
  if (counts.size === 2) {
    let pairRank = 0;
    let kicker = 0;
    for (const [v, n] of counts) {
      if (n === 2) pairRank = v;
      else kicker = v;
    }
    return {
      category: "pair",
      name: "Pair",
      tiebreak: [pairRank, kicker],
      description: `Pair of ${label(pairRank)}s, ${label(kicker)} kicker`,
    };
  }
  return {
    category: "high_card",
    name: "High Card",
    tiebreak: sortedDesc,
    description: `${label(sortedDesc[0]!)} high`,
  };
}

function rankFromValue(value: number): Rank {
  const n = value === 1 ? 14 : value;
  const ranks: Rank[] = ["2", "3", "4", "5", "6", "7", "8", "9", "T", "J", "Q", "K", "A"];
  return ranks[Math.max(0, Math.min(12, n - 2))]!;
}

/** Lexicographic comparison of two 3-card hands: 1 if a wins, -1 if b wins, 0 on a tie. */
export function compareTeenPattiHands(a: readonly Card[], b: readonly Card[]): 1 | 0 | -1 {
  const va = evaluateTeenPattiHand(a);
  const vb = evaluateTeenPattiHand(b);
  const catDiff = CATEGORY_ORDER[va.category] - CATEGORY_ORDER[vb.category];
  if (catDiff !== 0) return catDiff > 0 ? 1 : -1;
  const len = Math.max(va.tiebreak.length, vb.tiebreak.length);
  for (let i = 0; i < len; i++) {
    const x = va.tiebreak[i] ?? 0;
    const y = vb.tiebreak[i] ?? 0;
    if (x !== y) return x > y ? 1 : -1;
  }
  return 0;
}

/* ------------------------------------------------------------------ */
/* Engine                                                              */
/* ------------------------------------------------------------------ */

export interface TeenPattiEngineConfig {
  roomCode: string;
  settings: TeenPattiSettings;
  players: Array<{
    id: string;
    name: string;
    seat: number;
    connected?: boolean;
    isHost?: boolean;
    sittingOut?: boolean;
    chips?: number;
  }>;
  rng?: RandomInt;
}

export interface TeenPattiForceOutcome extends GameForceOutcome<TeenPattiState, GameEvent> {}
export interface TeenPattiTimeoutOutcome extends GameTimeoutOutcome<TeenPattiState, GameEvent> {}
export interface TeenPattiStartOutcome extends GameStartOutcome<TeenPattiState, GameEvent> {}

const ACTION_TYPES: readonly TeenPattiActionType[] = [
  "see",
  "chaal",
  "raise",
  "pack",
  "sideshow",
  "sideshow_accept",
  "sideshow_refuse",
  "show",
];

function cloneCard(c: Card): Card {
  return { rank: c.rank, suit: c.suit };
}
function cloneCards(cards: readonly Card[]): Card[] {
  return cards.map(cloneCard);
}
function cloneRecord(r: TeenPattiActionRecord): TeenPattiActionRecord {
  return { ...r };
}

function cloneSideShowRequest(r: TeenPattiSideShowRequest | null | undefined): TeenPattiSideShowRequest | null {
  if (!r) return null;
  return { ...r };
}

function cloneShowdown(s: TeenPattiShowdown | null): TeenPattiShowdown | null {
  if (!s) return null;
  return {
    hands: s.hands.map((h) => ({ ...h, cards: cloneCards(h.cards) })),
    winners: s.winners.map((w) => ({ ...w })),
    tie: s.tie,
  };
}

function cloneSideShow(s: TeenPattiSideShow | null): TeenPattiSideShow | null {
  if (!s) return null;
  return {
    ...s,
    challengerCards: cloneCards(s.challengerCards),
    defenderCards: cloneCards(s.defenderCards),
  };
}

function cloneResult(r: TeenPattiRoundResult | null): TeenPattiRoundResult | null {
  if (!r) return null;
  return { ...r, winners: r.winners.map((w) => ({ ...w })) };
}

/** Purpose-built deep clone of the authoritative state. */
function cloneState(s: TeenPattiState): TeenPattiState {
  return {
    ...s,
    settings: { ...s.settings },
    deck: cloneCards(s.deck),
    deckOrder: cloneCards(s.deckOrder),
    players: s.players.map((p) => ({ ...p, cards: cloneCards(p.cards) })),
    lastAction: s.lastAction ? cloneRecord(s.lastAction) : null,
    actions: s.actions.map(cloneRecord),
    showdown: cloneShowdown(s.showdown),
    sideShowRequest: cloneSideShowRequest(s.sideShowRequest),
    sideShow: cloneSideShow(s.sideShow),
    roundResult: cloneResult(s.roundResult),
  };
}

export function teenPattiCardCount(s: Pick<TeenPattiState, "deck" | "players">): number {
  let total = s.deck.length;
  for (const p of s.players) total += p.cards.length;
  return total;
}

/** Throws when the 52-card deck is not conserved and unique. */
export function assertTeenPattiInventory(state: TeenPattiState): void {
  const total = teenPattiCardCount(state);
  if (total !== TEEN_PATTI_LIMITS.deckSize) {
    throw new Error(`Teen Patti inventory violated: expected 52 cards, found ${total}`);
  }
  const seen = new Set<string>();
  for (const c of [...state.deck, ...state.players.flatMap((p) => p.cards)]) {
    const key = `${c.rank}${c.suit}`;
    if (seen.has(key)) throw new Error(`Teen Patti inventory violated: duplicate card ${key}`);
    seen.add(key);
  }
}

function freshPlayer(input: TeenPattiEngineConfig["players"][number], chips: number): TeenPattiPlayerState {
  return {
    id: input.id,
    name: input.name,
    seat: input.seat,
    connected: input.connected ?? true,
    isHost: input.isHost ?? false,
    sittingOut: input.sittingOut ?? false,
    chips,
    inHand: false,
    packed: false,
    seen: false,
    cards: [],
    committed: 0,
  };
}

/**
 * Pure, server-authoritative Teen Patti engine. Owns one room table across
 * hands; no I/O and no timers. All randomness comes from the injected rng.
 *
 * Standard rules implemented (documented in README):
 * - 52-card deck, 3 cards each, 2–6 seated players; every eligible player
 *   posts `boot` and receives 3 cards; a stack below `boot` at deal is
 *   topped up to `buyIn` (play money, no side pots).
 * - Blind players pay `stake` to chaal and `stake` to see; seen players pay
 *   `2 × stake` to chaal. A seen player may raise to `min(2 × stake,
 *   chaalLimit)` (paying 2 × the new stake), at most 3 raises per hand.
 * - `pack` folds. With two players left, a seen player may `show` (paying a
 *   seen chaal) and the higher hand wins; ties split the pot.
 * - After one full cycle of paid chaals, a seen player may request a
 *   `sideshow` against the previous active seen player, paying 2 × stake into
 *   the pot. The defender gets a fresh turn clock to `sideshow_accept` or
 *   `sideshow_refuse`; the stake stays in the pot either way. Acceptance
 *   compares hands (the challenger loses ties) and packs the loser; refusal,
 *   timeout or the defender leaving counts as a refusal and passes the turn
 *   to the next active player after the challenger.
 * - A timeout auto-packs the acting player (a pending side-show timeout is a
 *   refusal instead); leaving/grace expiry packs too.
 * - Hand order: Trail > Pure Sequence > Sequence > Colour > Pair > High Card.
 */
export class TeenPattiEngine {
  private state: TeenPattiState;
  private readonly randomInt: RandomInt;

  constructor(config: TeenPattiEngineConfig) {
    this.randomInt = config.rng ?? secureRandomInt;
    const players = config.players
      .slice()
      .sort((a, b) => a.seat - b.seat)
      .map((p) => freshPlayer(p, p.chips ?? config.settings.buyIn));
    this.state = {
      roomCode: config.roomCode,
      gameType: "teen-patti",
      handId: null,
      handNumber: 0,
      phase: "WAITING",
      settings: { ...config.settings },
      deck: createDeck(),
      deckOrder: [],
      players,
      dealerId: null,
      actingPlayerId: null,
      actionDeadline: null,
      stake: config.settings.boot,
      raisesUsed: 0,
      chaalsPlayed: 0,
      handPlayerCount: 0,
      pot: 0,
      turnSeq: 0,
      actionSeq: 0,
      lastAction: null,
      actions: [],
      showdown: null,
      sideShowRequest: null,
      sideShow: null,
      roundResult: null,
      startedAt: 0,
      completedAt: null,
    };
  }

  static fromState(state: TeenPattiState, rng?: RandomInt): TeenPattiEngine {
    const snapshot = cloneState(state);
    const engine = new TeenPattiEngine({
      roomCode: snapshot.roomCode,
      settings: snapshot.settings,
      players: [],
      rng,
    });
    snapshot.sideShowRequest = cloneSideShowRequest(snapshot.sideShowRequest);
    engine.state = snapshot;
    return engine;
  }

  getState(): TeenPattiState {
    return cloneState(this.state);
  }

  get phase(): TeenPattiPhase {
    return this.state.phase;
  }

  get settings(): TeenPattiSettings {
    return { ...this.state.settings };
  }

  isRoundActiveState(): boolean {
    return this.state.phase === "BETTING";
  }

  isRoundActive(): boolean {
    return this.isRoundActiveState();
  }

  shouldAutoAdvance(): boolean {
    return false;
  }

  getRoundId(): string | null {
    return this.state.handId;
  }

  getRoundNumber(): number {
    return this.state.handNumber;
  }

  getLastActionRecord(): TeenPattiActionRecord | null {
    return this.state.lastAction ? cloneRecord(this.state.lastAction) : null;
  }

  getDeadline(): number | null {
    if (!this.isRoundActiveState()) return null;
    return this.state.actionDeadline;
  }

  getActingPlayerId(): string | null {
    return this.isRoundActiveState() ? this.state.actingPlayerId : null;
  }

  getRoundResult(): TeenPattiRoundResult | null {
    if (this.state.phase !== "HAND_COMPLETE") return null;
    return cloneResult(this.state.roundResult);
  }

  getRoundSummary(): GameRoundSummary | null {
    const r = this.state.roundResult;
    if (this.state.phase !== "HAND_COMPLETE" || !r) return null;
    return {
      handId: r.handId,
      handNumber: r.handNumber,
      board: [],
      pots: [],
      winners: r.winners.map((w) => ({ playerId: w.playerId, amount: w.amount })),
      showdown: cloneShowdown(this.state.showdown),
      totalPot: r.totalPot,
      actions: this.state.actions.map(cloneRecord),
      completedAt: r.completedAt,
      autoNextRound: false,
      matchComplete: false,
      game: {
        gameType: "teen-patti",
        handId: r.handId,
        handNumber: r.handNumber,
        reason: r.reason,
        tie: r.tie,
        winners: r.winners.map((w) => ({ ...w })),
        totalPot: r.totalPot,
        stake: this.state.stake,
        sideShow: cloneSideShow(this.state.sideShow),
        showdown: cloneShowdown(this.state.showdown),
      },
    };
  }

  auditSnapshot(): Record<string, unknown> {
    const s = this.state;
    const hands: Record<string, Card[]> = {};
    for (const p of s.players) hands[p.id] = cloneCards(p.cards);
    return {
      handId: s.handId,
      handNumber: s.handNumber,
      gameType: "teen-patti",
      dealerId: s.dealerId,
      settings: { ...s.settings },
      deckOrder: cloneCards(s.deckOrder),
      hands,
      stacks: Object.fromEntries(s.players.map((p) => [p.id, p.chips])),
    };
  }

  /* ------------------------------------------------------------------ */
  /* Lobby sync / flags                                                  */
  /* ------------------------------------------------------------------ */

  syncRoom(room: GameRoomContext<TeenPattiSettings>): TeenPattiState {
    if (this.isRoundActiveState()) return this.getState(); // no-op mid-hand
    const state = this.state;
    const existing = new Map(state.players.map((p) => [p.id, p]));
    const seats = room.seats.slice().sort((a, b) => a.seat - b.seat);
    state.players = seats.map((seat) => {
      const old = existing.get(seat.id);
      return {
        id: seat.id,
        name: seat.name,
        seat: seat.seat,
        connected: seat.connected,
        isHost: seat.isHost,
        sittingOut: seat.sittingOut,
        chips: old?.chips ?? room.settings.buyIn,
        inHand: false,
        packed: false,
        seen: false,
        cards: [],
        committed: 0,
      };
    });
    state.settings = { ...room.settings };
    state.roomCode = room.code;
    // Return any stale cards to a fresh deck so the 52-card inventory holds.
    state.deck = createDeck();
    state.players.forEach((p) => {
      p.inHand = false;
      p.packed = false;
      p.seen = false;
      p.cards = [];
      p.committed = 0;
    });
    return this.getState();
  }

  setConnected(playerId: string, connected: boolean): TeenPattiState {
    const p = this.state.players.find((x) => x.id === playerId);
    if (p) p.connected = connected;
    return this.getState();
  }

  setSittingOut(playerId: string, sittingOut: boolean): TeenPattiState {
    const p = this.state.players.find((x) => x.id === playerId);
    if (p) p.sittingOut = sittingOut;
    return this.getState();
  }

  setHost(playerId: string): TeenPattiState {
    for (const p of this.state.players) p.isHost = p.id === playerId;
    return this.getState();
  }

  /* ------------------------------------------------------------------ */
  /* Helpers                                                             */
  /* ------------------------------------------------------------------ */

  private playersBySeat(): TeenPattiPlayerState[] {
    return this.state.players.slice().sort((a, b) => a.seat - b.seat);
  }

  private activePlayers(): TeenPattiPlayerState[] {
    return this.playersBySeat().filter((p) => p.inHand && !p.packed);
  }

  private nextActiveAfter(playerId: string): string | null {
    const ordered = this.playersBySeat();
    const active = ordered.filter((p) => p.inHand && !p.packed);
    if (active.length === 0) return null;
    const idx = ordered.findIndex((p) => p.id === playerId);
    if (idx < 0) return active[0]!.id;
    for (let step = 1; step <= ordered.length; step++) {
      const cand = ordered[(idx + step) % ordered.length]!;
      if (cand.inHand && !cand.packed) return cand.id;
    }
    return null;
  }

  private previousActiveSeenBefore(playerId: string): TeenPattiPlayerState | null {
    const ordered = this.playersBySeat();
    const idx = ordered.findIndex((p) => p.id === playerId);
    if (idx < 0) return null;
    for (let step = 1; step < ordered.length; step++) {
      const cand = ordered[(((idx - step) % ordered.length) + ordered.length) % ordered.length]!;
      if (cand.id !== playerId && cand.inHand && !cand.packed && cand.seen) return cand;
    }
    return null;
  }

  private nextStake(): number {
    return Math.min(this.state.stake * 2, this.state.settings.chaalLimit);
  }

  private chaalCostFor(p: TeenPattiPlayerState): number {
    return p.seen ? this.state.stake * 2 : this.state.stake;
  }

  private canRaiseNow(p: TeenPattiPlayerState): boolean {
    const s = this.state;
    const next = this.nextStake();
    return (
      s.phase === "BETTING" &&
      p.seen &&
      s.raisesUsed < TEEN_PATTI_LIMITS.maxRaises &&
      next > s.stake &&
      p.chips >= next * 2
    );
  }

  private sideShowRequestCost(): number {
    return this.state.stake * 2;
  }

  private canSideShowNow(p: TeenPattiPlayerState): boolean {
    const s = this.state;
    return (
      s.phase === "BETTING" &&
      s.sideShowRequest === null &&
      p.seen &&
      s.chaalsPlayed >= s.handPlayerCount &&
      this.activePlayers().length >= 2 &&
      this.previousActiveSeenBefore(p.id) !== null &&
      p.chips >= this.sideShowRequestCost()
    );
  }

  private canShowNow(p: TeenPattiPlayerState): boolean {
    const s = this.state;
    return (
      s.phase === "BETTING" &&
      p.seen &&
      this.activePlayers().length === 2 &&
      p.chips >= s.stake * 2
    );
  }

  /* ------------------------------------------------------------------ */
  /* Starting a hand                                                     */
  /* ------------------------------------------------------------------ */

  startRound(room: GameRoomContext<TeenPattiSettings>, now: number): TeenPattiStartOutcome {
    if (this.isRoundActiveState()) {
      return { state: this.getState(), started: false, reason: "A hand is already in progress.", events: [] };
    }
    const before = cloneState(this.state);
    this.syncRoom(room);
    const state = this.state;
    const eligible = this.playersBySeat().filter((p) => p.connected && !p.sittingOut);
    if (eligible.length < TEEN_PATTI_LIMITS.minPlayers) {
      return {
        state: before,
        started: false,
        reason: "At least two connected players are needed to deal Teen Patti.",
        events: [],
      };
    }

    // Play-money top-up so every dealt player can always post the boot.
    for (const p of eligible) {
      if (p.chips < state.settings.boot) p.chips = state.settings.buyIn;
    }

    // Rotate the dealer clockwise among eligible players.
    const ordered = this.playersBySeat();
    let dealer: TeenPattiPlayerState;
    if (state.handNumber === 0 || !state.dealerId) {
      dealer = eligible[0]!;
    } else {
      const prevSeat = ordered.find((p) => p.id === state.dealerId)?.seat;
      if (prevSeat === undefined) dealer = eligible[0]!;
      else dealer = eligible.find((p) => p.seat > prevSeat) ?? eligible[0]!;
    }
    const dealerIdx = ordered.findIndex((p) => p.id === dealer.id);
    const dealOrder: TeenPattiPlayerState[] = [];
    for (let step = 1; step <= ordered.length; step++) {
      const cand = ordered[(dealerIdx + step) % ordered.length]!;
      if (eligible.some((e) => e.id === cand.id)) dealOrder.push(cand);
    }

    // Reset per-hand fields and collect the boot.
    for (const p of state.players) {
      p.inHand = false;
      p.packed = false;
      p.seen = false;
      p.cards = [];
      p.committed = 0;
    }
    const deck = shuffleDeck(createDeck(), this.randomInt);
    state.deck = deck.map(cloneCard);
    state.deckOrder = deck.map(cloneCard);
    state.handNumber += 1;
    state.handId = `${state.roomCode}-T${String(state.handNumber).padStart(4, "0")}`;
    state.phase = "BETTING";
    state.dealerId = dealer.id;
    state.stake = state.settings.boot;
    state.raisesUsed = 0;
    state.chaalsPlayed = 0;
    state.handPlayerCount = dealOrder.length;
    state.pot = 0;
    state.actionSeq = 0;
    state.lastAction = null;
    state.actions = [];
    state.showdown = null;
    state.sideShowRequest = null;
    state.sideShow = null;
    state.roundResult = null;
    state.completedAt = null;
    state.startedAt = now;

    for (const p of dealOrder) {
      p.inHand = true;
      p.chips -= state.settings.boot;
      p.committed += state.settings.boot;
      state.pot += state.settings.boot;
    }
    // Deal one card at a time starting left of the dealer.
    for (let round = 0; round < TEEN_PATTI_LIMITS.handSize; round++) {
      for (const p of dealOrder) {
        const card = state.deck.pop();
        if (!card) throw new Error("Teen Patti deck exhausted during deal");
        p.cards.push(card);
      }
    }
    state.actingPlayerId = dealOrder[0]!.id;
    state.actionDeadline = now + state.settings.turnSeconds * 1000;
    state.turnSeq += 1;
    assertTeenPattiInventory(state);
    const after = this.getState();
    return { state: after, started: true, events: describeTeenPattiProgress(before, after) };
  }

  /* ------------------------------------------------------------------ */
  /* Action parsing / validation                                         */
  /* ------------------------------------------------------------------ */

  private parseAction(raw: unknown): TeenPattiAction {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      throw new IllegalActionError("INVALID_ACTION", "Malformed action");
    }
    const r = raw as Record<string, unknown>;
    if (typeof r.handId !== "string" || !r.handId) {
      throw new IllegalActionError("INVALID_ACTION", "Action is missing its hand id");
    }
    if (typeof r.type !== "string" || !ACTION_TYPES.includes(r.type as TeenPattiActionType)) {
      throw new IllegalActionError("INVALID_ACTION", `Unknown action type "${String(r.type)}"`);
    }
    return { handId: r.handId, type: r.type as TeenPattiActionType };
  }

  private requirePlayer(playerId: string): TeenPattiPlayerState {
    const p = this.state.players.find((x) => x.id === playerId);
    if (!p) throw new IllegalActionError("PLAYER_NOT_FOUND", "Player is not seated at this table", playerId);
    return p;
  }

  private requireActor(playerId: string): TeenPattiPlayerState {
    const s = this.state;
    if (s.phase !== "BETTING") {
      throw new IllegalActionError("ROUND_NOT_ACTIVE", "No Teen Patti hand is accepting actions right now", playerId);
    }
    const p = this.requirePlayer(playerId);
    if (!p.inHand || p.packed) {
      throw new IllegalActionError("NOT_IN_ROUND", "You are not in this hand", playerId);
    }
    if (s.actingPlayerId !== playerId) {
      throw new IllegalActionError("NOT_YOUR_TURN", "It is not your turn", playerId);
    }
    return p;
  }

  private validateOn(playerId: string, action: TeenPattiAction, _now: number): void {
    const s = this.state;
    const fail = (code: ActionErrorCode, message: string): never => {
      throw new IllegalActionError(code, message, playerId);
    };
    if (action.handId !== s.handId) {
      fail("STALE_HAND", "This action refers to an older hand");
    }
    const p = this.requireActor(playerId);
    const pendingRequest = s.sideShowRequest;
    if (pendingRequest) {
      if (action.type === "sideshow_accept" || action.type === "sideshow_refuse") {
        if (pendingRequest.defenderId !== playerId) {
          fail("NOT_YOUR_TURN", "Only the challenged defender can answer the side-show");
        }
        return;
      }
      fail("SIDESHOW_PENDING", "Accept or refuse the pending side-show first");
    }
    if (action.type === "sideshow_accept" || action.type === "sideshow_refuse") {
      fail("CANNOT_SIDESHOW_RESPONSE", "There is no pending side-show to answer");
    }
    switch (action.type) {
      case "see": {
        if (p.seen) fail("ALREADY_SEEN", "You have already seen your cards");
        if (p.chips < s.stake) fail("NOT_ENOUGH_CHIPS", `Seeing costs ${s.stake} chips — pack instead`);
        return;
      }
      case "chaal": {
        const cost = this.chaalCostFor(p);
        if (p.chips < cost) fail("NOT_ENOUGH_CHIPS", `Chaal costs ${cost} chips — you cannot cover it, so pack`);
        return;
      }
      case "raise": {
        if (!p.seen) fail("CANNOT_RAISE", "See your cards before raising");
        if (s.raisesUsed >= TEEN_PATTI_LIMITS.maxRaises) {
          fail("RAISE_LIMIT", `No more raises this hand (max ${TEEN_PATTI_LIMITS.maxRaises})`);
        }
        const next = this.nextStake();
        if (next <= s.stake) fail("CANNOT_RAISE", "The stake is already at the chaal limit");
        if (p.chips < next * 2) fail("NOT_ENOUGH_CHIPS", `Raising to ${next} costs ${next * 2} chips`);
        return;
      }
      case "pack":
        return;
      case "sideshow": {
        if (!p.seen) fail("CANNOT_SIDESHOW", "See your cards before requesting a side-show");
        if (s.chaalsPlayed < s.handPlayerCount) {
          fail("CANNOT_SIDESHOW", "A side-show opens after one full round of chaals");
        }
        if (this.activePlayers().length < 2) fail("CANNOT_SIDESHOW", "No opponent is left to side-show");
        if (!this.previousActiveSeenBefore(playerId)) {
          fail("CANNOT_SIDESHOW", "The previous active player has not seen their cards");
        }
        if (p.chips < this.sideShowRequestCost()) {
          fail("NOT_ENOUGH_CHIPS", `A side-show costs ${this.sideShowRequestCost()} chips`);
        }
        return;
      }
      case "show": {
        if (!p.seen) fail("CANNOT_SHOW", "See your cards before asking for a show");
        if (this.activePlayers().length !== 2) {
          fail("CANNOT_SHOW", "A show is only allowed when exactly two players remain");
        }
        if (p.chips < s.stake * 2) fail("NOT_ENOUGH_CHIPS", `Showing costs ${s.stake * 2} chips`);
        return;
      }
    }
  }

  validateAction(playerId: string, rawAction: unknown, now: number): TeenPattiAction {
    const parsed = this.parseAction(rawAction);
    const probe = TeenPattiEngine.fromState(this.state);
    probe.validateOn(playerId, parsed, now);
    return parsed;
  }

  applyAction(playerId: string, rawAction: unknown, now: number): TeenPattiState {
    const action = this.parseAction(rawAction);
    this.validateOn(playerId, action, now);
    const p = this.requirePlayer(playerId);
    switch (action.type) {
      case "see":
        this.performSee(p, now);
        break;
      case "chaal":
        this.performChaal(p, now);
        break;
      case "raise":
        this.performRaise(p, now);
        break;
      case "pack":
        this.performPack(p, now, "pack");
        break;
      case "sideshow":
        this.performSideShow(p, now);
        break;
      case "sideshow_accept":
        this.performSideShowAccept(p, now);
        break;
      case "sideshow_refuse":
        this.performSideShowRefuse(p, "declined", now);
        break;
      case "show":
        this.performShow(p, now);
        break;
    }
    assertTeenPattiInventory(this.state);
    return this.getState();
  }

  /* ------------------------------------------------------------------ */
  /* Action implementations                                              */
  /* ------------------------------------------------------------------ */

  private recordAction(input: {
    playerId: string;
    type: TeenPattiActionRecord["type"];
    amount: number;
    timestamp: number;
    reason?: TeenPattiActionRecord["reason"];
  }): TeenPattiActionRecord {
    const s = this.state;
    const record: TeenPattiActionRecord = {
      seq: s.actionSeq + 1,
      handId: s.handId ?? "",
      playerId: input.playerId,
      type: input.type,
      amount: input.amount,
      stakeAfter: s.stake,
      seenAfter: this.state.players.find((p) => p.id === input.playerId)?.seen ?? false,
      timestamp: input.timestamp,
      ...(input.reason ? { reason: input.reason } : {}),
    };
    s.actionSeq += 1;
    s.lastAction = record;
    s.actions.push(record);
    return record;
  }

  private pay(p: TeenPattiPlayerState, amount: number): void {
    if (p.chips < amount) {
      throw new IllegalActionError("NOT_ENOUGH_CHIPS", `You need ${amount} chips to do that`, p.id);
    }
    p.chips -= amount;
    p.committed += amount;
    this.state.pot += amount;
  }

  private performSee(p: TeenPattiPlayerState, now: number): void {
    const s = this.state;
    this.pay(p, s.stake);
    p.seen = true;
    // Seeing does not end the turn: the player still chooses chaal/raise/…
    s.actionDeadline = now + s.settings.turnSeconds * 1000;
    this.recordAction({ playerId: p.id, type: "see", amount: s.stake, timestamp: now });
  }

  private performChaal(p: TeenPattiPlayerState, now: number): void {
    const s = this.state;
    const cost = this.chaalCostFor(p);
    this.pay(p, cost);
    s.chaalsPlayed += 1;
    this.recordAction({ playerId: p.id, type: "chaal", amount: cost, timestamp: now });
    this.advanceTurnAfter(p.id, now);
  }

  private performRaise(p: TeenPattiPlayerState, now: number): void {
    const s = this.state;
    const next = this.nextStake();
    const cost = next * 2;
    this.pay(p, cost);
    s.stake = next;
    s.raisesUsed += 1;
    s.chaalsPlayed += 1;
    this.recordAction({ playerId: p.id, type: "raise", amount: cost, timestamp: now });
    this.advanceTurnAfter(p.id, now);
  }

  private performPack(p: TeenPattiPlayerState, now: number, recordType: "pack" | "timeout" | "forced"): void {
    const s = this.state;
    p.packed = true;
    this.recordAction({ playerId: p.id, type: recordType, amount: 0, timestamp: now });
    this.afterPlayerRemoved(p.id, now);
  }

  /** Continues after a player packs/leaves: sole survivor wins, otherwise next turn. */
  private afterPlayerRemoved(fromId: string, now: number): void {
    const s = this.state;
    const active = this.activePlayers();
    if (active.length <= 1) {
      if (active.length === 1) {
        const winner = active[0]!;
        const amount = s.pot;
        winner.chips += amount;
        this.finishHand(
          [{ playerId: winner.id, name: winner.name, amount, handName: null }],
          "last_player",
          { tie: false },
          now,
        );
      } else {
        this.finishHand([], "last_player", { tie: false }, now);
      }
      return;
    }
    const next = this.nextActiveAfter(fromId) ?? active[0]!.id;
    s.actingPlayerId = next;
    s.actionDeadline = now + s.settings.turnSeconds * 1000;
    s.turnSeq += 1;
  }

  private advanceTurnAfter(fromId: string, now: number): void {
    const s = this.state;
    const next = this.nextActiveAfter(fromId);
    if (!next) {
      const active = this.activePlayers();
      if (active.length === 1) {
        const amount = s.pot;
        active[0]!.chips += amount;
        this.finishHand(
          [{ playerId: active[0]!.id, name: active[0]!.name, amount, handName: null }],
          "last_player",
          { tie: false },
          now,
        );
        return;
      }
      this.finishHand([], "last_player", { tie: false }, now);
      return;
    }
    s.actingPlayerId = next;
    s.actionDeadline = now + s.settings.turnSeconds * 1000;
    s.turnSeq += 1;
  }

  private performSideShow(p: TeenPattiPlayerState, now: number): void {
    const s = this.state;
    const defender = this.previousActiveSeenBefore(p.id)!;
    const amount = this.sideShowRequestCost();
    this.pay(p, amount);
    s.sideShow = null;
    s.sideShowRequest = {
      challengerId: p.id,
      defenderId: defender.id,
      amount,
      requestedAt: now,
    };
    this.recordAction({ playerId: p.id, type: "sideshow", amount, timestamp: now });
    // The defender gets a fresh full clock to accept or refuse; nobody's cards are revealed yet.
    s.actingPlayerId = defender.id;
    s.actionDeadline = now + s.settings.turnSeconds * 1000;
    s.turnSeq += 1;
  }

  private performSideShowAccept(p: TeenPattiPlayerState, now: number): void {
    const s = this.state;
    const req = s.sideShowRequest!;
    const challenger = this.requirePlayer(req.challengerId);
    const defender = this.requirePlayer(req.defenderId);
    const cmp = compareTeenPattiHands(challenger.cards, defender.cards);
    // The challenger loses ties.
    const challengerWon = cmp > 0;
    const winner = challengerWon ? challenger : defender;
    const loser = challengerWon ? defender : challenger;
    loser.packed = true;
    s.sideShowRequest = null;
    s.sideShow = {
      challengerId: challenger.id,
      defenderId: defender.id,
      winnerId: winner.id,
      loserId: loser.id,
      challengerCards: cloneCards(challenger.cards),
      defenderCards: cloneCards(defender.cards),
      tie: cmp === 0,
      timestamp: now,
    };
    this.recordAction({ playerId: p.id, type: "sideshow_accept", amount: 0, timestamp: now });
    const active = this.activePlayers();
    if (active.length <= 1) {
      const sole = active[0] ?? winner;
      const amount = s.pot;
      sole.chips += amount;
      this.finishHand(
        [
          {
            playerId: sole.id,
            name: sole.name,
            amount,
            handName: sole.id === winner.id ? evaluateTeenPattiHand(winner.cards).name : null,
          },
        ],
        "sideshow",
        { tie: false },
        now,
      );
      return;
    }
    const next = this.nextActiveAfter(challenger.id) ?? active[0]!.id;
    s.actingPlayerId = next;
    s.actionDeadline = now + s.settings.turnSeconds * 1000;
    s.turnSeq += 1;
  }

  private performSideShowRefuse(p: TeenPattiPlayerState, reason: "declined" | "timeout", now: number): void {
    const s = this.state;
    const req = s.sideShowRequest!;
    s.sideShowRequest = null;
    this.recordAction({ playerId: p.id, type: "sideshow_refuse", amount: 0, timestamp: now, reason });
    this.continueAfterSideShow(req.challengerId, now);
  }

  /** Turn passes to the next active player after the challenger (or the sole survivor wins). */
  private continueAfterSideShow(challengerId: string, now: number): void {
    const s = this.state;
    const active = this.activePlayers();
    if (active.length <= 1) {
      if (active.length === 1) {
        const sole = active[0]!;
        const amount = s.pot;
        sole.chips += amount;
        this.finishHand(
          [{ playerId: sole.id, name: sole.name, amount, handName: null }],
          "last_player",
          { tie: false },
          now,
        );
      } else {
        this.finishHand([], "last_player", { tie: false }, now);
      }
      return;
    }
    const next = this.nextActiveAfter(challengerId) ?? active[0]!.id;
    s.actingPlayerId = next;
    s.actionDeadline = now + s.settings.turnSeconds * 1000;
    s.turnSeq += 1;
  }

  private performShow(p: TeenPattiPlayerState, now: number): void {
    const s = this.state;
    const active = this.activePlayers();
    const opponent = active.find((x) => x.id !== p.id)!;
    const cost = s.stake * 2;
    this.pay(p, cost);
    this.recordAction({ playerId: p.id, type: "show", amount: cost, timestamp: now });

    const hands: TeenPattiHandResult[] = [p, opponent].map((pl) => {
      const value = evaluateTeenPattiHand(pl.cards);
      return {
        playerId: pl.id,
        playerName: pl.name,
        cards: cloneCards(pl.cards),
        handName: value.name,
        handDescription: value.description,
      };
    });
    const cmp = compareTeenPattiHands(p.cards, opponent.cards);
    let winners: TeenPattiRoundResult["winners"];
    let tie = false;
    if (cmp === 0) {
      tie = true;
      const split = this.splitPot([p.id, opponent.id], s.pot);
      winners = split.map((w) => ({
        playerId: w.playerId,
        name: this.requirePlayer(w.playerId).name,
        amount: w.amount,
        handName: evaluateTeenPattiHand(this.requirePlayer(w.playerId).cards).name,
      }));
      for (const w of winners) this.requirePlayer(w.playerId).chips += w.amount;
      s.showdown = {
        hands,
        winners: winners.map((w) => ({ playerId: w.playerId, amount: w.amount })),
        tie: true,
      };
      this.finishHand(winners, "showdown_tie", { tie: true }, now);
      return;
    }
    const winner = cmp > 0 ? p : opponent;
    const loser = cmp > 0 ? opponent : p;
    const amount = s.pot;
    winner.chips += amount;
    winners = [
      {
        playerId: winner.id,
        name: winner.name,
        amount,
        handName: evaluateTeenPattiHand(winner.cards).name,
      },
    ];
    s.showdown = {
      hands,
      winners: [{ playerId: winner.id, amount }],
      tie: false,
    };
    void loser;
    this.finishHand(winners, "showdown", { tie: false }, now);
  }

  /** Splits `pot` whole chips; any remainder goes to the earliest winner in seat order. */
  private splitPot(playerIds: string[], pot: number): Array<{ playerId: string; amount: number }> {
    const ordered = this.playersBySeat().filter((p) => playerIds.includes(p.id));
    const base = Math.floor(pot / ordered.length);
    let remainder = pot - base * ordered.length;
    return ordered.map((p) => {
      const extra = remainder > 0 ? 1 : 0;
      if (remainder > 0) remainder -= 1;
      return { playerId: p.id, amount: base + extra };
    });
  }

  private finishHand(
    winners: TeenPattiRoundResult["winners"],
    reason: TeenPattiRoundResult["reason"],
    opts: { tie: boolean },
    now: number,
  ): void {
    const s = this.state;
    s.phase = "HAND_COMPLETE";
    s.actingPlayerId = null;
    s.actionDeadline = null;
    s.completedAt = now;
    s.roundResult = {
      handId: s.handId ?? `${s.roomCode}-T${String(s.handNumber).padStart(4, "0")}`,
      handNumber: s.handNumber,
      winners: winners.map((w) => ({ ...w })),
      totalPot: s.pot,
      reason,
      showdown: reason === "showdown" || reason === "showdown_tie",
      tie: opts.tie,
      completedAt: now,
    };
  }

  /* ------------------------------------------------------------------ */
  /* Forfeit / timeout                                                   */
  /* ------------------------------------------------------------------ */

  forceFold(playerId: string, now: number): TeenPattiForceOutcome {
    const before = cloneState(this.state);
    const s = this.state;
    const p = s.players.find((x) => x.id === playerId);
    if (!p) return { state: this.getState(), changed: false, events: [] };
    if (s.phase !== "BETTING") {
      const changed = !p.sittingOut;
      p.sittingOut = true;
      return {
        state: this.getState(),
        changed,
        events: changed ? describeTeenPattiProgress(before, this.getState()) : [],
      };
    }
    p.sittingOut = true;
    if (!p.inHand || p.packed) return { state: this.getState(), changed: false, events: [] };
    const pending = s.sideShowRequest;
    if (pending && pending.defenderId === playerId) {
      // The defender leaving counts as a refusal: the stake stays in the pot
      // and the turn passes to the next active player after the challenger.
      s.sideShowRequest = null;
      p.packed = true;
      this.recordAction({ playerId, type: "forced", amount: 0, timestamp: now });
      this.continueAfterSideShow(pending.challengerId, now);
      assertTeenPattiInventory(s);
      const after = this.getState();
      return { state: after, changed: true, events: describeTeenPattiProgress(before, after) };
    }
    if (pending && pending.challengerId === playerId) {
      // The challenger leaving cancels the request; the defender keeps a
      // normal turn (or wins as sole survivor if heads-up).
      s.sideShowRequest = null;
      p.packed = true;
      this.recordAction({ playerId, type: "forced", amount: 0, timestamp: now });
      if (this.activePlayers().length <= 1) {
        this.afterPlayerRemoved(playerId, now);
      }
      assertTeenPattiInventory(s);
      const after = this.getState();
      return { state: after, changed: true, events: describeTeenPattiProgress(before, after) };
    }
    const wasActor = s.actingPlayerId === playerId;
    p.packed = true;
    this.recordAction({ playerId, type: "forced", amount: 0, timestamp: now });
    // A non-acting leaver only vacates their seat in the hand; the current
    // actor keeps the clock. If the actor left, or only one player remains,
    // the normal post-removal flow decides the next turn or finishes the hand.
    if (wasActor || this.activePlayers().length <= 1) {
      this.afterPlayerRemoved(playerId, now);
    }
    assertTeenPattiInventory(s);
    const after = this.getState();
    return { state: after, changed: true, events: describeTeenPattiProgress(before, after) };
  }

  applyTimeout(now: number): TeenPattiTimeoutOutcome {
    const before = cloneState(this.state);
    const s = this.state;
    if (s.phase !== "BETTING" || !s.actingPlayerId) {
      return { state: this.getState(), playerId: "", events: [], autoAction: "", autoAmount: 0 };
    }
    const playerId = s.actingPlayerId;
    const p = this.requirePlayer(playerId);
    if (s.sideShowRequest && s.sideShowRequest.defenderId === playerId) {
      // A pending side-show timeout is a refusal, not a pack: the defender keeps their hand.
      const req = s.sideShowRequest;
      s.sideShowRequest = null;
      this.recordAction({ playerId, type: "sideshow_refuse", amount: 0, timestamp: now, reason: "timeout" });
      this.continueAfterSideShow(req.challengerId, now);
      assertTeenPattiInventory(s);
      const after = this.getState();
      return {
        state: after,
        playerId,
        events: describeTeenPattiProgress(before, after),
        autoAction: "sideshow_refuse",
        autoAmount: 0,
      };
    }
    this.performPack(p, now, "timeout");
    assertTeenPattiInventory(s);
    const after = this.getState();
    return {
      state: after,
      playerId,
      events: describeTeenPattiProgress(before, after),
      autoAction: "pack",
      autoAmount: 0,
    };
  }

  /* ------------------------------------------------------------------ */
  /* Personalized view                                                   */
  /* ------------------------------------------------------------------ */

  getView(viewerId: string): TeenPattiPublicState {
    const s = this.state;
    const actingId = this.getActingPlayerId();
    const ordered = this.playersBySeat();
    const active = this.activePlayers();
    const viewer = ordered.find((p) => p.id === viewerId) ?? null;
    const sideShow = s.sideShow;
    const viewerInSideShow = !!sideShow && (sideShow.challengerId === viewerId || sideShow.defenderId === viewerId);
    const showdownHands = new Map((s.showdown?.hands ?? []).map((h) => [h.playerId, h]));

    const publicPlayers: TeenPattiPublicPlayer[] = ordered.map((p) => {
      let cards: Card[] | null = null;
      if (p.id === viewerId && p.inHand && p.seen) cards = cloneCards(p.cards);
      const shown = showdownHands.get(p.id);
      if (shown) cards = cloneCards(shown.cards);
      else if (sideShow && viewerInSideShow) {
        if (p.id === sideShow.challengerId) cards = cloneCards(sideShow.challengerCards);
        else if (p.id === sideShow.defenderId) cards = cloneCards(sideShow.defenderCards);
      }
      const value = cards && cards.length === 3 ? evaluateTeenPattiHand(cards) : null;
      return {
        id: p.id,
        name: p.name,
        seat: p.seat,
        connected: p.connected,
        isHost: p.isHost,
        sittingOut: p.sittingOut,
        chips: p.chips,
        inHand: p.inHand,
        packed: p.packed,
        seen: p.seen,
        committed: p.committed,
        isDealer: s.dealerId === p.id,
        isActing: actingId === p.id,
        cards,
        handName: value?.name ?? null,
      };
    });

    const yourPublic = publicPlayers.find((p) => p.id === viewerId);
    const yourCards = yourPublic?.cards ? cloneCards(yourPublic.cards) : [];
    const yourValue = yourCards.length === 3 ? evaluateTeenPattiHand(yourCards) : null;
    const pendingRequest = s.sideShowRequest;
    const isActor = !!viewer && actingId === viewerId && viewer.inHand && !viewer.packed && s.phase === "BETTING";
    const mustAnswerSideShow =
      isActor && !!pendingRequest && pendingRequest.defenderId === viewerId;
    const canTakeTurn = isActor && !pendingRequest;
    const activeCount = active.length;
    const target = canTakeTurn && viewer ? this.previousActiveSeenBefore(viewer.id) : null;

    const sideShowPublic: TeenPattiSideShow | null = sideShow
      ? viewerInSideShow
        ? cloneSideShow(sideShow)
        : {
            ...sideShow,
            challengerCards: [],
            defenderCards: [],
          }
      : null;

    return {
      roomCode: s.roomCode,
      gameType: "teen-patti",
      handId: s.handId,
      handNumber: s.handNumber,
      phase: s.phase,
      settings: { ...s.settings },
      players: publicPlayers,
      yourId: viewerId,
      yourCards,
      yourHandName: yourValue?.name ?? null,
      yourHandDescription: yourValue?.description ?? null,
      dealerId: s.dealerId,
      actingPlayerId: actingId,
      actionDeadline: this.isRoundActiveState() ? s.actionDeadline : null,
      stake: s.stake,
      chaalCost: canTakeTurn && viewer ? this.chaalCostFor(viewer) : null,
      seeCost: canTakeTurn && viewer && !viewer.seen && activeCount >= 2 ? s.stake : null,
      raiseTo: canTakeTurn && viewer && this.canRaiseNow(viewer) ? this.nextStake() : null,
      raisesRemaining: Math.max(0, TEEN_PATTI_LIMITS.maxRaises - s.raisesUsed),
      canSee: canTakeTurn && !!viewer && !viewer.seen && viewer.chips >= s.stake,
      canChaal: canTakeTurn && !!viewer && viewer.chips >= this.chaalCostFor(viewer),
      canRaise: canTakeTurn && !!viewer && this.canRaiseNow(viewer),
      canPack: canTakeTurn,
      canSideshow: canTakeTurn && !!viewer && this.canSideShowNow(viewer),
      sideShowTargetId: target?.id ?? null,
      canAcceptSideshow: mustAnswerSideShow,
      canRefuseSideshow: mustAnswerSideShow,
      sideShowRequest: cloneSideShowRequest(pendingRequest),
      canShow: canTakeTurn && !!viewer && this.canShowNow(viewer),
      pot: s.pot,
      lastAction: s.lastAction ? cloneRecord(s.lastAction) : null,
      actions: s.actions.map(cloneRecord),
      showdown: cloneShowdown(s.showdown),
      sideShow: sideShowPublic,
      roundResult: cloneResult(s.roundResult),
      startedAt: s.startedAt,
    };
  }
}

/* ------------------------------------------------------------------ */
/* Human-readable dealer/system announcements                          */
/* ------------------------------------------------------------------ */

function nameOf(state: TeenPattiState, id: string | null | undefined): string {
  if (!id) return "Player";
  return state.players.find((p) => p.id === id)?.name ?? "Player";
}

export function describeTeenPattiProgress(before: TeenPattiState, after: TeenPattiState): GameEvent[] {
  const events: GameEvent[] = [];
  if (after.handId && after.handNumber > before.handNumber) {
    const first = after.actingPlayerId;
    events.push({
      kind: "dealer",
      text: `Hand #${after.handNumber} — ${nameOf(after, after.dealerId)} deals. ${nameOf(after, first)} acts first; everyone posts a boot of ${after.settings.boot}.`,
    });
  }

  const last = after.lastAction;
  const changed =
    !!last &&
    last.handId === after.handId &&
    (!before.lastAction || last.seq > before.lastAction.seq || before.handId !== after.handId);
  if (changed && last) {
    const who = nameOf(after, last.playerId);
    switch (last.type) {
      case "see":
        events.push({ kind: "dealer", text: `${who} paid ${last.amount} to see their cards.` });
        break;
      case "chaal":
        events.push({
          kind: "dealer",
          text: `${who} played chaal for ${last.amount}${last.seenAfter ? "" : " blind"}. Stake is ${last.stakeAfter}.`,
        });
        break;
      case "raise":
        events.push({ kind: "dealer", text: `${who} raised the stake to ${last.stakeAfter} (paid ${last.amount}).` });
        break;
      case "pack":
        events.push({ kind: "dealer", text: `${who} packed.` });
        break;
      case "sideshow": {
        const req = after.sideShowRequest;
        if (req) {
          events.push({
            kind: "dealer",
            text: `${who} requested a side-show against ${nameOf(after, req.defenderId)} — ${last.amount} chips stay in the pot; ${nameOf(after, req.defenderId)} must accept or refuse.`,
          });
        } else if (after.sideShow) {
          const ss = after.sideShow;
          events.push({
            kind: "dealer",
            text: `${who} requested a side-show against ${nameOf(after, ss.defenderId)}.`,
          });
        }
        break;
      }
      case "sideshow_accept": {
        const ss = after.sideShow;
        if (ss) {
          const winner = nameOf(after, ss.winnerId);
          const loser = nameOf(after, ss.loserId);
          events.push({
            kind: "dealer",
            text: `${who} accepted the side-show — ${
              ss.tie
                ? `hands tied, so the challenger loses; ${winner} wins`
                : `${winner} has the better hand`
            }; ${loser} packs.`,
          });
        }
        break;
      }
      case "sideshow_refuse": {
        events.push({
          kind: "dealer",
          text:
            last.reason === "timeout"
              ? `${who} refused the side-show after the response clock expired — the stake stays in the pot.`
              : `${who} refused the side-show — the stake stays in the pot.`,
        });
        break;
      }
      case "show":
        events.push({ kind: "dealer", text: `${who} paid ${last.amount} to show.` });
        break;
      case "timeout":
        events.push({ kind: "dealer", text: `${who} ran out of time and packed.` });
        break;
      case "forced":
        events.push({ kind: "dealer", text: `${who} forfeited the hand.` });
        if (before.sideShowRequest) {
          if (before.sideShowRequest.defenderId === last.playerId) {
            events.push({
              kind: "dealer",
              text: `${who} left — the side-show is refused and the stake stays in the pot.`,
            });
          } else if (before.sideShowRequest.challengerId === last.playerId) {
            events.push({
              kind: "dealer",
              text: `${who} left — the pending side-show is cancelled.`,
            });
          }
        }
        break;
    }
  }

  if (after.phase === "HAND_COMPLETE" && before.phase !== "HAND_COMPLETE" && after.roundResult) {
    const r = after.roundResult;
    switch (r.reason) {
      case "showdown": {
        const w = r.winners[0];
        events.push({
          kind: "dealer",
          text: `${w?.name ?? "Player"} wins ${r.totalPot} with ${w?.handName ?? "the best hand"}.`,
        });
        break;
      }
      case "showdown_tie":
        events.push({
          kind: "dealer",
          text: `Showdown tie — the pot of ${r.totalPot} is split ${r.winners.map((w) => `${w.name} ${w.amount}`).join(", ")}.`,
        });
        break;
      case "sideshow":
        events.push({
          kind: "dealer",
          text: `${r.winners[0]?.name ?? "Player"} takes ${r.totalPot} on a side-show.`,
        });
        break;
      case "last_player":
        events.push({
          kind: "dealer",
          text: r.winners[0]
            ? `${r.winners[0].name} takes the pot of ${r.totalPot} — everyone else packed.`
            : `The hand ended with no players remaining.`,
        });
        break;
    }
  }
  return events;
}
