import {
  IllegalActionError,
  type ActionErrorCode,
} from "../poker/engine";
import { secureRandomInt, type RandomInt } from "../deck";
import type {
  GameEvent,
  GameForceOutcome,
  GameRoomContext,
  GameRoundSummary,
  GameStartOutcome,
  GameTimeoutOutcome,
} from "../engine";
import {
  UNO_COLORS,
  type UnoAction,
  type UnoActionRecord,
  type UnoActionType,
  type UnoCard,
  type UnoColor,
  type UnoPhase,
  type UnoPlayerState,
  type UnoPublicPlayer,
  type UnoPublicState,
  type UnoRoundResult,
  type UnoSettings,
  type UnoState,
} from "../types";
import {
  UNO_DECK_SIZE,
  UNO_HAND_SIZE,
  assertValidUnoDeck,
  colorLabel,
  createUnoDeck,
  shuffleUnoDeck,
  unoCardLabel,
  unoCardsIdentical,
  unoHandPoints,
} from "./deck";
import { assertUnoTransition } from "./stateMachine";

export interface UnoEngineConfig {
  roomCode: string;
  settings: UnoSettings;
  players: Array<{
    id: string;
    name: string;
    seat: number;
    connected?: boolean;
    isHost?: boolean;
    sittingOut?: boolean;
    score?: number;
  }>;
  rng?: RandomInt;
}

export interface UnoForceOutcome extends GameForceOutcome<UnoState, GameEvent> {}

export interface UnoTimeoutOutcome extends GameTimeoutOutcome<UnoState, GameEvent> {}

export interface UnoStartOutcome extends GameStartOutcome<UnoState, GameEvent> {}

const UNO_ACTION_TYPES: readonly UnoActionType[] = [
  "play",
  "draw",
  "pass",
  "choose_color",
  "call_uno",
  "challenge_uno",
];

function cloneCard(card: UnoCard): UnoCard {
  return { id: card.id, color: card.color, kind: card.kind, value: card.value };
}

function cloneCardOrNull(card: UnoCard | null | undefined): UnoCard | null {
  return card ? cloneCard(card) : null;
}

function cloneActionRecord(record: UnoActionRecord): UnoActionRecord {
  return { ...record, card: cloneCardOrNull(record.card) };
}

function cloneRoundResult(result: UnoRoundResult): UnoRoundResult {
  return { ...result, scores: { ...result.scores } };
}

/** Purpose-built deep clone (much faster than structuredClone for this fixed shape). */
function cloneUnoState(s: UnoState): UnoState {
  return {
    ...s,
    settings: { ...s.settings },
    deck: s.deck.map(cloneCard),
    deckOrder: s.deckOrder.map(cloneCard),
    discard: s.discard.map(cloneCard),
    players: s.players.map((p) => ({
      ...p,
      hand: p.hand.map(cloneCard),
    })),
    lastAction: s.lastAction ? cloneActionRecord(s.lastAction) : null,
    actions: s.actions.map(cloneActionRecord),
    roundResult: s.roundResult ? cloneRoundResult(s.roundResult) : null,
    roundStartScores: { ...s.roundStartScores },
  };
}

function freshPlayer(input: UnoEngineConfig["players"][number]): UnoPlayerState {
  return {
    id: input.id,
    name: input.name,
    seat: input.seat,
    connected: input.connected ?? true,
    isHost: input.isHost ?? false,
    sittingOut: input.sittingOut ?? false,
    forfeited: false,
    inRound: false,
    hand: [],
    score: input.score ?? 0,
  };
}

/** Total physical cards currently in the round (deck + discard + every hand). */
export function unoCardCount(state: Pick<UnoState, "deck" | "discard" | "players">): number {
  let total = state.deck.length + state.discard.length;
  for (const p of state.players) total += p.hand.length;
  return total;
}

export function assertUnoInventory(state: UnoState): void {
  const total = unoCardCount(state);
  if (total !== UNO_DECK_SIZE) {
    throw new Error(`UNO inventory violated: expected ${UNO_DECK_SIZE} cards, found ${total}`);
  }
}

/**
 * Pure, server-authoritative UNO engine.
 *
 * One instance owns a room table across rounds. It contains no I/O and no
 * timers; all randomness comes from an injected CSPRNG-compatible `rng`
 * (defaults to Web Crypto). The same engine drives the live server, bots and
 * the simulation harness.
 */
export class UnoEngine {
  private state: UnoState;
  private readonly randomInt: RandomInt;

  constructor(config: UnoEngineConfig) {
    this.randomInt = config.rng ?? secureRandomInt;
    const players = config.players
      .slice()
      .sort((a, b) => a.seat - b.seat)
      .map((p) => freshPlayer(p));
    this.state = {
      roomCode: config.roomCode,
      gameType: "uno",
      roundId: null,
      roundNumber: 0,
      phase: "WAITING",
      settings: { ...config.settings },
      deck: createUnoDeck(),
      deckOrder: [],
      discard: [],
      currentColor: null,
      direction: 1,
      players,
      dealerId: null,
      currentPlayerId: null,
      actingPlayerId: null,
      pendingWildPlayerId: null,
      initialWild: false,
      pendingUnoPlayerId: null,
      unoCalled: false,
      drawnCardId: null,
      drewThisTurn: false,
      pendingDraw: 0,
      pendingDrawType: null,
      actionDeadline: null,
      turnSeq: 0,
      actionSeq: 0,
      lastAction: null,
      actions: [],
      roundResult: null,
      matchWinnerId: null,
      roundStartScores: {},
      startedAt: 0,
      completedAt: null,
      reshuffleCount: 0,
    };
  }

  static fromState(state: UnoState, rng?: RandomInt): UnoEngine {
    const snapshot = cloneUnoState(state);
    const engine = new UnoEngine({
      roomCode: snapshot.roomCode,
      settings: snapshot.settings,
      players: [],
      rng,
    });
    engine.state = snapshot;
    return engine;
  }

  getState(): UnoState {
    return cloneUnoState(this.state);
  }

  get phase(): UnoPhase {
    return this.state.phase;
  }

  get roundId(): string | null {
    return this.state.roundId;
  }

  get settings(): UnoSettings {
    return { ...this.state.settings };
  }

  isRoundActiveState(): boolean {
    const p = this.state.phase;
    return p === "AWAITING_PLAY" || p === "AWAITING_WILD_COLOR" || p === "AWAITING_UNO_CHALLENGE";
  }

  getDeadline(): number | null {
    if (!this.isRoundActiveState()) return null;
    return this.state.actionDeadline;
  }

  getActingPlayerId(): string | null {
    if (!this.isRoundActiveState()) return null;
    if (this.state.phase === "AWAITING_PLAY") return this.state.currentPlayerId;
    if (this.state.phase === "AWAITING_WILD_COLOR") return this.state.pendingWildPlayerId;
    return null;
  }

  getRoundResult(): UnoRoundResult | null {
    if (this.state.phase !== "ROUND_COMPLETE" || !this.state.roundResult) return null;
    return cloneRoundResult(this.state.roundResult);
  }

