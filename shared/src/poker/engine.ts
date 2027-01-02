import type { Card, GameAction, PlayerState, Pot, RoomSettings, WinnerShare } from "../types";
import { createDeck, shuffleDeck, assertValidDeck, type RandomInt, secureRandomInt } from "../deck";
import { evaluateHoldem, pickWinners } from "../evaluator";
import {
  assertTransition,
  canTransition,
  isBettingPhase,
  nextStreet,
} from "./stateMachine";

export type ActionErrorCode =
  | "HAND_NOT_ACTIVE"
  | "STALE_HAND"
  | "NOT_YOUR_TURN"
  | "PLAYER_NOT_FOUND"
  | "INVALID_ACTION"
  | "INVALID_AMOUNT"
  | "CHECK_NOT_ALLOWED"
  | "CALL_NOT_ALLOWED"
  | "BET_NOT_ALLOWED"
  | "RAISE_NOT_ALLOWED"
  | "NO_CHIPS"
  | "CANNOT_START_HAND"
  // Generic / UNO action validation codes (same error class so the room layer
  // handles every game's rejected actions uniformly).
  | "ROUND_NOT_ACTIVE"
  | "STALE_ROUND"
  | "NOT_IN_ROUND"
  | "ILLEGAL_CARD"
  | "CARD_NOT_IN_HAND"
  | "INVALID_COLOR"
  | "NO_PENDING_WILD"
  | "NO_PENDING_UNO"
  | "UNO_ALREADY_CALLED"
  | "CANNOT_CHALLENGE_SELF"
  | "ALREADY_DREW"
  | "CANNOT_PASS"
  | "CANNOT_DRAW"
  | "CANNOT_CALL_UNO"
  // Teen Patti / Callbreak validation codes.
  | "NOT_ENOUGH_CHIPS"
  | "ALREADY_SEEN"
  | "CANNOT_RAISE"
  | "RAISE_LIMIT"
  | "CANNOT_SEE"
  | "CANNOT_SIDESHOW"
  | "SIDESHOW_PENDING"
  | "CANNOT_SIDESHOW_RESPONSE"
  | "CANNOT_SHOW"
  | "INVALID_BID"
  | "ALREADY_BID"
  | "CANNOT_BID"
  | "CANNOT_PLAY"
  | "MUST_FOLLOW_SUIT"
  | "NOT_IN_DEAL";

export class IllegalActionError extends Error {
  readonly code: ActionErrorCode;
  readonly playerId: string | null;
  constructor(code: ActionErrorCode, message: string, playerId: string | null = null) {
    super(message);
    this.name = "IllegalActionError";
    this.code = code;
    this.playerId = playerId;
  }
}

export class IllegalStartError extends Error {
  readonly code = "CANNOT_START_HAND";
  constructor(message: string) {
    super(message);
    this.name = "IllegalStartError";
  }
}

export interface EngineSeat {
  id: string;
  name: string;
  seat: number;
  chips: number;
  isHost?: boolean;
  connected?: boolean;
  sittingOut?: boolean;
}

export interface EngineConfig {
  roomCode: string;
  settings: RoomSettings;
  players: EngineSeat[];
  rng?: RandomInt;
}

export interface ChipConservationResult {
  ok: boolean;
  expected: number;
  actual: number;
  difference: number;
  detail: string;
}

/**
 * Pure, server-authoritative No-Limit Texas Hold'em engine.
 *
 * One instance owns a table across hands. It has no I/O, no timers and no
 * randomness beyond the injected CSPRNG, so the exact same code drives the
 * live server, the Jest suites and the bot simulation harness.
 */
export class PokerEngine {
  private state: import("../types").TableState;
  private readonly randomInt: RandomInt;

  constructor(config: EngineConfig) {
    this.randomInt = config.rng ?? secureRandomInt;
    const players: PlayerState[] = config.players
      .slice()
      .sort((a, b) => a.seat - b.seat)
      .map((p) => this.freshPlayer(p));
    this.state = {
      roomCode: config.roomCode,
      gameType: "holdem",
      handId: null,
      handNumber: 0,
      phase: "WAITING",
      deck: [],
      deckOrder: [],
      board: [],
      players,
      dealerId: null,
      smallBlindId: null,
      bigBlindId: null,
      currentBet: 0,
      lastRaiseSize: config.settings.bigBlind,
      actingPlayerId: null,
      actionDeadline: null,
      turnSeq: 0,
      actionSeq: 0,
      pot: 0,
      pots: [],
      winners: [],
      showdown: null,
      lastAction: null,
      actions: [],
      settings: { ...config.settings },
      startedAt: 0,
      completedAt: null,
    };
  }

  private freshPlayer(input: EngineSeat): PlayerState {
    return {
      id: input.id,
      name: input.name,
      seat: input.seat,
      chips: input.chips,
      holeCards: [],
      folded: false,
      allIn: false,
      sittingOut: input.sittingOut ?? false,
      connected: input.connected ?? true,
      isHost: input.isHost ?? false,
      currentBet: 0,
      totalCommitted: 0,
      hasActed: false,
      raiseRights: true,
      revealed: false,
      winnings: 0,
    };
  }

