import {
  CALLBREAK_LIMITS,
  CallbreakEngine,
  DEFAULT_CALLBREAK_SETTINGS,
  SettingsError,
  assertCallbreakInventory,
  callbreakCardKey,
  callbreakDealScoreTenths,
  callbreakTrickWinner,
  createDeck,
  parseCallbreakCard,
  validateCallbreakSettings,
  type CallbreakPlayerState,
  type CallbreakSettings,
  type CallbreakState,
  type CallbreakTrickPlay,
  type Card,
  type GameRoomContext,
  type Rank,
  type RoomView,
  type Suit,
} from "@stj/shared";
import {
  AuditLogger,
  CallbreakGameAdapter,
  MemoryRepository,
  MemoryStateStore,
  RoomError,
  RoomService,
  SUPPORTED_GAME_TYPES,
  createAllGameAdapters,
} from "../src/testing";

const FULL_DECK = createDeck();
const SUITS: readonly Suit[] = ["c", "d", "h", "s"];
const RANKS: readonly Rank[] = ["2", "3", "4", "5", "6", "7", "8", "9", "T", "J", "Q", "K", "A"];

function card(rank: Rank, suit: Suit): Card {
  return { rank, suit };
}

function keyOf(c: Card): string {
  return callbreakCardKey(c);
}

function rankOf(rank: Rank): number {
  return RANKS.indexOf(rank) + 2;
}

function suitOrder(suit: Suit): number {
  return SUITS.indexOf(suit);
}

/** Independent lowest-legal oracle matching the documented house auto-play policy. */
function lowestLegal(hand: readonly Card[], ledSuit: Suit | null): Card {
  const follow = ledSuit ? hand.filter((c) => c.suit === ledSuit) : [];
  const pool = follow.length > 0 ? follow : hand;
  return pool
    .slice()
    .sort((a, b) => {
      const diff = rankOf(a.rank) - rankOf(b.rank);
      return diff !== 0 ? diff : suitOrder(a.suit) - suitOrder(b.suit);
    })[0]!;
}

