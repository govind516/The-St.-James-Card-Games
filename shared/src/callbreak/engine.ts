import {
  IllegalActionError,
  type ActionErrorCode,
} from "../poker/engine";
import { SettingsError } from "../settings";
import {
  cardToString,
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
  CallbreakAction,
  CallbreakActionRecord,
  CallbreakCompletedTrick,
  CallbreakPhase,
  CallbreakPlayerState,
  CallbreakPublicPlayer,
  CallbreakPublicState,
  CallbreakRoundResult,
  CallbreakSettings,
  CallbreakState,
  CallbreakTrickPlay,
  Card,
  Rank,
  Suit,
} from "../types";
import { DEFAULT_CALLBREAK_SETTINGS } from "../types";

export { DEFAULT_CALLBREAK_SETTINGS };

export const CALLBREAK_LIMITS = {
  players: 4,
  handSize: 13,
  tricksPerDeal: 13,
  deckSize: 52,
  minDeals: 1,
  maxDeals: 20,
  minBid: 1,
  maxBid: 13,
  minTurnSeconds: 5,
  maxTurnSeconds: 120,
} as const;

export const CALLBREAK_SETTING_OPTIONS = {
  deals: [1, 3, 5, 7],
  turnClocks: [15, 30, 45, 60],
} as const;

const RANK_TEXT: Record<Rank, string> = {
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

const RANKS_ORDER: readonly Rank[] = ["2", "3", "4", "5", "6", "7", "8", "9", "T", "J", "Q", "K", "A"];
const SUITS_ORDER: readonly Suit[] = ["c", "d", "h", "s"];

function intInRange(name: string, value: unknown, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isInteger(value)) {
    throw new SettingsError(`${name} must be a whole number`);
  }
  if (value < min || value > max) throw new SettingsError(`${name} must be between ${min} and ${max}`);
  return value;
}

/** Validate + merge Callbreak table settings; the server never trusts client values. */
export function validateCallbreakSettings(
  patch: Partial<CallbreakSettings> | undefined | null,
  base: CallbreakSettings = DEFAULT_CALLBREAK_SETTINGS,
): CallbreakSettings {
  if (patch != null && (typeof patch !== "object" || Array.isArray(patch))) {
    throw new SettingsError("Settings must be an object");
  }
  const p = (patch ?? {}) as Record<string, unknown>;
  const pick = <K extends keyof CallbreakSettings>(key: K): unknown => (p[key] !== undefined ? p[key] : base[key]);
  const merged: CallbreakSettings = {
    deals: intInRange("Deals per match", pick("deals"), CALLBREAK_LIMITS.minDeals, CALLBREAK_LIMITS.maxDeals),
    maxPlayers: intInRange("Capacity", pick("maxPlayers"), CALLBREAK_LIMITS.players, CALLBREAK_LIMITS.players),
    turnSeconds: intInRange(
      "Turn clock",
      pick("turnSeconds"),
      CALLBREAK_LIMITS.minTurnSeconds,
      CALLBREAK_LIMITS.maxTurnSeconds,
    ),
  };
  return merged;
}

export function callbreakCardLabel(card: Card): string {
  return `${RANK_TEXT[card.rank]}${SUIT_SYMBOL[card.suit]}`;
}

export function callbreakCardKey(card: Card): string {
  return `${card.rank}${card.suit}`;
}

export function parseCallbreakCard(raw: unknown): Card | null {
  if (typeof raw === "string") {
    const text = raw.trim();
    if (text.length < 2) return null;
    const suit = text[text.length - 1]!.toLowerCase() as Suit;
    let rankText = text.slice(0, -1).toUpperCase();
    if (rankText === "10") rankText = "T";
    if (!SUITS_ORDER.includes(suit) || !RANKS_ORDER.includes(rankText as Rank)) return null;
    return { rank: rankText as Rank, suit };
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.rank !== "string" || typeof r.suit !== "string") return null;
  const rank = r.rank.toUpperCase() === "10" ? "T" : r.rank.toUpperCase();
  const suit = r.suit.toLowerCase();
  if (!RANKS_ORDER.includes(rank as Rank) || !SUITS_ORDER.includes(suit as Suit)) return null;
  return { rank: rank as Rank, suit: suit as Suit };
}

function cloneCard(card: Card): Card {
  return { rank: card.rank, suit: card.suit };
}
function cloneCards(cards: readonly Card[]): Card[] {
  return cards.map(cloneCard);
}
function cloneTrickPlays(plays: readonly CallbreakTrickPlay[]): CallbreakTrickPlay[] {
  return plays.map((p) => ({ playerId: p.playerId, card: cloneCard(p.card) }));
}
function cloneTrick(trick: CallbreakCompletedTrick | null): CallbreakCompletedTrick | null {
  if (!trick) return null;
  return { ...trick, plays: cloneTrickPlays(trick.plays) };
}
function cloneRecord(r: CallbreakActionRecord): CallbreakActionRecord {
  return { ...r, card: r.card ? cloneCard(r.card) : null };
}
function cloneResult(r: CallbreakRoundResult | null): CallbreakRoundResult | null {
  if (!r) return null;
  return {
    ...r,
    bids: { ...r.bids },
    tricks: { ...r.tricks },
    dealScores: { ...r.dealScores },
    dealScoresTenths: { ...r.dealScoresTenths },
    scores: { ...r.scores },
    scoresTenths: { ...r.scoresTenths },
    dealWinnerIds: [...r.dealWinnerIds],
    leadersIds: [...r.leadersIds],
    matchWinnerIds: r.matchWinnerIds ? [...r.matchWinnerIds] : null,
    forfeitedIds: [...r.forfeitedIds],
  };
}