  getRoundSummary(): GameRoundSummary | null {
    const r = this.state.roundResult;
    if (this.state.phase !== "ROUND_COMPLETE" || !r) return null;
    return {
      handId: r.roundId,
      handNumber: r.roundNumber,
      board: [],
      pots: [],
      winners: [{ playerId: r.winnerId, amount: r.pointsAwarded }],
      showdown: null,
      totalPot: r.pointsAwarded,
      actions: this.state.actions.map(cloneActionRecord),
      completedAt: r.completedAt,
      autoNextRound: r.autoNextRound,
      matchComplete: r.matchComplete,
      game: {
        roundId: r.roundId,
        roundNumber: r.roundNumber,
        winnerId: r.winnerId,
        winnerName: r.winnerName,
        pointsAwarded: r.pointsAwarded,
        scores: { ...r.scores },
        matchWinnerId: r.matchWinnerId,
        matchComplete: r.matchComplete,
        autoNextRound: r.autoNextRound,
        reason: r.reason,
        direction: this.state.direction,
        reshuffleCount: this.state.reshuffleCount,
      },
    };
  }

  auditSnapshot(): Record<string, unknown> {
    const s = this.state;
    const stacks: Record<string, number> = {};
    for (const p of s.players) stacks[p.id] = p.hand.length;
    return {
      handId: s.roundId,
      handNumber: s.roundNumber,
      roundId: s.roundId,
      roundNumber: s.roundNumber,
      gameType: "uno",
      dealerId: s.dealerId,
      direction: s.direction,
      settings: { ...s.settings },
      deckOrder: s.deckOrder.map(cloneCard),
      scores: { ...s.roundStartScores },
      hands: stacks,
      players: s.players.map((p) => ({ id: p.id, name: p.name, seat: p.seat, inRound: p.inRound })),
    };
  }

  private assertInventory(): void {
    assertUnoInventory(this.state);
  }

  private mustPlayer(playerId: string): UnoPlayerState {
    const p = this.state.players.find((x) => x.id === playerId);
    if (!p) throw new IllegalActionError("NOT_IN_ROUND", "Player is not seated at this table", playerId);
    return p;
  }

  private requireInRoundPlayer(playerId: string): UnoPlayerState {
    const p = this.mustPlayer(playerId);
    if (!p.inRound || p.forfeited) {
      throw new IllegalActionError("NOT_IN_ROUND", "Player is not in this round", playerId);
    }
    return p;
  }

  private activePlayers(): UnoPlayerState[] {
    return this.state.players
      .filter((p) => p.inRound && !p.forfeited)
      .slice()
      .sort((a, b) => a.seat - b.seat);
  }

  private nextActiveId(fromId: string | null, steps = 1): string | null {
    const active = this.activePlayers();
    if (active.length === 0) return null;
    const dir = this.state.direction;
    if (fromId) {
      const idx = active.findIndex((p) => p.id === fromId);
      if (idx >= 0) {
        const next = (((idx + dir * steps) % active.length) + active.length) % active.length;
        return active[next]!.id;
      }
      const from = this.state.players.find((p) => p.id === fromId);
      if (from) {
        if (dir === 1) {
          const hit = active.find((p) => p.seat > from.seat);
          return (hit ?? active[0]!).id;
        }
        const before = active.filter((p) => p.seat < from.seat);
        return (before.length > 0 ? before[before.length - 1]! : active[active.length - 1]!).id;
      }
    }
    return active[0]!.id;
  }

  private pickAutoColor(player: UnoPlayerState): UnoColor {
    const counts = new Map<UnoColor, number>();
    for (const c of UNO_COLORS) counts.set(c, 0);
    for (const card of player.hand) {
      if (card.color !== "wild") counts.set(card.color, (counts.get(card.color) ?? 0) + 1);
    }
    let best: UnoColor = "red";
    let bestCount = -1;
    for (const c of UNO_COLORS) {
      const n = counts.get(c) ?? 0;
      if (n > bestCount) {
        best = c;
        bestCount = n;
      }
    }
    return best;
  }

  /* ------------------------------------------------------------------ */
  /* Card movement                                                       */
  /* ------------------------------------------------------------------ */

  private reshuffleDiscard(): void {
    const state = this.state;
    if (state.deck.length > 0) return;
    if (state.discard.length <= 1) return;
    const top = state.discard[state.discard.length - 1]!;
    const rest = state.discard.slice(0, -1);
    state.deck = shuffleUnoDeck(rest, this.randomInt);
    state.discard = [top];
    state.reshuffleCount += 1;
  }

  private drawOne(): UnoCard | null {
    const state = this.state;
    if (state.deck.length === 0) this.reshuffleDiscard();
    const card = state.deck.pop();
    return card ?? null;
  }

  private drawToPlayer(player: UnoPlayerState, count: number): number {
    let drawn = 0;
    for (let i = 0; i < count; i++) {
      const card = this.drawOne();
      if (!card) break;
      player.hand.push(card);
      drawn += 1;
    }
    return drawn;
  }

  /* ------------------------------------------------------------------ */
  /* Lobby sync / flags                                                  */
  /* ------------------------------------------------------------------ */

  syncRoom(room: GameRoomContext<UnoSettings>): UnoState {
    const state = this.state;
    if (this.isRoundActiveState()) return this.getState(); // no-op mid-round
    const existing = new Map(state.players.map((p) => [p.id, p]));
    const seats = room.seats.slice().sort((a, b) => a.seat - b.seat);
    const keptIds = new Set(seats.map((s) => s.id));
    for (const old of state.players) {
      if (!keptIds.has(old.id)) {
        // Return the departing player's cards to the deck to preserve all 108.
        if (old.hand.length > 0) {
          state.deck.push(...old.hand);
          old.hand = [];
        }
      }
    }
    state.players = seats.map((seat) => {
      const old = existing.get(seat.id);
      return {
        id: seat.id,
        name: seat.name,
        seat: seat.seat,
        connected: seat.connected,
        isHost: seat.isHost,
        sittingOut: seat.sittingOut,
        forfeited: old?.forfeited ?? false,
        inRound: old?.inRound ?? false,
        hand: old?.hand ?? [],
        score: old?.score ?? 0,
      };
    });
    state.settings = { ...room.settings };
    state.roomCode = room.code;
    this.assertInventory();
    return this.getState();
  }

  setConnected(playerId: string, connected: boolean): UnoState {
    const p = this.state.players.find((x) => x.id === playerId);
    if (p) p.connected = connected;
    return this.getState();
  }

  setSittingOut(playerId: string, sittingOut: boolean): UnoState {
    const p = this.state.players.find((x) => x.id === playerId);
    if (p) p.sittingOut = sittingOut;
    return this.getState();
  }

  setHost(playerId: string): UnoState {
    for (const p of this.state.players) p.isHost = p.id === playerId;
    return this.getState();
  }

  /* ------------------------------------------------------------------ */
  /* Starting a round                                                    */
  /* ------------------------------------------------------------------ */