function makeEnv(adapter = new CallbreakGameAdapter()) {
  let now = 1_700_000_000_000;
  const svc = new RoomService({
    store: new MemoryStateStore(),
    repo: new MemoryRepository(),
    audit: new AuditLogger({ dir: null }),
    adapter,
    config: { reconnectGraceMs: 1000, handDelayMs: 2000, roomTtlMs: 60_000, deadlineTickMs: 50 },
    clock: () => now,
    log: { debug() {}, info() {}, warn() {}, error() {} },
  });
  return {
    svc,
    now: () => now,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

async function viewOf(svc: RoomService, code: string, playerId: string): Promise<RoomView> {
  const view = await svc.getRoomView(code, playerId);
  if (!view) throw new Error(`No room view for ${playerId}`);
  return view;
}

function callbreakOf(view: RoomView) {
  if (!view.callbreak) throw new Error("View has no Callbreak state");
  return view.callbreak;
}

async function expectRoomError(promise: Promise<unknown>, code: string): Promise<void> {
  try {
    await promise;
  } catch (err) {
    expect(err).toBeInstanceOf(RoomError);
    expect((err as RoomError).code).toBe(code);
    return;
  }
  throw new Error(`Expected RoomError ${code} but call succeeded`);
}

function errorCodeOf(fn: () => unknown): string {
  try {
    fn();
  } catch (err) {
    return (err as { code?: string }).code ?? "NO_CODE";
  }
  throw new Error("Expected IllegalActionError");
}

function expectSettingsError(fn: () => unknown): void {
  expect(fn).toThrow(SettingsError);
}

/* ------------------------------------------------------------------ */
/* Fixed deals for pure engine tests                                   */
/* ------------------------------------------------------------------ */

/**
 * Partition all 52 cards into four 13-card hands:
 * - east (p1): every club
 * - south (p2): diamonds 2..Q plus ♠2 ♠3 (so void in clubs, holds trumps)
 * - west (p3): every heart
 * - north (p4): spades 4..A plus ♦K ♦A
 * Nobody can follow a club lead, so a trump can win trick one; afterwards
 * p2 must follow spades when p4 leads one.
 */
function fixedHands(): Record<string, Card[]> {
  const clubs = RANKS.map((r) => card(r, "c"));
  const hearts = RANKS.map((r) => card(r, "h"));
  const diamonds = RANKS.map((r) => card(r, "d"));
  const spades = RANKS.map((r) => card(r, "s"));
  return {
    p1: clubs,
    p2: [...diamonds.slice(0, 11), spades[0]!, spades[1]!],
    p3: hearts,
    p4: [...spades.slice(2), diamonds[11]!, diamonds[12]!],
  };
}

interface RigOptions {
  phase?: CallbreakState["phase"];
  dealerId?: string;
  acting?: string;
  bids?: Record<string, number | null>;
  tricks?: Record<string, number>;
  inDeal?: string[];
  forfeited?: string[];
  settings?: Partial<CallbreakSettings>;
}

const PLAYER_NAMES: Record<string, string> = { p1: "East", p2: "South", p3: "West", p4: "North" };

function rigCallbreak(
  hands: Record<string, Card[]>,
  opts: RigOptions = {},
): CallbreakState {
  const settings: CallbreakSettings = { ...DEFAULT_CALLBREAK_SETTINGS, ...(opts.settings ?? {}) };
  const ids = ["p1", "p2", "p3", "p4"];
  const used = new Set<string>();
  let total = 0;
  for (const id of ids) {
    for (const c of hands[id] ?? []) {
      const key = `${c.rank}${c.suit}`;
      if (used.has(key)) throw new Error(`rigCallbreak: duplicate card ${key}`);
      used.add(key);
      total += 1;
    }
  }
  const ids13 = ids.filter((id) => (hands[id] ?? []).length === 13);
  const phase = opts.phase ?? "BIDDING";
  const inDeal = opts.inDeal ?? (total === 52 && ids13.length === 4 ? ids : []);
  const players: CallbreakPlayerState[] = ids.map((id, seat) => ({
    id,
    name: PLAYER_NAMES[id]!,
    seat,
    connected: true,
    isHost: seat === 0,
    sittingOut: (opts.forfeited ?? []).includes(id),
    forfeited: (opts.forfeited ?? []).includes(id),
    inDeal: inDeal.includes(id),
    hand: (hands[id] ?? []).map((c) => ({ ...c })),
    bid: opts.bids?.[id] ?? null,
    tricksWon: opts.tricks?.[id] ?? 0,
    scoreTenths: 0,
    lastDealTenths: 0,
  }));
  const dealerId = opts.dealerId ?? "p4";
  const firstAfterDealer = () => {
    const dealerIdx = players.findIndex((p) => p.id === dealerId);
    for (let step = 1; step <= 4; step++) {
      const cand = players[(dealerIdx + step) % 4]!;
      if (cand.inDeal) return cand.id;
    }
    return players[(dealerIdx + 1) % 4]!.id;
  };
  const acting = opts.acting ?? firstAfterDealer();
  const deck = FULL_DECK.filter((c) => !used.has(`${c.rank}${c.suit}`)).map((c) => ({ ...c }));
  return {
    roomCode: "RIGCB1",
    gameType: "callbreak",
    dealId: "RIGCB1-C0001",
    dealNumber: 1,
    matchNumber: 1,
    matchDeal: 1,
    phase,
    settings,
    deck,
    deckOrder: FULL_DECK.map((c) => ({ ...c })),
    players,
    dealerId,
    currentPlayerId: acting,
    actingPlayerId: acting,
    actionDeadline: 1000 + settings.turnSeconds * 1000,
    trickNumber: 0,
    currentTrick: [],
    ledSuit: null,
    lastTrick: null,
    turnSeq: 1,
    actionSeq: 0,
    lastAction: null,
    actions: [],
    roundResult: null,
    matchWinnerIds: null,
    startedAt: 1000,
    completedAt: null,
  };
}

function fullBids(engine: CallbreakEngine, bids: Record<string, number>, now = 2000): void {
  for (const id of ["p1", "p2", "p3", "p4"]) {
    const state = engine.getState();
    if (state.phase !== "BIDDING") break;
    if (state.actingPlayerId === id) {
      engine.applyAction(id, { dealId: state.dealId, type: "bid", bid: bids[id]! }, now);
      now += 100;
    }
  }
}

/* ------------------------------------------------------------------ */
/* Scoring, tricks, parsing, settings                                  */
/* ------------------------------------------------------------------ */

describe("Callbreak scoring, trick rules and settings", () => {
  test("deal scores stay in integer tenths: met bid = bid + 0.1×overtricks, failed = −bid", () => {
    expect(callbreakDealScoreTenths(1, 1)).toBe(10);
    expect(callbreakDealScoreTenths(2, 2)).toBe(20);
    expect(callbreakDealScoreTenths(2, 5)).toBe(23);
    expect(callbreakDealScoreTenths(3, 4)).toBe(31);
    expect(callbreakDealScoreTenths(1, 0)).toBe(-10);
    expect(callbreakDealScoreTenths(4, 3)).toBe(-40);
    expect(callbreakDealScoreTenths(13, 13)).toBe(130);
    expect(Number.isInteger(callbreakDealScoreTenths(7, 9))).toBe(true);
  });

  test("trick winner: a trump beats everything, highest trump wins, otherwise highest of the led suit", () => {
    const plays = (spec: Array<[string, Card]>): CallbreakTrickPlay[] =>
      spec.map(([playerId, c]) => ({ playerId, card: c }));

    // Lowest spade beats the ace of the led suit.
    expect(
      callbreakTrickWinner(
        plays([
          ["p1", card("A", "h")],
          ["p2", card("2", "s")],
          ["p3", card("K", "h")],
          ["p4", card("Q", "c")],
        ]),
        "h",
      ),
    ).toBe("p2");
    // Multiple trumps: highest spade wins regardless of seat order.
    expect(
      callbreakTrickWinner(
        plays([
          ["p1", card("A", "s")],
          ["p2", card("2", "d")],
          ["p3", card("5", "s")],
          ["p4", card("K", "s")],
        ]),
        "d",
      ),
    ).toBe("p1");
    // No trump: off-suit cards cannot win; highest card of the led suit wins.
    expect(
      callbreakTrickWinner(
        plays([
          ["p1", card("9", "c")],
          ["p2", card("K", "c")],
          ["p3", card("A", "d")],
          ["p4", card("Q", "c")],
        ]),
        "c",
      ),
    ).toBe("p2");
    // Follow-suit order does not matter: only the highest of the led suit or trump wins.
    expect(
      callbreakTrickWinner(
        plays([
          ["p1", card("T", "h")],
          ["p2", card("A", "h")],
          ["p3", card("2", "s")],
          ["p4", card("3", "s")],
        ]),
        "h",
      ),
    ).toBe("p4");
  });

  test("card parsing accepts card objects and strings, rejects junk", () => {
    expect(parseCallbreakCard({ rank: "A", suit: "s" })).toEqual({ rank: "A", suit: "s" });
    expect(parseCallbreakCard({ rank: "t", suit: "H" })).toEqual({ rank: "T", suit: "h" });
    expect(parseCallbreakCard({ rank: "10", suit: "D" })).toEqual({ rank: "T", suit: "d" });
    expect(parseCallbreakCard("As")).toEqual({ rank: "A", suit: "s" });
    expect(parseCallbreakCard("10h")).toEqual({ rank: "T", suit: "h" });
    expect(parseCallbreakCard("2C")).toEqual({ rank: "2", suit: "c" });
    expect(parseCallbreakCard("Zz")).toBeNull();
    expect(parseCallbreakCard("1s")).toBeNull();
    expect(parseCallbreakCard("s")).toBeNull();
    expect(parseCallbreakCard("")).toBeNull();
    expect(parseCallbreakCard(null)).toBeNull();
    expect(parseCallbreakCard([])).toBeNull();
    expect(parseCallbreakCard({ rank: "A" })).toBeNull();
    expect(parseCallbreakCard({ rank: "A", suit: "x" })).toBeNull();
  });

  test("settings validation pins four seats and sane deals/clocks", () => {
    expect(validateCallbreakSettings(undefined)).toEqual(DEFAULT_CALLBREAK_SETTINGS);
    expect(validateCallbreakSettings({ deals: 3 }, { ...DEFAULT_CALLBREAK_SETTINGS, turnSeconds: 20 })).toMatchObject({
      deals: 3,
      maxPlayers: 4,
      turnSeconds: 20,
    });
    expect(validateCallbreakSettings(null)).toEqual(DEFAULT_CALLBREAK_SETTINGS);
    expectSettingsError(() => validateCallbreakSettings({ deals: 0 }));
    expectSettingsError(() => validateCallbreakSettings({ deals: 21 }));
    expectSettingsError(() => validateCallbreakSettings({ deals: 2.5 }));
    expectSettingsError(() => validateCallbreakSettings({ maxPlayers: 3 }));
    expectSettingsError(() => validateCallbreakSettings({ maxPlayers: 5 }));
    expectSettingsError(() => validateCallbreakSettings({ turnSeconds: 4 }));
    expectSettingsError(() => validateCallbreakSettings({ turnSeconds: 121 }));
    expectSettingsError(() => validateCallbreakSettings({ turnSeconds: Number.NaN }));
    expectSettingsError(() => validateCallbreakSettings("bad" as unknown as Partial<CallbreakSettings>));
    expectSettingsError(() => validateCallbreakSettings([] as unknown as Partial<CallbreakSettings>));
    expect(CALLBREAK_LIMITS).toMatchObject({ players: 4, handSize: 13, tricksPerDeal: 13, minBid: 1, maxBid: 13 });
  });
});

/* ------------------------------------------------------------------ */
/* Pure engine rules                                                   */
/* ------------------------------------------------------------------ */

describe("Callbreak engine rules", () => {
  test("deal gives four players 13 private cards each and opens bidding left of the dealer", () => {
    const settings: CallbreakSettings = { ...DEFAULT_CALLBREAK_SETTINGS, deals: 2, maxPlayers: 4, turnSeconds: 20 };
    const players = ["a", "b", "c", "d"].map((id, seat) => ({ id, name: id.toUpperCase(), seat }));
    const engine = new CallbreakEngine({ roomCode: "RIGCB2", settings, players, rng: () => 0 });
    const room: GameRoomContext<CallbreakSettings> = {
      code: "RIGCB2",
      gameType: "callbreak",
      hostId: "a",
      settings,
      seats: players.map((p) => ({ ...p, isHost: p.id === "a", connected: true, sittingOut: false })),
    };

    // Fewer than four eligible seats cannot deal.
    const short = engine.startRound({ ...room, seats: room.seats.slice(0, 3) }, 10_000);
    expect(short.started).toBe(false);
    expect(engine.getState().phase).toBe("WAITING");

    const started = engine.startRound(room, 10_000);
    expect(started.started).toBe(true);
    let state = engine.getState();
    expect(state).toMatchObject({
      phase: "BIDDING",
      dealId: "RIGCB2-C0001",
      dealNumber: 1,
      matchNumber: 1,
      matchDeal: 1,
      dealerId: "a",
      currentPlayerId: "b",
      actingPlayerId: "b",
      trickNumber: 0,
      actionDeadline: 30_000,
    });
    expect(state.deck).toHaveLength(0);
    expect(state.players.every((p) => p.inDeal && !p.forfeited && p.bid === null && p.tricksWon === 0)).toBe(true);
    expect(state.players.map((p) => p.hand.length)).toEqual([13, 13, 13, 13]);
    assertCallbreakInventory(state);
    expect(new Set(state.players.flatMap((p) => p.hand.map(keyOf))).size).toBe(52);
    expect(started.events.map((e) => e.text).join(" | ")).toContain("Deal 1 of 2");

    // A view contains only the viewer's hand and never the deck order.
    const bView = engine.getView("b");
    expect(bView.yourHand.map(keyOf)).toEqual(state.players.find((p) => p.id === "b")!.hand.map(keyOf));
    expect(bView.yourHand).toHaveLength(13);
    expect(bView.canBid).toBe(true);
    expect(bView.canPlay).toBe(false);
    expect(bView.trickNumber).toBe(0);
    expect(bView.players.map((p) => p.cardCount)).toEqual([13, 13, 13, 13]);
    expect(bView.players.every((p) => !("hand" in p))).toBe(true);
    expect(JSON.stringify(bView)).not.toContain("deckOrder");
    expect(JSON.stringify(bView)).not.toContain('"rank":"A","suit":"s"');
    expect(engine.getView("c").canBid).toBe(false);
    const aView = engine.getView("a");
    const cHandKeys = state.players.find((p) => p.id === "c")!.hand.map(keyOf);
    const rawA = JSON.stringify(aView);
    for (const c of state.players.find((p) => p.id === "c")!.hand) {
      const uniq = `${c.rank}${c.suit}`;
      if (!state.players.find((p) => p.id === "a")!.hand.map(keyOf).includes(uniq)) {
        expect(rawA).not.toContain(`"rank":"${c.rank}","suit":"${c.suit}"`);
      }
    }
    expect(cHandKeys).toHaveLength(13);
  });

  test("bidding enforces 1–13 and fixed turn order, then play opens left of the dealer", () => {
    const engine = new CallbreakEngine({
      roomCode: "RIGCB3",
      settings: DEFAULT_CALLBREAK_SETTINGS,
      players: ["a", "b", "c", "d"].map((id, seat) => ({ id, name: id.toUpperCase(), seat })),
      rng: () => 0,
    });
    const seats = ["a", "b", "c", "d"].map((id, seat) => ({
      id,
      name: id.toUpperCase(),
      seat,
      isHost: id === "a",
      connected: true,
      sittingOut: false,
    }));
    engine.startRound({ code: "RIGCB3", gameType: "callbreak", hostId: "a", settings: DEFAULT_CALLBREAK_SETTINGS, seats }, 5000);
    const dealId = engine.getState().dealId!;

    // Invalid bids and out-of-turn attempts leave the state untouched.
    const before = engine.getState();
    expect(errorCodeOf(() => engine.applyAction("b", { dealId, type: "bid", bid: 0 }, 5100))).toBe("INVALID_BID");
    expect(errorCodeOf(() => engine.applyAction("b", { dealId, type: "bid", bid: 14 }, 5100))).toBe("INVALID_BID");
    expect(errorCodeOf(() => engine.applyAction("b", { dealId, type: "bid", bid: 2.5 }, 5100))).toBe("INVALID_BID");
    expect(errorCodeOf(() => engine.applyAction("b", { dealId, type: "bid", bid: "2" }, 5100))).toBe("INVALID_BID");
    expect(errorCodeOf(() => engine.applyAction("b", { dealId: "OLD", type: "bid", bid: 2 }, 5100))).toBe("STALE_ROUND");
    expect(errorCodeOf(() => engine.applyAction("a", { dealId, type: "bid", bid: 2 }, 5100))).toBe("NOT_YOUR_TURN");
    expect(errorCodeOf(() => engine.applyAction("b", { dealId, type: "play", card: { rank: "A", suit: "s" } }, 5100))).toBe(
      "CANNOT_BID",
    );
    expect(errorCodeOf(() => engine.applyAction("b", null, 5100))).toBe("INVALID_ACTION");
    expect(errorCodeOf(() => engine.applyAction("ghost", { dealId, type: "bid", bid: 2 }, 5100))).toBe("PLAYER_NOT_FOUND");
    expect(JSON.stringify(engine.getState())).toBe(JSON.stringify(before));

    // A player whose bid record already exists cannot bid again.
    const already = rigCallbreak(fixedHands(), { phase: "BIDDING", acting: "p1", bids: { p1: 2 } });
    expect(
      errorCodeOf(() =>
        CallbreakEngine.fromState(already).applyAction("p1", { dealId: already.dealId, type: "bid", bid: 3 }, 1100),
      ),
    ).toBe("ALREADY_BID");

    engine.applyAction("b", { dealId, type: "bid", bid: 1 }, 5100);
    expect(engine.getState()).toMatchObject({ phase: "BIDDING", actingPlayerId: "c" });
    expect(engine.getView("b").yourBid).toBe(1);
    expect(engine.getView("b").canBid).toBe(false);
    expect(engine.getView("c").canBid).toBe(true);
    engine.applyAction("c", { dealId, type: "bid", bid: 4 }, 5200);
    engine.applyAction("d", { dealId, type: "bid", bid: 2 }, 5300);
    engine.applyAction("a", { dealId, type: "bid", bid: 3 }, 5400);
    const playing = engine.getState();
    expect(playing.phase).toBe("PLAYING");
    expect(playing.actingPlayerId).toBe("b");
    expect(playing.currentPlayerId).toBe("b");
    expect(playing.players.map((p) => p.bid)).toEqual([3, 1, 4, 2]);
    expect(engine.getView("b")).toMatchObject({ canBid: false, canPlay: true, trickNumber: 1, ledSuit: null });
    expect(engine.getView("b").legalCardKeys.sort()).toEqual(playing.players.find((p) => p.id === "b")!.hand.map(keyOf).sort());
    expect(engine.getView("a").canPlay).toBe(false);
    expect(engine.getView("a").legalCardKeys).toEqual([]);
    expect(engine.getView("a").trickNumber).toBe(1);

    // Bids are closed once play begins; illegal card shapes are rejected.
    expect(errorCodeOf(() => engine.applyAction("b", { dealId, type: "bid", bid: 1 }, 5500))).toBe("CANNOT_BID");
    expect(errorCodeOf(() => engine.validateAction("b", { dealId, type: "play", card: "nope" }, 5500))).toBe("ILLEGAL_CARD");
    expect(errorCodeOf(() => engine.applyAction("b", { dealId, type: "play", card: { rank: "A", suit: "s" } }, 5500))).toBe(
      "CARD_NOT_IN_HAND",
    );
    expect(errorCodeOf(() => engine.applyAction("c", { dealId, type: "play", card: "2c" }, 5500))).toBe("NOT_YOUR_TURN");
  });

  test("follow suit if able, never forced to trump; highest trump or led suit wins and leads next", () => {
    const hands = fixedHands();
    const bids = { p1: 2, p2: 1, p3: 2, p4: 2 };
    const engine = CallbreakEngine.fromState(rigCallbreak(hands, { phase: "PLAYING", bids, acting: "p1" }));
    const dealId = engine.getState().dealId;

    // Trick 1: p1 leads a club; nobody else holds clubs, so all three may discard
    // anything (including p2, who holds spades but is not forced to trump).
    expect(engine.getView("p1").mustFollowSuit).toBeNull();
    engine.applyAction("p1", { dealId, type: "play", card: { rank: "2", suit: "c" } }, 1100);
    expect(engine.getState().ledSuit).toBe("c");
    expect(engine.getState().actingPlayerId).toBe("p2");
    const p2View = engine.getView("p2");
    expect(p2View.mustFollowSuit).toBeNull();
    expect(p2View.legalCardKeys).toHaveLength(13);
    // A diamond discard is legal even though p2 holds spades.
    expect(() =>
      engine.validateAction("p2", { dealId, type: "play", card: { rank: "3", suit: "d" } }, 1150),
    ).not.toThrow();
    engine.applyAction("p2", { dealId, type: "play", card: { rank: "3", suit: "d" } }, 1200);
    expect(errorCodeOf(() => engine.applyAction("p3", { dealId, type: "play", card: { rank: "2", suit: "c" } }, 1250))).toBe(
      "CARD_NOT_IN_HAND",
    );
    engine.applyAction("p3", { dealId, type: "play", card: { rank: "2", suit: "h" } }, 1300);
    engine.applyAction("p4", { dealId, type: "play", card: { rank: "4", suit: "s" } }, 1400);
    let state = engine.getState();
    // The ♠4 trump beats every club/heart/diamond.
    expect(state.lastTrick).toMatchObject({ trickNumber: 1, winnerId: "p4", ledSuit: "c" });
    expect(state.lastTrick!.plays.map((p) => `${p.playerId}:${keyOf(p.card)}`)).toEqual([
      "p1:2c",
      "p2:3d",
      "p3:2h",
      "p4:4s",
    ]);
    expect(state.trickNumber).toBe(1);
    expect(state.currentTrick).toEqual([]);
    expect(state.ledSuit).toBeNull();
    expect(state.actingPlayerId).toBe("p4");
    expect(state.players.find((p) => p.id === "p4")!.tricksWon).toBe(1);

    // Trick 2: p4 (the winner) leads a spade. p2 holds spades and MUST follow.
    engine.applyAction("p4", { dealId, type: "play", card: { rank: "5", suit: "s" } }, 1500);
    expect(engine.getState().actingPlayerId).toBe("p1");
    expect(engine.getView("p1").mustFollowSuit).toBeNull();
    engine.applyAction("p1", { dealId, type: "play", card: { rank: "3", suit: "c" } }, 1600);
    const p2Follow = engine.getView("p2");
    expect(p2Follow.mustFollowSuit).toBe("s");
    expect(p2Follow.legalCardKeys.sort()).toEqual(["2s", "3s"]);
    expect(errorCodeOf(() => engine.applyAction("p2", { dealId, type: "play", card: { rank: "4", suit: "d" } }, 1650))).toBe(
      "MUST_FOLLOW_SUIT",
    );
    engine.applyAction("p2", { dealId, type: "play", card: { rank: "2", suit: "s" } }, 1700);
    expect(engine.getState().actingPlayerId).toBe("p3");
    expect(engine.getView("p3").mustFollowSuit).toBeNull();
    engine.applyAction("p3", { dealId, type: "play", card: { rank: "3", suit: "h" } }, 1800);
    state = engine.getState();
    // p4's ♠5 is the highest spade played, so p4 wins again.
    expect(state.lastTrick).toMatchObject({ trickNumber: 2, winnerId: "p4", ledSuit: "s" });
    expect(state.players.find((p) => p.id === "p4")!.tricksWon).toBe(2);
    expect(state.players.every((p) => p.tricksWon === 0 || p.id === "p4")).toBe(true);
    expect(state.actingPlayerId).toBe("p4");
    assertCallbreakInventory(state);
    // Views show both completed tricks and current hands without leaking deck/opponent hands.
    const view = engine.getView("p1");
    expect(view.lastTrick?.plays).toHaveLength(4);
    expect(view.players.find((p) => p.id === "p1")!.cardCount).toBe(11);
    expect(view.players.find((p) => p.id === "p2")!.cardCount).toBe(11);
    expect(JSON.stringify(view)).not.toContain("deckOrder");
  });

  test("timeouts auto-bid 1 and auto-play the lowest legal card", () => {
    const engine = new CallbreakEngine({
      roomCode: "RIGCB4",
      settings: DEFAULT_CALLBREAK_SETTINGS,
      players: ["a", "b", "c", "d"].map((id, seat) => ({ id, name: id.toUpperCase(), seat })),
      rng: () => 0,
    });
    const seats = ["a", "b", "c", "d"].map((id, seat) => ({
      id,
      name: id.toUpperCase(),
      seat,
      isHost: id === "a",
      connected: true,
      sittingOut: false,
    }));
    engine.startRound({ code: "RIGCB4", gameType: "callbreak", hostId: "a", settings: DEFAULT_CALLBREAK_SETTINGS, seats }, 5000);
    expect(engine.getState().actingPlayerId).toBe("b");

    // Bidding timeout → bid 1, a timeout record, and the next bidder on the clock.
    const bidTimeout = engine.applyTimeout(6000);
    expect(bidTimeout).toMatchObject({ playerId: "b", autoAction: "bid", autoAmount: 1 });
    let state = engine.getState();
    expect(state.phase).toBe("BIDDING");
    expect(state.players.find((p) => p.id === "b")!.bid).toBe(1);
    expect(state.actingPlayerId).toBe("c");
    expect(state.lastAction).toMatchObject({ type: "timeout", playerId: "b", bid: 1, card: null });
    expect(state.actionDeadline).toBe(6000 + 30_000);

    engine.applyAction("c", { dealId: state.dealId, type: "bid", bid: 2 }, 6100);
    engine.applyAction("d", { dealId: state.dealId, type: "bid", bid: 3 }, 6200);
    engine.applyAction("a", { dealId: state.dealId, type: "bid", bid: 2 }, 6300);
    state = engine.getState();
    expect(state.phase).toBe("PLAYING");
    expect(state.actingPlayerId).toBe("b");

    // Four consecutive play timeouts in trick 1: each auto-plays the lowest legal card.
    let ledSuit: Suit | null = null;
    for (const expectedActor of ["b", "c", "d", "a"]) {
      const before = engine.getState();
      expect(before.actingPlayerId).toBe(expectedActor);
      const actor = before.players.find((p) => p.id === expectedActor)!;
      const expected = lowestLegal(actor.hand, ledSuit);
      const timeout = engine.applyTimeout(7000);
      expect(timeout).toMatchObject({ playerId: expectedActor, autoAction: "play" });
      const after = engine.getState();
      const record = after.actions[after.actions.length - 1]!;
      expect(record.type).toBe("timeout");
      expect(record.playerId).toBe(expectedActor);
      expect(record.card).toEqual(expected);
      expect(actor.hand.some((c) => keyOf(c) === keyOf(expected))).toBe(true);
      if (ledSuit === null) ledSuit = expected.suit;
      if (expectedActor === "a") {
        // The fourth timeout completes trick 1 and clears the live trick.
        expect(after.lastTrick!.plays.some((p) => keyOf(p.card) === keyOf(expected))).toBe(true);
      } else {
        expect(after.currentTrick.some((p) => keyOf(p.card) === keyOf(expected))).toBe(true);
      }
      // The auto-player's hand shrinks by exactly the played card.
      expect(after.players.find((p) => p.id === expectedActor)!.hand).toHaveLength(actor.hand.length - 1);
      assertCallbreakInventory(after);
    }
    state = engine.getState();
    expect(state.lastTrick).not.toBeNull();
    expect(state.trickNumber).toBe(1);
    expect(state.players.reduce((sum, p) => sum + p.tricksWon, 0)).toBe(1);
    // When nobody is on the clock (completed deal / waiting), timeouts are inert.
    const waiting = CallbreakEngine.fromState(
      rigCallbreak(fixedHands(), { phase: "DEAL_COMPLETE", acting: "p1", bids: { p1: 1, p2: 1, p3: 1, p4: 1 } }),
    );
    expect(waiting.applyTimeout(9999)).toMatchObject({ playerId: "", autoAction: "", autoAmount: 0 });
  });

  test("a timeout while following suit auto-plays the lowest card in the led suit", () => {
    const hands = fixedHands();
    const bids = { p1: 2, p2: 1, p3: 2, p4: 2 };
    const engine = CallbreakEngine.fromState(rigCallbreak(hands, { phase: "PLAYING", bids, acting: "p1" }));
    const dealId = engine.getState().dealId;
    // Trick 1: ♣2 led, p2 discards ♦3, p3 discards ♥2, p4 trumps with ♠4 → p4 leads ♠5.
    engine.applyAction("p1", { dealId, type: "play", card: { rank: "2", suit: "c" } }, 1100);
    engine.applyAction("p2", { dealId, type: "play", card: { rank: "3", suit: "d" } }, 1200);
    engine.applyAction("p3", { dealId, type: "play", card: { rank: "2", suit: "h" } }, 1300);
    engine.applyAction("p4", { dealId, type: "play", card: { rank: "4", suit: "s" } }, 1400);
    // p4 leads ♠5; p1 (void) discards ♣3; now p2 must follow spades and holds ♠2 ♠3.
    engine.applyAction("p4", { dealId, type: "play", card: { rank: "5", suit: "s" } }, 1500);
    engine.applyAction("p1", { dealId, type: "play", card: { rank: "3", suit: "c" } }, 1600);
    const p2Before = engine.getView("p2");
    expect(p2Before.mustFollowSuit).toBe("s");
    expect(p2Before.legalCardKeys.sort()).toEqual(["2s", "3s"]);
    const timeout = engine.applyTimeout(1700);
    expect(timeout).toMatchObject({ playerId: "p2", autoAction: "play" });
    const state = engine.getState();
    expect(state.actions[state.actions.length - 1]).toMatchObject({
      type: "timeout",
      playerId: "p2",
      card: { rank: "2", suit: "s" },
      trickNumber: 2,
    });
    expect(state.players.find((p) => p.id === "p2")!.hand.some((c) => keyOf(c) === "2s")).toBe(false);
    expect(state.players.find((p) => p.id === "p2")!.hand.some((c) => keyOf(c) === "3s")).toBe(true);
  });

  test("a mid-deal departure voids the deal, awards no score, and clears every hand", () => {
    const engine = new CallbreakEngine({
      roomCode: "RIGCB5",
      settings: DEFAULT_CALLBREAK_SETTINGS,
      players: ["a", "b", "c", "d"].map((id, seat) => ({ id, name: id.toUpperCase(), seat })),
      rng: () => 0,
    });
    const seats = ["a", "b", "c", "d"].map((id, seat) => ({
      id,
      name: id.toUpperCase(),
      seat,
      isHost: id === "a",
      connected: true,
      sittingOut: false,
    }));
    engine.startRound({ code: "RIGCB5", gameType: "callbreak", hostId: "a", settings: DEFAULT_CALLBREAK_SETTINGS, seats }, 5000);
    let state = engine.getState();
    engine.applyAction(state.actingPlayerId!, { dealId: state.dealId, type: "bid", bid: 2 }, 5050);
    state = engine.getState();
    const scoresBefore = Object.fromEntries(state.players.map((p) => [p.id, p.scoreTenths]));

    const voided = engine.forceFold("c", 5100);
    expect(voided.changed).toBe(true);
    expect(voided.events.some((e) => e.text.includes("deal was voided; no points were awarded"))).toBe(true);
    state = engine.getState();
    expect(engine.isRoundVoided()).toBe(true);
    expect(state).toMatchObject({ phase: "DEAL_VOID", currentPlayerId: null, actingPlayerId: null, actionDeadline: null, roundResult: null, matchWinnerIds: null });
    expect(state.players.find((p) => p.id === "c")).toMatchObject({ forfeited: true, sittingOut: true });
    expect(state.players.every((p) => !p.inDeal && p.hand.length === 0 && p.bid === null && p.tricksWon === 0)).toBe(true);
    expect(Object.fromEntries(state.players.map((p) => [p.id, p.scoreTenths]))).toEqual(scoresBefore);
    expect(engine.getRoundResult()).toBeNull();
    expect(engine.forceFold("c", 5200).changed).toBe(false);
    assertCallbreakInventory(state);

    const done = CallbreakEngine.fromState(rigCallbreak(fixedHands(), { phase: "DEAL_COMPLETE", bids: { p1: 1, p2: 1, p3: 1, p4: 1 } }));
    expect(done.forceFold("p1", 5300).changed).toBe(true);
    expect(done.getState().players.find((p) => p.id === "p1")!.sittingOut).toBe(true);
    expect(done.forceFold("nobody", 5400).changed).toBe(false);
  });

  test("a forfeited player's timeout still records a safe bid when their turn arrives", () => {
    const rig = CallbreakEngine.fromState(
      rigCallbreak(fixedHands(), {
        phase: "BIDDING",
        acting: "p2",
        bids: { p1: 1, p3: 1, p4: 1 },
        forfeited: ["p2"],
      }),
    );
    const auto = rig.applyTimeout(1000);
    expect(auto).toMatchObject({ playerId: "p2", autoAction: "bid", autoAmount: 1 });
  });

  test("a complete deal scores in tenths, accumulates, and the match closes after the configured deals", () => {
    const settings: CallbreakSettings = { ...DEFAULT_CALLBREAK_SETTINGS, deals: 2, maxPlayers: 4, turnSeconds: 20 };
    const players = ["a", "b", "c", "d"].map((id, seat) => ({ id, name: id.toUpperCase(), seat }));
    const room: GameRoomContext<CallbreakSettings> = {
      code: "RIGCB6",
      gameType: "callbreak",
      hostId: "a",
      settings,
      seats: players.map((p) => ({ ...p, isHost: p.id === "a", connected: true, sittingOut: false })),
    };
    const engine = new CallbreakEngine({ roomCode: "RIGCB6", settings, players, rng: () => 0 });

    const playDeal = (now: number) => {
      let guard = 0;
      while (engine.isRoundActiveState() && guard++ < 200) {
        const s = engine.getState();
        const actorId = s.actingPlayerId!;
        const view = engine.getView(actorId);
        if (s.phase === "BIDDING") {
          engine.applyAction(actorId, { dealId: s.dealId, type: "bid", bid: 1 + (guard % 3) }, now + guard);
        } else {
          const key = view.legalCardKeys[0]!;
          engine.applyAction(
            actorId,
            { dealId: s.dealId, type: "play", card: { rank: key[0] as Rank, suit: key[1] as Suit } },
            now + guard,
          );
        }
      }
      expect(guard).toBeLessThan(120);
    };

    // Deal 1
    expect(engine.startRound(room, 10_000).started).toBe(true);
    playDeal(11_000);
    let state = engine.getState();
    expect(state.phase).toBe("DEAL_COMPLETE");
    let result = engine.getRoundResult()!;
    expect(result).toMatchObject({
      dealId: "RIGCB6-C0001",
      dealNumber: 1,
      matchNumber: 1,
      matchDeal: 1,
      dealsTotal: 2,
      matchComplete: false,
      matchWinnerIds: null,
    });
    expect(state.matchWinnerIds).toBeNull();
    expect(state.actingPlayerId).toBeNull();
    expect(state.actionDeadline).toBeNull();
    expect(state.trickNumber).toBe(13);
    expect(state.deck).toHaveLength(0);
    expect(state.players.every((p) => p.hand.length === 0)).toBe(true);
    expect(Object.values(result.tricks).reduce((a, b) => a + b, 0)).toBe(13);
    for (const p of state.players) {
      const expected = callbreakDealScoreTenths(p.bid!, p.tricksWon);
      expect(result.bids[p.id]).toBe(p.bid);
      expect(result.tricks[p.id]).toBe(p.tricksWon);
      expect(result.dealScoresTenths[p.id]).toBe(expected);
      expect(result.dealScores[p.id]).toBe(expected / 10);
      expect(result.scoresTenths[p.id]).toBe(expected);
      expect(result.scores[p.id]).toBe(expected / 10);
      expect(p.lastDealTenths).toBe(expected);
      expect(p.scoreTenths).toBe(expected);
    }
    const maxDeal = Math.max(...state.players.map((p) => p.lastDealTenths));
    expect(result.dealWinnerIds).toEqual(state.players.filter((p) => p.lastDealTenths === maxDeal).map((p) => p.id));
    const summary1 = engine.getRoundSummary()!;
    expect(summary1).toMatchObject({ handId: "RIGCB6-C0001", handNumber: 1, matchComplete: false, autoNextRound: false, totalPot: 0 });
    expect(summary1.winners.map((w) => w.playerId)).toEqual(result.dealWinnerIds);
    expect(summary1.game).toMatchObject({ gameType: "callbreak", dealNumber: 1 });
    // Inventory: 52 unique cards across the played-action log.
    assertCallbreakInventory(state);
    expect(state.actions.filter((r) => r.card).length).toBe(52);

    // Deal 2: dealer rotates from a to b; scores carry over into a match result.
    const deal1Scores = { ...result.scoresTenths };
    expect(engine.startRound(room, 20_000).started).toBe(true);
    state = engine.getState();
    expect(state).toMatchObject({ phase: "BIDDING", dealId: "RIGCB6-C0002", dealNumber: 2, matchDeal: 2, matchNumber: 1, dealerId: "b", actingPlayerId: "c" });
    expect(state.players.map((p) => p.scoreTenths)).toEqual(["a", "b", "c", "d"].map((id) => deal1Scores[id]));
    expect(state.players.every((p) => p.bid === null && p.hand.length === 13 && p.tricksWon === 0 && p.lastDealTenths === 0)).toBe(true);
    expect(state.actions).toEqual([]);
    expect(state.roundResult).toBeNull();
    playDeal(21_000);
    state = engine.getState();
    expect(state.phase).toBe("MATCH_COMPLETE");
    result = engine.getRoundResult()!;
    expect(result).toMatchObject({ dealId: "RIGCB6-C0002", dealNumber: 2, matchNumber: 1, matchDeal: 2, dealsTotal: 2, matchComplete: true });
    expect(state.matchWinnerIds).toEqual(result.matchWinnerIds);
    const cumulative = Object.fromEntries(state.players.map((p) => [p.id, deal1Scores[p.id]! + p.lastDealTenths]));
    for (const p of state.players) {
      expect(p.scoreTenths).toBe(cumulative[p.id]);
      expect(result.scoresTenths[p.id]).toBe(cumulative[p.id]);
    }
    const top = Math.max(...Object.values(cumulative));
    const leaders = state.players.filter((p) => cumulative[p.id] === top).map((p) => p.id);
    expect(result.matchWinnerIds).toEqual(leaders);
    expect(result.dealScoresTenths).toEqual(Object.fromEntries(state.players.map((p) => [p.id, p.lastDealTenths])));
    const summary2 = engine.getRoundSummary()!;
    expect(summary2.matchComplete).toBe(true);
    expect(summary2.winners.map((w) => w.playerId)).toEqual(leaders);
    expect(summary2.winners.every((w) => w.amount === top / 10)).toBe(true);
    expect(summary2.game).toMatchObject({ matchComplete: true, matchWinnerIds: leaders });
    assertCallbreakInventory(state);

    // After the match, the host's next deal starts a fresh match with zeroed scores.
    expect(engine.startRound(room, 30_000).started).toBe(true);
    state = engine.getState();
    expect(state).toMatchObject({
      phase: "BIDDING",
      dealId: "RIGCB6-C0003",
      dealNumber: 3,
      matchNumber: 2,
      matchDeal: 1,
      dealerId: "c",
      actingPlayerId: "d",
      matchWinnerIds: null,
      roundResult: null,
    });
    expect(state.players.every((p) => p.scoreTenths === 0 && p.lastDealTenths === 0 && p.bid === null)).toBe(true);
  });
});

/* ------------------------------------------------------------------ */
/* Through the generic room layer                                      */
/* ------------------------------------------------------------------ */

interface Member {
  id: string;
  playerId: string;
  token: string;
  name: string;
}

async function seatFour(
  env: ReturnType<typeof makeEnv>,
  names: string[] = ["Alice", "Bob", "Cara", "Dan"],
  settings: Partial<CallbreakSettings> = {},
) {
  const host = await env.svc.createRoom({ name: names[0]!, gameType: "callbreak", settings });
  const code = host.room.code;
  const members: Member[] = [{ id: host.playerId, playerId: host.playerId, token: host.token, name: names[0]! }];
  for (const name of names.slice(1)) {
    const joined = await env.svc.joinRoom({ code, name });
    members.push({ id: joined.playerId, playerId: joined.playerId, token: joined.token, name });
  }
  return { code, members, host };
}

async function driveDeal(
  env: ReturnType<typeof makeEnv>,
  code: string,
  viewerId: string,
  onStep?: (before: NonNullable<RoomView["callbreak"]>, actorId: string, actorView: NonNullable<RoomView["callbreak"]>) => Promise<void> | void,
) {
  let guard = 0;
  for (;;) {
    if (guard++ > 400) throw new Error("deal did not finish");
    const snap = callbreakOf(await viewOf(env.svc, code, viewerId));
    if (snap.phase !== "BIDDING" && snap.phase !== "PLAYING") return snap;
    const actorId = snap.actingPlayerId!;
    const actorView = callbreakOf(await viewOf(env.svc, code, actorId));
    await onStep?.(snap, actorId, actorView);
    if (snap.phase === "BIDDING") {
      await env.svc.submitAction({ code, playerId: actorId, action: { dealId: snap.dealId, type: "bid", bid: 1 } });
    } else {
      const key = actorView.legalCardKeys[0]!;
      await env.svc.submitAction({
        code,
        playerId: actorId,
        action: { dealId: snap.dealId, type: "play", card: { rank: key[0] as Rank, suit: key[1] as Suit } },
      });
    }
  }
}

describe("Callbreak through the generic room layer", () => {
  test("rooms require exactly four players, use the shared settings, and keep hands private", async () => {
    expect(SUPPORTED_GAME_TYPES).toEqual(expect.arrayContaining(["callbreak", "teen-patti"]));
    const env = makeEnv();
    const { code, members, host } = await seatFour(env, ["Alice", "Bob", "Cara", "Dan"], { deals: 1, turnSeconds: 20 });
    const [alice, bob, cara] = members as [Member, Member, Member, Member];
    const dan = { id: members[3]!.id, playerId: members[3]!.playerId, token: members[3]!.token };

    expect(host.room.gameType).toBe("callbreak");
    expect(host.room.settings).toMatchObject({ deals: 1, maxPlayers: 4, turnSeconds: 20 });
    const waiting = await viewOf(env.svc, code, alice.id);
    expect(waiting.callbreak).toMatchObject({ phase: "WAITING", dealNumber: 0, matchNumber: 0 });
    expect(waiting.teenPatti).toBeNull();
    expect(waiting.poker).toBeNull();

    // A short table cannot deal.
    const shortEnv = makeEnv();
    const shortRoom = await shortEnv.svc.createRoom({ name: "Solo", gameType: "callbreak" });
    await shortEnv.svc.joinRoom({ code: shortRoom.room.code, name: "Duo" });
    await shortEnv.svc.joinRoom({ code: shortRoom.room.code, name: "Trio" });
    await expectRoomError(shortEnv.svc.startGame({ code: shortRoom.room.code, playerId: shortRoom.playerId }), "NOT_ENOUGH_PLAYERS");
    expect((await viewOf(shortEnv.svc, shortRoom.room.code, shortRoom.playerId)).callbreak!.phase).toBe("WAITING");

    // Extra invitees wait on the rail; they can watch but not act.
    const eve = await env.svc.joinRoom({ code, name: "Eve" });
    expect(eve.spectator).toBe(true);
    const spectatorView = await viewOf(env.svc, code, eve.playerId);
    expect(spectatorView.room.spectators.length).toBe(1);

    // Bob is not host; only restricted host actions are refused.
    await expectRoomError(env.svc.startGame({ code, playerId: bob.playerId }), "NOT_HOST");
    await expectRoomError(env.svc.updateSettings({ code, playerId: bob.playerId, settings: { deals: 3 } }), "NOT_HOST");
    await expectRoomError(env.svc.updateSettings({ code, playerId: alice.id, settings: { deals: 0 } }), "INVALID_SETTINGS");
    await expectRoomError(env.svc.updateSettings({ code, playerId: alice.id, settings: { deals: 21 } }), "INVALID_SETTINGS");
    await expectRoomError(env.svc.updateSettings({ code, playerId: alice.id, settings: { maxPlayers: 3 } }), "INVALID_SETTINGS");
    await env.svc.updateSettings({ code, playerId: alice.id, settings: { deals: 1 } });
    const updated = await viewOf(env.svc, code, alice.id);
    expect(updated.room.settings).toMatchObject({ deals: 1, maxPlayers: 4, turnSeconds: 20 });
    expect(updated.callbreak!.settings).toMatchObject({ deals: 1, maxPlayers: 4, turnSeconds: 20 });
    expect(updated.chat.some((m) => m.text === "Host set Callbreak: 1 deal per match, 4 seats, 20s clock.")).toBe(true);

    // Four players remain seated; the extra invitee watches from the rail.
    expect(updated.room.players.map((p) => p.name).sort()).toEqual(["Alice", "Bob", "Cara", "Dan"]);
    expect(updated.room.spectators.map((s) => s.name)).toEqual(["Eve"]);

    // Start the deal: dealer is the first seat (Alice), so Bob bids first.
    await env.svc.startGame({ code, playerId: alice.id });
    const aliceView = callbreakOf(await viewOf(env.svc, code, alice.id));
    expect(aliceView).toMatchObject({
      phase: "BIDDING",
      dealId: aliceView.dealId,
      dealNumber: 1,
      matchNumber: 1,
      matchDeal: 1,
      dealerId: alice.id,
      currentPlayerId: bob.playerId,
      actingPlayerId: bob.playerId,
      actionDeadline: env.now() + 20_000,
      trickNumber: 0,
    });
    expect(aliceView.yourHand).toHaveLength(13);
    expect(aliceView.yourBid).toBeNull();
    expect(aliceView.players.map((p) => p.cardCount)).toEqual([13, 13, 13, 13]);
    expect(aliceView.players.every((p) => p.bid === null && p.tricksWon === 0 && p.scoreTenths === 0)).toBe(true);
    // No hidden state leaks: no deck order and none of Bob's private cards in Alice's serialized view.
    const bobView = callbreakOf(await viewOf(env.svc, code, bob.playerId));
    expect(bobView.canBid).toBe(true);
    expect(aliceView.canBid).toBe(false);
    const rawAlice = JSON.stringify(aliceView);
    expect(rawAlice).not.toContain("deckOrder");
    expect(JSON.stringify(aliceView)).not.toContain("deckOrder");
    const aliceKeys = new Set(aliceView.yourHand.map(keyOf));
    for (const c of bobView.yourHand) {
      if (!aliceKeys.has(keyOf(c))) {
        expect(rawAlice).not.toContain(`"rank":"${c.rank}","suit":"${c.suit}"`);
      }
    }
    // The spectator gets the lobby view but cannot act.
    await expectRoomError(
      env.svc.submitAction({ code, playerId: eve.playerId, action: { dealId: aliceView.dealId, type: "bid", bid: 1 } }),
      "NOT_SEATED",
    );

    // Rejected actions map to room errors and never change the table.
    const dealId = aliceView.dealId!;
    await expectRoomError(env.svc.submitAction({ code, playerId: bob.playerId, action: { dealId, type: "bid", bid: 0 } }), "INVALID_BID");
    await expectRoomError(env.svc.submitAction({ code, playerId: bob.playerId, action: { dealId: "OLD", type: "bid", bid: 1 } }), "STALE_ROUND");
    await expectRoomError(env.svc.submitAction({ code, playerId: cara.playerId, action: { dealId, type: "bid", bid: 1 } }), "NOT_YOUR_TURN");
    await expectRoomError(env.svc.submitAction({ code, playerId: bob.playerId, action: { dealId, type: "play", card: "2c" } }), "CANNOT_BID");
    expect(callbreakOf(await viewOf(env.svc, code, alice.id)).actingPlayerId).toBe(bob.playerId);
    // Host cannot deal again mid-deal or kick someone who is playing.
    await expectRoomError(env.svc.startGame({ code, playerId: alice.id }), "ALREADY_RUNNING");
    await expectRoomError(env.svc.kick({ code, playerId: alice.id, targetId: bob.playerId }), "GAME_IN_PROGRESS");

    // Bob bids, then Cara tries an out-of-turn play and an off-suit/card error paths are covered through the room.
    await env.svc.submitAction({ code, playerId: bob.playerId, action: { dealId, type: "bid", bid: 2 } });
    expect((await viewOf(env.svc, code, bob.playerId)).callbreak).toMatchObject({ yourBid: 2 });
    await env.svc.submitAction({ code, playerId: cara.playerId, action: { dealId, type: "bid", bid: 3 } });
    await env.svc.submitAction({ code, playerId: dan.playerId, action: { dealId, type: "bid", bid: 2 } });
    await env.svc.submitAction({ code, playerId: alice.id, action: { dealId, type: "bid", bid: 2 } });
    const playStart = callbreakOf(await viewOf(env.svc, code, alice.id));
    expect(playStart).toMatchObject({ phase: "PLAYING", trickNumber: 1, actingPlayerId: bob.playerId });
    const bobPlay = callbreakOf(await viewOf(env.svc, code, bob.playerId));
    expect(bobPlay.canPlay).toBe(true);
    expect(bobPlay.canBid).toBe(false);
    const cardKey = bobPlay.legalCardKeys[0]!;
    // Out-of-turn play by Alice is refused.
    await expectRoomError(
      env.svc.submitAction({ code, playerId: alice.id, action: { dealId, type: "play", card: "2c" } }),
      "NOT_YOUR_TURN",
    );
    // A card not in Bob's hand is refused.
    const missing = FULL_DECK.find((c) => !bobPlay.yourHand.some((h) => keyOf(h) === keyOf(c)))!;
    await expectRoomError(
      env.svc.submitAction({ code, playerId: bob.playerId, action: { dealId, type: "play", card: missing } }),
      "CARD_NOT_IN_HAND",
    );
    await env.svc.submitAction({
      code,
      playerId: bob.playerId,
      action: { dealId, type: "play", card: { rank: cardKey[0] as Rank, suit: cardKey[1] as Suit } },
    });
    const afterLead = callbreakOf(await viewOf(env.svc, code, alice.id));
    expect(afterLead.currentTrick).toHaveLength(1);
    expect(afterLead.actingPlayerId).toBe(cara.playerId);
    expect(afterLead.lastAction).toMatchObject({ type: "play", playerId: bob.playerId });
    // The led suit is public; if Cara holds it she must follow.
    const s = afterLead.ledSuit!;
    const caraView = callbreakOf(await viewOf(env.svc, code, cara.playerId));
    // `missing` means absent from Bob's private hand, not absent from every
    // other player's hand. It may legitimately belong to Cara.
    expect(caraView.yourHand).toHaveLength(13);
    expect(new Set(caraView.yourHand.map(keyOf)).size).toBe(13);
    expect(caraView.mustFollowSuit).toBe(caraView.yourHand.some((c) => c.suit === s) ? s : null);
    if (caraView.mustFollowSuit) {
      const offSuit = caraView.yourHand.find((c) => c.suit !== s)!;
      await expectRoomError(
        env.svc.submitAction({ code, playerId: cara.playerId, action: { dealId, type: "play", card: offSuit } }),
        "MUST_FOLLOW_SUIT",
      );
    }

    // Finish the rest of the single-deal match.
    const finished = await driveDeal(env, code, alice.id);
    expect(finished.phase).toBe("MATCH_COMPLETE");
    const result = finished.roundResult!;
    expect(result).toMatchObject({ dealNumber: 1, matchDeal: 1, dealsTotal: 1, matchComplete: true });
    expect(Object.values(result.tricks).reduce((a, b) => a + b, 0)).toBe(13);
    expect(Object.values(result.bids)).toEqual(expect.arrayContaining([2, 3]));
    expect(result.bids[bob.playerId]).toBe(2);
    expect(result.bids[cara.playerId]).toBe(3);
    expect(result.bids[dan.playerId]).toBe(2);
    expect(result.bids[alice.id]).toBe(2);
    for (const id of [alice.id, bob.playerId, cara.playerId, dan.playerId]) {
      expect(result.dealScoresTenths[id]).toBe(callbreakDealScoreTenths(result.bids[id]!, result.tricks[id]!));
      expect(result.scoresTenths[id]).toBe(result.dealScoresTenths[id]);
    }
    expect(finished.matchWinnerIds).toEqual(result.matchWinnerIds);
    expect(finished.players.every((p) => p.cardCount === 0 && p.inDeal)).toBe(true);
    expect(finished.actions.filter((a) => a.card).length).toBe(52);
    // Room state after the match: waiting, no pause (four ready players), ledger recorded.
    const settledView = await viewOf(env.svc, code, alice.id);
    expect(settledView.room.status).toBe("waiting");
    expect(settledView.room.pause).toBeNull();
    expect(settledView.chat.some((m) => m.text.includes("Match complete"))).toBe(true);
    expect(settledView.chat.some((m) => m.text.includes("Deal 1 of 1 complete"))).toBe(true);
    const ledger = await env.svc.getLedger(code);
    expect(ledger).toHaveLength(1);
    expect(ledger[0]).toMatchObject({
      gameType: "callbreak",
      handId: result.dealId,
      roomCode: code,
      handNumber: 1,
      winners: result.dealWinnerIds.map((playerId) => ({ playerId, amount: result.dealScores[playerId] })),
      game: {
        gameType: "callbreak",
        bids: result.bids,
        tricks: result.tricks,
        dealScores: result.dealScores,
        scores: result.scores,
        dealWinnerIds: result.dealWinnerIds,
        matchWinnerIds: result.matchWinnerIds,
      },
    });

    // The host starts a new match: scores reset, dealer rotates from Alice to Bob, Bob's... next seat bids first.
    await env.svc.startGame({ code, playerId: alice.id });
    const next = callbreakOf(await viewOf(env.svc, code, alice.id));
    expect(next).toMatchObject({ phase: "BIDDING", dealNumber: 2, matchNumber: 2, matchDeal: 1, dealerId: bob.playerId });
    expect(next.actingPlayerId).toBe(cara.playerId);
    expect(next.players.every((p) => p.scoreTenths === 0 && p.lastDealScore === 0 && p.bid === null)).toBe(true);
    expect(next.roundResult).toBeNull();
    expect(next.matchWinnerIds).toBeNull();
  });

  test("expired turn clocks auto-bid and auto-play without changing turn order", async () => {
    const env = makeEnv();
    const { code, members } = await seatFour(env, ["Alice", "Bob", "Cara", "Dan"], { deals: 1, turnSeconds: 15 });
    const [alice, bob, cara, dan] = members as [Member, Member, Member, Member];
    await env.svc.startGame({ code, playerId: alice.id });
    let state = callbreakOf(await viewOf(env.svc, code, alice.id));
    expect(state.actingPlayerId).toBe(bob.playerId);

    env.advance(15_000 + 10);
    await env.svc.sweep();
    state = callbreakOf(await viewOf(env.svc, code, alice.id));
    expect(state.phase).toBe("BIDDING");
    expect(state.players.find((p) => p.id === bob.playerId)!.bid).toBe(1);
    expect(state.actingPlayerId).toBe(cara.playerId);
    expect(state.lastAction).toMatchObject({ type: "timeout", playerId: bob.playerId, bid: 1 });

    const dealId = state.dealId!;
    await env.svc.submitAction({ code, playerId: cara.playerId, action: { dealId, type: "bid", bid: 2 } });
    await env.svc.submitAction({ code, playerId: dan.playerId, action: { dealId, type: "bid", bid: 1 } });
    await env.svc.submitAction({ code, playerId: alice.id, action: { dealId, type: "bid", bid: 1 } });
    state = callbreakOf(await viewOf(env.svc, code, alice.id));
    expect(state.phase).toBe("PLAYING");
    expect(state.actingPlayerId).toBe(bob.playerId);

    const bobBefore = callbreakOf(await viewOf(env.svc, code, bob.playerId));
    const expectedLow = lowestLegal(bobBefore.yourHand, null);
    env.advance(15_000 + 10);
    await env.svc.sweep();
    const afterTimeout = callbreakOf(await viewOf(env.svc, code, alice.id));
    expect(afterTimeout.currentTrick).toEqual([{ playerId: bob.playerId, card: expectedLow }]);
    expect(afterTimeout.actingPlayerId).toBe(cara.playerId);
    expect(afterTimeout.lastAction).toMatchObject({ type: "timeout", playerId: bob.playerId, card: expectedLow });
  });

  test("a mid-deal departure voids the round, pauses below four, and recovers without losing prior scores", async () => {
    const env = makeEnv();
    const { code, members } = await seatFour(env, ["Alice", "Bob", "Cara", "Dan"], { deals: 2 });
    const [alice, bob, cara, dan] = members as [Member, Member, Member, Member];
    await env.svc.startGame({ code, playerId: alice.id });
    const completed = await driveDeal(env, code, alice.id);
    expect(completed.phase).toBe("DEAL_COMPLETE");
    expect(completed.roundResult?.matchDeal).toBe(1);
    const scoresBeforeVoid = Object.fromEntries(completed.players.map((p) => [p.id, p.scoreTenths]));
    const ledgerBeforeVoid = await env.svc.getLedger(code);
    expect(ledgerBeforeVoid).toHaveLength(1);

    await env.svc.startGame({ code, playerId: alice.id });
    let state = callbreakOf(await viewOf(env.svc, code, alice.id));
    expect(state).toMatchObject({ phase: "BIDDING", matchNumber: 1, matchDeal: 2 });
    await env.svc.submitAction({ code, playerId: state.actingPlayerId!, action: { dealId: state.dealId!, type: "bid", bid: 2 } });
    await env.svc.leave({ code, playerId: dan.id });

    const voidedView = await viewOf(env.svc, code, alice.id);
    state = callbreakOf(voidedView);
    expect(state.phase).toBe("DEAL_VOID");
    expect(state.roundResult).toBeNull();
    expect(state.players.every((p) => !p.inDeal && p.cardCount === 0)).toBe(true);
    expect(Object.fromEntries(state.players.filter((p) => p.id !== dan.id).map((p) => [p.id, p.scoreTenths]))).toEqual(
      Object.fromEntries(Object.entries(scoresBeforeVoid).filter(([id]) => id !== dan.id)),
    );
    expect(voidedView.room.pause).toEqual({ reason: "insufficient_players", minimumPlayers: 4, readyPlayers: 3 });
    expect(voidedView.room.status).toBe("waiting");
    expect(voidedView.chat.some((m) => m.text === "Dan left the table.")).toBe(true);
    expect(voidedView.chat.some((m) => m.text.includes("voided; no points were awarded"))).toBe(true);
    expect(await env.svc.getLedger(code)).toHaveLength(1);
    await expectRoomError(env.svc.startGame({ code, playerId: alice.id }), "NOT_ENOUGH_PLAYERS");

    const eve = await env.svc.joinRoom({ code, name: "Eve" });
    expect(eve.spectator).toBe(false);
    expect((await viewOf(env.svc, code, alice.id)).room.pause).toBeNull();
    await env.svc.startGame({ code, playerId: alice.id });
    state = callbreakOf(await viewOf(env.svc, code, alice.id));
    expect(state).toMatchObject({ phase: "BIDDING", dealNumber: 3, matchNumber: 1, matchDeal: 2 });
    expect(state.players.every((p) => p.cardCount === 13 && p.inDeal)).toBe(true);
    for (const [id, score] of Object.entries(scoresBeforeVoid)) {
      if (id !== dan.id) expect(state.players.find((p) => p.id === id)?.scoreTenths).toBe(score);
    }
    expect(state.players.map((p) => p.id)).toContain(eve.playerId);
    expect(bob.id).toBeTruthy();
    expect(cara.id).toBeTruthy();
  });

  test("a spectator takes the open seat after a mid-deal void and can play the replayed deal", async () => {
    const env = makeEnv();
    const { code, members } = await seatFour(env, ["Alice", "Bob", "Cara", "Dan"], { deals: 2 });
    const [alice, bob, cara, dan] = members as [Member, Member, Member, Member];
    await env.svc.startGame({ code, playerId: alice.id });
    const eve = await env.svc.joinRoom({ code, name: "Eve" });
    expect(eve.spectator).toBe(true);
    expect((await viewOf(env.svc, code, eve.playerId)).room.spectators.map((s) => s.id)).toContain(eve.playerId);

    // Dan leaves mid-deal. The deal is voided; Eve takes his seat before a replay.
    await env.svc.leave({ code, playerId: dan.playerId });
    const voided = callbreakOf(await viewOf(env.svc, code, alice.id));
    expect(voided.phase).toBe("DEAL_VOID");
    expect(voided.roundResult).toBeNull();
    expect(voided.players.every((p) => p.cardCount === 0 && !p.inDeal)).toBe(true);

    const seated = await viewOf(env.svc, code, eve.playerId);
    expect(seated.callbreak).not.toBeNull();
    expect(seated.room.players.map((p) => p.id)).toContain(eve.playerId);
    expect(seated.room.spectators).toEqual([]);
    expect(seated.room.pause).toBeNull();
    expect(seated.callbreak!.players.map((p) => p.id)).toContain(eve.playerId);
    const eveSeat = seated.callbreak!.players.find((p) => p.id === eve.playerId)!;
    expect(eveSeat).toMatchObject({ inDeal: false, cardCount: 0, bid: null, scoreTenths: 0 });
    expect(seated.callbreak!.yourHand).toEqual([]);
    expect(bob.id).toBeTruthy();
    expect(cara.id).toBeTruthy();

    // The host replays the voided first deal; Eve receives a complete hand.
    await env.svc.startGame({ code, playerId: alice.id });
    const second = callbreakOf(await viewOf(env.svc, code, alice.id));
    expect(second).toMatchObject({ phase: "BIDDING", dealNumber: 2, matchNumber: 1, matchDeal: 1 });
    expect(second.players.map((p) => p.id).sort()).toEqual([alice.id, bob.id, cara.id, eve.playerId].sort());
    expect(second.players.every((p) => p.inDeal && p.cardCount === 13)).toBe(true);
    const replayed = await driveDeal(env, code, eve.playerId);
    expect(replayed.phase).toBe("DEAL_COMPLETE");
    expect(replayed.roundResult!.matchDeal).toBe(1);
    expect(Object.values(replayed.roundResult!.tricks).reduce((a, b) => a + b, 0)).toBe(13);

    // The next host deal advances matchDeal normally after the successful replay.
    await env.svc.startGame({ code, playerId: alice.id });
    const third = callbreakOf(await viewOf(env.svc, code, alice.id));
    expect(third).toMatchObject({ phase: "BIDDING", dealNumber: 3, matchNumber: 1, matchDeal: 2 });
    const finished = await driveDeal(env, code, eve.playerId);
    expect(finished.phase).toBe("MATCH_COMPLETE");
    expect(finished.players.every((p) => p.cardCount === 0)).toBe(true);
    expect(Object.values(finished.roundResult!.tricks).reduce((a, b) => a + b, 0)).toBe(13);
  });
});
