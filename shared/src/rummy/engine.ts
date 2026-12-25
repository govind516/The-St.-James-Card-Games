import type { GameRoomContext } from "../engine";
import type { RummyAction, RummyCard, RummyPublicState, RummySettings, RummyState } from "../types";
import { secureRandomInt, shuffleDeck, type RandomInt } from "../deck";

const SUITS = ["c", "d", "h", "s"] as const;
const RANKS = ["2", "3", "4", "5", "6", "7", "8", "9", "T", "J", "Q", "K", "A"] as const;
const rankValue = (rank: string) => RANKS.indexOf(rank as (typeof RANKS)[number]);
const makeDeck = (copies: number): RummyCard[] => Array.from({ length: copies }, (_, d) =>
  SUITS.flatMap((suit) => RANKS.map((rank) => ({ id: `${d}-${suit}${rank}`, suit, rank } as RummyCard))),
).flat();

function meldGroups(cards: RummyCard[]): Array<{ ids: string[]; sequence: boolean; pure: boolean }> {
  const groups: Array<{ ids: string[]; sequence: boolean; pure: boolean }> = [];
  const byRank = new Map<string, RummyCard[]>();
  for (const card of cards) byRank.set(card.rank, [...(byRank.get(card.rank) ?? []), card]);
  for (const sameRank of byRank.values()) {
    for (let mask = 0; mask < (1 << sameRank.length); mask++) {
      const picked = sameRank.filter((_, i) => mask & (1 << i));
      if (picked.length >= 3 && new Set(picked.map((c) => c.suit)).size === picked.length) groups.push({ ids: picked.map((c) => c.id), sequence: false, pure: false });
    }
  }
  const bySuit = new Map<string, RummyCard[]>();
  for (const card of cards) bySuit.set(card.suit, [...(bySuit.get(card.suit) ?? []), card]);
  for (const sameSuit of bySuit.values()) {
    sameSuit.sort((a, b) => rankValue(a.rank) - rankValue(b.rank));
    for (let start = 0; start < sameSuit.length; start++) {
      for (let end = start + 3; end <= sameSuit.length; end++) {
        const picked = sameSuit.slice(start, end);
        if (picked.every((c, i) => i === 0 || rankValue(c.rank) === rankValue(picked[i - 1]!.rank) + 1))
          groups.push({ ids: picked.map((c) => c.id), sequence: true, pure: true });
      }
    }
    const ace = sameSuit.find((c) => c.rank === "A");
    const two = sameSuit.find((c) => c.rank === "2");
    const three = sameSuit.find((c) => c.rank === "3");
    if (ace && two && three) groups.push({ ids: [ace.id, two.id, three.id], sequence: true, pure: true });
  }
  return groups;
}

export function rummyHandWins(cards: RummyCard[], variant: "basic" | "indian"): boolean {
  const required = variant === "basic" ? 7 : 13;
  if (cards.length !== required) return false;
  const groups = meldGroups(cards);
  const visit = (remaining: Set<string>, sequences: number, pure: number): boolean => {
    if (!remaining.size) return variant === "basic" || (sequences >= 2 && pure >= 1);
    const first = remaining.values().next().value as string;
    for (const group of groups) {
      if (!group.ids.includes(first) || !group.ids.every((id) => remaining.has(id))) continue;
      const next = new Set(remaining); group.ids.forEach((id) => next.delete(id));
      if (visit(next, sequences + Number(group.sequence), pure + Number(group.pure))) return true;
    }
    return false;
  };
  return visit(new Set(cards.map((c) => c.id)), 0, 0);
}