  startRound(room: GameRoomContext<UnoSettings>, now: number): UnoStartOutcome {
    if (this.isRoundActiveState()) {
      return { state: this.getState(), started: false, reason: "A round is already in progress.", events: [] };
    }
    const before = cloneUnoState(this.state);
    this.syncRoom(room);
    const state = this.state;
    const eligible = state.players.filter((p) => p.connected && !p.sittingOut);
    if (eligible.length < 2) {
      return {
        state: before, // untouched failed start
        started: false,
        reason: "At least two connected players are needed to deal a round.",
        events: [],
      };
    }

    // Single-round games and a completed points match begin a fresh match.
    const resetMatch = !state.settings.playToPoints || Boolean(state.matchWinnerId);
    if (resetMatch) {
      for (const p of state.players) p.score = 0;
      state.matchWinnerId = null;
    }

    const eligibleIds = new Set(eligible.map((p) => p.id));

    // Rotate the dealer clockwise among eligible players.
    const previousDealer = state.dealerId;
    let dealer: UnoPlayerState;
    if (state.roundNumber === 0 || !previousDealer) {
      dealer = eligible[0]!;
    } else {
      const prevSeat = state.players.find((p) => p.id === previousDealer)?.seat;
      if (prevSeat === undefined) {
        dealer = eligible[0]!;
      } else {
        const hit = eligible.find((p) => p.seat > prevSeat);
        dealer = hit ?? eligible[0]!;
      }
    }
    // First player is left of the dealer (next eligible seat clockwise).
    const sortedEligible = eligible.slice().sort((a, b) => a.seat - b.seat);
    const dealerIdx = sortedEligible.findIndex((p) => p.id === dealer.id);
    const first: UnoPlayerState = sortedEligible[(dealerIdx + 1) % sortedEligible.length]!;

    const deck = shuffleUnoDeck(createUnoDeck(), this.randomInt);
    assertValidUnoDeck(deck);
    state.deck = deck;
    state.deckOrder = deck.map(cloneCard);
    state.discard = [];
    state.currentColor = null;
    state.direction = 1;
    state.dealerId = dealer.id;
    state.roundNumber += 1;
    state.roundId = `${state.roomCode}-R${String(state.roundNumber).padStart(4, "0")}`;
    state.roundStartScores = Object.fromEntries(state.players.map((p) => [p.id, p.score]));
    state.pendingWildPlayerId = null;
    state.initialWild = false;
    state.pendingUnoPlayerId = null;
    state.unoCalled = false;
    state.drawnCardId = null;
    state.drewThisTurn = false;
    state.pendingDraw = 0;
    state.pendingDrawType = null;
    state.actionSeq = 0;
    state.turnSeq = 0;
    state.lastAction = null;
    state.actions = [];
    state.roundResult = null;
    state.completedAt = null;
    state.startedAt = now;
    state.reshuffleCount = 0;

    for (const p of state.players) {
      p.hand = [];
      p.forfeited = false;
      p.inRound = eligibleIds.has(p.id);
    }

    assertUnoTransition(state.phase, "DEALING");
    state.phase = "DEALING";

    // Deal 7 cards each, starting left of the dealer, one at a time.
    const firstIdx = sortedEligible.findIndex((p) => p.id === first.id);
    const dealOrder: UnoPlayerState[] = [];
    for (let i = 0; i < sortedEligible.length; i++) {
      dealOrder.push(sortedEligible[(firstIdx + i) % sortedEligible.length]!);
    }
    for (let round = 0; round < UNO_HAND_SIZE; round++) {
      for (const p of dealOrder) {
        const card = this.drawOne();
        if (!card) throw new Error("UNO deck exhausted during deal");
        p.hand.push(card);
      }
    }

    // Turn up the starting card.
    const top = this.drawOne();
    if (!top) throw new Error("UNO deck exhausted before starting card");
    state.discard = [top];
    state.currentPlayerId = first.id;

    if (top.color === "wild") {
      // Starting Wild: first player chooses the color (Wild Draw Four starts as a plain wild).
      state.initialWild = true;
      state.currentColor = null;
      state.pendingWildPlayerId = first.id;
      assertUnoTransition(state.phase, "AWAITING_WILD_COLOR");
      state.phase = "AWAITING_WILD_COLOR";
      state.actionDeadline = now + state.settings.turnSeconds * 1000;
      state.actingPlayerId = first.id;
    } else {
      state.currentColor = top.color;
      if (top.kind === "skip") {
        state.currentPlayerId = this.nextActiveId(first.id, 1) ?? first.id;
      } else if (top.kind === "reverse") {
        state.direction = -1;
        state.currentPlayerId = this.nextActiveId(first.id, 1) ?? first.id;
      } else if (top.kind === "draw_two") {
        const target = state.players.find((p) => p.id === first.id)!;
        this.drawToPlayer(target, 2);
        state.currentPlayerId = this.nextActiveId(first.id, 1) ?? first.id;
      } else {
        state.currentPlayerId = first.id;
      }
      assertUnoTransition(state.phase, "AWAITING_PLAY");
      state.phase = "AWAITING_PLAY";
      state.actionDeadline = now + state.settings.turnSeconds * 1000;
      state.actingPlayerId = state.currentPlayerId;
    }

    this.assertInventory();
    const after = this.getState();
    return {
      state: after,
      started: true,
      events: describeUnoProgress(before, after),
    };
  }

  /* ------------------------------------------------------------------ */
  /* Action parsing + validation                                         */
  /* ------------------------------------------------------------------ */