  /** Rehydrate an engine from a persisted snapshot (Redis / tests). */
  static fromState(state: import("../types").TableState, rng?: RandomInt): PokerEngine {
    const snapshot = structuredClone(state);
    const engine = new PokerEngine({
      roomCode: snapshot.roomCode,
      settings: snapshot.settings,
      players: [],
      rng,
    });
    engine.state = snapshot;
    return engine;
  }

  /** Deep copy safe to persist or hand to callers. */
  getState(): import("../types").TableState {
    return structuredClone(this.state);
  }

  get phase() {
    return this.state.phase;
  }

  get handId() {
    return this.state.handId;
  }

  get settings() {
    return { ...this.state.settings };
  }

  isHandActive(): boolean {
    return isBettingPhase(this.state.phase);
  }

  isHandComplete(): boolean {
    return this.state.phase === "HAND_COMPLETE" || this.state.phase === "WAITING";
  }

  getPlayer(playerId: string): PlayerState | undefined {
    return this.state.players.find((p) => p.id === playerId);
  }

  getPlayers(): PlayerState[] {
    return this.state.players;
  }

  /* ------------------------------------------------------------------ */
  /* Seating / between-hand management                                   */
  /* ------------------------------------------------------------------ */

  /**
   * Mark a player as sitting out. The flag only takes effect from the next
   * hand; if the player still has a live hand, the engine auto-acts for them
   * when action reaches them (check when free, fold when facing a bet).
   * Callers should invoke `autoActSittingOut` if it may be their turn now.
   */
  setSittingOut(playerId: string, sittingOut: boolean): void {
    const player = this.requirePlayer(playerId);
    player.sittingOut = sittingOut;
  }

  /**
   * Resolve any turns currently owed by sitting-out players: auto-fold when
   * facing a wager, auto-check when nothing is owed. Safe to call anytime.
   */
  autoActSittingOut(now: number): void {
    const { state } = this;
    if (!isBettingPhase(state.phase)) return;
    if (!state.actingPlayerId) return;
    const actor = state.players.find((p) => p.id === state.actingPlayerId);
    if (!actor || !actor.sittingOut) return;
    const toCall = this.toCallFor(actor);
    this.perform(actor, toCall === 0 ? "check" : "fold", undefined, now, "auto");
  }
  /**
   * Add a player (or refresh profile fields of an existing one). Only legal
   * while no hand is in progress — mid-hand joiners become spectators and
   * are promoted between hands by the room service.
   */
  upsertPlayer(input: EngineSeat): void {
    if (!this.isHandComplete()) {
      throw new IllegalStartError("Players cannot be seated during an active hand");
    }
    const existing = this.state.players.find((p) => p.id === input.id);
    if (existing) {
      existing.name = input.name;
      existing.seat = input.seat;
      existing.isHost = input.isHost ?? existing.isHost;
      existing.connected = input.connected ?? existing.connected;
      existing.sittingOut = input.sittingOut ?? existing.sittingOut;
      // Chips are authoritative in the engine and are never overwritten here.
      return;
    }
    if (this.state.players.some((p) => p.seat === input.seat)) {
      throw new IllegalStartError(`Seat ${input.seat} is already occupied`);
    }
    this.state.players.push(this.freshPlayer(input));
    this.state.players.sort((a, b) => a.seat - b.seat);
  }

  removePlayer(playerId: string): void {
    if (!this.isHandComplete()) {
      throw new IllegalStartError("Players cannot be removed during an active hand");
    }
    this.state.players = this.state.players.filter((p) => p.id !== playerId);
  }

  /**
   * Apply new table settings. Only legal between hands. Before the first hand
   * has been dealt (`resetStacks`) every seated player's stack is reset to the
   * new buy-in; afterwards existing stacks are kept.
   */
  updateSettings(settings: RoomSettings, resetStacks: boolean): void {
    if (!this.isHandComplete()) {
      throw new IllegalStartError("Settings cannot change during an active hand");
    }
    this.state.settings = { ...settings };
    if (resetStacks) {
      for (const p of this.state.players) {
        p.chips = settings.buyIn;
        p.allIn = false;
      }
    }
  }

  /** Between hands, give a busted player a fresh buy-in stack. */
  topUpChips(playerId: string, chips: number): void {
    if (!this.isHandComplete()) {
      throw new IllegalStartError("Chips cannot be topped up during an active hand");
    }
    if (!Number.isInteger(chips) || chips <= 0) throw new Error("topUpChips: chips must be a positive integer");
    const player = this.requirePlayer(playerId);
    if (player.chips === 0) {
      player.chips = chips;
      player.allIn = false;
    }
  }

  setConnected(playerId: string, connected: boolean): void {
    const player = this.state.players.find((p) => p.id === playerId);
    if (player) player.connected = connected;
  }

  setHost(playerId: string, isHost: boolean): void {
    for (const p of this.state.players) p.isHost = p.id === playerId ? isHost : false;
  }

  private requirePlayer(playerId: string): PlayerState {
    const player = this.state.players.find((p) => p.id === playerId);
    if (!player) throw new IllegalActionError("PLAYER_NOT_FOUND", "Player is not seated at this table", playerId);
    return player;
  }

  /* ------------------------------------------------------------------ */
  /* Hand start                                                          */
  /* ------------------------------------------------------------------ */

