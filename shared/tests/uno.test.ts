import {
  DEFAULT_UNO_SETTINGS,
  IllegalActionError,
  IllegalUnoTransitionError,
  SettingsError,
  UNO_COLORS,
  UNO_DECK_SIZE,
  UNO_HAND_SIZE,
  UnoEngine,
  assertUnoTransition,
  assertValidUnoDeck,
  canUnoTransition,
  createUnoDeck,
  shuffleUnoDeck,
  unoCardPoints,
  unoCardsIdentical,
  unoHandPoints,
  validateUnoSettings,
  type GameRoomContext,
  type UnoAction,
  type UnoCard,
  type UnoColor,
  type UnoSettings,
  type UnoState,
} from "@stj/shared";

const NOW = 1_000_000;

interface Seat {
  id: string;
  name: string;
  seat: number;
}

const TWO: Seat[] = [
  { id: "p1", name: "Ada", seat: 0 },
  { id: "p2", name: "Bo", seat: 1 },
];
const THREE: Seat[] = [...TWO, { id: "p3", name: "Cy", seat: 2 }];

function roomOf(code: string, seats: Seat[], settings: UnoSettings): GameRoomContext<UnoSettings> {
  return {
    code,
    gameType: "uno",
    hostId: seats[0]!.id,
    settings,
    seats: seats.map((s) => ({ ...s, isHost: s.seat === 0, connected: true, sittingOut: false })),
  };
}

function startEngine(
  settings: Partial<UnoSettings> = {},
  seats: Seat[] = TWO,
  rng: (n: number) => number = () => 0,
): { engine: UnoEngine; room: GameRoomContext<UnoSettings> } {
  const merged = validateUnoSettings(settings, DEFAULT_UNO_SETTINGS);
  const room = roomOf("TST001", seats, merged);
  const engine = new UnoEngine({ roomCode: "TST001", settings: merged, players: seats, rng });
  const outcome = engine.startRound(room, NOW);
  expect(outcome.started).toBe(true);
  return { engine, room };
}

function allCardIds(state: UnoState): string[] {
  return [...state.deck, ...state.discard, ...state.players.flatMap((p) => p.hand)].map((c) => c.id);
}

function expectInventory(state: UnoState): void {
  const ids = allCardIds(state);
  expect(ids).toHaveLength(UNO_DECK_SIZE);
  expect(new Set(ids).size).toBe(UNO_DECK_SIZE);
}

interface ArrangeOptions {
  /** Hands in card-id order; every seated player defaults to an empty hand. */
  hands: Record<string, string[]>;
  /** Discard pile bottom → top (last entry is the visible top card). */
  discard: string[];
  /** Next cards drawn, first entry drawn first. */
  topDraws?: string[];
  /** Put every unassigned card at the bottom of the discard pile and leave deck empty. */
  deckEmpty?: boolean;
  patch?: Partial<UnoState>;
  scores?: Record<string, number>;
}

/**
 * Rebuild a rigged but physically valid 108-card state from a started engine:
 * cards named in hands/discard/topDraws are placed there, every other card
 * completes the deck (or the discard bottom when `deckEmpty` is set).
 */
function arrange(engine: UnoEngine, opts: ArrangeOptions): UnoEngine {
  const s = engine.getState();
  const all = createUnoDeck();
  const byId = new Map(all.map((c) => [c.id, c]));
  const used = new Set<string>();
  const take = (id: string): UnoCard => {
    if (used.has(id)) throw new Error(`rig: card ${id} used twice`);
    const c = byId.get(id);
    if (!c) throw new Error(`rig: unknown card ${id}`);
    used.add(id);
    return { ...c };
  };
  const players = s.players.map((p) => ({
    ...p,
    score: opts.scores?.[p.id] ?? p.score,
    inRound: true,
    forfeited: false,
    hand: (opts.hands[p.id] ?? []).map(take),
  }));
  const discard = opts.discard.map(take);
  const topDraws = (opts.topDraws ?? []).map(take);
  const leftover = all.filter((c) => !used.has(c.id)).map((c) => ({ ...c }));
  let deck: UnoCard[];
  if (opts.deckEmpty) {
    discard.unshift(...leftover);
    deck = [];
  } else {
    // Array end is the top of the draw pile, so reverse the requested draw order.
    deck = [...leftover, ...topDraws.slice().reverse()];
  }
  const current = opts.patch?.currentPlayerId ?? players[1]!.id;
  const base: UnoState = {
    ...s,
    phase: "AWAITING_PLAY",
    deck,
    discard,
    currentColor: "red",
    direction: 1,
    players,
    deckOrder: all.map((c) => ({ ...c })),
    dealerId: players[0]!.id,
    currentPlayerId: current,
    actingPlayerId: current,
    pendingWildPlayerId: null,
    initialWild: false,
    pendingUnoPlayerId: null,
    unoCalled: false,
    drawnCardId: null,
    drewThisTurn: false,
    pendingDraw: 0,
    pendingDrawType: null,
    actionDeadline: NOW + 30_000,
    turnSeq: 0,
    actionSeq: 0,
    lastAction: null,
    actions: [],
    roundResult: null,
    matchWinnerId: null,
    startedAt: NOW - 1000,
    completedAt: null,
    reshuffleCount: 0,
    ...opts.patch,
  };
  return UnoEngine.fromState(base);
}

function expectActionError(fn: () => unknown, code: string): void {
  try {
    fn();
  } catch (err) {
    expect(err).toBeInstanceOf(IllegalActionError);
    expect((err as IllegalActionError).code).toBe(code);
    return;
  }
  throw new Error(`Expected IllegalActionError ${code} but action succeeded`);
}

function play(engine: UnoEngine, playerId: string, cardId: string, now = NOW + 1000) {
  const roundId = engine.getState().roundId!;
  return engine.applyAction(playerId, { roundId, type: "play", cardId } as UnoAction, now);
}

function act(engine: UnoEngine, playerId: string, action: Omit<UnoAction, "roundId">, now = NOW + 1000) {
  const roundId = engine.getState().roundId!;
  return engine.applyAction(playerId, { ...action, roundId } as UnoAction, now);
}

function pointsOf(ids: string[]): number {
  const byId = new Map(createUnoDeck().map((c) => [c.id, c]));
  return ids.reduce((sum, id) => sum + unoCardPoints(byId.get(id)!), 0);
}