  private parseAction(raw: unknown): UnoAction {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      throw new IllegalActionError("INVALID_ACTION", "Malformed action");
    }
    const r = raw as Record<string, unknown>;
    if (typeof r.roundId !== "string" || !r.roundId) {
      throw new IllegalActionError("INVALID_ACTION", "Action is missing its round id");
    }
    if (typeof r.type !== "string" || !UNO_ACTION_TYPES.includes(r.type as UnoActionType)) {
      throw new IllegalActionError("INVALID_ACTION", `Unknown action type "${String(r.type)}"`);
    }
    const action: UnoAction = { roundId: r.roundId, type: r.type as UnoActionType };
    if (typeof r.cardId === "string") action.cardId = r.cardId;
    if (typeof r.color === "string") action.color = r.color as UnoColor;
    if (typeof r.targetId === "string") action.targetId = r.targetId;
    return action;
  }

  private cardMatchesTop(card: UnoCard): boolean {
    const state = this.state;
    if (card.color === "wild") return true;
    if (state.currentColor && card.color === state.currentColor) return true;
    const top = state.discard[state.discard.length - 1];
    if (!top) return true;
    if (top.color === "wild") return false;
    if (top.kind === "number" && card.kind === "number") return top.value === card.value;
    return top.kind === card.kind;
  }

  private canPlayWildDrawFour(player: UnoPlayerState, card: UnoCard): boolean {
    const state = this.state;
    if (state.pendingDraw > 0) return true; // stacking a +4 on a +4
    if (!state.currentColor) return true;
    return !player.hand.some((c) => c.id !== card.id && c.color === state.currentColor);
  }

  private canPlayCard(player: UnoPlayerState, card: UnoCard, isCurrent: boolean): boolean {
    const state = this.state;
    if (isCurrent) {
      if (state.drewThisTurn && state.drawnCardId !== card.id) return false;
      if (state.pendingDraw > 0) {
        if (!state.settings.stacking) return false;
        if (state.pendingDrawType === "draw_two") {
          return card.kind === "draw_two" && card.color === state.currentColor;
        }
        if (state.pendingDrawType === "wild_draw_four") {
          return card.kind === "wild_draw_four";
        }
        return false;
      }
      if (!this.cardMatchesTop(card)) return false;
      if (card.kind === "wild_draw_four" && !this.canPlayWildDrawFour(player, card)) return false;
      return true;
    }
    // Jump-in: identical card, no pending draw penalty, only when enabled.
    if (!state.settings.jumpIn || state.pendingDraw > 0) return false;
    const top = state.discard[state.discard.length - 1];
    if (!top) return false;
    return unoCardsIdentical(card, top);
  }

  private legalCardsFor(playerId: string): string[] {
    const state = this.state;
    if (state.phase !== "AWAITING_PLAY") return [];
    const player = state.players.find((p) => p.id === playerId);
    if (!player || !player.inRound || player.forfeited) return [];
    const isCurrent = state.currentPlayerId === playerId;
    if (!isCurrent) {
      if (!state.settings.jumpIn || state.pendingDraw > 0) return [];
      const top = state.discard[state.discard.length - 1];
      if (!top) return [];
      return player.hand.filter((c) => unoCardsIdentical(c, top)).map((c) => c.id);
    }
    return player.hand.filter((c) => this.canPlayCard(player, c, true)).map((c) => c.id);
  }

  private validateOn(playerId: string, action: UnoAction, _now: number): void {
    const state = this.state;
    if (action.roundId !== state.roundId) {
      throw new IllegalActionError("STALE_ROUND", "This action refers to an older round", playerId);
    }
    if (!this.isRoundActiveState()) {
      throw new IllegalActionError("ROUND_NOT_ACTIVE", "There is no round accepting actions right now", playerId);
    }
    const fail = (code: ActionErrorCode, message: string): never => {
      throw new IllegalActionError(code, message, playerId);
    };
    switch (action.type) {
      case "play": {
        if (state.phase !== "AWAITING_PLAY") fail("INVALID_ACTION", "Cards can only be played while awaiting a play");
        const player = this.requireInRoundPlayer(playerId);
        if (typeof action.cardId !== "string") fail("INVALID_ACTION", "Play action is missing a card id");
        const card = player.hand.find((c) => c.id === action.cardId);
        if (!card) fail("CARD_NOT_IN_HAND", "That card is not in your hand");
        const isCurrent = state.currentPlayerId === playerId;
        if (!isCurrent && state.settings.jumpIn && state.pendingDraw === 0) {
          // Validate jump-in identity explicitly for a clear error.
          const top = state.discard[state.discard.length - 1];
          if (!top || !unoCardsIdentical(card!, top)) {
            fail("ILLEGAL_CARD", "Jump-in requires an identical card on the discard pile");
          }
        } else if (!isCurrent) {
          fail("NOT_YOUR_TURN", "It is not your turn");
        }
        if (!this.canPlayCard(player, card!, isCurrent)) {
          fail("ILLEGAL_CARD", `You cannot play ${unoCardLabel(card!)} right now`);
        }
        return;
      }
      case "draw": {
        if (state.phase !== "AWAITING_PLAY") fail("INVALID_ACTION", "Cannot draw right now");
        this.requireInRoundPlayer(playerId);
        if (state.currentPlayerId !== playerId) fail("NOT_YOUR_TURN", "It is not your turn to draw");
        if (state.drewThisTurn) fail("ALREADY_DREW", "You already drew this turn");
        return;
      }
      case "pass": {
        if (state.phase !== "AWAITING_PLAY") fail("INVALID_ACTION", "Cannot pass right now");
        this.requireInRoundPlayer(playerId);
        if (state.currentPlayerId !== playerId) fail("NOT_YOUR_TURN", "It is not your turn to pass");
        if (!state.drewThisTurn) fail("CANNOT_PASS", "Draw a card before passing");
        return;
      }
      case "call_uno": {
        if (!state.settings.mustCallUno) fail("CANNOT_CALL_UNO", "Must-call-UNO is switched off in this room");
        const player = this.requireInRoundPlayer(playerId);
        if (state.phase === "AWAITING_PLAY") {
          if (state.currentPlayerId !== playerId) fail("NOT_YOUR_TURN", "You can only call UNO on your own turn");
          if (player.hand.length !== 2) fail("CANNOT_CALL_UNO", "Call UNO when you have two cards left, just before playing one");
          if (state.unoCalled) fail("UNO_ALREADY_CALLED", "You already called UNO");
          return;
        }
        if (state.phase === "AWAITING_WILD_COLOR") {
          if (state.pendingUnoPlayerId !== playerId) {
            fail("CANNOT_CALL_UNO", "Only the player with one card may call UNO now");
          }
          if (state.unoCalled) fail("UNO_ALREADY_CALLED", "You already called UNO");
          return;
        }
        if (state.phase === "AWAITING_UNO_CHALLENGE") {
          if (state.pendingUnoPlayerId !== playerId) {
            fail("CANNOT_CALL_UNO", "Only the player with one card may call UNO now");
          }
          if (state.unoCalled) fail("UNO_ALREADY_CALLED", "You already called UNO");
          return;
        }
        fail("INVALID_ACTION", "You cannot call UNO right now");
        return;
      }
      case "challenge_uno": {
        if (state.phase !== "AWAITING_UNO_CHALLENGE" || !state.pendingUnoPlayerId) {
          fail("NO_PENDING_UNO", "There is no UNO call to challenge");
        }
        this.requireInRoundPlayer(playerId);
        if (state.pendingUnoPlayerId === playerId) fail("CANNOT_CHALLENGE_SELF", "You cannot challenge your own UNO");
        if (action.targetId && action.targetId !== state.pendingUnoPlayerId) {
          fail("NO_PENDING_UNO", "That player is not the one who missed UNO");
        }
        if (state.unoCalled) fail("UNO_ALREADY_CALLED", "UNO was already called");
        return;
      }
      case "choose_color": {
        if (state.phase !== "AWAITING_WILD_COLOR" || !state.pendingWildPlayerId) {
          fail("NO_PENDING_WILD", "There is no wild color to choose");
        }
        this.requireInRoundPlayer(playerId);
        if (state.pendingWildPlayerId !== playerId) fail("NOT_YOUR_TURN", "Only the player who played the wild chooses its color");
        if (typeof action.color !== "string" || !UNO_COLORS.includes(action.color)) {
          fail("INVALID_COLOR", "Choose red, yellow, green or blue");
        }
        return;
      }
    }
  }

  validateAction(playerId: string, rawAction: unknown, now: number): UnoAction {
    const parsed = this.parseAction(rawAction);
    const probe = UnoEngine.fromState(this.state);
    probe.validateOn(playerId, parsed, now);
    return parsed;
  }

  applyAction(playerId: string, rawAction: unknown, now: number): UnoState {
    const action = this.parseAction(rawAction);
    this.validateOn(playerId, action, now);
    switch (action.type) {
      case "play":
        this.performPlay(playerId, action.cardId!, now);
        break;
      case "draw":
        this.performDraw(playerId, now);
        break;
      case "pass":
        this.performPass(playerId, now);
        break;
      case "call_uno":
        this.performCallUno(playerId, now);
        break;
      case "challenge_uno":
        this.performChallenge(playerId, now);
        break;
      case "choose_color":
        this.performChooseColor(playerId, action.color!, now, "choose_color");
        break;
    }
    this.assertInventory();
    return this.getState();
  }

  /* ------------------------------------------------------------------ */
  /* Action implementations                                              */
  /* ------------------------------------------------------------------ */

  private recordAction(input: {
    playerId: string;
    type: UnoActionRecord["type"];
    phaseBefore: UnoPhase;
    timestamp: number;
    card?: UnoCard | null;
    color?: UnoColor | null;
    drawCount?: number;
    penaltyTargetId?: string | null;
  }): UnoActionRecord {
    const state = this.state;
    const record: UnoActionRecord = {
      seq: state.actionSeq + 1,
      roundId: state.roundId ?? "",
      playerId: input.playerId,
      type: input.type,
      card: cloneCardOrNull(input.card),
      color: input.color ?? null,
      drawCount: input.drawCount ?? 0,
      penaltyTargetId: input.penaltyTargetId ?? null,
      phaseBefore: input.phaseBefore,
      phaseAfter: state.phase,
      timestamp: input.timestamp,
    };
    state.actionSeq += 1;
    state.lastAction = record;
    state.actions.push(record);
    return record;
  }

  private performPlay(playerId: string, cardId: string, now: number): void {
    const state = this.state;
    const phaseBefore = state.phase;
    const player = this.requireInRoundPlayer(playerId);
    const idx = player.hand.findIndex((c) => c.id === cardId);
    const card = player.hand[idx]!;
    const calledBefore = state.unoCalled;
    state.unoCalled = false;

    player.hand.splice(idx, 1);
    state.discard.push(cloneCard(card));
    if (card.color !== "wild") state.currentColor = card.color;
    state.drawnCardId = null;
    state.drewThisTurn = false;

    const remaining = player.hand.length;
    if (remaining === 0) {
      assertUnoTransition(state.phase, "ROUND_COMPLETE");
      state.phase = "ROUND_COMPLETE";
      this.recordAction({
        playerId,
        type: "play",
        card,
        color: card.color === "wild" ? null : card.color,
        phaseBefore,
        timestamp: now,
      });
      this.completeRound(player, "empty_hand", now);
      return;
    }

    const needUno = remaining === 1 && state.settings.mustCallUno && !calledBefore;
    state.pendingUnoPlayerId = needUno ? playerId : null;

    if (card.color === "wild") {
      state.pendingWildPlayerId = playerId;
      state.initialWild = false;
      state.currentPlayerId = playerId;
      if (card.kind === "wild_draw_four") {
        state.pendingDraw += 4;
        state.pendingDrawType = "wild_draw_four";
      }
      assertUnoTransition(state.phase, "AWAITING_WILD_COLOR");
      state.phase = "AWAITING_WILD_COLOR";
      state.actionDeadline = now + state.settings.turnSeconds * 1000;
      state.actingPlayerId = playerId;
      this.recordAction({
        playerId,
        type: "play",
        card,
        color: null,
        phaseBefore,
        timestamp: now,
      });
      return;
    }

    let nextId: string | null;
    if (card.kind === "skip") {
      nextId = this.nextActiveId(playerId, 2);
    } else if (card.kind === "reverse") {
      state.direction = state.direction === 1 ? -1 : 1;
      const active = this.activePlayers();
      nextId = active.length === 2 ? playerId : this.nextActiveId(playerId, 1);
    } else if (card.kind === "draw_two") {
      state.pendingDraw += 2;
      state.pendingDrawType = "draw_two";
      nextId = this.nextActiveId(playerId, 1);
    } else {
      nextId = this.nextActiveId(playerId, 1);
    }
    state.currentPlayerId = nextId;
    state.turnSeq += 1;
    if (needUno) {
      assertUnoTransition(state.phase, "AWAITING_UNO_CHALLENGE");
      state.phase = "AWAITING_UNO_CHALLENGE";
      state.actionDeadline = now + state.settings.unoChallengeSeconds * 1000;
      state.actingPlayerId = null;
    } else {
      assertUnoTransition(state.phase, "AWAITING_PLAY");
      state.phase = "AWAITING_PLAY";
      state.actionDeadline = now + state.settings.turnSeconds * 1000;
      state.actingPlayerId = state.currentPlayerId;
    }
    this.recordAction({
      playerId,
      type: "play",
      card,
      color: card.color,
      phaseBefore,
      timestamp: now,
    });
  }

  private performChooseColor(playerId: string, color: UnoColor, now: number, recordType: UnoActionRecord["type"]): void {
    const state = this.state;
    const phaseBefore = state.phase;
    const actor = this.requireInRoundPlayer(playerId);
    const wasInitialWild = state.initialWild;
    state.currentColor = color;
    state.pendingWildPlayerId = null;
    state.initialWild = false;
    // A turned-up Wild is chosen by the first player, who then takes their turn.
    const nextId = wasInitialWild ? playerId : (this.nextActiveId(playerId, 1) ?? playerId);
    state.currentPlayerId = nextId;
    const needUno =
      state.settings.mustCallUno &&
      state.pendingUnoPlayerId === playerId &&
      !state.unoCalled &&
      remainingAfter(actor) === 1;
    state.unoCalled = false;
    state.turnSeq += 1;
    if (needUno) {
      state.pendingUnoPlayerId = playerId;
      assertUnoTransition(state.phase, "AWAITING_UNO_CHALLENGE");
      state.phase = "AWAITING_UNO_CHALLENGE";
      state.actionDeadline = now + state.settings.unoChallengeSeconds * 1000;
      state.actingPlayerId = null;
    } else {
      state.pendingUnoPlayerId = null;
      assertUnoTransition(state.phase, "AWAITING_PLAY");
      state.phase = "AWAITING_PLAY";
      state.actionDeadline = now + state.settings.turnSeconds * 1000;
      state.actingPlayerId = nextId;
    }
    this.recordAction({
      playerId,
      type: recordType,
      color,
      phaseBefore,
      timestamp: now,
    });
  }

  private performDraw(playerId: string, now: number): void {
    const state = this.state;
    const phaseBefore = state.phase;
    const player = this.requireInRoundPlayer(playerId);
    if (state.pendingDraw > 0) {
      const requested = state.pendingDraw;
      const drawn = this.drawToPlayer(player, requested);
      state.pendingDraw = 0;
      state.pendingDrawType = null;
      const nextId = this.nextActiveId(playerId, 1) ?? playerId;
      state.currentPlayerId = nextId;
      state.actionDeadline = now + state.settings.turnSeconds * 1000;
      state.actingPlayerId = nextId;
      state.drawnCardId = null;
      state.drewThisTurn = false;
      state.unoCalled = false;
      state.turnSeq += 1;
      this.recordAction({
        playerId,
        type: "draw",
        drawCount: drawn,
        phaseBefore,
        timestamp: now,
      });
      return;
    }
    const card = this.drawOne();
    if (card) {
      player.hand.push(card);
      state.drawnCardId = card.id;
    } else {
      state.drawnCardId = null;
    }
    state.drewThisTurn = true;
    state.unoCalled = false;
    state.actionDeadline = now + state.settings.turnSeconds * 1000;
    this.recordAction({
      playerId,
      type: "draw",
      drawCount: card ? 1 : 0,
      phaseBefore,
      timestamp: now,
    });
  }

  private performPass(playerId: string, now: number): void {
    const state = this.state;
    const phaseBefore = state.phase;
    state.drawnCardId = null;
    state.drewThisTurn = false;
    state.unoCalled = false;
    const nextId = this.nextActiveId(playerId, 1) ?? playerId;
    state.currentPlayerId = nextId;
    state.actionDeadline = now + state.settings.turnSeconds * 1000;
    state.actingPlayerId = nextId;
    state.turnSeq += 1;
    this.recordAction({
      playerId,
      type: "pass",
      phaseBefore,
      timestamp: now,
    });
  }

  private performCallUno(playerId: string, now: number): void {
    const state = this.state;
    const phaseBefore = state.phase;
    if (phaseBefore === "AWAITING_PLAY") {
      state.unoCalled = true;
      this.recordAction({ playerId, type: "call_uno", phaseBefore, timestamp: now });
      return;
    }
    if (phaseBefore === "AWAITING_WILD_COLOR") {
      // Calling UNO while choosing a wild color marks the call; the challenge
      // window still opens once the color is chosen.
      state.unoCalled = true;
      this.recordAction({ playerId, type: "call_uno", phaseBefore, timestamp: now });
      return;
    }
    // Late call during the challenge window: the call is accepted and the
    // window closes cleanly, without leaking the "called" flag into the next turn.
    state.unoCalled = false;
    state.pendingUnoPlayerId = null;
    assertUnoTransition(state.phase, "AWAITING_PLAY");
    state.phase = "AWAITING_PLAY";
    state.actionDeadline = now + state.settings.turnSeconds * 1000;
    state.actingPlayerId = state.currentPlayerId;
    this.recordAction({ playerId, type: "call_uno", phaseBefore, timestamp: now });
  }

  private performChallenge(playerId: string, now: number): void {
    const state = this.state;
    const phaseBefore = state.phase;
    const offenderId = state.pendingUnoPlayerId!;
    const offender = this.mustPlayer(offenderId);
    const drawn = this.drawToPlayer(offender, state.settings.unoPenaltyCards);
    state.unoCalled = false;
    state.pendingUnoPlayerId = null;
    assertUnoTransition(state.phase, "AWAITING_PLAY");
    state.phase = "AWAITING_PLAY";
    state.actionDeadline = now + state.settings.turnSeconds * 1000;
    state.actingPlayerId = state.currentPlayerId;
    this.recordAction({
      playerId,
      type: "challenge_uno",
      drawCount: drawn,
      penaltyTargetId: offenderId,
      phaseBefore,
      timestamp: now,
    });
  }

  /* ------------------------------------------------------------------ */
  /* Round completion                                                    */
  /* ------------------------------------------------------------------ */

  private completeRound(winner: UnoPlayerState, reason: UnoRoundResult["reason"], now: number): void {
    const state = this.state;
    if (state.phase !== "ROUND_COMPLETE") {
      if (state.phase === "AWAITING_UNO_CHALLENGE") {
        assertUnoTransition(state.phase, "AWAITING_PLAY");
        state.phase = "AWAITING_PLAY";
      }
      assertUnoTransition(state.phase, "ROUND_COMPLETE");
      state.phase = "ROUND_COMPLETE";
    }
    let points = 0;
    for (const p of state.players) {
      if (p.id !== winner.id) points += unoHandPoints(p.hand);
    }
    winner.score += points;
    const scores: Record<string, number> = {};
    for (const p of state.players) scores[p.id] = p.score;
    let matchComplete: boolean;
    let matchWinnerId: string | null;
    let autoNextRound: boolean;
    if (state.settings.playToPoints) {
      matchComplete = winner.score >= state.settings.targetPoints;
      matchWinnerId = matchComplete ? winner.id : null;
      autoNextRound = !matchComplete;
    } else {
      matchComplete = true;
      matchWinnerId = winner.id;
      autoNextRound = false;
    }
    state.matchWinnerId = matchWinnerId;
    state.completedAt = now;
    state.actionDeadline = null;
    state.actingPlayerId = null;
    state.pendingWildPlayerId = null;
    state.pendingUnoPlayerId = null;
    state.pendingDraw = 0;
    state.pendingDrawType = null;
    state.initialWild = false;
    state.unoCalled = false;
    state.drawnCardId = null;
    state.drewThisTurn = false;
    state.roundResult = {
      roundId: state.roundId ?? `${state.roomCode}-R${String(state.roundNumber).padStart(4, "0")}`,
      roundNumber: state.roundNumber,
      winnerId: winner.id,
      winnerName: winner.name,
      pointsAwarded: points,
      scores,
      matchWinnerId,
      matchComplete,
      autoNextRound,
      reason,
      completedAt: now,
    };
  }

  /* ------------------------------------------------------------------ */
  /* Forfeit / timeout                                                   */
  /* ------------------------------------------------------------------ */

  forceFold(playerId: string, now: number): UnoForceOutcome {
    const before = cloneUnoState(this.state);
    const state = this.state;
    const p = state.players.find((x) => x.id === playerId);
    if (!p) return { state: this.getState(), changed: false, events: [] };
    if (!this.isRoundActiveState()) {
      const changed = !p.sittingOut;
      p.sittingOut = true;
      return {
        state: this.getState(),
        changed,
        events: changed ? describeUnoProgress(before, this.getState()) : [],
      };
    }
    if (p.forfeited) return { state: this.getState(), changed: false, events: [] };
    const phaseBefore = state.phase;
    p.forfeited = true;
    p.sittingOut = true;

    // Resolve pending state that pointed at the departing player.
    if (state.pendingUnoPlayerId === playerId) {
      state.pendingUnoPlayerId = null;
      state.unoCalled = false;
      if (state.phase === "AWAITING_UNO_CHALLENGE") {
        assertUnoTransition(state.phase, "AWAITING_PLAY");
        state.phase = "AWAITING_PLAY";
        state.actionDeadline = now + state.settings.turnSeconds * 1000;
        state.actingPlayerId = state.currentPlayerId;
      }
    }
    if (state.pendingWildPlayerId === playerId) {
      const color = this.pickAutoColor(p);
      state.currentColor = color;
      state.pendingWildPlayerId = null;
      state.pendingUnoPlayerId = null;
      state.unoCalled = false;
      const nextId = this.nextActiveId(playerId, 1);
      state.currentPlayerId = nextId;
      if (state.phase === "AWAITING_WILD_COLOR") {
        assertUnoTransition(state.phase, "AWAITING_PLAY");
        state.phase = "AWAITING_PLAY";
        state.actionDeadline = now + state.settings.turnSeconds * 1000;
        state.actingPlayerId = nextId;
      }
    }
    if (state.phase === "AWAITING_PLAY" && state.currentPlayerId === playerId) {
      if (state.pendingDraw > 0) {
        state.pendingDraw = 0;
        state.pendingDrawType = null;
      }
      state.drawnCardId = null;
      state.drewThisTurn = false;
      state.unoCalled = false;
      const nextId = this.nextActiveId(playerId, 1);
      state.currentPlayerId = nextId;
      state.actionDeadline = nextId ? now + state.settings.turnSeconds * 1000 : null;
      state.actingPlayerId = nextId;
      state.turnSeq += 1;
    } else if (state.phase === "AWAITING_UNO_CHALLENGE" && state.currentPlayerId === playerId) {
      // The next actor left while a challenge window is open; point at the next active seat.
      state.currentPlayerId = this.nextActiveId(playerId, 1);
    }

    const active = this.activePlayers();
    if (active.length === 1) {
      this.completeRound(active[0]!, "last_player", now);
    } else if (active.length === 0) {
      if (state.phase === "AWAITING_UNO_CHALLENGE") {
        assertUnoTransition(state.phase, "AWAITING_PLAY");
        state.phase = "AWAITING_PLAY";
      }
      if (state.phase !== "ROUND_COMPLETE") {
        assertUnoTransition(state.phase, "ROUND_COMPLETE");
        state.phase = "ROUND_COMPLETE";
      }
      state.actionDeadline = null;
      state.actingPlayerId = null;
      state.currentPlayerId = null;
      state.completedAt = now;
    }

    this.recordAction({
      playerId,
      type: "forced",
      phaseBefore,
      timestamp: now,
    });
    this.assertInventory();
    const afterState = this.getState();
    return {
      state: afterState,
      changed: true,
      events: describeUnoProgress(before, afterState),
    };
  }

  applyTimeout(now: number): UnoTimeoutOutcome {
    const before = cloneUnoState(this.state);
    const state = this.state;
    if (!this.isRoundActiveState()) {
      return { state: this.getState(), playerId: "", events: [] };
    }
    let playerId = "";
    let autoAction = "";
    if (state.phase === "AWAITING_UNO_CHALLENGE") {
      const phaseBefore = state.phase;
      playerId = state.pendingUnoPlayerId ?? state.currentPlayerId ?? "";
      state.pendingUnoPlayerId = null;
      state.unoCalled = false;
      assertUnoTransition(state.phase, "AWAITING_PLAY");
      state.phase = "AWAITING_PLAY";
      state.actionDeadline = now + state.settings.turnSeconds * 1000;
      state.actingPlayerId = state.currentPlayerId;
      autoAction = "uno_window_expired";
      this.recordAction({ playerId, type: "timeout", phaseBefore, timestamp: now });
    } else if (state.phase === "AWAITING_WILD_COLOR") {
      const actorId = state.pendingWildPlayerId!;
      playerId = actorId;
      const actor = this.mustPlayer(actorId);
      const color = this.pickAutoColor(actor);
      autoAction = "auto_color";
      this.performChooseColor(actorId, color, now, "timeout");
    } else {
      playerId = state.currentPlayerId ?? "";
      const player = this.mustPlayer(playerId);
      const phaseBefore = state.phase;
      if (state.pendingDraw > 0) {
        const drawn = this.drawToPlayer(player, state.pendingDraw);
        state.pendingDraw = 0;
        state.pendingDrawType = null;
        state.unoCalled = false;
        state.drawnCardId = null;
        state.drewThisTurn = false;
        const nextId = this.nextActiveId(playerId, 1) ?? playerId;
        state.currentPlayerId = nextId;
        state.actionDeadline = now + state.settings.turnSeconds * 1000;
        state.actingPlayerId = nextId;
        state.turnSeq += 1;
        autoAction = "draw_penalty";
        this.recordAction({ playerId, type: "timeout", drawCount: drawn, phaseBefore, timestamp: now });
      } else if (state.drewThisTurn) {
        state.drawnCardId = null;
        state.drewThisTurn = false;
        state.unoCalled = false;
        const nextId = this.nextActiveId(playerId, 1) ?? playerId;
        state.currentPlayerId = nextId;
        state.actionDeadline = now + state.settings.turnSeconds * 1000;
        state.actingPlayerId = nextId;
        state.turnSeq += 1;
        autoAction = "pass";
        this.recordAction({ playerId, type: "timeout", phaseBefore, timestamp: now });
      } else {
        const card = this.drawOne();
        if (card) player.hand.push(card);
        state.drawnCardId = null;
        state.drewThisTurn = false;
        state.unoCalled = false;
        const nextId = this.nextActiveId(playerId, 1) ?? playerId;
        state.currentPlayerId = nextId;
        state.actionDeadline = now + state.settings.turnSeconds * 1000;
        state.actingPlayerId = nextId;
        state.turnSeq += 1;
        autoAction = "draw_pass";
        this.recordAction({
          playerId,
          type: "timeout",
          drawCount: card ? 1 : 0,
          phaseBefore,
          timestamp: now,
        });
      }
    }
    this.assertInventory();
    const after = this.getState();
    return {
      state: after,
      playerId,
      events: describeUnoProgress(before, after),
      autoAction,
      autoAmount: 0,
    };
  }

  /* ------------------------------------------------------------------ */
  /* Personalized view                                                   */
  /* ------------------------------------------------------------------ */

  getView(viewerId: string): UnoPublicState {
    const state = this.state;
    const viewer = state.players.find((p) => p.id === viewerId);
    const active = this.activePlayers();
    const actingId = this.getActingPlayerId();
    const players: UnoPublicPlayer[] = state.players
      .slice()
      .sort((a, b) => a.seat - b.seat)
      .map((p) => ({
        id: p.id,
        name: p.name,
        seat: p.seat,
        connected: p.connected,
        isHost: p.isHost,
        sittingOut: p.sittingOut,
        forfeited: p.forfeited,
        inRound: p.inRound,
        cardCount: p.hand.length,
        score: p.score,
        isDealer: state.dealerId === p.id,
        isActing: actingId === p.id,
      }));

    const viewerActive = Boolean(viewer && viewer.inRound && !viewer.forfeited);
    const legalCardIds = this.legalCardsFor(viewerId);
    const isCurrent = state.currentPlayerId === viewerId;
    const jumpInCardIds =
      state.phase === "AWAITING_PLAY" &&
      viewerActive &&
      !isCurrent &&
      state.settings.jumpIn &&
      state.pendingDraw === 0
        ? legalCardIds.slice()
        : [];

    const topCard = state.discard.length > 0 ? cloneCard(state.discard[state.discard.length - 1]!) : null;
    const yourHand = viewer && viewer.inRound ? viewer.hand.map(cloneCard) : [];

    const canDraw =
      state.phase === "AWAITING_PLAY" && viewerActive && isCurrent && !state.drewThisTurn;
    const canPass =
      state.phase === "AWAITING_PLAY" && viewerActive && isCurrent && state.drewThisTurn;
    const canCallUno =
      state.settings.mustCallUno &&
      viewerActive &&
      !state.unoCalled &&
      ((state.phase === "AWAITING_PLAY" && isCurrent && viewer!.hand.length === 2) ||
        ((state.phase === "AWAITING_WILD_COLOR" || state.phase === "AWAITING_UNO_CHALLENGE") &&
          state.pendingUnoPlayerId === viewerId));
    const canChallengeUno =
      state.phase === "AWAITING_UNO_CHALLENGE" &&
      viewerActive &&
      state.pendingUnoPlayerId !== null &&
      state.pendingUnoPlayerId !== viewerId &&
      !state.unoCalled;
    const canChooseColor =
      state.phase === "AWAITING_WILD_COLOR" && state.pendingWildPlayerId === viewerId;

    return {
      roomCode: state.roomCode,
      gameType: "uno",
      roundId: state.roundId,
      roundNumber: state.roundNumber,
      phase: state.phase,
      settings: { ...state.settings },
      players,
      yourId: viewerId,
      yourHand,
      topCard,
      currentColor: state.currentColor,
      discardCount: state.discard.length,
      drawPileCount: state.deck.length,
      direction: state.direction,
      dealerId: state.dealerId,
      currentPlayerId: state.currentPlayerId,
      actingPlayerId: actingId,
      actionDeadline: this.isRoundActiveState() ? state.actionDeadline : null,
      pendingWildPlayerId: state.pendingWildPlayerId,
      pendingUnoPlayerId: state.pendingUnoPlayerId,
      unoCalled: state.unoCalled,
      pendingDraw: state.pendingDraw,
      pendingDrawType: state.pendingDrawType,
      drawnCardId: isCurrent ? state.drawnCardId : null,
      canDraw,
      canPass,
      canCallUno,
      canChallengeUno,
      canChooseColor,
      legalCardIds,
      jumpInCardIds,
      roundResult: state.roundResult ? cloneRoundResult(state.roundResult) : null,
      matchWinnerId: state.matchWinnerId,
      lastAction: state.lastAction ? cloneActionRecord(state.lastAction) : null,
      actions: state.actions.map(cloneActionRecord),
      startedAt: state.startedAt,
    };
  }
}