  private eligibleToDeal(): PlayerState[] {
    return this.state.players.filter((p) => p.chips > 0 && !p.sittingOut && p.connected);
  }

  /**
   * Start the next hand. Returns false when fewer than two funded, connected
   * players are available (the table waits). `forcedDeck` exists only for
   * deterministic audit replay.
   */
  startHand(now: number, opts?: { forcedDeck?: readonly Card[]; forcedDealerId?: string; forcedHandNumber?: number }): boolean {
    const { state } = this;
    if (!this.isHandComplete()) {
      throw new IllegalStartError(`Cannot start a hand during phase ${state.phase}`);
    }
    const eligible = this.eligibleToDeal();
    if (eligible.length < 2) {
      state.actingPlayerId = null;
      state.actionDeadline = null;
      if (state.phase === "HAND_COMPLETE") {
        assertTransition(state.phase, "WAITING");
        state.phase = "WAITING";
      }
      return false;
    }

    // Rotate the dealer button clockwise among eligible players.
    const previousDealerSeat = state.dealerId
      ? state.players.find((p) => p.id === state.dealerId)?.seat
      : undefined;
    let dealer: PlayerState;
    const forcedDealer = opts?.forcedDealerId ? eligible.find((p) => p.id === opts.forcedDealerId) : undefined;
    if (forcedDealer) {
      // Deterministic audit replay pins the button to the recorded dealer.
      dealer = forcedDealer;
    } else if (previousDealerSeat === undefined) {
      dealer = eligible[0]!;
    } else {
      dealer = this.nextEligibleAfterSeat(eligible, previousDealerSeat, true) ?? eligible[0]!;
    }

    const headsup = eligible.length === 2;
    const smallBlind = headsup ? dealer : this.nextEligibleAfterSeat(eligible, dealer.seat, true)!;
    const bigBlind = this.nextEligibleAfterSeat(eligible, smallBlind.seat, true)!;

    // Reset per-hand fields.
    for (const p of state.players) {
      p.holeCards = [];
      p.folded = !eligible.includes(p);
      p.allIn = false;
      p.currentBet = 0;
      p.totalCommitted = 0;
      p.hasActed = false;
      p.raiseRights = true;
      p.revealed = false;
      p.winnings = 0;
    }

    // Fresh shuffle & deal.
    const deck = opts?.forcedDeck
      ? opts.forcedDeck.map((c) => ({ ...c }))
      : shuffleDeck(createDeck(), this.randomInt);
    assertValidDeck(deck);
    state.deck = deck.slice();
    state.deckOrder = deck.slice();
    state.pot = 0;
    state.board = [];
    state.pots = [];
    state.winners = [];
    state.showdown = null;
    state.lastAction = null;
    state.actions = [];
    if (opts?.forcedHandNumber !== undefined) state.handNumber = Math.max(0, opts.forcedHandNumber - 1);
    state.handNumber += 1;
    state.handId = `${state.roomCode}-H${String(state.handNumber).padStart(4, "0")}`;
    state.dealerId = dealer.id;
    state.smallBlindId = smallBlind.id;
    state.bigBlindId = bigBlind.id;
    state.currentBet = 0;
    state.lastRaiseSize = state.settings.bigBlind;
    state.actionSeq = 0;
    state.startedAt = now;
    state.completedAt = null;

    assertTransition(state.phase, "PREFLOP");
    state.phase = "PREFLOP";

    // Two cards each, starting left of the dealer, one at a time.
    const dealOrder: PlayerState[] = [];
    let cursor: PlayerState = dealer;
    for (let i = 0; i < eligible.length; i++) {
      cursor = this.nextEligibleAfterSeat(eligible, cursor.seat, true)!;
      dealOrder.push(cursor);
    }
    for (let round = 0; round < 2; round++) {
      for (const p of dealOrder) {
        p.holeCards.push(this.draw());
      }
    }

    // Post blinds (a short stack posts all-in for less).
    this.commitChips(smallBlind, Math.min(state.settings.smallBlind, smallBlind.chips));
    this.commitChips(bigBlind, Math.min(state.settings.bigBlind, bigBlind.chips));
    // The bring-in is the full big blind even if the BB is all-in for less.
    state.currentBet = state.settings.bigBlind;
    smallBlind.hasActed = false;
    bigBlind.hasActed = false;
    smallBlind.raiseRights = true;
    bigBlind.raiseRights = true;

    this.progress(now, bigBlind.id);
    return true;
  }

  private draw(): Card {
    const card = this.state.deck.shift();
    if (!card) throw new Error("Deck exhausted unexpectedly");
    return card;
  }

  private burn(): void {
    this.draw();
  }

  private commitChips(player: PlayerState, amount: number): number {
    if (amount <= 0) return 0;
    const pay = Math.min(amount, player.chips);
    player.chips -= pay;
    player.currentBet += pay;
    player.totalCommitted += pay;
    if (player.chips === 0) player.allIn = true;
    this.state.pot += pay;
    return pay;
  }

  private nextEligibleAfterSeat(
    eligible: readonly PlayerState[],
    seat: number,
    strict: boolean,
  ): PlayerState | null {
    const sorted = eligible.slice().sort((a, b) => a.seat - b.seat);
    for (const p of sorted) {
      if (strict ? p.seat > seat : p.seat >= seat) return p;
    }
    return sorted[0] ?? null;
  }