function cloneState(s: CallbreakState): CallbreakState {
  return {
    ...s,
    settings: { ...s.settings },
    deck: cloneCards(s.deck),
    deckOrder: cloneCards(s.deckOrder),
    players: s.players.map((p) => ({ ...p, hand: cloneCards(p.hand) })),
    currentTrick: cloneTrickPlays(s.currentTrick),
    lastTrick: cloneTrick(s.lastTrick),
    lastAction: s.lastAction ? cloneRecord(s.lastAction) : null,
    actions: s.actions.map(cloneRecord),
    roundResult: cloneResult(s.roundResult),
    matchWinnerIds: s.matchWinnerIds ? [...s.matchWinnerIds] : null,
  };
}

/** Every card in play: undealt deck + hands + cards already played this deal (action log). */
export function callbreakCardCount(s: Pick<CallbreakState, "deck" | "players" | "actions">): number {
  let total = s.deck.length;
  for (const p of s.players) total += p.hand.length;
  for (const a of s.actions) if (a.card) total += 1;
  return total;
}

/** Throws when the 52-card deck is not conserved and unique across deck, hands and played cards. */
export function assertCallbreakInventory(state: CallbreakState): void {
  const total = callbreakCardCount(state);
  if (total !== CALLBREAK_LIMITS.deckSize) {
    throw new Error(`Callbreak inventory violated: expected 52 cards, found ${total}`);
  }
  const seen = new Set<string>();
  const played = state.actions.filter((a) => a.card).map((a) => a.card!);
  for (const c of [...state.deck, ...state.players.flatMap((p) => p.hand), ...played]) {
    const key = callbreakCardKey(c);
    if (seen.has(key)) throw new Error(`Callbreak inventory violated: duplicate card ${key}`);
    seen.add(key);
  }
}

export interface CallbreakEngineConfig {
  roomCode: string;
  settings: CallbreakSettings;
  players: Array<{
    id: string;
    name: string;
    seat: number;
    connected?: boolean;
    isHost?: boolean;
    sittingOut?: boolean;
    scoreTenths?: number;
  }>;
  rng?: RandomInt;
}

export interface CallbreakForceOutcome extends GameForceOutcome<CallbreakState, GameEvent> {}
export interface CallbreakTimeoutOutcome extends GameTimeoutOutcome<CallbreakState, GameEvent> {}
export interface CallbreakStartOutcome extends GameStartOutcome<CallbreakState, GameEvent> {}

function freshPlayer(input: CallbreakEngineConfig["players"][number]): CallbreakPlayerState {
  return {
    id: input.id,
    name: input.name,
    seat: input.seat,
    connected: input.connected ?? true,
    isHost: input.isHost ?? false,
    sittingOut: input.sittingOut ?? false,
    forfeited: false,
    inDeal: false,
    hand: [],
    bid: null,
    tricksWon: 0,
    scoreTenths: input.scoreTenths ?? 0,
    lastDealTenths: 0,
  };
}

/** Internal scoring: bid met → bid + 0.1 × overtricks; failed → −bid. In tenths. */
export function callbreakDealScoreTenths(bid: number, tricksWon: number): number {
  if (tricksWon >= bid) return bid * 10 + (tricksWon - bid);
  return -(bid * 10);
}

/** Highest card of the led suit, unless any trump (spade) was played. */
export function callbreakTrickWinner(plays: readonly CallbreakTrickPlay[], ledSuit: Suit): string {
  const trumps = plays.filter((p) => p.card.suit === "s");
  const pool = trumps.length > 0 ? trumps : plays.filter((p) => p.card.suit === ledSuit);
  let best = pool[0]!;
  for (const play of pool.slice(1)) {
    if (rankValue(play.card.rank) > rankValue(best.card.rank)) best = play;
  }
  return best.playerId;
}

/**
 * Pure, server-authoritative Callbreak engine for one 4-seat room.
 *
 * Standard rules implemented (documented in README):
 * - Strictly four players, 52-card deck, 13 cards each, spades permanently trump.
 * - One bid per player (1–13) starting left of the dealer; then play starts left
 *   of the dealer. Follow suit if able; playing trump is never compulsory.
 *   Highest trump wins the trick, otherwise highest card of the led suit; the
 *   trick winner leads next.
 * - Scoring per deal: bid met → bid + 0.1 × overtricks; failed → −bid. Scores
 *   accumulate in integer tenths to avoid float drift.
 * - A match lasts `settings.deals` deals (default 5); highest cumulative score
 *   wins (ties shared). After the final deal the host starts a new match which
 *   resets scores.
 * - Timeouts auto-bid 1 / auto-play the lowest legal card. A player who leaves
 *   or whose reconnect grace expires voids the current deal; no deal score is
 *   awarded and the host can replay it once four players are ready.
 */
export class CallbreakEngine {
  private state: CallbreakState;
  private readonly randomInt: RandomInt;

  constructor(config: CallbreakEngineConfig) {
    this.randomInt = config.rng ?? secureRandomInt;
    const players = config.players
      .slice()
      .sort((a, b) => a.seat - b.seat)
      .map(freshPlayer);
    this.state = {
      roomCode: config.roomCode,
      gameType: "callbreak",
      dealId: null,
      dealNumber: 0,
      matchNumber: 0,
      matchDeal: 0,
      phase: "WAITING",
      settings: { ...config.settings },
      deck: createDeck(),
      deckOrder: [],
      players,
      dealerId: null,
      currentPlayerId: null,
      actingPlayerId: null,
      actionDeadline: null,
      trickNumber: 0,
      currentTrick: [],
      ledSuit: null,
      lastTrick: null,
      turnSeq: 0,
      actionSeq: 0,
      lastAction: null,
      actions: [],
      roundResult: null,
      matchWinnerIds: null,
      startedAt: 0,
      completedAt: null,
    };
  }