describe("UNO deck, settings and FSM primitives", () => {
  test("defaults are conservative and settings are validated within limits", () => {
    expect(DEFAULT_UNO_SETTINGS).toMatchObject({
      stacking: false,
      jumpIn: false,
      mustCallUno: true,
      unoPenaltyCards: 2,
      unoChallengeSeconds: 3,
      turnSeconds: 30,
      playToPoints: false,
      maxPlayers: 4,
    });
    expect(validateUnoSettings({ stacking: true, jumpIn: true, maxPlayers: 10, turnSeconds: 15 }, DEFAULT_UNO_SETTINGS)).toMatchObject({
      stacking: true,
      jumpIn: true,
      maxPlayers: 10,
      turnSeconds: 15,
      mustCallUno: true,
    });
    expect(() => validateUnoSettings({ maxPlayers: 1 })).toThrow(SettingsError);
    expect(() => validateUnoSettings({ maxPlayers: 11 })).toThrow(SettingsError);
    expect(() => validateUnoSettings({ turnSeconds: 4 })).toThrow(SettingsError);
    expect(() => validateUnoSettings({ stacking: "yes" as unknown as boolean })).toThrow(SettingsError);
    expect(() => validateUnoSettings({ unoPenaltyCards: 0 })).toThrow(SettingsError);
    expect(() => validateUnoSettings({ unoChallengeSeconds: 11 })).toThrow(SettingsError);
    expect(() => validateUnoSettings({ targetPoints: 10 })).toThrow(SettingsError);
    // Capacity up to ten seats, clocks like poker.
    for (const n of [2, 3, 4, 5, 6, 7, 8, 9, 10]) {
      expect(validateUnoSettings({ maxPlayers: n }).maxPlayers).toBe(n);
    }
  });

  test("deck is the standard 108-card composition and CSPRNG-shuffleable", () => {
    const deck = createUnoDeck();
    expect(deck).toHaveLength(108);
    expect(() => assertValidUnoDeck(deck)).not.toThrow();
    expect(new Set(deck.map((c) => c.id)).size).toBe(108);
    // Composition: 4 colours × (one 0, two each 1–9, two each action) + 4 wild + 4 wild draw four.
    for (const color of UNO_COLORS) {
      const cards = deck.filter((c) => c.color === color);
      expect(cards).toHaveLength(25);
      expect(cards.filter((c) => c.kind === "number" && c.value === 0)).toHaveLength(1);
      for (let n = 1; n <= 9; n++) expect(cards.filter((c) => c.kind === "number" && c.value === n)).toHaveLength(2);
      for (const kind of ["skip", "reverse", "draw_two"] as const) {
        expect(cards.filter((c) => c.kind === kind)).toHaveLength(2);
      }
    }
    expect(deck.filter((c) => c.kind === "wild")).toHaveLength(4);
    expect(deck.filter((c) => c.kind === "wild_draw_four")).toHaveLength(4);
    // A fixed RNG stream reproduces the exact same shuffle, and never mutates the input.
    const rngA = deterministicRng(7);
    const rngB = deterministicRng(7);
    const a = shuffleUnoDeck(deck, rngA);
    const b = shuffleUnoDeck(deck, rngB);
    expect(a.map((c) => c.id)).toEqual(b.map((c) => c.id));
    expect(a.map((c) => c.id)).not.toEqual(deck.map((c) => c.id));
    expect(deck.map((c) => c.id)).toEqual(createUnoDeck().map((c) => c.id));
    // Corrupt decks are rejected.
    expect(() => assertValidUnoDeck(deck.slice(0, 107))).toThrow();
    expect(() => assertValidUnoDeck([...deck.slice(0, 107), deck[0]!])).toThrow();
  });

  test("explicit FSM only permits the documented phase edges", () => {
    expect(canUnoTransition("WAITING", "DEALING")).toBe(true);
    expect(canUnoTransition("DEALING", "AWAITING_PLAY")).toBe(true);
    expect(canUnoTransition("AWAITING_PLAY", "AWAITING_WILD_COLOR")).toBe(true);
    expect(canUnoTransition("AWAITING_PLAY", "AWAITING_UNO_CHALLENGE")).toBe(true);
    expect(canUnoTransition("AWAITING_PLAY", "ROUND_COMPLETE")).toBe(true);
    expect(canUnoTransition("AWAITING_WILD_COLOR", "AWAITING_PLAY")).toBe(true);
    expect(canUnoTransition("AWAITING_WILD_COLOR", "AWAITING_UNO_CHALLENGE")).toBe(true);
    expect(canUnoTransition("AWAITING_WILD_COLOR", "ROUND_COMPLETE")).toBe(true);
    expect(canUnoTransition("AWAITING_UNO_CHALLENGE", "AWAITING_PLAY")).toBe(true);
    expect(canUnoTransition("AWAITING_PLAY", "DEALING")).toBe(false);
    expect(canUnoTransition("ROUND_COMPLETE", "AWAITING_PLAY")).toBe(false);
    expect(canUnoTransition("WAITING", "AWAITING_PLAY")).toBe(false);
    expect(canUnoTransition("AWAITING_UNO_CHALLENGE", "ROUND_COMPLETE")).toBe(false);
    expect(() => assertUnoTransition("ROUND_COMPLETE", "AWAITING_PLAY")).toThrow(IllegalUnoTransitionError);
  });
});

function deterministicRng(seed: number): (n: number) => number {
  // Local LCG only for the shuffle determinism test; production defaults to Web Crypto.
  let s = seed >>> 0;
  return (n: number) => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s % n;
  };
}