  private nextDealtAfterSeat(seat: number, predicate: (p: PlayerState) => boolean): PlayerState | null {
    const sorted = this.dealtPlayers()
      .filter(predicate)
      .sort((a, b) => a.seat - b.seat);
    for (const p of sorted) {
      if (p.seat > seat) return p;
    }
    return sorted[0] ?? null;
  }

  private dealtPlayers(): PlayerState[] {
    return this.state.players.filter((p) => p.holeCards.length === 2);
  }

  nonFoldedPlayers(): PlayerState[] {
    return this.dealtPlayers().filter((p) => !p.folded);
  }

  /* ------------------------------------------------------------------ */
  /* Betting maths                                                       */
  /* ------------------------------------------------------------------ */

  toCallFor(player: PlayerState): number {
    return Math.max(0, this.state.currentBet - player.currentBet);
  }

  private activeNonAllIn(): PlayerState[] {
    return this.nonFoldedPlayers().filter((p) => !p.allIn);
  }

  private needsToAct(player: PlayerState): boolean {
    if (player.folded || player.allIn || player.holeCards.length !== 2) return false;
    const active = this.activeNonAllIn();
    // With at most one player still holding chips, there is nobody to bet
    // against; they only need to act if they still owe a call.
    if (active.length <= 1) return player.currentBet < this.state.currentBet;
    return !player.hasActed || player.currentBet < this.state.currentBet;
  }

  private isRoundComplete(): boolean {
    const active = this.activeNonAllIn();
    if (active.length === 0) return true;
    return active.every((p) => !this.needsToAct(p));
  }

  /**
   * Legal actions for the player whose turn it is. This is a UX convenience;
   * applyAction re-validates everything independently.
   */
  getLegalActions(playerId: string): import("../types").LegalAction[] {
    return legalActionsForState(this.state, playerId);
  }

  /** Raise/bet slider bounds for the acting player, or null when they cannot raise. */
  getRaiseBounds(playerId: string): import("../types").RaiseBounds | null {
    return raiseBoundsForState(this.state, playerId);
  }

  /* ------------------------------------------------------------------ */
  /* Actions                                                             */
  /* ------------------------------------------------------------------ */

  /**
   * Apply a player action. Throws IllegalActionError (without mutating state)
   * when the move is not legal. Every accepted action is appended to
   * `state.actions` with a timestamp for audit/replay.
   */
  applyAction(playerId: string, action: GameAction, now: number) {
    const { state } = this;
    if (!isBettingPhase(state.phase)) {
      throw new IllegalActionError("HAND_NOT_ACTIVE", "There is no hand accepting actions right now", playerId);
    }
    if (!action || typeof action !== "object") {
      throw new IllegalActionError("INVALID_ACTION", "Malformed action", playerId);
    }
    if (action.handId !== state.handId) {
      throw new IllegalActionError("STALE_HAND", "This action refers to an older hand", playerId);
    }
    if (state.actingPlayerId !== playerId) {
      throw new IllegalActionError("NOT_YOUR_TURN", "It is not your turn to act", playerId);
    }
    const p = this.requirePlayer(playerId);
    if (p.folded || p.allIn || p.chips <= 0) {
      throw new IllegalActionError("INVALID_ACTION", "Player cannot act (folded or all-in)", playerId);
    }
    return this.perform(p, action.type, action.amount, now, action.type);
  }

  /** Server-side timeout: auto-check when nothing is owed, otherwise auto-fold. */
  applyTimeout(now: number, expectedPlayerId?: string) {
    const { state } = this;
    if (!isBettingPhase(state.phase) || !state.actingPlayerId) {
      throw new IllegalActionError("HAND_NOT_ACTIVE", "No turn is awaiting a timeout decision");
    }
    if (expectedPlayerId && expectedPlayerId !== state.actingPlayerId) {
      throw new IllegalActionError("NOT_YOUR_TURN", "Timeout does not match the acting player", expectedPlayerId);
    }
    const p = this.requirePlayer(state.actingPlayerId);
    const toCall = this.toCallFor(p);
    return this.perform(p, toCall === 0 ? "check" : "fold", undefined, now, "timeout");
  }

  /** Fold a disconnected/removed player's hand without waiting for their turn. */
  forceFold(playerId: string, now: number) {
    const p = this.requirePlayer(playerId);
    p.sittingOut = true;
    if (!this.isHandActive()) return null;
    return this.foldForfeit(p, now, "forced");
  }

  private foldForfeit(player: PlayerState, now: number, recordType: "forced" | "auto") {
    if (player.folded || player.holeCards.length !== 2) return null;
    if (player.allIn) return null; // all-in players have no decision to forfeit
    const wasActing = this.state.actingPlayerId === player.id;
    player.folded = true;
    player.hasActed = true;
    this.recordAction(player, 0, now, recordType);
    if (wasActing) {
      this.progress(now, player.id);
    } else if (this.nonFoldedPlayers().length <= 1) {
      // Folding out of turn can end the hand; if it doesn't, the current
      // actor keeps their clock.
      this.progress(now, player.id);
    }
    return this.lastRecord();
  }