  static fromState(state: CallbreakState, rng?: RandomInt): CallbreakEngine {
    const snapshot = cloneState(state);
    const engine = new CallbreakEngine({
      roomCode: snapshot.roomCode,
      settings: snapshot.settings,
      players: [],
      rng,
    });
    engine.state = snapshot;
    return engine;
  }

  getState(): CallbreakState {
    return cloneState(this.state);
  }

  get phase(): CallbreakPhase {
    return this.state.phase;
  }

  get settings(): CallbreakSettings {
    return { ...this.state.settings };
  }

  isRoundActiveState(): boolean {
    return this.state.phase === "BIDDING" || this.state.phase === "PLAYING";
  }

  isRoundActive(): boolean {
    return this.isRoundActiveState();
  }

  isRoundVoided(): boolean {
    return this.state.phase === "DEAL_VOID";
  }

  shouldAutoAdvance(): boolean {
    return false;
  }

  getRoundId(): string | null {
    return this.state.dealId;
  }

  getRoundNumber(): number {
    return this.state.dealNumber;
  }

  getLastActionRecord(): CallbreakActionRecord | null {
    return this.state.lastAction ? cloneRecord(this.state.lastAction) : null;
  }

  getDeadline(): number | null {
    if (!this.isRoundActiveState()) return null;
    return this.state.actionDeadline;
  }

  getActingPlayerId(): string | null {
    return this.isRoundActiveState() ? this.state.actingPlayerId : null;
  }

  getRoundResult(): CallbreakRoundResult | null {
    if (this.state.phase !== "DEAL_COMPLETE" && this.state.phase !== "MATCH_COMPLETE") return null;
    return cloneResult(this.state.roundResult);
  }

  getRoundSummary(): GameRoundSummary | null {
    const r = this.state.roundResult;
    if (!r || (this.state.phase !== "DEAL_COMPLETE" && this.state.phase !== "MATCH_COMPLETE")) return null;
    const winnerIds = r.matchComplete ? r.matchWinnerIds ?? r.leadersIds : r.dealWinnerIds;
    return {
      handId: r.dealId,
      handNumber: r.dealNumber,
      board: [],
      pots: [],
      winners: winnerIds.map((playerId) => ({
        playerId,
        amount: (r.matchComplete ? r.scoresTenths[playerId] ?? 0 : r.dealScoresTenths[playerId] ?? 0) / 10,
      })),
      showdown: null,
      totalPot: 0,
      actions: this.state.actions.map(cloneRecord),
      completedAt: r.completedAt,
      autoNextRound: false,
      matchComplete: r.matchComplete,
      game: {
        gameType: "callbreak",
        ...cloneResult(r)!,
      },
    };
  }

  auditSnapshot(): Record<string, unknown> {
    const s = this.state;
    const hands: Record<string, Card[]> = {};
    for (const p of s.players) hands[p.id] = cloneCards(p.hand);
    return {
      handId: s.dealId,
      handNumber: s.dealNumber,
      dealId: s.dealId,
      dealNumber: s.dealNumber,
      matchNumber: s.matchNumber,
      matchDeal: s.matchDeal,
      gameType: "callbreak",
      dealerId: s.dealerId,
      settings: { ...s.settings },
      deckOrder: cloneCards(s.deckOrder),
      hands,
      bids: Object.fromEntries(s.players.map((p) => [p.id, p.bid])),
      scoresTenths: Object.fromEntries(s.players.map((p) => [p.id, p.scoreTenths])),
    };
  }

  /* ------------------------------------------------------------------ */
  /* Lobby sync / flags                                                  */
  /* ------------------------------------------------------------------ */