export class RummyEngine {
  constructor(private state: RummyState, private readonly randomInt: RandomInt = secureRandomInt) {}
  static fromState(state: RummyState, randomInt: RandomInt = secureRandomInt) { return new RummyEngine(structuredClone(state), randomInt); }
  getState() { return structuredClone(this.state); }
  syncRoom(room: GameRoomContext<RummySettings>): RummyState {
    if (this.state.phase !== "WAITING" && this.state.phase !== "ROUND_COMPLETE") return this.getState();
    this.state.players = room.seats.map((seat) => {
      const old = this.state.players.find((p) => p.id === seat.id);
      return { ...old, ...seat, forfeited: false, hand: old?.hand ?? [] };
    });
    this.state.settings = { ...room.settings };
    return this.getState();
  }
  setConnected(id: string, connected: boolean) { const p = this.state.players.find((x) => x.id === id); if (p) p.connected = connected; return this.getState(); }
  setSittingOut(id: string, sittingOut: boolean) { const p = this.state.players.find((x) => x.id === id); if (p) p.sittingOut = sittingOut; return this.getState(); }
  setHost(id: string) { this.state.players.forEach((p) => { p.isHost = p.id === id; }); return this.getState(); }
  startRound(room: GameRoomContext<RummySettings>, now: number) {
    if (this.state.phase === "DRAW" || this.state.phase === "DISCARD") return { state: this.getState(), started: false, reason: "A round is already in progress.", events: [] };
    const eligible = room.seats.filter((p) => p.connected && !p.sittingOut);
    if (eligible.length < 2) return { state: this.getState(), started: false, reason: "At least two players must be ready.", events: [] };
    const deck = shuffleDeck(makeDeck(room.settings.variant === "indian" ? 2 : 1), this.randomInt);
    const fullDeck = deck.slice();
    const handSize = room.settings.variant === "indian" ? 13 : 7;
    const players = eligible.map((p) => ({ ...p, forfeited: false, hand: [] as RummyCard[] }));
    for (let n = 0; n < handSize; n++) for (const p of players) p.hand.push(deck.pop()!);
    const roundNumber = this.state.roundNumber + 1;
    const roundId = `${room.code}-R${String(roundNumber).padStart(4, "0")}`;
    this.state = { ...this.state, roomCode: room.code, variant: room.settings.variant, settings: { ...room.settings }, players,
      deckOrder: fullDeck, deck: deck.slice(1), discard: [deck[0]!], roundId, roundNumber, phase: "DRAW",
      actingPlayerId: players[0]!.id, actionDeadline: now + room.settings.turnSeconds * 1000, turnSeq: this.state.turnSeq + 1,
      actionSeq: 0, discardDrawnCardId: null, winnerId: null, lastAction: null, actions: [], startedAt: now, completedAt: null };
    return { state: this.getState(), started: true, events: [{ kind: "dealer" as const, text: `${room.settings.variant === "indian" ? "Indian" : "Basic"} Rummy is underway.` }] };
  }
  validateAction(playerId: string, raw: unknown, now: number): RummyAction {
    const action = raw as RummyAction;
    const s = this.state;
    if (!action || action.roundId !== s.roundId) throw new Error("That Rummy turn has expired.");
    if (s.phase === "ROUND_COMPLETE") throw new Error("This round is complete.");
    if (s.actingPlayerId !== playerId) throw new Error("It is not your turn.");
    if (s.actionDeadline !== null && now > s.actionDeadline) throw new Error("Your turn has expired.");
    const player = s.players.find((p) => p.id === playerId)!;
    if (action.type === "draw") {
      if (s.phase !== "DRAW" || !["deck", "discard"].includes(action.source ?? "")) throw new Error("Draw from the stock or discard pile.");
      if (action.source === "deck" && !s.deck.length && s.discard.length < 2) throw new Error("The stock is empty.");
      if (action.source === "discard" && !s.discard.length) throw new Error("The discard pile is empty.");
    } else if (action.type === "discard" || action.type === "declare") {
      if (s.phase !== "DISCARD") throw new Error("Draw a card before discarding.");
      if (!action.cardId || !player.hand.some((c) => c.id === action.cardId)) throw new Error("Choose a card from your hand.");
      if (action.type === "discard" && s.discardDrawnCardId === action.cardId) throw new Error("You cannot discard the card just taken from the discard pile this turn.");
      if (action.type === "declare") {
        const hand = player.hand.filter((c) => c.id !== action.cardId);
        if (!rummyHandWins(hand, s.variant)) throw new Error("That hand does not meet the selected Rummy rules.");
      }
    } else throw new Error("Unknown Rummy action.");
    return action;
  }
  applyAction(playerId: string, action: RummyAction, now: number): RummyState {
    this.validateAction(playerId, action, now);
    const player = this.state.players.find((p) => p.id === playerId)!;
    let publicCard: RummyCard | null = null;
    if (action.type === "draw") {
      if (action.source === "deck" && !this.state.deck.length) {
        const top = this.state.discard.pop()!;
        this.state.deck = shuffleDeck(this.state.discard, this.randomInt);
        this.state.discard = [top];
      }
      const card = action.source === "discard" ? this.state.discard.pop()! : this.state.deck.pop()!;
      player.hand.push(card); this.state.phase = "DISCARD"; this.state.actionDeadline = now + this.state.settings.turnSeconds * 1000;
      this.state.discardDrawnCardId = action.source === "discard" ? card.id : null;
    } else {
      const i = player.hand.findIndex((c) => c.id === action.cardId);
      publicCard = player.hand.splice(i, 1)[0]!;
      this.state.discard.push(publicCard);
      this.state.discardDrawnCardId = null;
      if (action.type === "declare") { this.state.phase = "ROUND_COMPLETE"; this.state.winnerId = playerId; this.state.actingPlayerId = null; this.state.actionDeadline = null; this.state.completedAt = now; }
      else {
        const next = this.state.players.filter((p) => !p.forfeited);
        const current = next.findIndex((p) => p.id === playerId);
        const nextPlayer = next[(current + 1) % next.length]!;
        this.state.actingPlayerId = nextPlayer.id; this.state.phase = "DRAW";
        this.state.actionDeadline = now + this.state.settings.turnSeconds * 1000; this.state.turnSeq++;
      }
    }
    const record = { seq: ++this.state.actionSeq, roundId: this.state.roundId!, playerId, type: action.type, card: publicCard, timestamp: now };
    this.state.lastAction = record; this.state.actions.push(record);
    return this.getState();
  }
  applyTimeout(now: number) {
    const playerId = this.state.actingPlayerId!;
    // Timeout actions must pass the same action validator as player actions.
    // Move the clock to the sweep instant first, otherwise every automatic
    // action is rejected as already expired.
    this.state.actionDeadline = now;
    if (this.state.phase === "DRAW") this.applyAction(playerId, { roundId: this.state.roundId!, type: "draw", source: "deck" }, now);
    const updated = this.state.players.find((x) => x.id === playerId)!;
    const eligible = updated.hand.filter((card) => card.id !== this.state.discardDrawnCardId);
    const card = eligible.slice().sort((a, b) => rankValue(b.rank) - rankValue(a.rank))[0]!;
    this.applyAction(playerId, { roundId: this.state.roundId!, type: "discard", cardId: card.id }, now);
    return { state: this.getState(), playerId, events: [], autoAction: "draw_discard", autoAmount: 0 };
  }
  forceFold(id: string, now: number) {
    const p = this.state.players.find((x) => x.id === id);
    if (!p || p.forfeited) return { state: this.getState(), changed: false, events: [] };
    p.forfeited = true;
    if (this.state.phase === "DRAW" || this.state.phase === "DISCARD") {
      const active = this.state.players.filter((x) => !x.forfeited);
      if (active.length <= 1) { this.state.phase = "ROUND_COMPLETE"; this.state.winnerId = active[0]?.id ?? null; this.state.actingPlayerId = null; this.state.actionDeadline = null; this.state.completedAt = now; }
      else if (this.state.actingPlayerId === id) {
        const at = this.state.players.indexOf(p); this.state.actingPlayerId = this.state.players.slice(at + 1).concat(this.state.players.slice(0, at)).find((x) => !x.forfeited)!.id; this.state.phase = "DRAW"; this.state.actionDeadline = now + this.state.settings.turnSeconds * 1000; this.state.turnSeq++;
      }
    }
    return { state: this.getState(), changed: true, events: [] };
  }
  isRoundActive() { return this.state.phase === "DRAW" || this.state.phase === "DISCARD"; }
  shouldAutoAdvance() { return false; }
  getDeadline() { return this.isRoundActive() ? this.state.actionDeadline : null; }
  getActingPlayerId() { return this.state.actingPlayerId; }
  getRoundResult() { return this.state.phase === "ROUND_COMPLETE" && this.state.winnerId ? { handId: this.state.roundId!, handNumber: this.state.roundNumber, board: [], pots: [], winners: [{ playerId: this.state.winnerId, amount: 0 }], showdown: null, totalPot: 0, actions: this.state.actions, completedAt: this.state.completedAt, game: { variant: this.state.variant, winnerId: this.state.winnerId } } : null; }
  getRoundId() { return this.state.roundId; }
  getRoundNumber() { return this.state.roundNumber; }
  getLastActionRecord() { return this.state.lastAction; }
  countEligible(room: GameRoomContext<RummySettings>) { return room.seats.filter((p) => p.connected && !p.sittingOut).length; }
  getView(viewerId: string): RummyPublicState {
    const current = this.state.players.find((p) => p.id === viewerId);
    return { roomCode: this.state.roomCode, gameType: "rummy", variant: this.state.variant, roundId: this.state.roundId,
      roundNumber: this.state.roundNumber, phase: this.state.phase, settings: { ...this.state.settings },
      players: this.state.players.map((p) => ({
        id: p.id,
        name: p.name,
        seat: p.seat,
        connected: p.connected,
        isHost: p.isHost,
        sittingOut: p.sittingOut,
        cardCount: p.hand.length,
        isActing: p.id === this.state.actingPlayerId,
      })),
      yourId: viewerId, yourHand: current?.hand.map((c) => ({ ...c })) ?? [], topCard: this.state.discard.at(-1) ?? null,
      drawPileCount: this.state.deck.length, actingPlayerId: this.state.actingPlayerId, actionDeadline: this.state.actionDeadline,
      canDraw: current?.id === this.state.actingPlayerId && this.state.phase === "DRAW", canDiscard: current?.id === this.state.actingPlayerId && this.state.phase === "DISCARD",
      canDeclare: current?.id === this.state.actingPlayerId && this.state.phase === "DISCARD" && current.hand.some((c) => rummyHandWins(current.hand.filter((x) => x.id !== c.id), this.state.variant)),
      winnerId: this.state.winnerId, lastAction: this.state.lastAction, actions: this.state.actions, startedAt: this.state.startedAt };
  }
  auditSnapshot() { return { roomCode: this.state.roomCode, roundId: this.state.roundId, roundNumber: this.state.roundNumber, variant: this.state.variant, gameType: "rummy" }; }
  describeProgress() { return []; }
}