  private perform(
    p: PlayerState,
    type: GameAction["type"],
    amountInput: number | undefined,
    now: number,
    recordType: import("../types").ActionKind,
  ) {
    const { state } = this;
    const toCall = this.toCallFor(p);
    const maxTotal = p.currentBet + p.chips;
    let paid = 0;
    let actionLabel: import("../types").ActionKind = recordType;

    switch (type) {
      case "fold": {
        if (recordType === "timeout") actionLabel = "timeout";
        p.folded = true;
        p.hasActed = true;
        break;
      }
      case "check": {
        if (toCall > 0) {
          throw new IllegalActionError("CHECK_NOT_ALLOWED", `Cannot check: ${toCall} chips are owed`, p.id);
        }
        p.hasActed = true;
        break;
      }
      case "call": {
        if (toCall <= 0) {
          throw new IllegalActionError("CALL_NOT_ALLOWED", "Nothing to call — check instead", p.id);
        }
        paid = this.commitChips(p, Math.min(toCall, p.chips));
        p.hasActed = true;
        break;
      }
      case "bet": {
        if (state.currentBet > 0) {
          throw new IllegalActionError("BET_NOT_ALLOWED", "There is already a bet — raise instead", p.id);
        }
        const amount = this.validateAmount(amountInput, p);
        if (amount <= state.currentBet) {
          throw new IllegalActionError("INVALID_AMOUNT", "Bet must be greater than zero", p.id);
        }
        if (amount > maxTotal) {
          throw new IllegalActionError("INVALID_AMOUNT", `Bet exceeds your stack (max ${maxTotal})`, p.id);
        }
        const minBet = Math.min(state.settings.bigBlind, maxTotal);
        if (amount < minBet) {
          throw new IllegalActionError("INVALID_AMOUNT", `Minimum bet is ${minBet}`, p.id);
        }
        paid = this.applyRaise(p, amount, now, true);
        actionLabel = type;
        break;
      }
      case "raise": {
        if (state.currentBet <= 0) {
          throw new IllegalActionError("BET_NOT_ALLOWED", "There is no bet to raise — bet instead", p.id);
        }
        if (!p.raiseRights) {
          throw new IllegalActionError("RAISE_NOT_ALLOWED", "Betting has not been reopened to you", p.id);
        }
        const amount = this.validateAmount(amountInput, p);
        if (amount <= state.currentBet) {
          throw new IllegalActionError("INVALID_AMOUNT", `Raise must be greater than ${state.currentBet}`, p.id);
        }
        if (amount > maxTotal) {
          throw new IllegalActionError("INVALID_AMOUNT", `Raise exceeds your stack (max ${maxTotal})`, p.id);
        }
        const fullMin = state.currentBet + state.lastRaiseSize;
        if (amount < fullMin && amount !== maxTotal) {
          throw new IllegalActionError(
            "INVALID_AMOUNT",
            `Minimum raise is to ${fullMin} (all-in for ${maxTotal} is allowed)`,
            p.id,
          );
        }
        paid = this.applyRaise(p, amount, now, false);
        actionLabel = type;
        break;
      }
      case "allin": {
        if (p.chips <= 0) {
          throw new IllegalActionError("NO_CHIPS", "You have no chips left to wager", p.id);
        }
        if (maxTotal <= state.currentBet) {
          // All-in call (possibly for less than the amount owed).
          paid = this.commitChips(p, p.chips);
          p.hasActed = true;
          actionLabel = "allin";
          break;
        }
        if (!p.raiseRights && state.currentBet > 0) {
          if (p.chips > toCall) {
            throw new IllegalActionError(
              "RAISE_NOT_ALLOWED",
              "Betting has not been reopened — you may only call or fold",
              p.id,
            );
          }
          paid = this.commitChips(p, p.chips);
          p.hasActed = true;
          actionLabel = "allin";
          break;
        }
        paid = this.applyRaise(p, maxTotal, now, state.currentBet === 0);
        actionLabel = "allin";
        break;
      }
      default:
        throw new IllegalActionError("INVALID_ACTION", `Unknown action type "${String(type)}"`, p.id);
    }

    this.recordAction(p, paid, now, actionLabel);
    this.progress(now, p.id);
    return this.lastRecord();
  }

  private validateAmount(input: number | undefined, p: PlayerState): number {
    if (typeof input !== "number" || !Number.isFinite(input) || !Number.isInteger(input)) {
      throw new IllegalActionError("INVALID_AMOUNT", "Amount must be a whole number of chips", p.id);
    }
    if (input <= 0) {
      throw new IllegalActionError("INVALID_AMOUNT", "Amount must be positive", p.id);
    }
    return input;
  }