  syncRoom(room: GameRoomContext<CallbreakSettings>): CallbreakState {
    if (this.isRoundActiveState()) return this.getState(); // no-op mid-deal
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
        forfeited: false,
        inDeal: old?.inDeal ?? false,
        hand: old?.hand ? cloneCards(old.hand) : [],
        bid: old?.bid ?? null,
        tricksWon: old?.tricksWon ?? 0,
        scoreTenths: old?.scoreTenths ?? 0,
        lastDealTenths: old?.lastDealTenths ?? 0,
      };
    });
    state.settings = { ...room.settings };
    state.roomCode = room.code;
    return this.getState();
  }

  setConnected(playerId: string, connected: boolean): CallbreakState {
    const p = this.state.players.find((x) => x.id === playerId);
    if (p) p.connected = connected;
    return this.getState();
  }

  setSittingOut(playerId: string, sittingOut: boolean): CallbreakState {
    const p = this.state.players.find((x) => x.id === playerId);
    if (p) p.sittingOut = sittingOut;
    return this.getState();
  }

  setHost(playerId: string): CallbreakState {
    for (const p of this.state.players) p.isHost = p.id === playerId;
    return this.getState();
  }

  /* ------------------------------------------------------------------ */
  /* Helpers                                                             */
  /* ------------------------------------------------------------------ */

  private playersBySeat(): CallbreakPlayerState[] {
    return this.state.players.slice().sort((a, b) => a.seat - b.seat);
  }

  private dealOrder(): CallbreakPlayerState[] {
    return this.playersBySeat().filter((p) => p.inDeal);
  }

  private nextInDealAfter(playerId: string): CallbreakPlayerState | null {
    const order = this.dealOrder();
    if (order.length === 0) return null;
    const idx = order.findIndex((p) => p.id === playerId);
    if (idx < 0) return order[0]!;
    return order[(idx + 1) % order.length]!;
  }

  private dealOrderFrom(startId: string): CallbreakPlayerState[] {
    const order = this.dealOrder();
    const idx = order.findIndex((p) => p.id === startId);
    if (idx < 0) return order;
    return [...order.slice(idx), ...order.slice(0, idx)];
  }

  /** First player clockwise from the dealer (the opening bidder and opening leader). */
  private firstActorAfterDealer(): CallbreakPlayerState {
    const order = this.dealOrder();
    const dealerIdx = order.findIndex((p) => p.id === this.state.dealerId);
    return order[(dealerIdx + 1) % order.length] ?? order[0]!;
  }

  private legalCardsFor(p: CallbreakPlayerState): Card[] {
    const s = this.state;
    if (s.phase !== "PLAYING") return [];
    if (s.currentTrick.length === 0 || !s.ledSuit) return p.hand.slice();
    const led = s.ledSuit;
    const follow = p.hand.filter((c) => c.suit === led);
    return follow.length > 0 ? follow : p.hand.slice();
  }

  private lowestLegalCard(p: CallbreakPlayerState): Card {
    const legal = this.legalCardsFor(p);
    const suitIdx = (c: Card): number => SUITS_ORDER.indexOf(c.suit);
    const sorted = legal.slice().sort((a, b) => {
      const byRank = rankValue(a.rank) - rankValue(b.rank);
      return byRank !== 0 ? byRank : suitIdx(a) - suitIdx(b);
    });
    return sorted[0] ?? p.hand[0]!;
  }

  /* ------------------------------------------------------------------ */
  /* Starting a deal                                                     */
  /* ------------------------------------------------------------------ */

  startRound(room: GameRoomContext<CallbreakSettings>, now: number): CallbreakStartOutcome {
    if (this.isRoundActiveState()) {
      return { state: this.getState(), started: false, reason: "A deal is already in progress.", events: [] };
    }
    const before = cloneState(this.state);
    this.syncRoom(room);
    const state = this.state;
    const eligible = this.playersBySeat().filter((p) => p.connected && !p.sittingOut);
    if (eligible.length !== CALLBREAK_LIMITS.players) {
      return {
        state: before,
        started: false,
        reason: "Callbreak needs exactly four connected, ready players to deal.",
        events: [],
      };
    }

    const retryVoidedDeal = state.phase === "DEAL_VOID";

    // A finished match (or the very first deal) starts a fresh match.
    const startingNewMatch =
      state.phase === "WAITING" || state.phase === "MATCH_COMPLETE" || state.matchNumber === 0 || state.dealNumber === 0;
    if (startingNewMatch) {
      state.matchNumber += 1;
      state.matchDeal = 0;
      state.matchWinnerIds = null;
      for (const p of state.players) {
        p.scoreTenths = 0;
        p.lastDealTenths = 0;
      }
    }

    // Rotate the dealer clockwise among the four seats.
    const ordered = this.playersBySeat();
    let dealer: CallbreakPlayerState;
    if (retryVoidedDeal && state.dealerId) {
      dealer = eligible.find((p) => p.id === state.dealerId) ?? eligible[0]!;
    } else if (state.dealNumber === 0 || !state.dealerId) {
      dealer = eligible[0]!;
    } else {
      const prevSeat = ordered.find((p) => p.id === state.dealerId)?.seat;
      if (prevSeat === undefined) dealer = eligible[0]!;
      else dealer = eligible.find((p) => p.seat > prevSeat) ?? eligible[0]!;
    }
    const dealerIdx = ordered.findIndex((p) => p.id === dealer.id);
    const dealOrder: CallbreakPlayerState[] = [];
    for (let step = 1; step <= ordered.length; step++) {
      const cand = ordered[(dealerIdx + step) % ordered.length]!;
      if (eligible.some((e) => e.id === cand.id)) dealOrder.push(cand);
    }
    if (dealOrder.length !== CALLBREAK_LIMITS.players) {
      return { state: before, started: false, reason: "Callbreak needs exactly four ready players.", events: [] };
    }
    const firstId = dealOrder[0]!.id;

    const deck = shuffleDeck(createDeck(), this.randomInt);
    state.deck = deck.map(cloneCard);
    state.deckOrder = deck.map(cloneCard);
    if (!retryVoidedDeal) state.matchDeal += 1;
    state.dealNumber += 1;
    state.dealId = `${state.roomCode}-C${String(state.dealNumber).padStart(4, "0")}`;
    state.phase = "BIDDING";
    state.dealerId = dealer.id;
    state.currentPlayerId = firstId;
    state.actingPlayerId = firstId;
    state.actionDeadline = now + state.settings.turnSeconds * 1000;
    state.trickNumber = 0;
    state.currentTrick = [];
    state.ledSuit = null;
    state.lastTrick = null;
    state.turnSeq += 1;
    state.actionSeq = 0;
    state.lastAction = null;
    state.actions = [];
    state.roundResult = null;
    state.matchWinnerIds = null;
    state.completedAt = null;
    state.startedAt = now;

    for (const p of state.players) {
      p.forfeited = false;
      p.inDeal = eligible.some((e) => e.id === p.id);
      p.hand = [];
      p.bid = null;
      p.tricksWon = 0;
      p.lastDealTenths = 0;
    }
    for (let round = 0; round < CALLBREAK_LIMITS.handSize; round++) {
      for (const p of dealOrder) {
        const card = state.deck.pop();
        if (!card) throw new Error("Callbreak deck exhausted during deal");
        p.hand.push(card);
      }
    }
    assertCallbreakInventory(state);
    const after = this.getState();
    return { state: after, started: true, events: describeCallbreakProgress(before, after) };
  }

  /* ------------------------------------------------------------------ */
  /* Action parsing / validation                                         */
  /* ------------------------------------------------------------------ */

  private parseAction(raw: unknown): CallbreakAction & { card?: Card } {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      throw new IllegalActionError("INVALID_ACTION", "Malformed action");
    }
    const r = raw as Record<string, unknown>;
    if (typeof r.dealId !== "string" || !r.dealId) {
      throw new IllegalActionError("INVALID_ACTION", "Action is missing its deal id");
    }
    if (r.type !== "bid" && r.type !== "play") {
      throw new IllegalActionError("INVALID_ACTION", `Unknown action type "${String(r.type)}"`);
    }
    if (r.type === "bid") {
      return { dealId: r.dealId, type: "bid", bid: r.bid as number | undefined };
    }
    const card = parseCallbreakCard(r.card) ?? undefined;
    return { dealId: r.dealId, type: "play", card };
  }

  private requireActor(playerId: string): CallbreakPlayerState {
    const s = this.state;
    if (!this.isRoundActiveState()) {
      throw new IllegalActionError("ROUND_NOT_ACTIVE", "No Callbreak deal is accepting actions right now", playerId);
    }
    const p = s.players.find((x) => x.id === playerId);
    if (!p) throw new IllegalActionError("PLAYER_NOT_FOUND", "Player is not seated at this table", playerId);
    if (!p.inDeal) throw new IllegalActionError("NOT_IN_DEAL", "You are not in this deal", playerId);
    if (p.forfeited) throw new IllegalActionError("NOT_IN_DEAL", "You have forfeited this deal", playerId);
    if (s.actingPlayerId !== playerId) {
      throw new IllegalActionError("NOT_YOUR_TURN", "It is not your turn", playerId);
    }
    return p;
  }

  private validateOn(playerId: string, action: CallbreakAction & { card?: Card }, _now: number): void {
    const s = this.state;
    const fail = (code: ActionErrorCode, message: string): never => {
      throw new IllegalActionError(code, message, playerId);
    };
    if (action.dealId !== s.dealId) fail("STALE_ROUND", "This action refers to an older deal");
    const p = this.requireActor(playerId);
    if (s.phase === "BIDDING") {
      if (action.type !== "bid") fail("CANNOT_BID", "Bids come before any cards are played");
      if (p.bid !== null) fail("ALREADY_BID", "You have already bid this deal");
      const bid = action.bid;
      if (typeof bid !== "number" || !Number.isInteger(bid) || bid < 1 || bid > 13) {
        fail("INVALID_BID", "Bid a whole number of tricks from 1 to 13");
      }
      return;
    }
    if (s.phase === "PLAYING") {
      if (action.type !== "play") fail("CANNOT_BID", "Bidding is closed — play a card");
      if (!action.card) fail("ILLEGAL_CARD", "Choose a card from your hand to play");
      const card = action.card!;
      if (!p.hand.some((c) => c.rank === card.rank && c.suit === card.suit)) {
        fail("CARD_NOT_IN_HAND", "That card is not in your hand");
      }
      if (s.ledSuit && s.currentTrick.length > 0) {
        const hasLed = p.hand.some((c) => c.suit === s.ledSuit);
        if (hasLed && card.suit !== s.ledSuit) {
          fail("MUST_FOLLOW_SUIT", `You must follow ${SUIT_SYMBOL[s.ledSuit]} while you hold it`);
        }
      }
      return;
    }
    fail("ROUND_NOT_ACTIVE", "No deal is accepting actions right now");
  }

  validateAction(playerId: string, rawAction: unknown, now: number): CallbreakAction {
    const parsed = this.parseAction(rawAction);
    const probe = CallbreakEngine.fromState(this.state);
    probe.validateOn(playerId, parsed, now);
    const out: CallbreakAction = { dealId: parsed.dealId, type: parsed.type };
    if (parsed.type === "bid") out.bid = parsed.bid;
    if (parsed.type === "play" && parsed.card) out.card = parsed.card;
    return out;
  }

  applyAction(playerId: string, rawAction: unknown, now: number): CallbreakState {
    const action = this.parseAction(rawAction);
    this.validateOn(playerId, action, now);
    const p = this.state.players.find((x) => x.id === playerId)!;
    if (action.type === "bid") {
      this.performBid(p, action.bid!, now, "bid");
    } else {
      this.performPlay(p, action.card!, now, "play");
    }
    assertCallbreakInventory(this.state);
    return this.getState();
  }

  /* ------------------------------------------------------------------ */
  /* Action implementations                                              */
  /* ------------------------------------------------------------------ */

  private recordAction(
    s: CallbreakState,
    input: {
      playerId: string;
      type: CallbreakActionRecord["type"];
      bid?: number | null;
      card?: Card | null;
      trickNumber: number;
      timestamp: number;
    },
  ): CallbreakActionRecord {
    const record: CallbreakActionRecord = {
      seq: s.actionSeq + 1,
      dealId: s.dealId ?? "",
      playerId: input.playerId,
      type: input.type,
      bid: input.bid ?? null,
      card: input.card ? cloneCard(input.card) : null,
      trickNumber: input.trickNumber,
      timestamp: input.timestamp,
    };
    s.actionSeq += 1;
    s.lastAction = record;
    s.actions.push(record);
    return record;
  }

  private performBid(p: CallbreakPlayerState, bid: number, now: number, recordType: "bid" | "timeout" | "auto"): void {
    const s = this.state;
    if (s.phase !== "BIDDING") return;
    p.bid = bid;
    this.recordAction(s, {
      playerId: p.id,
      type: recordType,
      bid,
      card: null,
      trickNumber: 0,
      timestamp: now,
    });
    // Find the next player in turn order who still has to bid.
    const order = this.dealOrder();
    const idx = order.findIndex((x) => x.id === p.id);
    let nextBidder: CallbreakPlayerState | null = null;
    for (let step = 1; step < order.length; step++) {
      const cand = order[(idx + step) % order.length]!;
      if (cand.bid === null) {
        nextBidder = cand;
        break;
      }
    }
    if (nextBidder) {
      s.currentPlayerId = nextBidder.id;
      s.actingPlayerId = nextBidder.id;
      s.actionDeadline = now + s.settings.turnSeconds * 1000;
      s.turnSeq += 1;
    } else {
      // Bidding complete: play starts left of the dealer.
      const first = this.firstActorAfterDealer();
      s.phase = "PLAYING";
      s.currentPlayerId = first.id;
      s.actingPlayerId = first.id;
      s.actionDeadline = now + s.settings.turnSeconds * 1000;
      s.turnSeq += 1;
    }
    this.driveForfeitAuto(now);
  }

  private performPlay(p: CallbreakPlayerState, card: Card, now: number, recordType: "play" | "timeout" | "auto"): void {
    const s = this.state;
    if (s.phase !== "PLAYING") return;
    const idx = p.hand.findIndex((c) => c.rank === card.rank && c.suit === card.suit);
    if (idx < 0) return;
    const [played] = p.hand.splice(idx, 1);
    if (!played) return;
    const trickNo = s.trickNumber + 1;
    if (s.currentTrick.length === 0) s.ledSuit = played.suit;
    s.currentTrick.push({ playerId: p.id, card: played });
    this.recordAction(s, {
      playerId: p.id,
      type: recordType,
      bid: null,
      card: played,
      trickNumber: trickNo,
      timestamp: now,
    });

    if (s.currentTrick.length >= CALLBREAK_LIMITS.players) {
      const ledSuit = s.ledSuit ?? s.currentTrick[0]!.card.suit;
      const winnerId = callbreakTrickWinner(s.currentTrick, ledSuit);
      const winner = s.players.find((x) => x.id === winnerId)!;
      winner.tricksWon += 1;
      s.lastTrick = {
        trickNumber: trickNo,
        ledSuit,
        plays: cloneTrickPlays(s.currentTrick),
        winnerId,
      };
      s.trickNumber += 1;
      s.currentTrick = [];
      s.ledSuit = null;
      if (s.trickNumber >= CALLBREAK_LIMITS.tricksPerDeal) {
        this.completeDeal(now);
        return;
      }
      s.currentPlayerId = winnerId;
      s.actingPlayerId = winnerId;
      s.actionDeadline = now + s.settings.turnSeconds * 1000;
      s.turnSeq += 1;
      this.driveForfeitAuto(now);
      return;
    }

    const next = this.nextInDealAfter(p.id);
    if (!next) {
      this.completeDeal(now);
      return;
    }
    s.currentPlayerId = next.id;
    s.actingPlayerId = next.id;
    s.actionDeadline = now + s.settings.turnSeconds * 1000;
    s.turnSeq += 1;
    this.driveForfeitAuto(now);
  }

  /** House auto-actions for forfeited players so every deal reaches all 13 tricks. */
  private driveForfeitAuto(now: number): void {
    const s = this.state;
    let guard = 0;
    while (this.isRoundActiveState() && guard++ < 200) {
      const actorId = s.actingPlayerId;
      const actor = actorId ? s.players.find((p) => p.id === actorId) : null;
      if (!actor || !actor.forfeited) return;
      if (s.phase === "BIDDING") {
        if (actor.bid !== null) return;
        this.performBid(actor, 1, now, "auto");
      } else {
        const card = this.lowestLegalCard(actor);
        if (!card) return;
        this.performPlay(actor, card, now, "auto");
      }
    }
  }

  private completeDeal(now: number): void {
    const s = this.state;
    const order = this.dealOrder();
    const bidMap: Record<string, number | null> = {};
    const tricksMap: Record<string, number> = {};
    const dealTenths: Record<string, number> = {};
    const scoresTenths: Record<string, number> = {};
    const dealScores: Record<string, number> = {};
    const scores: Record<string, number> = {};
    for (const p of order) {
      const bid = p.bid ?? 1;
      p.bid = bid;
      const tenths = callbreakDealScoreTenths(bid, p.tricksWon);
      p.lastDealTenths = tenths;
      p.scoreTenths += tenths;
      bidMap[p.id] = bid;
      tricksMap[p.id] = p.tricksWon;
      dealTenths[p.id] = tenths;
      scoresTenths[p.id] = p.scoreTenths;
      dealScores[p.id] = tenths / 10;
      scores[p.id] = p.scoreTenths / 10;
    }
    const maxDeal = Math.max(...order.map((p) => p.lastDealTenths));
    const dealWinnerIds = order.filter((p) => p.lastDealTenths === maxDeal).map((p) => p.id);
    const maxScore = Math.max(...order.map((p) => p.scoreTenths));
    const leadersIds = order.filter((p) => p.scoreTenths === maxScore).map((p) => p.id);
    const matchComplete = s.matchDeal >= s.settings.deals;
    const matchWinnerIds = matchComplete ? leadersIds.slice() : null;
    s.phase = matchComplete ? "MATCH_COMPLETE" : "DEAL_COMPLETE";
    s.matchWinnerIds = matchWinnerIds;
    s.currentPlayerId = null;
    s.actingPlayerId = null;
    s.actionDeadline = null;
    s.completedAt = now;
    s.roundResult = {
      dealId: s.dealId ?? `${s.roomCode}-C${String(s.dealNumber).padStart(4, "0")}`,
      dealNumber: s.dealNumber,
      matchNumber: s.matchNumber,
      matchDeal: s.matchDeal,
      dealsTotal: s.settings.deals,
      bids: bidMap,
      tricks: tricksMap,
      dealScores,
      dealScoresTenths: dealTenths,
      scores,
      scoresTenths,
      dealWinnerIds,
      leadersIds,
      matchComplete,
      matchWinnerIds,
      forfeitedIds: order.filter((p) => p.forfeited || p.sittingOut).map((p) => p.id),
      completedAt: now,
    };
  }

  /* ------------------------------------------------------------------ */
  /* Forfeit / timeout                                                   */
  /* ------------------------------------------------------------------ */

  forceFold(playerId: string, now: number): CallbreakForceOutcome {
    const before = cloneState(this.state);
    const s = this.state;
    const p = s.players.find((x) => x.id === playerId);
    if (!p) return { state: this.getState(), changed: false, events: [] };
    if (!this.isRoundActiveState()) {
      const changed = !p.sittingOut;
      p.sittingOut = true;
      return {
        state: this.getState(),
        changed,
        events: changed ? describeCallbreakProgress(before, this.getState()) : [],
      };
    }
    if (p.forfeited) {
      p.sittingOut = true;
      return { state: this.getState(), changed: false, events: [] };
    }

    p.forfeited = true;
    p.sittingOut = true;
    for (const player of s.players) {
      player.inDeal = false;
      player.hand = [];
      player.bid = null;
      player.tricksWon = 0;
      player.lastDealTenths = 0;
    }
    s.deck = createDeck();
    s.deckOrder = [];
    s.phase = "DEAL_VOID";
    s.currentPlayerId = null;
    s.actingPlayerId = null;
    s.actionDeadline = null;
    s.trickNumber = 0;
    s.currentTrick = [];
    s.ledSuit = null;
    s.lastTrick = null;
    s.actions = [];
    s.lastAction = null;
    s.actionSeq = 0;
    s.roundResult = null;
    s.matchWinnerIds = null;
    s.completedAt = now;
    assertCallbreakInventory(s);

    return {
      state: this.getState(),
      changed: true,
      events: [{
        kind: "system",
        text: `${p.name} left during deal ${s.matchDeal} of match ${s.matchNumber}. The deal was voided; no points were awarded. The host can deal again when four players are ready.`,
      }],
    };
  }

  applyTimeout(now: number): CallbreakTimeoutOutcome {
    const before = cloneState(this.state);
    const s = this.state;
    if (!this.isRoundActiveState() || !s.actingPlayerId) {
      return { state: this.getState(), playerId: "", events: [], autoAction: "", autoAmount: 0 };
    }
    const playerId = s.actingPlayerId;
    const p = s.players.find((x) => x.id === playerId);
    if (!p) return { state: this.getState(), playerId: "", events: [], autoAction: "", autoAmount: 0 };
    let autoAction = "";
    let autoAmount = 0;
    if (s.phase === "BIDDING") {
      this.performBid(p, 1, now, "timeout");
      autoAction = "bid";
      autoAmount = 1;
    } else {
      const card = this.lowestLegalCard(p);
      this.performPlay(p, card, now, "timeout");
      autoAction = "play";
      autoAmount = 0;
    }
    assertCallbreakInventory(s);
    const after = this.getState();
    return {
      state: after,
      playerId,
      events: describeCallbreakProgress(before, after),
      autoAction,
      autoAmount,
    };
  }

  /* ------------------------------------------------------------------ */
  /* Personalized view                                                   */
  /* ------------------------------------------------------------------ */

  private trickNumberForView(): number {
    const s = this.state;
    if (s.phase === "BIDDING") return 0;
    if (s.phase === "PLAYING") return s.trickNumber + 1;
    return s.trickNumber;
  }

  getView(viewerId: string): CallbreakPublicState {
    const s = this.state;
    const actingId = this.getActingPlayerId();
    const ordered = this.playersBySeat();
    const viewer = ordered.find((p) => p.id === viewerId) ?? null;

    const players: CallbreakPublicPlayer[] = ordered.map((p) => ({
      id: p.id,
      name: p.name,
      seat: p.seat,
      connected: p.connected,
      isHost: p.isHost,
      sittingOut: p.sittingOut,
      forfeited: p.forfeited,
      inDeal: p.inDeal,
      cardCount: p.hand.length,
      bid: p.bid,
      tricksWon: p.tricksWon,
      score: p.scoreTenths / 10,
      scoreTenths: p.scoreTenths,
      lastDealScore: p.lastDealTenths / 10,
      isDealer: s.dealerId === p.id,
      isActing: actingId === p.id,
    }));

    const viewerInDeal = !!viewer && viewer.inDeal;
    const canBid =
      s.phase === "BIDDING" && !!viewer && viewerInDeal && !viewer.forfeited && actingId === viewerId;
    const canPlay =
      s.phase === "PLAYING" && !!viewer && viewerInDeal && !viewer.forfeited && actingId === viewerId;
    const legal = canPlay && viewer ? this.legalCardsFor(viewer) : [];
    const yourHand = viewer && viewerInDeal ? cloneCards(viewer.hand) : [];
    const mustFollowSuit: Suit | null =
      s.phase === "PLAYING" && s.ledSuit && viewer && viewer.hand.some((c) => c.suit === s.ledSuit)
        ? s.ledSuit
        : null;

    return {
      roomCode: s.roomCode,
      gameType: "callbreak",
      dealId: s.dealId,
      dealNumber: s.dealNumber,
      matchNumber: s.matchNumber,
      matchDeal: s.matchDeal,
      phase: s.phase,
      settings: { ...s.settings },
      players,
      yourId: viewerId,
      yourHand,
      yourBid: viewer?.bid ?? null,
      dealerId: s.dealerId,
      currentPlayerId: s.currentPlayerId,
      actingPlayerId: actingId,
      actionDeadline: this.isRoundActiveState() ? s.actionDeadline : null,
      trickNumber: this.trickNumberForView(),
      currentTrick: cloneTrickPlays(s.currentTrick),
      ledSuit: s.ledSuit,
      mustFollowSuit,
      lastTrick: cloneTrick(s.lastTrick),
      canBid,
      canPlay,
      legalCardKeys: legal.map(callbreakCardKey),
      roundResult: cloneResult(s.roundResult),
      matchWinnerIds: s.matchWinnerIds ? [...s.matchWinnerIds] : null,
      lastAction: s.lastAction ? cloneRecord(s.lastAction) : null,
      actions: s.actions.map(cloneRecord),
      startedAt: s.startedAt,
    };
  }
}