function remainingAfter(player: UnoPlayerState): number {
  return player.hand.length;
}

/* ------------------------------------------------------------------ */
/* Human-readable dealer/system announcements                          */
/* ------------------------------------------------------------------ */

function nameOf(state: UnoState, id: string | null | undefined): string {
  if (!id) return "Player";
  return state.players.find((p) => p.id === id)?.name ?? "Player";
}

export function describeUnoProgress(before: UnoState, after: UnoState): GameEvent[] {
  const events: GameEvent[] = [];
  const newRound = after.roundId !== before.roundId && after.roundNumber > before.roundNumber;
  if (newRound && after.roundId) {
    const top = after.discard[after.discard.length - 1];
    const first = after.phase === "AWAITING_WILD_COLOR" ? after.pendingWildPlayerId : after.currentPlayerId;
    const topText = top ? ` Starting card: ${unoCardLabel(top)}.` : "";
    events.push({
      kind: "dealer",
      text: `Round #${after.roundNumber} — ${nameOf(after, after.dealerId)} deals.${topText} ${
        after.phase === "AWAITING_WILD_COLOR"
          ? `${nameOf(after, first)} must choose a color for the starting wild.`
          : `${nameOf(after, first)} plays first.`
      }`,
    });
    if (after.direction === -1 && top && top.kind === "reverse") {
      events.push({ kind: "dealer", text: "Starting Reverse — play moves counter-clockwise." });
    }
  }

  const last = after.lastAction;
  const changedAction =
    last &&
    last.roundId === after.roundId &&
    (!before.lastAction || last.seq > before.lastAction.seq || before.roundId !== after.roundId);
  if (changedAction && last) {
    const who = nameOf(after, last.playerId);
    switch (last.type) {
      case "play": {
        const cardText = last.card ? unoCardLabel(last.card) : "a card";
        if (last.card?.color === "wild") {
          events.push({ kind: "dealer", text: `${who} played ${cardText} and is choosing a color.` });
        } else if (last.card?.kind === "skip") {
          events.push({ kind: "dealer", text: `${who} played ${cardText} — next player is skipped.` });
        } else if (last.card?.kind === "reverse" && after.direction !== before.direction) {
          events.push({ kind: "dealer", text: `${who} played ${cardText} — direction reversed.` });
        } else if (last.card?.kind === "draw_two") {
          events.push({ kind: "dealer", text: `${who} played ${cardText} — ${after.pendingDraw} to draw.` });
        } else {
          events.push({ kind: "dealer", text: `${who} played ${cardText}.` });
        }
        break;
      }
      case "draw":
        if (last.penaltyTargetId) {
          events.push({
            kind: "dealer",
            text: `${who} drew ${last.drawCount} penalty card${last.drawCount === 1 ? "" : "s"}.`,
          });
        } else if (last.drawCount > 0) {
          events.push({
            kind: "dealer",
            text: `${who} drew ${last.drawCount} card${last.drawCount === 1 ? "" : "s"}.`,
          });
        } else {
          events.push({ kind: "dealer", text: `No cards left to draw for ${who}.` });
        }
        break;
      case "pass":
        events.push({ kind: "dealer", text: `${who} passed.` });
        break;
      case "choose_color":
        events.push({ kind: "dealer", text: `${who} chose ${last.color ? colorLabel(last.color) : "a color"}.` });
        break;
      case "call_uno":
        events.push({ kind: "dealer", text: `${who} called UNO!` });
        break;
      case "challenge_uno": {
        const target = nameOf(after, last.penaltyTargetId);
        events.push({
          kind: "dealer",
          text:
            last.drawCount > 0
              ? `${who} challenged ${target} — ${target} draws ${last.drawCount} card${last.drawCount === 1 ? "" : "s"}.`
              : `${who} challenged ${target} — no cards left to draw.`,
        });
        break;
      }
      case "timeout":
        events.push({ kind: "dealer", text: `${who} ran out of time — auto action applied.` });
        break;
      case "auto":
        events.push({ kind: "dealer", text: `${who} automatically acted.` });
        break;
      case "forced":
        events.push({ kind: "dealer", text: `${who} forfeited the round.` });
        break;
    }
  }

  if (
    after.phase === "AWAITING_UNO_CHALLENGE" &&
    (before.phase !== "AWAITING_UNO_CHALLENGE" || before.pendingUnoPlayerId !== after.pendingUnoPlayerId)
  ) {
    const pending = nameOf(after, after.pendingUnoPlayerId);
    const secs = after.settings.unoChallengeSeconds;
    events.push({
      kind: "dealer",
      text: `${pending} is down to one card and has ${secs}s to call UNO before a challenge.`,
    });
  }

  if (after.phase === "ROUND_COMPLETE" && before.phase !== "ROUND_COMPLETE" && after.roundResult) {
    const r = after.roundResult;
    const why = r.reason === "last_player" ? " (last player standing)" : "";
    const match = r.matchComplete ? ` Match complete — ${r.winnerName} wins!` : ` Next round in a moment.`;
    events.push({
      kind: "dealer",
      text: `${r.winnerName} wins round #${r.roundNumber} for ${r.pointsAwarded} points${why}.${match}`,
    });
  }
  return events;
}