  /**
   * Commit chips up to `targetStreetTotal`. Returns chips paid. Handles
   * full-raise vs short all-in raise semantics and reopening of betting.
   */
  private applyRaise(p: PlayerState, targetStreetTotal: number, now: number, isOpeningBet: boolean): number {
    const { state } = this;
    void now;
    const previousCurrentBet = state.currentBet;
    const wasFullThreshold = isOpeningBet ? state.settings.bigBlind : previousCurrentBet + state.lastRaiseSize;
    const isFullRaise = targetStreetTotal >= wasFullThreshold;
    const pay = targetStreetTotal - p.currentBet;
    if (pay <= 0) throw new IllegalActionError("INVALID_AMOUNT", "Raise must increase the wager", p.id);
    const paid = this.commitChips(p, pay);
    const newCurrentBet = p.currentBet;
    state.currentBet = newCurrentBet;
    if (isFullRaise) {
      state.lastRaiseSize = newCurrentBet - previousCurrentBet;
    }
    p.hasActed = true;
    p.raiseRights = true;

    // Everyone else must respond to the higher wager. Their right to re-raise
    // is only refreshed by a full raise (or full opening bet).
    for (const other of this.dealtPlayers()) {
      if (other.id === p.id || other.folded || other.allIn) continue;
      const hadActed = other.hasActed;
      other.hasActed = false;
      if (isFullRaise) {
        other.raiseRights = true;
      } else if (hadActed) {
        other.raiseRights = false;
      }
    }
    return paid;
  }

  private recordAction(
    p: PlayerState,
    paid: number,
    now: number,
    kind: import("../types").ActionKind,
  ): import("../types").ActionRecord {
    const { state } = this;
    state.actionSeq += 1;
    const record = {
      seq: state.actionSeq,
      handId: state.handId!,
      playerId: p.id,
      type: kind,
      amount: paid,
      streetTotal: p.currentBet,
      street: state.phase,
      timestamp: now,
    };
    state.actions.push(record);
    state.lastAction = record;
    return record;
  }

  private lastRecord(): import("../types").ActionRecord | null {
    return this.state.lastAction;
  }

  /* ------------------------------------------------------------------ */
  /* Progression                                                         */
  /* ------------------------------------------------------------------ */

  /** Advance the hand after an action or forced fold, starting clockwise after `startAfterId`. */
  private progress(now: number, startAfterId: string | null): void {
    const { state } = this;
    state.actingPlayerId = null;
    state.actionDeadline = null;

    // 1. Everyone but one player folded: award the pot without showdown.
    const remaining = this.nonFoldedPlayers();
    if (remaining.length === 0) throw new Error("Poker invariant violated: no players remain in the hand");
    if (remaining.length === 1) {
      this.awardFoldWin(remaining[0]!, now);
      return;
    }

    // 2. Betting round complete: move to the next street (or showdown).
    if (isRoundCompleteFor(state)) {
      this.advanceStreet(now);
      return;
    }

    // 3. Find the next player who must act, clockwise after startAfterId.
    const startSeat = startAfterId !== null
      ? state.players.find((p) => p.id === startAfterId)?.seat ?? -1
      : -1;
    const next = this.nextDealtAfterSeat(startSeat, (p) => this.needsToAct(p));
    if (!next) {
      // Safety net: round completion said we're not done but nobody needs to
      // act — treat as complete rather than ever stalling.
      this.advanceStreet(now);
      return;
    }

    // 4. Disconnected/sitting-out players are auto-acted the moment action
    //    would reach them (check when free, fold when facing a bet), so a
    //    hand can never stall on an absent player.
    if (next.sittingOut) {
      const toCall = Math.max(0, state.currentBet - next.currentBet);
      if (toCall > 0) {
        next.folded = true;
      }
      next.hasActed = true;
      this.recordAction(next, 0, now, "auto");
      this.progress(now, next.id);
      return;
    }

    state.actingPlayerId = next.id;
    state.turnSeq += 1;
    state.actionDeadline = now + state.settings.turnSeconds * 1000;
  }

  private advanceStreet(now: number): void {
    const { state } = this;
    if (!isBettingPhase(state.phase)) {
      throw new Error(`advanceStreet called in phase ${state.phase}`);
    }

    if (state.phase === "RIVER") {
      assertTransition(state.phase, "SHOWDOWN");
      state.phase = "SHOWDOWN";
      this.resolveShowdown(now);
      return;
    }

    const next = nextStreet(state.phase)!;
    assertTransition(state.phase, next);
    state.phase = next;

    // Deal the next street (one burn card, then the board cards).
    this.burn();
    const count = next === "FLOP" ? 3 : 1;
    for (let i = 0; i < count; i++) state.board.push(this.draw());

    // Reset per-street wagering.
    state.currentBet = 0;
    state.lastRaiseSize = state.settings.bigBlind;
    for (const p of this.dealtPlayers()) {
      p.currentBet = 0;
      p.hasActed = false;
      p.raiseRights = true;
    }
    state.actingPlayerId = null;
    state.actionDeadline = null;

    // Post-flop action starts left of the dealer. progress() deals with the
    // all-in run-out by repeatedly advancing while no one can act.
    this.progress(now, state.dealerId);
  }

  /* ------------------------------------------------------------------ */
  /* Pots, fold win, showdown                                            */
  /* ------------------------------------------------------------------ */