/* ------------------------------------------------------------------ */
/* Human-readable dealer/system announcements                          */
/* ------------------------------------------------------------------ */

function nameOf(state: CallbreakState, id: string | null | undefined): string {
  if (!id) return "Player";
  return state.players.find((p) => p.id === id)?.name ?? "Player";
}

export function describeCallbreakProgress(before: CallbreakState, after: CallbreakState): GameEvent[] {
  const events: GameEvent[] = [];

  if (after.dealId && after.dealNumber > before.dealNumber) {
    if (after.matchNumber > before.matchNumber) {
      events.push({
        kind: "dealer",
        text: `Callbreak match #${after.matchNumber} begins — ${after.settings.deals} deal${after.settings.deals === 1 ? "" : "s"}, spades are permanent trump.`,
      });
    }
    events.push({
      kind: "dealer",
      text: `Deal ${after.matchDeal} of ${after.settings.deals} — ${nameOf(after, after.dealerId)} deals. ${nameOf(after, after.currentPlayerId)} bids first.`,
    });
  }

  const last = after.lastAction;
  const changed =
    !!last &&
    last.dealId === after.dealId &&
    (!before.lastAction || last.seq > before.lastAction.seq || before.dealId !== after.dealId);
  if (changed && last) {
    const who = nameOf(after, last.playerId);
    switch (last.type) {
      case "bid":
        if (last.bid !== null) events.push({ kind: "dealer", text: `${who} bids ${last.bid}.` });
        break;
      case "play":
        // Individual card plays are intentionally quiet in chat; the table shows them live.
        break;
      case "timeout":
        events.push({ kind: "dealer", text: `${who} ran out of time — auto action applied.` });
        break;
      case "auto":
        events.push({ kind: "dealer", text: `${who} is forfeited — the house acts for them.` });
        break;
      case "forced":
        events.push({ kind: "dealer", text: `${who} forfeited the deal.` });
        break;
    }
  }

  const prevTricks = before.lastTrick?.trickNumber ?? 0;
  if (after.lastTrick && after.lastTrick.trickNumber > prevTricks) {
    // Only announce tricks for the current deal (not stale ones from before a reset).
    if (after.dealId && before.dealId === after.dealId) {
      events.push({
        kind: "dealer",
        text: `${nameOf(after, after.lastTrick.winnerId)} wins trick #${after.lastTrick.trickNumber}.`,
      });
    }
  }

  const newResult =
    after.roundResult &&
    after.roundResult.dealId === after.dealId &&
    (after.phase === "DEAL_COMPLETE" || after.phase === "MATCH_COMPLETE") &&
    before.roundResult?.dealId !== after.roundResult.dealId;
  if (newResult && after.roundResult) {
    const r = after.roundResult;
    const scoreLine = after.players
      .filter((p) => p.inDeal)
      .slice()
      .sort((a, b) => a.seat - b.seat)
      .map((p) => `${p.name} ${p.scoreTenths >= 0 ? "+" : ""}${(p.scoreTenths / 10).toFixed(1)}`)
      .join(", ");
    const dealTop = r.dealWinnerIds.map((id) => nameOf(after, id)).join(" & ");
    events.push({
      kind: "dealer",
      text: `Deal ${r.matchDeal} of ${r.dealsTotal} complete — ${dealTop} top${r.dealWinnerIds.length === 1 ? "s" : ""} the deal. Totals: ${scoreLine}.`,
    });
    if (r.matchComplete && r.matchWinnerIds) {
      const winners = r.matchWinnerIds.map((id) => nameOf(after, id)).join(" & ");
      const top = Math.max(...r.matchWinnerIds.map((id) => r.scoresTenths[id] ?? 0)) / 10;
      events.push({
        kind: "dealer",
        text: `Match complete — ${winners} wins with ${top.toFixed(1)}. The host can start a new match.`,
      });
    } else {
      events.push({ kind: "dealer", text: "The host can deal the next hand when everyone is ready." });
    }
  }

  return events;
}

// Keep cardToString referenced for type-level parity with shared deck helpers.
void cardToString;