describe("UNO round mechanics", () => {
  test("manual two-player round: play, empty hand, score standard points, settle", () => {
    const { engine } = startEngine({}, TWO);
    const rigged = arrange(engine, {
      hands: { p2: ["red-6-a"], p1: ["wild-a", "red-skip-a", "blue-9-a"] },
      discard: ["red-5-a"],
      patch: { currentPlayerId: "p2", currentColor: "red" },
    });
    expectInventory(rigged.getState());
    const before = rigged.getView("p2");
    expect(before.phase).toBe("AWAITING_PLAY");
    expect(before.currentPlayerId).toBe("p2");
    expect(before.legalCardIds).toEqual(["red-6-a"]);
    expect(before.drawPileCount).toBe(UNO_DECK_SIZE - 4 - 1);
    expectInventory(rigged.getState());

    const after = play(rigged, "p2", "red-6-a");
    expectInventory(after);
    expect(after.phase).toBe("ROUND_COMPLETE");
    expect(after.roundResult).not.toBeNull();
    expect(after.roundResult).toMatchObject({
      winnerId: "p2",
      winnerName: "Bo",
      reason: "empty_hand",
      matchComplete: true,
      autoNextRound: false,
      matchWinnerId: "p2",
    });
    const expectedPoints = pointsOf(["wild-a", "red-skip-a", "blue-9-a"]);
    expect(expectedPoints).toBe(50 + 20 + 9);
    expect(after.roundResult!.pointsAwarded).toBe(expectedPoints);
    expect(after.players.find((p) => p.id === "p2")!.score).toBe(expectedPoints);
    expect(after.players.find((p) => p.id === "p1")!.score).toBe(0);
    expect(after.completedAt).toBe(NOW + 1000);
    expect(after.actionDeadline).toBeNull();
    expect(after.actingPlayerId).toBeNull();
    const finalView = rigged.getView("p2");
    expect(finalView.phase).toBe("ROUND_COMPLETE");
    expect(finalView.yourHand).toEqual([]);
    expect(finalView.legalCardIds).toEqual([]);
    expect(finalView.canDraw).toBe(false);
    expect(finalView.actionDeadline).toBeNull();
    expect(finalView.pendingDraw).toBe(0);
    expect(finalView.lastAction).toMatchObject({ type: "play", playerId: "p2", card: { id: "red-6-a" } });
  });

  test("play-to-points accumulates scores across rounds and ends at the target", () => {
    const { engine, room } = startEngine({ playToPoints: true, targetPoints: 50 }, TWO);
    const low = arrange(engine, {
      hands: { p2: ["red-6-a"], p1: ["blue-1-a"] },
      discard: ["red-5-a"],
      patch: { currentPlayerId: "p2", currentColor: "red" },
    });
    const mid = play(low, "p2", "red-6-a");
    expectInventory(mid);
    expect(mid.roundResult).toMatchObject({
      winnerId: "p2",
      pointsAwarded: 1,
      matchComplete: false,
      matchWinnerId: null,
      autoNextRound: true,
    });
    expect(mid.players.map((p) => p.score).sort()).toEqual([0, 1]);
    // Next round keeps cumulative scores and rotates the deal.
    const started = low.startRound(room, NOW + 5000);
    expect(started.started).toBe(true);
    const next = low.getState();
    expectInventory(next);
    expect(next.roundNumber).toBe(2);
    expect(next.roundId).toBe("TST001-R0002");
    expect(next.players.find((p) => p.id === "p2")!.score).toBe(1);
    expect(next.players.every((p) => p.hand.length >= UNO_HAND_SIZE)).toBe(true);
    expect(next.settings.playToPoints).toBe(true);

    // High-value hand pushes the same winner past the target.
    const high = arrange(engine, {
      hands: { p2: ["red-6-a"], p1: ["wild-a", "wild_draw_four-a"] },
      discard: ["red-5-a"],
      patch: { currentPlayerId: "p2", currentColor: "red" },
      scores: { p1: 0, p2: 1 },
    });
    const done = play(high, "p2", "red-6-a");
    expectInventory(done);
    expect(done.roundResult).toMatchObject({
      pointsAwarded: 100,
      matchComplete: true,
      matchWinnerId: "p2",
      autoNextRound: false,
    });
    expect(done.players.find((p) => p.id === "p2")!.score).toBe(101);
    expect(done.roundResult!.scores.p2).toBe(101);
  });

  test("must-call-UNO: playing down to one without calling opens a challenge window and penalties apply", () => {
    const { engine } = startEngine({}, TWO);
    const rigged = arrange(engine, {
      hands: { p2: ["red-6-a", "blue-2-a"], p1: ["green-1-a", "red-8-a", "green-3-a"] },
      discard: ["red-5-a"],
      topDraws: ["yellow-7-a", "yellow-8-a"],
      patch: { currentPlayerId: "p2", currentColor: "red" },
    });
    const opened = play(rigged, "p2", "red-6-a", NOW + 1000);
    expectInventory(opened);
    expect(opened.phase).toBe("AWAITING_UNO_CHALLENGE");
    expect(opened.pendingUnoPlayerId).toBe("p2");
    expect(opened.actionDeadline).toBe(NOW + 1000 + 3000);
    expect(opened.actingPlayerId).toBeNull();
    // Next player is p1, but no card can be played while the window is open.
    expect(opened.currentPlayerId).toBe("p1");
    expectActionError(
      () => act(rigged, "p1", { type: "play", cardId: "green-1-a" }, NOW + 1500),
      "INVALID_ACTION",
    );
    // The offender cannot challenge themselves; others cannot call UNO for them.
    expectActionError(
      () => act(rigged, "p2", { type: "challenge_uno", targetId: "p2" }, NOW + 1500),
      "CANNOT_CHALLENGE_SELF",
    );
    expectActionError(() => act(rigged, "p1", { type: "call_uno" }, NOW + 1500), "CANNOT_CALL_UNO");
    expect(rigged.getView("p1").canChallengeUno).toBe(true);
    const window = rigged.getView("p2");
    expect(window.canCallUno).toBe(true);
    expect(window.pendingUnoPlayerId).toBe("p2");

    // p1 challenges: p2 draws the 2-card penalty and the turn passes to p1.
    const challenged = act(rigged, "p1", { type: "challenge_uno", targetId: "p2" }, NOW + 2000);
    expectInventory(challenged);
    expect(challenged.phase).toBe("AWAITING_PLAY");
    expect(challenged.pendingUnoPlayerId).toBeNull();
    expect(challenged.currentPlayerId).toBe("p1");
    expect(challenged.actingPlayerId).toBe("p1");
    expect(challenged.players.find((p) => p.id === "p2")!.hand).toHaveLength(3);
    expect(challenged.players.find((p) => p.id === "p2")!.hand.map((c) => c.id)).toEqual([
      "blue-2-a",
      "yellow-7-a",
      "yellow-8-a",
    ]);
    expect(challenged.lastAction).toMatchObject({
      type: "challenge_uno",
      playerId: "p1",
      penaltyTargetId: "p2",
      drawCount: 2,
    });
    expect(challenged.actionDeadline).toBe(NOW + 2000 + 30_000);
    // Challenge window closed, so p1 can now play.
    const played = play(rigged, "p1", "red-8-a", NOW + 2500);
    expect(played.phase).toBe("AWAITING_PLAY");
    expect(played.currentPlayerId).toBe("p2");
  });

  test("calling UNO before playing, late in the window, or letting the window expire avoids the penalty", () => {
    const { engine } = startEngine({}, TWO);
    const base = () =>
      arrange(engine, {
        hands: { p2: ["red-6-a", "blue-2-a"], p1: ["green-1-a", "green-2-a"] },
        discard: ["red-5-a"],
        topDraws: ["yellow-7-a"],
        patch: { currentPlayerId: "p2", currentColor: "red" },
      });

    // 1. Call with two cards, then play down to one: straight to AWAITING_PLAY.
    const a = base();
    expect(a.getView("p2").canCallUno).toBe(true);
    const called = act(a, "p2", { type: "call_uno" }, NOW + 900);
    expect(called.unoCalled).toBe(true);
    expectActionError(() => act(a, "p2", { type: "call_uno" }, NOW + 950), "UNO_ALREADY_CALLED");
    const clean = play(a, "p2", "red-6-a", NOW + 1000);
    expect(clean.phase).toBe("AWAITING_PLAY");
    expect(clean.pendingUnoPlayerId).toBeNull();
    expect(clean.unoCalled).toBe(false);
    expect(clean.currentPlayerId).toBe("p1");

    // 2. Late call by the offender during the 3-second window closes it cleanly.
    const b = base();
    play(b, "p2", "red-6-a", NOW + 1000);
    expect(b.phase).toBe("AWAITING_UNO_CHALLENGE");
    const late = act(b, "p2", { type: "call_uno" }, NOW + 1800);
    expectInventory(late);
    expect(late.phase).toBe("AWAITING_PLAY");
    expect(late.pendingUnoPlayerId).toBeNull();
    expect(late.unoCalled).toBe(false);
    expect(late.currentPlayerId).toBe("p1");
    expect(late.players.find((p) => p.id === "p2")!.hand).toHaveLength(1);
    expectActionError(() => act(b, "p1", { type: "challenge_uno" }, NOW + 1900), "NO_PENDING_UNO");

    // 3. Nobody challenges and the window times out: no penalty cards are dealt.
    const c = base();
    play(c, "p2", "red-6-a", NOW + 1000);
    const expired = c.applyTimeout(NOW + 4001);
    expectInventory(expired.state);
    expect(c.phase).toBe("AWAITING_PLAY");
    expect(expired.playerId).toBe("p2");
    expect(expired.autoAction).toBe("uno_window_expired");
    expect(c.getState().pendingUnoPlayerId).toBeNull();
    expect(c.getState().players.find((p) => p.id === "p2")!.hand).toHaveLength(1);
    expect(c.getState().currentPlayerId).toBe("p1");
    expect(c.getState().actingPlayerId).toBe("p1");
    // A later play by p1 must NOT inherit a stale "unoCalled" flag.
    const p1DoesNotCall = arrange(engine, {
      hands: { p1: ["green-1-a", "green-2-a"], p2: ["red-9-a", "blue-9-a"] },
      discard: ["green-5-a"],
      patch: { currentPlayerId: "p1", currentColor: "green" },
    });
    play(p1DoesNotCall, "p1", "green-1-a", NOW + 5000);
    expect(p1DoesNotCall.phase).toBe("AWAITING_UNO_CHALLENGE");
    expect(p1DoesNotCall.getState().pendingUnoPlayerId).toBe("p1");
  });

  test("must-call-UNO can be switched off and the penalty size is configurable", () => {
    const { engine } = startEngine({ mustCallUno: false }, TWO);
    const off = arrange(engine, {
      hands: { p2: ["red-6-a", "blue-2-a"], p1: ["green-1-a"] },
      discard: ["red-5-a"],
      patch: { currentPlayerId: "p2", currentColor: "red" },
    });
    const after = play(off, "p2", "red-6-a");
    expect(after.phase).toBe("AWAITING_PLAY");
    expect(after.pendingUnoPlayerId).toBeNull();
    expect(after.players.find((p) => p.id === "p2")!.hand).toHaveLength(1);
    expect(after.currentPlayerId).toBe("p1");
    expect(off.getView("p2").canCallUno).toBe(false);
    expectActionError(() => act(off, "p2", { type: "call_uno" }), "CANNOT_CALL_UNO");

    const { engine: engine3 } = startEngine({ unoPenaltyCards: 3 }, TWO);
    const rigged = arrange(engine3, {
      hands: { p2: ["red-6-a", "blue-2-a"], p1: ["green-1-a"] },
      discard: ["red-5-a"],
      patch: { currentPlayerId: "p2", currentColor: "red" },
    });
    play(rigged, "p2", "red-6-a", NOW + 1000);
    const challenged = act(rigged, "p1", { type: "challenge_uno" }, NOW + 1500);
    expect(challenged.players.find((p) => p.id === "p2")!.hand).toHaveLength(1 + 3);
    expectInventory(challenged);
  });

  test("stacking draw cards is off by default and can be enabled per room", () => {
    const drawTwo = {
      hands: { p1: ["blue-4-a", "blue-5-a"], p2: ["red-draw_two-b", "blue-6-a", "blue-7-a"] },
      discard: ["red-draw_two-a"],
      topDraws: ["yellow-1-a", "yellow-2-a", "yellow-3-a", "yellow-4-a", "green-7-a", "green-8-a"],
      patch: { currentPlayerId: "p2", currentColor: "red", pendingDraw: 2, pendingDrawType: "draw_two" } as Partial<UnoState>,
    };
    const off = arrange(startEngine({ stacking: false }, TWO).engine, drawTwo);
    expect(off.getView("p2").legalCardIds).toEqual([]);
    expectActionError(() => play(off, "p2", "red-draw_two-b", NOW + 1000), "ILLEGAL_CARD");
    const tookPenalty = act(off, "p2", { type: "draw" }, NOW + 1000);
    expectInventory(tookPenalty);
    expect(tookPenalty.pendingDraw).toBe(0);
    expect(tookPenalty.currentPlayerId).toBe("p1");
    expect(tookPenalty.players.find((p) => p.id === "p2")!.hand).toHaveLength(5);
    expect(tookPenalty.players.find((p) => p.id === "p2")!.hand.slice(-2).map((c) => c.id)).toEqual([
      "yellow-1-a",
      "yellow-2-a",
    ]);

    const on = arrange(startEngine({ stacking: true }, TWO).engine, drawTwo);
    expect(on.getView("p2").legalCardIds).toEqual(["red-draw_two-b"]);
    const stacked = play(on, "p2", "red-draw_two-b", NOW + 1000);
    expectInventory(stacked);
    expect(stacked.pendingDraw).toBe(4);
    expect(stacked.pendingDrawType).toBe("draw_two");
    expect(stacked.currentPlayerId).toBe("p1");
    expect(stacked.phase).toBe("AWAITING_PLAY");
    expect(stacked.players.find((p) => p.id === "p2")!.hand).toHaveLength(2);
    const p1Takes = act(on, "p1", { type: "draw" }, NOW + 2000);
    expectInventory(p1Takes);
    expect(p1Takes.pendingDraw).toBe(0);
    expect(p1Takes.players.find((p) => p.id === "p1")!.hand).toHaveLength(2 + 4);
    expect(p1Takes.currentPlayerId).toBe("p2");

    // A +2 cannot answer a +4 and vice versa; only the same class stacks.
    const vsFourOff = arrange(startEngine({ stacking: false }, TWO).engine, {
      hands: { p1: ["wild_draw_four-b", "blue-4-a"], p2: ["red-3-a", "blue-5-a"] },
      discard: ["wild_draw_four-a"],
      patch: {
        currentPlayerId: "p1",
        currentColor: "blue",
        pendingDraw: 4,
        pendingDrawType: "wild_draw_four",
      } as Partial<UnoState>,
    });
    expectActionError(() => play(vsFourOff, "p1", "wild_draw_four-b", NOW + 1000), "ILLEGAL_CARD");
    const vsFourOn = arrange(startEngine({ stacking: true }, TWO).engine, {
      hands: { p1: ["wild_draw_four-b", "blue-4-a", "blue-8-a"], p2: ["red-3-a", "blue-5-a"] },
      discard: ["wild_draw_four-a"],
      patch: {
        currentPlayerId: "p1",
        currentColor: "blue",
        pendingDraw: 4,
        pendingDrawType: "wild_draw_four",
      } as Partial<UnoState>,
    });
    const fourOnFour = play(vsFourOn, "p1", "wild_draw_four-b", NOW + 1000);
    expect(fourOnFour.phase).toBe("AWAITING_WILD_COLOR");
    expect(fourOnFour.pendingDraw).toBe(8);
    const colored = act(vsFourOn, "p1", { type: "choose_color", color: "green" }, NOW + 1500);
    expect(colored.phase).toBe("AWAITING_PLAY");
    expect(colored.pendingDraw).toBe(8);
    expect(colored.currentPlayerId).toBe("p2");
    expect(colored.currentColor).toBe("green");
    const p2Takes = act(vsFourOn, "p2", { type: "draw" }, NOW + 2000);
    expectInventory(p2Takes);
    expect(p2Takes.players.find((p) => p.id === "p2")!.hand).toHaveLength(2 + 8);
    expect(p2Takes.pendingDraw).toBe(0);
  });

  test("wild cards: color choice, Wild Draw Four legality, and the turned-up wild opener", () => {
    const { engine } = startEngine({}, TWO);
    const wild = arrange(engine, {
      hands: { p1: ["green-5-a", "blue-1-a"], p2: ["wild-a", "blue-2-a", "blue-3-a"] },
      discard: ["red-3-a"],
      patch: { currentPlayerId: "p2", currentColor: "red" },
    });
    expect(wild.getView("p2").legalCardIds).toContain("wild-a");
    const played = play(wild, "p2", "wild-a", NOW + 1000);
    expectInventory(played);
    expect(played.phase).toBe("AWAITING_WILD_COLOR");
    expect(played.pendingWildPlayerId).toBe("p2");
    expect(played.currentPlayerId).toBe("p2");
    expect(played.actingPlayerId).toBe("p2");
    expect(played.currentColor).toBe("red"); // unchanged until a colour is named
    expect(wild.getView("p2").canChooseColor).toBe(true);
    expect(wild.getView("p1").canChooseColor).toBe(false);
    expectActionError(() => act(wild, "p1", { type: "choose_color", color: "green" }), "NOT_YOUR_TURN");
    expectActionError(() => act(wild, "p2", { type: "choose_color", color: "purple" as UnoColor }), "INVALID_COLOR");
    expectActionError(() => play(wild, "p1", "green-5-a"), "INVALID_ACTION");
    const chose = act(wild, "p2", { type: "choose_color", color: "green" }, NOW + 1500);
    expectInventory(chose);
    expect(chose.phase).toBe("AWAITING_PLAY");
    expect(chose.currentColor).toBe("green");
    expect(chose.pendingWildPlayerId).toBeNull();
    expect(chose.currentPlayerId).toBe("p1");
    expect(chose.actingPlayerId).toBe("p1");
    expect(wild.getView("p1").legalCardIds).toEqual(["green-5-a"]);
    // Wrong colour is rejected; matching colour works.
    expectActionError(() => play(wild, "p1", "blue-1-a", NOW + 2000), "ILLEGAL_CARD");
    const next = play(wild, "p1", "green-5-a", NOW + 2000);
    expect(next.currentPlayerId).toBe("p2");
    expectInventory(next);

    // Wild Draw Four cannot be played while holding a card of the current colour.
    const illegalFour = arrange(engine, {
      hands: { p1: ["blue-4-a", "blue-5-a"], p2: ["blue-1-a", "wild_draw_four-a", "blue-6-a"] },
      discard: ["blue-3-a"],
      patch: { currentPlayerId: "p2", currentColor: "blue" },
    });
    expect(illegalFour.getView("p2").legalCardIds).not.toContain("wild_draw_four-a");
    expectActionError(() => play(illegalFour, "p2", "wild_draw_four-a", NOW + 1000), "ILLEGAL_CARD");
    const legalFour = arrange(engine, {
      hands: { p1: ["blue-4-a", "blue-5-a"], p2: ["red-1-a", "wild_draw_four-a", "green-6-a"] },
      discard: ["blue-3-a"],
      patch: { currentPlayerId: "p2", currentColor: "blue" },
    });
    expect(legalFour.getView("p2").legalCardIds).toContain("wild_draw_four-a");
    const four = play(legalFour, "p2", "wild_draw_four-a", NOW + 1000);
    expect(four.phase).toBe("AWAITING_WILD_COLOR");
    expect(four.pendingDraw).toBe(4);
    const fourColored = act(legalFour, "p2", { type: "choose_color", color: "yellow" }, NOW + 1500);
    expect(fourColored.pendingDraw).toBe(4);
    expect(fourColored.currentPlayerId).toBe("p1");
    expect(fourColored.pendingDrawType).toBe("wild_draw_four");
    const forced = act(legalFour, "p1", { type: "draw" }, NOW + 2000);
    expect(forced.players.find((p) => p.id === "p1")!.hand).toHaveLength(2 + 4);
    expectInventory(forced);
    expect(forced.currentPlayerId).toBe("p2");

    // A wild turned up at the start: the first player names the colour AND then plays.
    const opening = arrange(engine, {
      hands: { p1: ["blue-1-a", "blue-2-a"], p2: ["green-2-a", "green-3-a"] },
      discard: ["wild-a"],
      patch: {
        phase: "AWAITING_WILD_COLOR",
        initialWild: true,
        pendingWildPlayerId: "p2",
        currentColor: null,
        currentPlayerId: "p2",
        actingPlayerId: "p2",
      } as Partial<UnoState>,
    });
    expect(opening.getView("p2").canChooseColor).toBe(true);
    const opener = act(opening, "p2", { type: "choose_color", color: "green" }, NOW + 500);
    expectInventory(opener);
    expect(opener.phase).toBe("AWAITING_PLAY");
    expect(opener.initialWild).toBe(false);
    expect(opener.currentColor).toBe("green");
    expect(opener.currentPlayerId).toBe("p2");
    expect(opener.actingPlayerId).toBe("p2");
    const openerPlayed = play(opening, "p2", "green-2-a", NOW + 900);
    expect(openerPlayed.currentPlayerId).toBe("p1");
    expectInventory(openerPlayed);
  });

  test("jump-in is off by default and allows only an identical card out of turn when enabled", () => {
    const rig = (engine: UnoEngine, p1Extra = true) =>
      arrange(engine, {
        hands: {
          p1: p1Extra ? ["red-5-b", "blue-3-a", "blue-4-a"] : ["red-5-b", "blue-3-a"],
          p2: ["green-1-a", "green-2-a", "green-3-a"],
        },
        discard: ["red-5-a"],
        patch: { currentPlayerId: "p2", currentColor: "red" },
      });
    const off = rig(startEngine({ jumpIn: false }, TWO).engine);
    expect(off.getView("p1").jumpInCardIds).toEqual([]);
    expectActionError(() => play(off, "p1", "red-5-b", NOW + 1000), "NOT_YOUR_TURN");

    const on = rig(startEngine({ jumpIn: true }, TWO).engine);
    expect(unoCardsIdentical(createUnoDeck().find((c) => c.id === "red-5-b")!, createUnoDeck().find((c) => c.id === "red-5-a")!)).toBe(true);
    expect(on.getView("p1").jumpInCardIds).toEqual(["red-5-b"]);
    expect(on.getView("p1").legalCardIds).toEqual(["red-5-b"]);
    expect(on.getView("p2").jumpInCardIds).toEqual([]);
    expect(on.getView("p2").legalCardIds).toEqual([]);
    // Different rank/colour is not identical.
    const nonIdentical = rig(startEngine({ jumpIn: true }, TWO).engine);
    expectActionError(() => play(nonIdentical, "p1", "blue-3-a", NOW + 1000), "ILLEGAL_CARD");
    const jumped = play(on, "p1", "red-5-b", NOW + 1000);
    expectInventory(jumped);
    expect(jumped.phase).toBe("AWAITING_PLAY");
    expect(jumped.players.find((p) => p.id === "p1")!.hand).toHaveLength(2);
    expect(jumped.currentPlayerId).toBe("p2");
    expect(jumped.actingPlayerId).toBe("p2");
    expect(jumped.lastAction).toMatchObject({ type: "play", playerId: "p1", card: { id: "red-5-b" } });

    // Jump-in cannot answer a pending draw penalty.
    const pen = arrange(startEngine({ jumpIn: true }, TWO).engine, {
      hands: { p1: ["red-draw_two-b", "blue-3-a", "blue-4-a"], p2: ["green-1-a", "green-2-a", "green-3-a"] },
      discard: ["red-draw_two-a"],
      patch: { currentPlayerId: "p2", currentColor: "red", pendingDraw: 2, pendingDrawType: "draw_two" } as Partial<UnoState>,
    });
    expect(pen.getView("p1").jumpInCardIds).toEqual([]);
    expectActionError(() => play(pen, "p1", "red-draw_two-b", NOW + 1000), "NOT_YOUR_TURN");
    // ...and is blocked while a UNO challenge window is open.
    const window = arrange(startEngine({ jumpIn: true }, THREE).engine, {
      hands: {
        p1: ["red-5-b", "blue-3-a", "blue-4-a"],
        p2: ["green-1-a", "green-2-a"],
        p3: ["green-3-a", "green-4-a"],
      },
      discard: ["red-5-a"],
      patch: { currentPlayerId: "p2", currentColor: "red", phase: "AWAITING_UNO_CHALLENGE", pendingUnoPlayerId: "p2" },
    });
    expect(window.getView("p1").jumpInCardIds).toEqual([]);
    expectActionError(() => play(window, "p1", "red-5-b", NOW + 1000), "INVALID_ACTION");
  });

  test("reverse flips direction (and acts as a skip heads-up), skip skips, draw two passes a penalty", () => {
    const { engine } = startEngine({}, THREE);
    const rigged = arrange(engine, {
      hands: {
        p1: ["red-reverse-a", "red-draw_two-a", "blue-1-a", "blue-4-a"],
        p2: ["red-2-a", "red-3-a"],
        p3: ["red-skip-b", "blue-2-a", "blue-3-a", "blue-5-a"],
      },
      discard: ["red-3-b"],
      topDraws: ["yellow-1-a", "yellow-2-a", "yellow-3-a", "yellow-4-a"],
      patch: { currentPlayerId: "p1", currentColor: "red", direction: 1 },
    });
    const reversed = play(rigged, "p1", "red-reverse-a", NOW + 1000);
    expectInventory(reversed);
    expect(reversed.direction).toBe(-1);
    expect(reversed.currentPlayerId).toBe("p3");
    expect(reversed.actingPlayerId).toBe("p3");
    expect(reversed.phase).toBe("AWAITING_PLAY");
    expect(reversed.players.find((p) => p.id === "p1")!.hand).toHaveLength(3);

    const skipped = play(rigged, "p3", "red-skip-b", NOW + 2000);
    expectInventory(skipped);
    expect(skipped.direction).toBe(-1);
    // Counter-clockwise from p3(seat 2): p2(seat 1) is skipped, so p1(seat 0) acts.
    expect(skipped.currentPlayerId).toBe("p1");
    expect(skipped.actingPlayerId).toBe("p1");

    const two = play(rigged, "p1", "red-draw_two-a", NOW + 3000);
    expectInventory(two);
    expect(two.direction).toBe(-1);
    expect(two.pendingDraw).toBe(2);
    expect(two.pendingDrawType).toBe("draw_two");
    expect(two.currentPlayerId).toBe("p3"); // counter-clockwise from p1(0) → p3(2)
    expect(two.players.find((p) => p.id === "p3")!.hand).toHaveLength(3);
    // p3 must draw (stacking is off), taking 2 cards and losing the turn.
    expect(two.players.find((p) => p.id === "p1")!.hand.map((c) => c.id)).toEqual(["blue-1-a", "blue-4-a"]);
    const took = act(rigged, "p3", { type: "draw" }, NOW + 4000);
    expectInventory(took);
    expect(took.pendingDraw).toBe(0);
    expect(took.pendingDrawType).toBeNull();
    expect(took.players.find((p) => p.id === "p3")!.hand).toHaveLength(5);
    expect(took.players.find((p) => p.id === "p3")!.hand.slice(-2).map((c) => c.id)).toEqual([
      "yellow-1-a",
      "yellow-2-a",
    ]);
    // Counter-clockwise from p3(2) → p2(1).
    expect(took.currentPlayerId).toBe("p2");
    expect(took.actingPlayerId).toBe("p2");

    // Heads-up: a Reverse flips direction and returns the turn to the same player.
    const { engine: twoPlayer } = startEngine({}, TWO);
    const headsUp = arrange(twoPlayer, {
      hands: { p1: ["red-reverse-a", "blue-1-a", "blue-2-a"], p2: ["green-1-a", "green-2-a"] },
      discard: ["red-3-b"],
      patch: { currentPlayerId: "p1", currentColor: "red", direction: 1 },
    });
    const flipped = play(headsUp, "p1", "red-reverse-a", NOW + 1000);
    expect(flipped.direction).toBe(-1);
    expect(flipped.currentPlayerId).toBe("p1");
    expect(flipped.actingPlayerId).toBe("p1");
    expectInventory(flipped);
  });

  test("draw, play-the-drawn-card-or-pass, and turn-clock auto actions", () => {
    const { engine } = startEngine({}, TWO);
    const rigged = arrange(engine, {
      hands: { p2: ["red-6-a"], p1: ["blue-1-a", "blue-2-a"] },
      discard: ["red-5-a"],
      topDraws: ["red-9-a"],
      patch: { currentPlayerId: "p2", currentColor: "red" },
    });
    const drawn = act(rigged, "p2", { type: "draw" }, NOW + 1000);
    expectInventory(drawn);
    expect(drawn.phase).toBe("AWAITING_PLAY");
    expect(drawn.currentPlayerId).toBe("p2");
    expect(drawn.drawnCardId).toBe("red-9-a");
    expect(drawn.players.find((p) => p.id === "p2")!.hand.map((c) => c.id)).toEqual(["red-6-a", "red-9-a"]);
    expect(rigged.getView("p2").legalCardIds).toEqual(["red-9-a"]);
    expect(rigged.getView("p2").canDraw).toBe(false);
    expect(rigged.getView("p2").canPass).toBe(true);
    expectActionError(() => act(rigged, "p2", { type: "draw" }, NOW + 1100), "ALREADY_DREW");
    expectActionError(() => play(rigged, "p2", "red-6-a", NOW + 1100), "ILLEGAL_CARD");
    // Draw another impossible while deciding; pass advances without penalty.
    const passed = act(rigged, "p2", { type: "pass" }, NOW + 1200);
    expectInventory(passed);
    expect(passed.currentPlayerId).toBe("p1");
    expect(passed.drawnCardId).toBeNull();
    expect(passed.players.find((p) => p.id === "p2")!.hand).toHaveLength(2);

    // Playing the drawn card is legal and returns to normal play.
    const second = arrange(engine, {
      hands: { p2: ["red-6-a"], p1: ["blue-1-a", "blue-2-a"] },
      discard: ["red-5-a"],
      topDraws: ["red-9-a"],
      patch: { currentPlayerId: "p2", currentColor: "red" },
    });
    act(second, "p2", { type: "draw" }, NOW + 2000);
    const played = play(second, "p2", "red-9-a", NOW + 2500);
    expectInventory(played);
    // p2 is down to one card without calling UNO, so the challenge window opens first.
    expect(played.phase).toBe("AWAITING_UNO_CHALLENGE");
    expect(played.currentPlayerId).toBe("p1");
    expect(played.drawnCardId).toBeNull();
    expect(played.players.find((p) => p.id === "p2")!.hand.map((c) => c.id)).toEqual(["red-6-a"]);
    expectActionError(() => act(second, "p1", { type: "pass" }, NOW + 2700), "INVALID_ACTION");
    second.applyTimeout(NOW + 5500);
    expect(second.phase).toBe("AWAITING_PLAY");
    expectActionError(() => act(second, "p1", { type: "pass" }, NOW + 6000), "CANNOT_PASS");
    expectActionError(() => play(second, "p2", "red-6-a", NOW + 6000), "NOT_YOUR_TURN");

    // Timeout paths: auto-color, penalty draw, drawn-pass, plain draw-pass.
    const wildState = arrange(engine, {
      hands: { p2: ["red-6-a", "blue-2-a"], p1: ["green-1-a", "green-2-a"] },
      discard: ["wild-a"],
      patch: { phase: "AWAITING_WILD_COLOR", pendingWildPlayerId: "p2", currentColor: null, currentPlayerId: "p2", actingPlayerId: "p2" },
    });
    const timeoutWild = wildState.applyTimeout(NOW + 30_000);
    expectInventory(timeoutWild.state);
    expect(timeoutWild.playerId).toBe("p2");
    expect(timeoutWild.autoAction).toBe("auto_color");
    expect(wildState.phase).toBe("AWAITING_PLAY");
    expect(UNO_COLORS).toContain(wildState.getState().currentColor);
    expect(wildState.getState().currentPlayerId).toBe("p1"); // non-opener wild: next player acts

    const penalty = arrange(engine, {
      hands: { p2: ["red-6-a", "blue-2-a"], p1: ["green-1-a", "green-2-a"] },
      discard: ["red-draw_two-a"],
      patch: { currentPlayerId: "p1", currentColor: "red", pendingDraw: 2, pendingDrawType: "draw_two" } as Partial<UnoState>,
    });
    const timeoutPenalty = penalty.applyTimeout(NOW + 30_000);
    expectInventory(timeoutPenalty.state);
    expect(timeoutPenalty.autoAction).toBe("draw_penalty");
    expect(timeoutPenalty.playerId).toBe("p1");
    expect(penalty.getState().pendingDraw).toBe(0);
    expect(penalty.getState().players.find((p) => p.id === "p1")!.hand).toHaveLength(4);
    expect(penalty.getState().currentPlayerId).toBe("p2");

    const drawPass = arrange(engine, {
      hands: { p2: ["red-6-a"], p1: ["blue-1-a"] },
      discard: ["red-5-a"],
      patch: { currentPlayerId: "p2", currentColor: "red" },
    });
    const timeoutDraw = drawPass.applyTimeout(NOW + 30_000);
    expectInventory(timeoutDraw.state);
    expect(timeoutDraw.autoAction).toBe("draw_pass");
    expect(drawPass.getState().players.find((p) => p.id === "p2")!.hand).toHaveLength(2);
    expect(drawPass.getState().currentPlayerId).toBe("p1");

    const drewThenTimeout = arrange(engine, {
      hands: { p2: ["red-6-a"], p1: ["blue-1-a"] },
      discard: ["red-5-a"],
      topDraws: ["blue-9-a"],
      patch: { currentPlayerId: "p2", currentColor: "red" },
    });
    act(drewThenTimeout, "p2", { type: "draw" }, NOW + 1000);
    const timeoutPass = drewThenTimeout.applyTimeout(NOW + 31_000);
    expectInventory(timeoutPass.state);
    expect(timeoutPass.autoAction).toBe("pass");
    expect(drewThenTimeout.getState().currentPlayerId).toBe("p1");
    expect(drewThenTimeout.getState().players.find((p) => p.id === "p2")!.hand).toHaveLength(2);
  });

  test("empty draw pile reshuffles the discard pile minus its top card with the same RNG", () => {
    const { engine } = startEngine({}, THREE);
    const rigged = arrange(engine, {
      hands: {
        p2: ["green-5-a", "green-6-a"],
        p1: ["green-7-a", "green-8-a"],
        p3: ["green-9-a", "green-1-a"],
      },
      discard: ["blue-1-a"],
      deckEmpty: true,
      patch: { currentPlayerId: "p2", currentColor: "blue" },
    });
    const before = rigged.getState();
    expect(before.deck).toHaveLength(0);
    expect(before.discard).toHaveLength(UNO_DECK_SIZE - 6);
    expect(before.discard[before.discard.length - 1]!.id).toBe("blue-1-a");
    expectInventory(before);
    expect(before.reshuffleCount).toBe(0);
    // No card in p2's hand matches blue, so p2 must draw.
    expect(rigged.getView("p2").legalCardIds).toEqual([]);
    const drawn = act(rigged, "p2", { type: "draw" }, NOW + 1000);
    expectInventory(drawn);
    expect(drawn.reshuffleCount).toBe(1);
    // Top discard is preserved; everything else became the deck minus the drawn card.
    expect(drawn.discard.map((c) => c.id)).toEqual(["blue-1-a"]);
    expect(drawn.players.find((p) => p.id === "p2")!.hand).toHaveLength(3);
    expect(drawn.deck).toHaveLength(UNO_DECK_SIZE - 6 - 1 - 1);
    expect(drawn.drawnCardId).not.toBeNull();
    expect(drawn.players.find((p) => p.id === "p2")!.hand[2]!.id).toBe(drawn.drawnCardId);
    expect(drawn.phase).toBe("AWAITING_PLAY");
    expect(drawn.currentPlayerId).toBe("p2");
    expect(rigged.getView("p2").drawPileCount).toBe(drawn.deck.length);

    // Forced draw (penalty) with an empty draw pile also reshuffles.
    const forced = arrange(engine, {
      hands: {
        p2: ["green-5-a", "green-6-a"],
        p1: ["green-7-a", "green-8-a"],
        p3: ["green-9-a", "green-1-a"],
      },
      discard: ["red-5-a", "red-draw_two-a"],
      deckEmpty: true,
      patch: { currentPlayerId: "p2", currentColor: "red", pendingDraw: 2, pendingDrawType: "draw_two" },
    });
    // Here the top discard is red-draw_two-a; put the pending penalty in flight.
    const beforeForced = forced.getState();
    expect(beforeForced.deck).toHaveLength(0);
    const took = act(forced, "p2", { type: "draw" }, NOW + 1000);
    expectInventory(took);
    expect(took.reshuffleCount).toBe(1);
    expect(took.pendingDraw).toBe(0);
    expect(took.players.find((p) => p.id === "p2")!.hand).toHaveLength(4);
    expect(took.discard.map((c) => c.id)).toEqual(["red-draw_two-a"]);
    expect(took.deck).toHaveLength(beforeForced.discard.length - 1 - 2);
    expect(took.currentPlayerId).toBe("p3"); // clockwise from p2(seat 1) → p3(seat 2)
  });

  test("privacy: views never leak the deck, deck order, other hands or hidden penalties", () => {
    const { engine } = startEngine({}, THREE);
    const rigged = arrange(engine, {
      hands: {
        p1: ["green-1-a", "green-2-a"],
        p2: ["green-3-a", "green-4-a"],
        p3: ["wild-a", "green-5-a"],
      },
      discard: ["red-5-a"],
      topDraws: ["yellow-6-a", "yellow-7-a"],
      patch: { currentPlayerId: "p2", currentColor: "red" },
    });
    for (const viewer of ["p1", "p2", "p3"]) {
      const view = rigged.getView(viewer);
      const text = JSON.stringify(view);
      expect(text).not.toContain("deckOrder");
      expect(text).not.toContain('"deck"');
      expect(view.yourHand.map((c) => c.id)).toEqual(
        rigged.getState().players.find((p) => p.id === viewer)!.hand.map((c) => c.id),
      );
      for (const other of rigged.getState().players) {
        if (other.id === viewer) continue;
        for (const card of other.hand) expect(text).not.toContain(card.id);
      }
    }
    const spectator = rigged.getView("watcher");
    expect(spectator.yourHand).toEqual([]);
    expect(spectator.legalCardIds).toEqual([]);
    expect(spectator.canDraw).toBe(false);
    expect(JSON.stringify(spectator)).not.toContain("green-1-a");
    // Top discard and pile counts are public.
    expect(spectator.topCard?.id).toBe("red-5-a");
    expect(spectator.drawPileCount).toBe(rigged.getState().deck.length);
    expect(spectator.players.map((p) => p.cardCount)).toEqual([2, 2, 2]);
    // Audit snapshot exposes only hand sizes and the private deck order stays server-side.
    const snapshot = rigged.auditSnapshot();
    expect(snapshot.hands).toEqual({ p1: 2, p2: 2, p3: 2 });
    expect((snapshot.deckOrder as unknown[]).length).toBe(UNO_DECK_SIZE);
  });

  test("illegal actions are rejected without mutating state and carry stable error codes", () => {
    const { engine } = startEngine({}, TWO);
    const rigged = arrange(engine, {
      hands: { p2: ["red-6-a", "blue-2-a"], p1: ["green-1-a", "green-2-a"] },
      discard: ["red-5-a"],
      patch: { currentPlayerId: "p2", currentColor: "red" },
    });
    const before = JSON.stringify(rigged.getState());
    const roundId = rigged.getState().roundId!;
    expectActionError(() => play(rigged, "p1", "green-1-a"), "NOT_YOUR_TURN");
    expectActionError(() => play(rigged, "p2", "blue-2-a"), "ILLEGAL_CARD");
    expectActionError(() => play(rigged, "p2", "red-9-a"), "CARD_NOT_IN_HAND");
    expectActionError(() => rigged.applyAction("p2", { roundId, type: "play" }, NOW), "INVALID_ACTION");
    expectActionError(
      () => rigged.applyAction("p2", { roundId: "OLD-ROUND", type: "play", cardId: "red-6-a" }, NOW),
      "STALE_ROUND",
    );
    expectActionError(() => rigged.applyAction("p2", { roundId, type: "dance" }, NOW), "INVALID_ACTION");
    expectActionError(() => rigged.applyAction("p1", { roundId, type: "call_uno" }, NOW), "NOT_YOUR_TURN");
    expectActionError(() => rigged.applyAction("ghost", { roundId, type: "play", cardId: "red-6-a" }, NOW), "NOT_IN_ROUND");
    expectActionError(() => act(rigged, "p2", { type: "pass" }, NOW), "CANNOT_PASS");
    expectActionError(() => act(rigged, "p1", { type: "draw" }, NOW), "NOT_YOUR_TURN");
    expectActionError(() => act(rigged, "p2", { type: "choose_color", color: "blue" }, NOW), "NO_PENDING_WILD");
    expectActionError(() => act(rigged, "p2", { type: "challenge_uno" }, NOW), "NO_PENDING_UNO");
    expect(JSON.stringify(rigged.getState())).toBe(before);

    // Finished round rejects further actions as inactive / stale.
    const finish = arrange(engine, {
      hands: { p2: ["red-6-a"], p1: ["green-1-a", "green-2-a"] },
      discard: ["red-5-a"],
      patch: { currentPlayerId: "p2", currentColor: "red" },
    });
    play(finish, "p2", "red-6-a", NOW + 1000);
    expect(finish.phase).toBe("ROUND_COMPLETE");
    const final = finish.getState();
    expectActionError(
      () => finish.applyAction("p2", { roundId: final.roundId!, type: "draw" }, NOW + 2000),
      "ROUND_NOT_ACTIVE",
    );
    expectActionError(
      () => finish.applyAction("p2", { roundId: "TST001-R0000", type: "draw" }, NOW + 2000),
      "STALE_ROUND",
    );
    expectInventory(finish.getState());
  });

  test("forfeit ends a two-player round for the last player standing; non-active forfeit just sits out", () => {
    const { engine } = startEngine({}, TWO);
    const rigged = arrange(engine, {
      hands: { p2: ["red-6-a", "blue-2-a"], p1: ["blue-7-a", "green-8-a"] },
      discard: ["red-5-a"],
      patch: { currentPlayerId: "p2", currentColor: "red" },
    });
    const outcome = rigged.forceFold("p1", NOW + 1000);
    expect(outcome.changed).toBe(true);
    expectInventory(outcome.state);
    expect(outcome.state.phase).toBe("ROUND_COMPLETE");
    expect(outcome.state.roundResult).toMatchObject({
      winnerId: "p2",
      reason: "last_player",
      pointsAwarded: pointsOf(["blue-7-a", "green-8-a"]),
      matchComplete: true,
    });
    expect(outcome.state.players.find((p) => p.id === "p1")).toMatchObject({ forfeited: true, sittingOut: true });
    expect(outcome.state.players.find((p) => p.id === "p2")!.hand).toHaveLength(2);
    expect(rigged.forceFold("p1", NOW + 1500).changed).toBe(false);
    expectInventory(rigged.getState());
    expect(outcome.events.length).toBeGreaterThan(0);

    // Not in a round: forceFold only sets sittingOut, phase unchanged.
    const merged = validateUnoSettings({}, DEFAULT_UNO_SETTINGS);
    const idleRoom = roomOf("TST001", TWO, merged);
    const idle = new UnoEngine({ roomCode: "TST001", settings: merged, players: TWO, rng: () => 0 });
    idle.forceFold("p2", NOW + 100);
    expect(idle.getState().phase).toBe("WAITING");
    expect(idle.getState().players.find((p) => p.id === "p2")!.sittingOut).toBe(true);
    void idleRoom;
  });

  test("startRound needs two connected non-sitting-out players and resets match state cleanly", () => {
    const settings = validateUnoSettings({}, DEFAULT_UNO_SETTINGS);
    const room = roomOf("TST001", TWO, settings);
    const engine = new UnoEngine({ roomCode: "TST001", settings, players: TWO, rng: () => 0 });
    const oneSeated: GameRoomContext<UnoSettings> = {
      ...room,
      seats: room.seats.map((s) => (s.id === "p1" ? { ...s, sittingOut: true } : s)),
    };
    const tooFew = engine.startRound(oneSeated, NOW + 1000);
    expect(tooFew.started).toBe(false);
    expect(engine.phase).toBe("WAITING");
    expect(tooFew.events).toEqual([]);
    const ok = engine.startRound(room, NOW + 2000);
    expect(ok.started).toBe(true);
    expect(ok.events.length).toBeGreaterThan(0);
    expectInventory(engine.getState());
    expect(engine.getState().dealerId).toBe("p1");
    expect(engine.getState().players.every((p) => p.hand.length === UNO_HAND_SIZE)).toBe(true);
    expect(engine.getState().roundNumber).toBe(1);
    // Mid-round sync is a no-op, so a departing member never disturbs live hands.
    const reducedRoom: GameRoomContext<UnoSettings> = { ...room, seats: room.seats.filter((s) => s.id !== "p2") };
    expect(engine.syncRoom(reducedRoom).players.map((p) => p.id)).toEqual(["p1", "p2"]);
    // Once the round has settled, sync drops the departed seat and returns its cards to the deck.
    engine.forceFold("p2", NOW + 100_000);
    const synced = engine.syncRoom(reducedRoom);
    expectInventory(synced);
    expect(synced.players.map((p) => p.id)).toEqual(["p1"]);
    expect(synced.players[0]!.hand).toHaveLength(UNO_HAND_SIZE);
  });
});