  private awardFoldWin(winner: PlayerState, now: number): void {
    const { state } = this;
    // Once the hand is over, expose every dealt player's cards so the table can
    // verify the result (including hands that were folded before the win).
    for (const p of this.dealtPlayers()) p.revealed = true;
    const potTotal = state.players.reduce((sum, p) => sum + p.totalCommitted, 0);
    winner.chips += potTotal;
    winner.winnings = potTotal;
    state.pots = [{ amount: potTotal, eligiblePlayerIds: [winner.id] }];
    state.winners = [{ playerId: winner.id, amount: potTotal }];
    state.showdown = null;
    state.actingPlayerId = null;
    state.actionDeadline = null;
    state.turnSeq += 1;
    state.completedAt = now;
    this.transitionTo("HAND_COMPLETE");
  }

  /** Build main + side pots from every player's total commitment this hand. */
  buildPots(): Pot[] {
    const { state } = this;
    const dealt = this.dealtPlayers();
    const remaining = dealt.filter((p) => !p.folded);
    const totalCommitted = dealt.reduce((sum, p) => sum + p.totalCommitted, 0);
    if (remaining.length <= 1) {
      return [{ amount: totalCommitted, eligiblePlayerIds: remaining.map((p) => p.id) }];
    }
    const levels = Array.from(
      new Set(remaining.map((p) => p.totalCommitted).filter((c) => c > 0)),
    ).sort((a, b) => a - b);
    const pots: Pot[] = [];
    let previous = 0;
    for (const level of levels) {
      let amount = 0;
      for (const p of dealt) {
        amount += Math.max(0, Math.min(p.totalCommitted, level) - previous);
      }
      const eligible = remaining.filter((p) => p.totalCommitted >= level).map((p) => p.id);
      if (amount > 0) {
        const last = pots[pots.length - 1];
        if (last && sameSet(last.eligiblePlayerIds, eligible)) {
          last.amount += amount;
        } else {
          pots.push({ amount, eligiblePlayerIds: eligible });
        }
      }
      previous = level;
    }
    // Any chips contributed above the largest remaining commitment (a folded
    // player over-contributed) belong in the last pot.
    const leftover = dealt.reduce((sum, p) => sum + Math.max(0, p.totalCommitted - previous), 0);
    if (leftover > 0) {
      const last = pots[pots.length - 1];
      if (last) last.amount += leftover;
      else pots.push({ amount: leftover, eligiblePlayerIds: remaining.map((p) => p.id) });
    }
    return pots;
  }

  private resolveShowdown(now: number): void {
    const { state } = this;
    const remaining = this.nonFoldedPlayers();
    for (const p of this.dealtPlayers()) p.revealed = true;

    const pots = this.buildPots();
    state.pots = pots;
    const totalPot = pots.reduce((s, pot) => s + pot.amount, 0);

    const evalById = new Map<string, ReturnType<typeof evaluateHoldem>>();
    for (const p of remaining) {
      evalById.set(p.id, evaluateHoldem(p.holeCards, state.board));
    }

    const dealerSeat = state.players.find((p) => p.id === state.dealerId)?.seat ?? -1;
    const wonByPlayer = new Map<string, number>();

    for (const pot of pots) {
      const eligible = pot.eligiblePlayerIds.filter((id) => evalById.has(id));
      if (eligible.length === 0) {
        // Degenerate guard: refund proportionally to non-folded players.
        const fallback = remaining.map((p) => p.id);
        this.distributePot(pot.amount, fallback, dealerSeat, wonByPlayer);
        continue;
      }
      const winnerIds = pickWinners(
        eligible.map((id) => {
          const p = this.requirePlayer(id);
          return { id, cards: [...p.holeCards, ...state.board] };
        }),
      );
      this.distributePot(pot.amount, winnerIds, dealerSeat, wonByPlayer);
    }

    for (const [playerId, amount] of wonByPlayer) {
      const p = this.requirePlayer(playerId);
      p.chips += amount;
      p.winnings = amount;
    }

    const winners: WinnerShare[] = Array.from(wonByPlayer.entries())
      .map(([playerId, amount]) => ({ playerId, amount }))
      .sort((a, b) => b.amount - a.amount || this.seatOf(a.playerId) - this.seatOf(b.playerId));

    state.winners = winners;
    state.showdown = {
      handId: state.handId!,
      handNumber: state.handNumber,
      board: state.board.slice(),
      players: remaining.map((p) => {
        const ev = evalById.get(p.id)!;
        return {
          playerId: p.id,
          holeCards: p.holeCards.slice(),
          handName: ev.name,
          handDescription: ev.description,
          bestFive: ev.bestFive,
          won: wonByPlayer.get(p.id) ?? 0,
        };
      }),
      winners,
      totalPot,
      pots,
    };
    state.actingPlayerId = null;
    state.actionDeadline = null;
    state.turnSeq += 1;
    state.completedAt = now;
    this.transitionTo("HAND_COMPLETE");
  }

  private seatOf(playerId: string): number {
    return this.state.players.find((p) => p.id === playerId)?.seat ?? 0;
  }

  private distributePot(
    amount: number,
    winnerIds: string[],
    dealerSeat: number,
    wonByPlayer: Map<string, number>,
  ): void {
    if (winnerIds.length === 0) return;
    // Odd chips go to the first winner left of the button (clockwise).
    const count = this.state.players.length;
    const ordered = winnerIds
      .slice()
      .sort(
        (a, b) =>
          seatDistance(this.seatOf(a), dealerSeat, count) -
          seatDistance(this.seatOf(b), dealerSeat, count),
      );
    const base = Math.floor(amount / ordered.length);
    let remainder = amount - base * ordered.length;
    for (const id of ordered) {
      const share = base + (remainder > 0 ? 1 : 0);
      if (remainder > 0) remainder -= 1;
      wonByPlayer.set(id, (wonByPlayer.get(id) ?? 0) + share);
    }
  }

  private transitionTo(to: import("../types").HandPhase): void {
    const { state } = this;
    if (!canTransition(state.phase, to)) {
      throw new Error(`Illegal hand phase transition ${state.phase} -> ${to}`);
    }
    assertTransition(state.phase, to);
    state.phase = to;
  }

  /**
   * Chip-conservation invariant. `expectedTotal` is the sum of every chip held
   * by the players dealt into the current hand at hand start.
   *
   * - While a hand is running: sum(stacks) + sum(committed) === expectedTotal.
   * - Once HAND_COMPLETE: sum(stacks) === expectedTotal (pot has been paid out).
   */
  checkChipConservation(expectedTotal: number): ChipConservationResult {
    const { state } = this;
    const dealt = this.dealtPlayers();
    const stacks = dealt.reduce((sum, p) => sum + p.chips, 0);
    const committed = dealt.reduce((sum, p) => sum + p.totalCommitted, 0);
    const actual = state.phase === "HAND_COMPLETE" ? stacks : stacks + committed;
    const difference = actual - expectedTotal;
    return {
      ok: difference === 0,
      expected: expectedTotal,
      actual,
      difference,
      detail:
        state.phase === "HAND_COMPLETE"
          ? `stacks=${stacks}`
          : `stacks=${stacks} + committed=${committed} + winnings-in-flight=0`,
    };
  }
}

/** Pure version of the legal-action computation (used by the personalized view). */
export function legalActionsForState(
  state: import("../types").TableState,
  playerId: string,
): import("../types").LegalAction[] {
  if (!isBettingPhase(state.phase) || state.actingPlayerId !== playerId) return [];
  const p = state.players.find((x) => x.id === playerId);
  if (!p || p.folded || p.allIn || p.chips <= 0) return [];
  const toCall = Math.max(0, state.currentBet - p.currentBet);
  const maxTotal = p.currentBet + p.chips;
  const out: import("../types").LegalAction[] = [{ type: "fold" }];

  if (toCall === 0) {
    out.push({ type: "check" });
    if (p.raiseRights && p.chips > 0 && maxTotal > 0) {
      if (state.currentBet > 0) {
        // Matched the current bet but still has chips (e.g. big blind option):
        // the aggressive action is a raise, not a fresh bet.
        const fullMin = state.currentBet + state.lastRaiseSize;
        if (maxTotal >= fullMin) out.push({ type: "raise", min: fullMin, max: maxTotal });
        if (maxTotal > state.currentBet) out.push({ type: "allin", amount: maxTotal });
      } else {
        const minBet = Math.min(state.settings.bigBlind, maxTotal);
        out.push({ type: "bet", min: minBet, max: maxTotal });
        out.push({ type: "allin", amount: maxTotal });
      }
    }
    return out;
  }

  out.push({ type: "call", amount: Math.min(toCall, p.chips) });
  if (p.raiseRights) {
    const fullMin = state.currentBet + state.lastRaiseSize;
    if (maxTotal >= fullMin) {
      out.push({ type: "raise", min: fullMin, max: maxTotal });
    }
    if (p.chips > 0 && maxTotal > state.currentBet) {
      out.push({ type: "allin", amount: maxTotal });
    }
  } else if (p.chips <= toCall) {
    // All-in for less than or equal to the call: a call, not a raise.
    out.push({ type: "allin", amount: maxTotal });
  }
  return out;
}

export function raiseBoundsForState(
  state: import("../types").TableState,
  playerId: string,
): import("../types").RaiseBounds | null {
  const actions = legalActionsForState(state, playerId);
  const raise = actions.find((a) => a.type === "bet" || a.type === "raise");
  if (raise && (raise.type === "bet" || raise.type === "raise")) {
    return { min: raise.min, max: raise.max };
  }
  const allin = actions.find((a) => a.type === "allin");
  const p = state.players.find((x) => x.id === playerId);
  if (
    allin &&
    allin.type === "allin" &&
    p &&
    allin.amount > Math.max(state.currentBet, p.currentBet)
  ) {
    // All-in is the only raising action available (short stack).
    return { min: allin.amount, max: allin.amount };
  }
  return null;
}

function isRoundCompleteFor(state: import("../types").TableState): boolean {
  const dealt = state.players.filter((p) => p.holeCards.length === 2 && !p.folded);
  const active = dealt.filter((p) => !p.allIn);
  if (active.length === 0) return true;
  if (active.length <= 1) {
    return active.every((p) => p.currentBet >= state.currentBet);
  }
  return active.every((p) => p.hasActed && p.currentBet >= state.currentBet);
}

/** Clockwise seats after the button come first (1..count-1); the button itself comes last. */
function seatDistance(seat: number, dealerSeat: number, count: number): number {
  const d = (((seat - dealerSeat) % count) + count) % count;
  return d === 0 ? count : d;
}

function sameSet(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const set = new Set(a);
  return b.every((x) => set.has(x));
}
