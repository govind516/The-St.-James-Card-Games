import {
  DEFAULT_TEEN_PATTI_SETTINGS,
  IllegalActionError,
  SettingsError,
  TeenPattiEngine,
  compareTeenPattiHands,
  createDeck,
  describeTeenPattiProgress,
  evaluateTeenPattiHand,
  validateTeenPattiSettings,
  type Card,
  type GameRoomContext,
  type RoomView,
  type TeenPattiPhase,
  type TeenPattiSettings,
  type TeenPattiState,
} from "@stj/shared";
import {
  AuditLogger,
  MemoryRepository,
  MemoryStateStore,
  RoomError,
  RoomService,
  SUPPORTED_GAME_TYPES,
  createAllGameAdapters,
} from "../src/testing";

const FULL_DECK = createDeck();

function card(rank: Card["rank"], suit: Card["suit"]): Card {
  return { rank, suit };
}

function makeEnv() {
  let now = 1_700_000_000_000;
  const store = new MemoryStateStore();
  const repo = new MemoryRepository();
  const audit = new AuditLogger({ dir: null });
  const newService = () =>
    new RoomService({
      store,
      repo,
      audit,
      adapters: createAllGameAdapters(),
      config: { reconnectGraceMs: 1000, handDelayMs: 2000, roomTtlMs: 60_000, deadlineTickMs: 50 },
      clock: () => now,
      log: { debug() {}, info() {}, warn() {}, error() {} },
    });
  const svc = newService();
  return {
    svc,
    newService,
    store,
    repo,
    audit,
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

async function expectRoomError(promise: Promise<unknown>, code: string): Promise<void> {
  try {
    await promise;
  } catch (err) {
    expect(err).toBeInstanceOf(RoomError);
    expect((err as RoomError).code).toBe(code);
    return;
  }
  throw new Error(`Expected RoomError ${code} but the call succeeded`);
}

function errorCodeOf(fn: () => unknown): string {
  try {
    fn();
  } catch (err) {
    if (err instanceof IllegalActionError) return err.code;
    throw err;
  }
  throw new Error("Expected IllegalActionError");
}

function expectSettingsError(fn: () => unknown): void {
  expect(fn).toThrow(SettingsError);
}

/* ------------------------------------------------------------------ */
/* Rig helpers for pure engine rules                                   */
/* ------------------------------------------------------------------ */

interface RigOptions {
  acting: string;
  dealer?: string;
  seen?: string[];
  packed?: string[];
  chips?: Record<string, number>;
  stake?: number;
  raisesUsed?: number;
  chaalsPlayed?: number;
  handNumber?: number;
  settings?: Partial<TeenPattiSettings>;
}

function rigTeenPatti(hands: Record<string, Card[]>, opts: RigOptions): TeenPattiState {
  const settings: TeenPattiSettings = { ...DEFAULT_TEEN_PATTI_SETTINGS, ...(opts.settings ?? {}) };
  const ids = Object.keys(hands);
  const used = new Set<string>();
  const players = ids.map((id, seat) => {
    const cards = hands[id]!.map((c) => ({ ...c }));
    for (const c of cards) {
      const key = `${c.rank}${c.suit}`;
      if (used.has(key)) throw new Error(`rigTeenPatti: duplicate card ${key}`);
      used.add(key);
    }
    return {
      id,
      name: `Player ${seat + 1}`,
      seat,
      connected: true,
      isHost: seat === 0,
      sittingOut: false,
      chips: opts.chips?.[id] ?? 490,
      inHand: true,
      packed: (opts.packed ?? []).includes(id),
      seen: (opts.seen ?? []).includes(id),
      cards,
      committed: settings.boot,
    };
  });
  const pot = players.reduce((sum, p) => sum + p.committed, 0);
  return {
    roomCode: "RIGTP1",
    gameType: "teen-patti",
    handId: "RIGTP1-T0001",
    handNumber: opts.handNumber ?? 1,
    phase: "BETTING" as TeenPattiPhase,
    settings,
    deck: FULL_DECK.filter((c) => !used.has(`${c.rank}${c.suit}`)).map((c) => ({ ...c })),
    deckOrder: FULL_DECK.map((c) => ({ ...c })),
    players,
    dealerId: opts.dealer ?? "p1",
    actingPlayerId: opts.acting,
    actionDeadline: 1000 + settings.turnSeconds * 1000,
    stake: opts.stake ?? settings.boot,
    raisesUsed: opts.raisesUsed ?? 0,
    chaalsPlayed: opts.chaalsPlayed ?? 0,
    handPlayerCount: ids.length,
    pot,
    turnSeq: 1,
    actionSeq: 0,
    lastAction: null,
    actions: [],
    showdown: null,
    sideShowRequest: null,
    sideShow: null,
    roundResult: null,
    startedAt: 1000,
    completedAt: null,
  };
}

const SIDE_SHOW_HANDS: Record<string, Card[]> = {
  p1: [card("A", "s"), card("A", "h"), card("9", "d")],
  p2: [card("2", "c"), card("4", "d"), card("6", "h")],
  p3: [card("A", "c"), card("A", "d"), card("9", "c")],
};

function newSideShowEngine(overrides: Omit<Partial<RigOptions>, "acting" | "seen" | "chaalsPlayed"> = {}): TeenPattiEngine {
  const { settings, ...rest } = overrides;
  return TeenPattiEngine.fromState(
    rigTeenPatti(SIDE_SHOW_HANDS, {
      acting: "p1",
      seen: ["p1", "p3"],
      chaalsPlayed: 3,
      ...rest,
      settings: { boot: 10, turnSeconds: 20, ...(settings ?? {}) },
    }),
  );
}

function openSideShowEngine(overrides: Omit<Partial<RigOptions>, "acting" | "seen" | "chaalsPlayed"> = {}): TeenPattiEngine {
  const engine = newSideShowEngine(overrides);
  engine.applyAction("p1", { handId: "RIGTP1-T0001", type: "sideshow" }, 1100);
  return engine;
}

/* ------------------------------------------------------------------ */
/* Evaluator / settings                                                */
/* ------------------------------------------------------------------ */

describe("Teen Patti hand ranking and settings", () => {
  test("categories, wheel ordering, ace-high sequences and tie samples agree with the exported evaluator", () => {
    expect(evaluateTeenPattiHand([card("A", "s"), card("K", "s"), card("Q", "s")]).name).toBe("Pure Sequence");
    expect(evaluateTeenPattiHand([card("A", "s"), card("2", "d"), card("3", "c")]).description).toContain("3-high");
    const compare = (a: Card[], b: Card[]): number => compareTeenPattiHands(a, b);
    // Trail > Pure Sequence
    expect(compare([card("2", "s"), card("2", "d"), card("2", "c")], [card("A", "s"), card("K", "s"), card("Q", "s")])).toBe(1);
    // Pure Sequence > Sequence
    expect(compare([card("A", "h"), card("2", "h"), card("3", "h")], [card("A", "s"), card("K", "d"), card("Q", "c")])).toBe(1);
    // Sequence > Colour
    expect(compare([card("A", "s"), card("K", "d"), card("Q", "c")], [card("2", "h"), card("5", "h"), card("9", "h")])).toBe(1);
    // Colour > Pair
    expect(compare([card("2", "h"), card("5", "h"), card("9", "h")], [card("A", "s"), card("A", "d"), card("K", "c")])).toBe(1);
    // Pair > High Card, pair rank then kicker
    expect(compare([card("3", "s"), card("3", "d"), card("2", "c")], [card("A", "s"), card("K", "d"), card("J", "c")])).toBe(1);
    expect(compare([card("K", "s"), card("K", "d"), card("9", "c")], [card("Q", "s"), card("Q", "d"), card("A", "c")])).toBe(1);
    expect(compare([card("K", "s"), card("K", "d"), card("9", "c")], [card("K", "h"), card("K", "c"), card("9", "d")])).toBe(0);
    // Wheel is the lowest straight; A-K-Q is the highest; suits never break ties.
    expect(compare([card("2", "s"), card("3", "d"), card("4", "c")], [card("A", "s"), card("2", "d"), card("3", "c")])).toBe(1);
    expect(compare([card("A", "s"), card("K", "d"), card("Q", "c")], [card("K", "s"), card("Q", "d"), card("J", "c")])).toBe(1);
    expect(compare([card("A", "s"), card("K", "d"), card("9", "c")], [card("A", "h"), card("K", "h"), card("9", "d")])).toBe(0);
    expect(compare([card("A", "s"), card("A", "d"), card("9", "c")], [card("A", "h"), card("A", "c"), card("9", "d")])).toBe(0);
    // Longest sequence ranks above a shorter pure sequence — actually they are different categories.
    expect(evaluateTeenPattiHand([card("A", "s"), card("K", "s"), card("Q", "d")]).name).toBe("Sequence");
  });

  test("settings validation merges patches and rejects illegal table values", () => {
    const defaults = validateTeenPattiSettings(undefined);
    expect(defaults).toEqual(DEFAULT_TEEN_PATTI_SETTINGS);
    expect(validateTeenPattiSettings({ boot: 20, chaalLimit: 160 })).toMatchObject({
      boot: 20,
      chaalLimit: 160,
      buyIn: DEFAULT_TEEN_PATTI_SETTINGS.buyIn,
      maxPlayers: DEFAULT_TEEN_PATTI_SETTINGS.maxPlayers,
    });
    expect(validateTeenPattiSettings({ boot: 5 }, { ...DEFAULT_TEEN_PATTI_SETTINGS, buyIn: 500 })).toMatchObject({ boot: 5, buyIn: 500 });
    expectSettingsError(() => validateTeenPattiSettings({ boot: 0 }));
    expectSettingsError(() => validateTeenPattiSettings({ boot: 10.5 }));
    expectSettingsError(() => validateTeenPattiSettings({ boot: 10_001 }));
    expectSettingsError(() => validateTeenPattiSettings({ buyIn: 99 }));
    expectSettingsError(() => validateTeenPattiSettings({ buyIn: 500, boot: 5000 }));
    expectSettingsError(() => validateTeenPattiSettings({ chaalLimit: 2, boot: 10 }));
    expectSettingsError(() => validateTeenPattiSettings({ chaalLimit: 1_000_001 }));
    expectSettingsError(() => validateTeenPattiSettings({ maxPlayers: 1 }));
    expectSettingsError(() => validateTeenPattiSettings({ maxPlayers: 7 }));
    expectSettingsError(() => validateTeenPattiSettings({ turnSeconds: 4 }));
    expectSettingsError(() => validateTeenPattiSettings({ turnSeconds: 121 }));
    expectSettingsError(() => validateTeenPattiSettings({ turnSeconds: Number.NaN }));
    expect(validateTeenPattiSettings(null, undefined)).toEqual(DEFAULT_TEEN_PATTI_SETTINGS);
    expectSettingsError(() => validateTeenPattiSettings("patch" as unknown as Partial<TeenPattiSettings>));
  });
});

/* ------------------------------------------------------------------ */
/* Pure engine rules                                                   */
/* ------------------------------------------------------------------ */

describe("Teen Patti engine rules", () => {
  test("blind/seen pricing, see keeps the turn, pack and show settle the pot correctly", () => {
    const rig = rigTeenPatti(
      {
        p1: [card("2", "c"), card("7", "d"), card("9", "h")],
        p2: [card("A", "s"), card("A", "h"), card("A", "d")],
        p3: [card("K", "s"), card("Q", "s"), card("J", "s")],
      },
      { acting: "p2", seen: [] },
    );
    const engine = TeenPattiEngine.fromState(rig);
    const handId = rig.handId!;
    const p2 = () => engine.getState().players.find((p) => p.id === "p2")!;

    // Blind player: cannot raise, does not see cards, chaal costs the blind stake.
    const blind = engine.getView("p2");
    expect(blind.yourCards).toEqual([]);
    expect(blind.yourHandName).toBeNull();
    expect(blind.canSee).toBe(true);
    expect(blind.seeCost).toBe(10);
    expect(blind.chaalCost).toBe(10);
    expect(blind.canRaise).toBe(false);
    expect(blind.canShow).toBe(false);
    expect(blind.canSideshow).toBe(false);
    expect(blind.players.every((p) => p.cards === null)).toBe(true);
    expect(JSON.stringify(blind)).not.toContain("deckOrder");
    expect(JSON.stringify(blind)).not.toContain('"rank"');

    expect(errorCodeOf(() => engine.applyAction("p2", { handId, type: "raise" }, 1100))).toBe("CANNOT_RAISE");
    expect(errorCodeOf(() => engine.applyAction("p1", { handId, type: "chaal" }, 1100))).toBe("NOT_YOUR_TURN");
    expect(errorCodeOf(() => engine.applyAction("p2", { handId: "OLD-HAND", type: "chaal" }, 1100))).toBe("STALE_HAND");
    expect(errorCodeOf(() => engine.applyAction("p2", { handId, type: "bogus" }, 1100))).toBe("INVALID_ACTION");
    expect(errorCodeOf(() => engine.applyAction("p2", null, 1100))).toBe("INVALID_ACTION");

    // Seeing pays the blind stake and keeps the turn with the same player.
    engine.applyAction("p2", { handId, type: "see" }, 1100);
    let state = engine.getState();
    expect(state.phase).toBe("BETTING");
    expect(state.actingPlayerId).toBe("p2");
    expect(p2().seen).toBe(true);
    expect(p2().chips).toBe(480);
    expect(p2().committed).toBe(20);
    expect(state.pot).toBe(40);
    expect(state.lastAction).toMatchObject({ type: "see", playerId: "p2", amount: 10, seenAfter: true });
    let seenView = engine.getView("p2");
    expect(seenView.yourCards).toHaveLength(3);
    expect(seenView.yourHandName).toBe("Trail");
    expect(seenView.chaalCost).toBe(20);
    expect(seenView.seeCost).toBeNull();
    expect(seenView.canSee).toBe(false);
    expect(seenView.canChaal).toBe(true);
    expect(seenView.canRaise).toBe(true);
    expect(seenView.raiseTo).toBe(20);
    expect(seenView.raisesRemaining).toBe(3);
    // Opponents still see nothing of p2's hand.
    const p1View = engine.getView("p1");
    expect(p1View.players.find((p) => p.id === "p2")!.cards).toBeNull();
    expect(JSON.stringify(p1View)).not.toContain('"rank"');
    expect(errorCodeOf(() => engine.applyAction("p2", { handId, type: "see" }, 1200))).toBe("ALREADY_SEEN");

    // Seen chaal costs 2 × stake.
    engine.applyAction("p2", { handId, type: "chaal" }, 1200);
    state = engine.getState();
    expect(p2().chips).toBe(460);
    expect(state.pot).toBe(60);
    expect(state.actingPlayerId).toBe("p3");
    expect(state.lastAction).toMatchObject({ type: "chaal", amount: 20 });

    // Blind chaal costs 1 × stake.
    engine.applyAction("p3", { handId, type: "chaal" }, 1300);
    state = engine.getState();
    expect(state.players.find((p) => p.id === "p3")!.chips).toBe(480);
    expect(state.pot).toBe(70);
    expect(state.actingPlayerId).toBe("p1");

    // A pack ends that player's involvement and moves on; a sole survivor takes the pot.
    engine.applyAction("p1", { handId, type: "pack" }, 1400);
    state = engine.getState();
    expect(state.players.find((p) => p.id === "p1")!.packed).toBe(true);
    expect(state.actingPlayerId).toBe("p2");
    const headsup = engine.getView("p2");
    expect(headsup.canShow).toBe(true);
    expect(headsup.canSideshow).toBe(false); // only two paid chaals so far, hand started with 3 players
    expect(headsup.sideShowTargetId).toBeNull();

    // Show pays 2 × stake and compares hands; the trail beats the pure sequence.
    engine.applyAction("p2", { handId, type: "show" }, 1500);
    state = engine.getState();
    expect(state.phase).toBe("HAND_COMPLETE");
    expect(state.actingPlayerId).toBeNull();
    expect(state.actionDeadline).toBeNull();
    expect(state.showdown).not.toBeNull();
    expect(state.showdown!.tie).toBe(false);
    expect(state.showdown!.hands.map((h) => h.handName)).toEqual(["Trail", "Pure Sequence"]);
    expect(state.showdown!.hands.map((h) => h.playerId)).toEqual(["p2", "p3"]);
    expect(state.roundResult).toMatchObject({
      handId,
      handNumber: 1,
      reason: "showdown",
      showdown: true,
      tie: false,
      totalPot: 90,
      winners: [{ playerId: "p2", name: "Player 2", amount: 90, handName: "Trail" }],
    });
    expect(p2().chips).toBe(530);
    expect(state.players.find((p) => p.id === "p1")!.chips).toBe(490);
    expect(state.players.find((p) => p.id === "p3")!.chips).toBe(480);
    expect(state.players.reduce((sum, p) => sum + p.chips, 0)).toBe(1500);
    expect(engine.getRoundResult()).toEqual(state.roundResult);
    const summary = engine.getRoundSummary();
    expect(summary).not.toBeNull();
    expect(summary!.handId).toBe(handId);
    expect(summary!.totalPot).toBe(90);
    expect(summary!.winners).toEqual([{ playerId: "p2", amount: 90 }]);
    expect(summary!.game).toMatchObject({ gameType: "teen-patti", reason: "showdown", tie: false });

    // Revealed showdown cards are visible to every viewer; folded players' cards stay hidden.
    const p1Final = engine.getView("p1");
    expect(p1Final.players.find((p) => p.id === "p2")!.cards).toHaveLength(3);
    expect(p1Final.players.find((p) => p.id === "p3")!.cards).toHaveLength(3);
    expect(p1Final.players.find((p) => p.id === "p1")!.cards).toBeNull();
    expect(p1Final.showdown!.winners).toEqual([{ playerId: "p2", amount: 90 }]);
  });

  test("raise doubles the stake up to the chaal limit and stops after three raises", () => {
    const rig = rigTeenPatti(
      { p1: [card("A", "s"), card("K", "s"), card("Q", "s")], p2: [card("2", "c"), card("3", "d"), card("4", "h")] },
      { acting: "p1", seen: ["p1", "p2"], raisesUsed: 0, stake: 10, settings: { boot: 10, chaalLimit: 60 } },
    );
    const engine = TeenPattiEngine.fromState(rig);
    const handId = rig.handId!;
    expect(engine.getView("p1").raiseTo).toBe(20);
    engine.applyAction("p1", { handId, type: "raise" }, 1100);
    let state = engine.getState();
    expect(state).toMatchObject({ stake: 20, raisesUsed: 1, actingPlayerId: "p2", pot: 60 });
    expect(state.lastAction).toMatchObject({ type: "raise", amount: 40, stakeAfter: 20 });
    expect(engine.getView("p2").raiseTo).toBe(40);
    engine.applyAction("p2", { handId, type: "raise" }, 1200);
    state = engine.getState();
    expect(state).toMatchObject({ stake: 40, raisesUsed: 2, actingPlayerId: "p1", pot: 140 });
    // Next raise is capped by chaalLimit: min(2 × 40, 60) = 60, costing 120.
    expect(engine.getView("p1").raiseTo).toBe(60);
    engine.applyAction("p1", { handId, type: "raise" }, 1300);
    state = engine.getState();
    expect(state).toMatchObject({ stake: 60, raisesUsed: 3, actingPlayerId: "p2", pot: 260 });
    expect(state.lastAction).toMatchObject({ type: "raise", amount: 120, stakeAfter: 60 });
    const p2View = engine.getView("p2");
    expect(p2View.canRaise).toBe(false);
    expect(p2View.raiseTo).toBeNull();
    expect(p2View.raisesRemaining).toBe(0);
    expect(errorCodeOf(() => engine.applyAction("p2", { handId, type: "raise" }, 1400))).toBe("RAISE_LIMIT");

    // At the chaal limit the stake cannot grow, so raising is not allowed at all.
    const capped = TeenPattiEngine.fromState(
      rigTeenPatti(
        { p1: [card("A", "s"), card("K", "s"), card("Q", "s")], p2: [card("2", "c"), card("3", "d"), card("4", "h")] },
        { acting: "p1", seen: ["p1", "p2"], raisesUsed: 2, stake: 60, settings: { boot: 10, chaalLimit: 60 } },
      ),
    );
    expect(capped.getView("p1").canRaise).toBe(false);
    expect(errorCodeOf(() => capped.applyAction("p1", { handId: "RIGTP1-T0001", type: "raise" }, 1100))).toBe("CANNOT_RAISE");

    // Not enough chips to cover the doubled stake.
    const short = TeenPattiEngine.fromState(
      rigTeenPatti(
        { p1: [card("A", "s"), card("K", "s"), card("Q", "s")], p2: [card("2", "c"), card("3", "d"), card("4", "h")] },
        { acting: "p1", seen: ["p1", "p2"], chips: { p1: 30 }, settings: { boot: 10, chaalLimit: 60 } },
      ),
    );
    expect(short.getView("p1").canRaise).toBe(false);
    expect(errorCodeOf(() => short.applyAction("p1", { handId: "RIGTP1-T0001", type: "raise" }, 1100))).toBe("NOT_ENOUGH_CHIPS");
  });

  test("side-show eligibility opens after a full chaal cycle and requires the seen-chaal stake", () => {
    const early = TeenPattiEngine.fromState(
      rigTeenPatti(SIDE_SHOW_HANDS, { acting: "p1", seen: ["p1", "p3"], chaalsPlayed: 2 }),
    );
    expect(early.getView("p1").canSideshow).toBe(false);
    expect(errorCodeOf(() => early.applyAction("p1", { handId: "RIGTP1-T0001", type: "sideshow" }, 1100))).toBe("CANNOT_SIDESHOW");

    const onlySeen = TeenPattiEngine.fromState(
      rigTeenPatti(SIDE_SHOW_HANDS, { acting: "p1", seen: ["p1"], chaalsPlayed: 3 }),
    );
    expect(onlySeen.getView("p1").canSideshow).toBe(false);
    expect(errorCodeOf(() => onlySeen.applyAction("p1", { handId: "RIGTP1-T0001", type: "sideshow" }, 1100))).toBe("CANNOT_SIDESHOW");

    const short = newSideShowEngine({ chips: { p1: 19, p2: 490, p3: 490 } });
    expect(short.getView("p1").canSideshow).toBe(false);
    expect(errorCodeOf(() => short.applyAction("p1", { handId: "RIGTP1-T0001", type: "sideshow" }, 1100))).toBe("NOT_ENOUGH_CHIPS");

    const exact = newSideShowEngine({ chips: { p1: 20, p2: 490, p3: 490 } });
    expect(exact.getView("p1").canSideshow).toBe(true);
    expect(exact.getView("p1").sideShowTargetId).toBe("p3");
    exact.applyAction("p1", { handId: "RIGTP1-T0001", type: "sideshow" }, 1100);
    expect(exact.getState().players.find((p) => p.id === "p1")).toMatchObject({ chips: 0, committed: 30 });
    expect(exact.getState().pot).toBe(50);

    const fresh = newSideShowEngine();
    expect(errorCodeOf(() => fresh.applyAction("p1", { handId: "RIGTP1-T0001", type: "sideshow_accept" }, 1100))).toBe("CANNOT_SIDESHOW_RESPONSE");
    expect(errorCodeOf(() => fresh.applyAction("p1", { handId: "RIGTP1-T0001", type: "sideshow_refuse" }, 1100))).toBe("CANNOT_SIDESHOW_RESPONSE");
    expect(errorCodeOf(() => fresh.applyAction("p2", { handId: "RIGTP1-T0001", type: "sideshow" }, 1100))).toBe("NOT_YOUR_TURN");
  });

  test("side-show request pays the seen-chaal stake and waits for the defender on a fresh clock without revealing cards", () => {
    const engine = newSideShowEngine();
    const handId = "RIGTP1-T0001";
    const beforePot = engine.getState().pot;
    expect(engine.getView("p1").sideShowTargetId).toBe("p3");
    engine.applyAction("p1", { handId, type: "sideshow" }, 1100);
    const state = engine.getState();
    expect(state.sideShow).toBeNull();
    expect(state.sideShowRequest).toEqual({
      challengerId: "p1",
      defenderId: "p3",
      amount: 20,
      requestedAt: 1100,
    });
    expect(state).toMatchObject({
      phase: "BETTING",
      actingPlayerId: "p3",
      actionDeadline: 21_100,
      stake: 10,
      pot: beforePot + 20,
    });
    expect(state.players.find((p) => p.id === "p1")).toMatchObject({ chips: 470, committed: 30, packed: false });
    expect(state.players.find((p) => p.id === "p3")).toMatchObject({ chips: 490, committed: 10, packed: false });
    expect(state.players.find((p) => p.id === "p2")).toMatchObject({ chips: 490, committed: 10, packed: false });
    expect(state.lastAction).toMatchObject({ type: "sideshow", playerId: "p1", amount: 20 });

    const p1View = engine.getView("p1");
    expect(p1View).toMatchObject({
      actingPlayerId: "p3",
      actionDeadline: 21_100,
      canSideshow: false,
      canAcceptSideshow: false,
      canRefuseSideshow: false,
      sideShowTargetId: null,
    });
    const p3View = engine.getView("p3");
    expect(p3View).toMatchObject({
      actingPlayerId: "p3",
      canAcceptSideshow: true,
      canRefuseSideshow: true,
      canSee: false,
      canChaal: false,
      canRaise: false,
      canPack: false,
      canShow: false,
      canSideshow: false,
      chaalCost: null,
      seeCost: null,
      raiseTo: null,
      sideShowTargetId: null,
    });
    expect(p3View.sideShow).toBeNull();
    expect(p3View.sideShowRequest).toEqual(state.sideShowRequest);
    // The defender sees their own cards, but the challenger's cards stay hidden until acceptance.
    expect(p3View.players.find((p) => p.id === "p3")!.cards).toHaveLength(3);
    expect(p3View.players.find((p) => p.id === "p1")!.cards).toBeNull();
    expect(engine.getView("p1").players.find((p) => p.id === "p1")!.cards).toHaveLength(3);
    expect(engine.getView("p1").players.find((p) => p.id === "p3")!.cards).toBeNull();

    const p2View = engine.getView("p2");
    expect(p2View).toMatchObject({
      actingPlayerId: "p3",
      canAcceptSideshow: false,
      canRefuseSideshow: false,
      sideShow: null,
    });
    expect(p2View.sideShowRequest).toEqual(state.sideShowRequest);
    expect(p2View.players.every((p) => p.cards === null)).toBe(true);
    expect(JSON.stringify(p2View)).not.toContain('"rank"');

    // Only the defender can answer, and only with accept/refuse while the request is pending.
    expect(errorCodeOf(() => engine.applyAction("p1", { handId, type: "sideshow" }, 1200))).toBe("NOT_YOUR_TURN");
    expect(errorCodeOf(() => engine.applyAction("p2", { handId, type: "sideshow_accept" }, 1200))).toBe("NOT_YOUR_TURN");
    for (const type of ["see", "chaal", "raise", "pack", "sideshow", "show"] as const) {
      expect(errorCodeOf(() => engine.applyAction("p3", { handId, type }, 1200))).toBe("SIDESHOW_PENDING");
    }
  });

  test("accepted side-show compares hands, the challenger loses ties, the loser packs, and only participants see cards", () => {
    const engine = openSideShowEngine();
    const handId = "RIGTP1-T0001";
    const beforeAccept = engine.getState();
    engine.applyAction("p3", { handId, type: "sideshow_accept" }, 2100);
    const state = engine.getState();
    expect(state.sideShowRequest).toBeNull();
    expect(state.sideShow).toMatchObject({
      challengerId: "p1",
      defenderId: "p3",
      winnerId: "p3",
      loserId: "p1",
      tie: true,
      timestamp: 2100,
    });
    expect(state.sideShow!.challengerCards).toEqual(SIDE_SHOW_HANDS.p1);
    expect(state.sideShow!.defenderCards).toEqual(SIDE_SHOW_HANDS.p3);
    expect(state.players.find((p) => p.id === "p1")).toMatchObject({ packed: true, chips: 470, committed: 30 });
    expect(state.players.find((p) => p.id === "p3")).toMatchObject({ packed: false, chips: 490, committed: 10 });
    expect(state).toMatchObject({
      phase: "BETTING",
      actingPlayerId: "p2",
      actionDeadline: 22_100,
      pot: 50,
      lastAction: { type: "sideshow_accept", playerId: "p3", amount: 0 },
    });
    const events = describeTeenPattiProgress(beforeAccept, state);
    expect(events.some((e) => e.text.includes("accepted the side-show") && e.text.includes("challenger loses"))).toBe(true);

    // A non-participant sees the outcome but none of the private hands.
    const p2View = engine.getView("p2");
    expect(p2View.sideShow).toMatchObject({ winnerId: "p3", loserId: "p1", tie: true });
    expect(p2View.sideShow!.challengerCards).toEqual([]);
    expect(p2View.sideShow!.defenderCards).toEqual([]);
    expect(p2View.players.every((p) => p.cards === null)).toBe(true);
    expect(JSON.stringify(p2View)).not.toContain('"rank"');

    // Both participants see each other's hands.
    for (const viewerId of ["p1", "p3"]) {
      const view = engine.getView(viewerId);
      expect(view.sideShow!.challengerCards).toEqual(SIDE_SHOW_HANDS.p1);
      expect(view.sideShow!.defenderCards).toEqual(SIDE_SHOW_HANDS.p3);
      expect(view.players.find((p) => p.id === "p1")!.cards).toEqual(SIDE_SHOW_HANDS.p1);
      expect(view.players.find((p) => p.id === "p3")!.cards).toEqual(SIDE_SHOW_HANDS.p3);
      expect(view.players.find((p) => p.id === "p1")!.handName).toBe("Pair");
    }
  });

  test("refusal, timeout and defender departure end the request, keep the stake, and pass turn after the challenger", () => {
    const handId = "RIGTP1-T0001";

    const refused = openSideShowEngine();
    const beforeRefuse = refused.getState();
    refused.applyAction("p3", { handId, type: "sideshow_refuse" }, 2100);
    let state = refused.getState();
    expect(state.sideShowRequest).toBeNull();
    expect(state.sideShow).toBeNull();
    expect(state.players.find((p) => p.id === "p3")).toMatchObject({ packed: false, sittingOut: false });
    expect(state.players.find((p) => p.id === "p1")).toMatchObject({ packed: false, chips: 470, committed: 30 });
    expect(state).toMatchObject({
      phase: "BETTING",
      actingPlayerId: "p2",
      actionDeadline: 22_100,
      pot: 50,
      lastAction: { type: "sideshow_refuse", playerId: "p3", amount: 0, reason: "declined" },
    });
    expect(describeTeenPattiProgress(beforeRefuse, state).some((e) => e.text.includes("refused") && e.text.includes("stays in the pot"))).toBe(true);
    expect(refused.getView("p2")).toMatchObject({ canSee: true, canChaal: true, canPack: true, canAcceptSideshow: false });
    expect(refused.getView("p1").canChaal).toBe(false);
    expect(refused.getView("p3").canChaal).toBe(false);

    const timedOut = openSideShowEngine();
    const timeout = timedOut.applyTimeout(21_100);
    state = timedOut.getState();
    expect(timeout).toMatchObject({ playerId: "p3", autoAction: "sideshow_refuse", autoAmount: 0 });
    expect(timeout.events.some((e) => e.text.includes("refused") && e.text.includes("stays in the pot"))).toBe(true);
    expect(state.sideShowRequest).toBeNull();
    expect(state.sideShow).toBeNull();
    expect(state.players.find((p) => p.id === "p3")).toMatchObject({ packed: false, sittingOut: false });
    expect(state).toMatchObject({
      phase: "BETTING",
      actingPlayerId: "p2",
      actionDeadline: 41_100,
      pot: 50,
      lastAction: { type: "sideshow_refuse", playerId: "p3", amount: 0, reason: "timeout" },
    });

    const defenderLeft = openSideShowEngine();
    const beforeLeave = defenderLeft.getState();
    const folded = defenderLeft.forceFold("p3", 2100);
    state = defenderLeft.getState();
    expect(folded.changed).toBe(true);
    expect(folded.events.some((e) => e.text.includes("Player 3 forfeited"))).toBe(true);
    expect(folded.events.some((e) => e.text.includes("side-show") && e.text.includes("refused"))).toBe(true);
    expect(describeTeenPattiProgress(beforeLeave, state).some((e) => e.text.includes("refused"))).toBe(true);
    expect(state.sideShowRequest).toBeNull();
    expect(state.sideShow).toBeNull();
    expect(state.players.find((p) => p.id === "p3")).toMatchObject({ packed: true, sittingOut: true });
    expect(state.players.find((p) => p.id === "p1")).toMatchObject({ packed: false, chips: 470, committed: 30 });
    expect(state).toMatchObject({
      phase: "BETTING",
      actingPlayerId: "p2",
      actionDeadline: 22_100,
      pot: 50,
      lastAction: { type: "forced", playerId: "p3", amount: 0 },
    });

    // If the challenger leaves, the pending request is cancelled and the defender keeps a normal turn.
    const challengerLeft = openSideShowEngine();
    challengerLeft.forceFold("p1", 2100);
    state = challengerLeft.getState();
    expect(state.sideShowRequest).toBeNull();
    expect(state.sideShow).toBeNull();
    expect(state.players.find((p) => p.id === "p1")).toMatchObject({ packed: true, sittingOut: true });
    expect(state).toMatchObject({ phase: "BETTING", actingPlayerId: "p3", pot: 50 });
    expect(challengerLeft.getView("p3")).toMatchObject({
      canAcceptSideshow: false,
      canRefuseSideshow: false,
      canChaal: true,
    });
  });

  test("accepted heads-up side-show: the challenger pays up front, the loser packs, and the winner takes the pot", () => {
    const headsUpRig = (challengerHand: Card[], defenderHand: Card[]) =>
      TeenPattiEngine.fromState(
        rigTeenPatti(
          { p1: challengerHand, p3: defenderHand },
          {
            acting: "p1",
            dealer: "p3",
            seen: ["p1", "p3"],
            chaalsPlayed: 2,
            settings: { boot: 10, turnSeconds: 20 },
          },
        ),
      );
    const handId = "RIGTP1-T0001";

    const tied = headsUpRig(SIDE_SHOW_HANDS.p1!, SIDE_SHOW_HANDS.p3!);
    expect(tied.getView("p1").sideShowTargetId).toBe("p3");
    tied.applyAction("p1", { handId, type: "sideshow" }, 1100);
    expect(tied.getState()).toMatchObject({
      phase: "BETTING",
      actingPlayerId: "p3",
      actionDeadline: 21_100,
      pot: 40,
      sideShow: null,
    });
    tied.applyAction("p3", { handId, type: "sideshow_accept" }, 2100);
    let state = tied.getState();
    expect(state.phase).toBe("HAND_COMPLETE");
    expect(state.roundResult).toMatchObject({
      reason: "sideshow",
      tie: false,
      totalPot: 40,
      winners: [{ playerId: "p3", name: "Player 2", amount: 40, handName: "Pair" }],
    });
    expect(state.players.find((p) => p.id === "p3")!.chips).toBe(530);
    expect(state.players.find((p) => p.id === "p1")!.chips).toBe(470);

    const challengerWins = headsUpRig(
      [card("A", "s"), card("A", "d"), card("A", "c")],
      [card("K", "s"), card("K", "d"), card("Q", "h")],
    );
    challengerWins.applyAction("p1", { handId, type: "sideshow" }, 1100);
    challengerWins.applyAction("p3", { handId, type: "sideshow_accept" }, 2100);
    state = challengerWins.getState();
    expect(state.phase).toBe("HAND_COMPLETE");
    expect(state.sideShow).toMatchObject({
      challengerId: "p1",
      defenderId: "p3",
      winnerId: "p1",
      loserId: "p3",
      tie: false,
    });
    expect(state.roundResult).toMatchObject({
      reason: "sideshow",
      totalPot: 40,
      winners: [{ playerId: "p1", name: "Player 1", amount: 40, handName: "Trail" }],
    });
    expect(state.players.find((p) => p.id === "p1")!.chips).toBe(510);
    expect(state.players.find((p) => p.id === "p3")!.chips).toBe(490);
  });

  test("timeouts and forced exits pack without disturbing the table", () => {
    const hands = {
      p1: [card("A", "s"), card("K", "s"), card("Q", "s")],
      p2: [card("2", "c"), card("4", "d"), card("6", "h")],
      p3: [card("3", "c"), card("5", "d"), card("7", "h")],
      p4: [card("8", "c"), card("T", "d"), card("J", "h")],
    };
    const engine = TeenPattiEngine.fromState(rigTeenPatti(hands, { acting: "p2" }));

    // A non-acting leaver only vacates their own seat; the actor keeps the clock.
    const folded = engine.forceFold("p3", 1500);
    expect(folded.changed).toBe(true);
    let state = engine.getState();
    expect(state.actingPlayerId).toBe("p2");
    expect(state.players.find((p) => p.id === "p3")).toMatchObject({ packed: true, sittingOut: true });
    expect(state.lastAction).toMatchObject({ type: "forced", playerId: "p3", amount: 0 });
    expect(folded.events.some((e) => e.text.includes("Player 3 forfeited"))).toBe(true);

    // The actor leaving hands the turn to the next active player.
    engine.forceFold("p2", 1600);
    state = engine.getState();
    expect(state.actingPlayerId).toBe("p4");
    expect(state.players.find((p) => p.id === "p2")).toMatchObject({ packed: true, sittingOut: true });

    // The clock expiring auto-packs the actor; the sole survivor takes the pot.
    const timeout = engine.applyTimeout(1700);
    expect(timeout).toMatchObject({ playerId: "p4", autoAction: "pack", autoAmount: 0 });
    state = engine.getState();
    expect(state.phase).toBe("HAND_COMPLETE");
    expect(state.players.find((p) => p.id === "p4")!.packed).toBe(true);
    expect(state.roundResult).toMatchObject({
      reason: "last_player",
      totalPot: 40,
      winners: [{ playerId: "p1", name: "Player 1", amount: 40, handName: null }],
    });
    expect(state.players.find((p) => p.id === "p1")!.chips).toBe(530);
    expect(state.players.reduce((sum, p) => sum + p.chips, 0)).toBe(2000);
    expect(timeout.events.some((e) => e.text.includes("ran out of time"))).toBe(true);
    expect(engine.applyTimeout(1800).playerId).toBe("");
    expect(engine.forceFold("nobody", 1900).changed).toBe(false);
    const afterHand = engine.forceFold("p1", 2000);
    expect(afterHand.changed).toBe(true);
    expect(engine.getState().players.find((p) => p.id === "p1")!.sittingOut).toBe(true);
  });

  test("startRound tops up short stacks, collects boots, rotates the dealer and deals three cards each", () => {
    const settings: TeenPattiSettings = { ...DEFAULT_TEEN_PATTI_SETTINGS, boot: 10, buyIn: 500, chaalLimit: 160, maxPlayers: 6, turnSeconds: 20 };
    const players = [
      { id: "a", name: "A", seat: 0, chips: 3 },
      { id: "b", name: "B", seat: 1, chips: 300 },
      { id: "c", name: "C", seat: 2, chips: 500 },
    ];
    const engine = new TeenPattiEngine({ roomCode: "RIGTP2", settings, players, rng: () => 0 });
    const room: GameRoomContext<TeenPattiSettings> = {
      code: "RIGTP2",
      gameType: "teen-patti",
      hostId: "a",
      settings,
      seats: players.map((p) => ({ ...p, isHost: p.id === "a", connected: true, sittingOut: false })),
    };
    const started = engine.startRound(room, 10_000);
    expect(started.started).toBe(true);
    let state = engine.getState();
    expect(state.phase).toBe("BETTING");
    expect(state.handNumber).toBe(1);
    expect(state.handId).toBe("RIGTP2-T0001");
    expect(state.dealerId).toBe("a");
    expect(state.actingPlayerId).toBe("b");
    expect(state.actionDeadline).toBe(30_000);
    expect(state.pot).toBe(30);
    // "a" was topped up to the buy-in before posting the boot.
    expect(state.players.find((p) => p.id === "a")!.chips).toBe(490);
    expect(state.players.find((p) => p.id === "b")!.chips).toBe(290);
    expect(state.players.find((p) => p.id === "c")!.chips).toBe(490);
    expect(state.players.every((p) => p.inHand && p.cards.length === 3 && p.committed === 10)).toBe(true);
    const dealt = state.players.flatMap((p) => p.cards);
    expect(new Set(dealt.map((c) => `${c.rank}${c.suit}`)).size).toBe(9);
    expect(state.deck.length).toBe(43);
    expect(started.events[0]!.text).toContain("Hand #1");
    // Starting again while a hand is running is refused without mutating state.
    const second = engine.startRound(room, 11_000);
    expect(second.started).toBe(false);
    expect(engine.getState()).toEqual(state);

    // Everyone else packs: the acting player collects the pot.
    engine.applyAction("b", { handId: state.handId, type: "pack" }, 12_000);
    engine.applyAction("c", { handId: state.handId, type: "pack" }, 13_000);
    state = engine.getState();
    expect(state.phase).toBe("HAND_COMPLETE");
    expect(state.roundResult!.winners[0]).toMatchObject({ playerId: "a", amount: 30 });
    expect(state.players.find((p) => p.id === "a")!.chips).toBe(520);

    // The next hand rotates the dealer clockwise, deals to every eligible seat, and removes nobody.
    const next = engine.startRound(room, 20_000);
    expect(next.started).toBe(true);
    state = engine.getState();
    expect(state.handNumber).toBe(2);
    expect(state.handId).toBe("RIGTP2-T0002");
    expect(state.dealerId).toBe("b");
    expect(state.actingPlayerId).toBe("c");
    expect(state.pot).toBe(30);
    expect(state.players.find((p) => p.id === "a")!.chips).toBe(510);
    expect(state.players.find((p) => p.id === "b")!.chips).toBe(280);
    expect(state.players.find((p) => p.id === "c")!.chips).toBe(480);
    expect(state.players.every((p) => p.inHand && !p.seen && !p.packed && p.cards.length === 3)).toBe(true);
    expect(state.roundResult).toBeNull();
    expect(state.actions).toEqual([]);
    // A sitting-out player is skipped on the next deal.
    engine.forceFold("a", 21_000);
    const sittingOut = engine.getState().players.find((p) => p.id === "a")!;
    expect(sittingOut.sittingOut).toBe(true);
    engine.applyAction("c", { handId: state.handId, type: "pack" }, 22_000);
    state = engine.getState();
    expect(state.phase).toBe("HAND_COMPLETE");
    // b is the sole survivor: he takes the 30-chip pot (three boots; a's stays in).
    expect(state.players.find((p) => p.id === "b")!.chips).toBe(310);
    // The seat left the table (as the room layer removes it): the next deal skips it.
    const third = engine.startRound(
      { ...room, seats: room.seats.filter((x) => x.id !== "a") },
      30_000,
    );
    expect(third.started).toBe(true);
    state = engine.getState();
    expect(state.handNumber).toBe(3);
    expect(state.players.filter((p) => p.inHand).map((p) => p.id)).toEqual(["b", "c"]);
    expect(state.pot).toBe(20);
    expect(state.dealerId).toBe("c");
    expect(state.actingPlayerId).toBe("b");
  });
});

/* ------------------------------------------------------------------ */
/* Through the shared room layer                                       */
/* ------------------------------------------------------------------ */

async function rigStartedTeenPatti(
  env: ReturnType<typeof makeEnv>,
  names: [string, string, string],
) {
  const host = await env.svc.createRoom({
    name: names[0],
    gameType: "teen-patti",
    settings: { boot: 10, buyIn: 200, chaalLimit: 80, maxPlayers: 3, turnSeconds: 20 },
  });
  const code = host.room.code;
  const bob = await env.svc.joinRoom({ code, name: names[1] });
  const cara = await env.svc.joinRoom({ code, name: names[2] });
  await env.svc.startGame({ code, playerId: host.playerId });
  const room = (await env.store.getRoom(code))!;
  const seats = room.seats.slice().sort((a, b) => a.seat - b.seat);
  const ids: [string, string, string] = [host.playerId, bob.playerId, cara.playerId];
  expect(seats.map((s) => s.id)).toEqual(ids);
  const rig = rigTeenPatti(
    { [ids[0]]: SIDE_SHOW_HANDS.p1!, [ids[1]]: SIDE_SHOW_HANDS.p2!, [ids[2]]: SIDE_SHOW_HANDS.p3! },
    {
      acting: ids[0],
      dealer: ids[0],
      seen: [ids[0], ids[2]],
      chaalsPlayed: 3,
      chips: { [ids[0]]: 190, [ids[1]]: 190, [ids[2]]: 190 },
      settings: room.settings as TeenPattiSettings,
    },
  );
  rig.roomCode = code;
  rig.handId = `${code}-T0001`;
  rig.players = rig.players.map((p, index) => ({ ...p, name: seats[index]!.name, seat: seats[index]!.seat }));
  room.poker = rig;
  await env.store.saveRoom(room, 60_000);
  return {
    code,
    ids,
    handId: rig.handId,
    members: [
      { id: ids[0], name: names[0], token: host.token },
      { id: ids[1], name: names[1], token: bob.token },
      { id: ids[2], name: names[2], token: cara.token },
    ],
  };
}

describe("Teen Patti through the generic room layer", () => {
  test("rooms use the shared lobby, settings and host controls; cards stay private until seen or shown", async () => {
    expect(SUPPORTED_GAME_TYPES).toEqual(expect.arrayContaining(["teen-patti", "callbreak"]));
    const env = makeEnv();
    const host = await env.svc.createRoom({
      name: "Alice",
      gameType: "teen-patti",
      settings: { boot: 10, buyIn: 200, chaalLimit: 80, maxPlayers: 3, turnSeconds: 20 },
    });
    const code = host.room.code;
    expect(host.room.gameType).toBe("teen-patti");
    expect(host.room.settings).toMatchObject({ boot: 10, buyIn: 200, chaalLimit: 80, maxPlayers: 3, turnSeconds: 20 });
    const bob = await env.svc.joinRoom({ code, name: "Bob" });
    const cara = await env.svc.joinRoom({ code, name: "Cara" });
    const waiting = await viewOf(env.svc, code, host.playerId);
    expect(waiting.teenPatti).toMatchObject({ phase: "WAITING", handNumber: 0, pot: 0 });
    expect(waiting.callbreak).toBeNull();
    expect(waiting.uno).toBeNull();
    expect(waiting.rummy).toBeNull();
    expect(waiting.poker).toBeNull();

    await expectRoomError(env.svc.updateSettings({ code, playerId: bob.playerId, settings: { boot: 20 } }), "NOT_HOST");
    await expectRoomError(env.svc.updateSettings({ code, playerId: host.playerId, settings: { boot: 0 } }), "INVALID_SETTINGS");
    await env.svc.updateSettings({ code, playerId: host.playerId, settings: { boot: 20, chaalLimit: 160 } });
    const updated = await viewOf(env.svc, code, host.playerId);
    expect(updated.room.settings).toMatchObject({ boot: 20, buyIn: 200, chaalLimit: 160 });
    expect(updated.teenPatti!.settings).toMatchObject({ boot: 20, chaalLimit: 160 });
    expect(updated.chat.some((m) => m.text === "Host set Teen Patti: boot 20, buy-in 200, chaal limit 160, 3 seats, 20s clock.")).toBe(true);

    await expectRoomError(env.svc.startGame({ code, playerId: bob.playerId }), "NOT_HOST");
    await env.svc.startGame({ code, playerId: host.playerId });
    const alice = (await viewOf(env.svc, code, host.playerId)).teenPatti!;
    expect(alice.phase).toBe("BETTING");
    expect(alice.handNumber).toBe(1);
    expect(alice.pot).toBe(60);
    expect(alice.stake).toBe(20);
    expect(alice.dealerId).toBe(host.playerId);
    expect(alice.actingPlayerId).toBe(bob.playerId);
    expect(alice.actionDeadline).toBe(env.now() + 20_000);
    expect(alice.players.every((p) => p.inHand && p.chips === 180 && p.committed === 20)).toBe(true);
    // Everyone is blind before seeing: no card data of any kind leaves the server.
    expect(alice.yourCards).toEqual([]);
    expect(alice.players.every((p) => p.cards === null)).toBe(true);
    expect(JSON.stringify(alice)).not.toContain("deckOrder");
    expect(JSON.stringify(alice)).not.toContain('"rank"');

    const bobSees = (await viewOf(env.svc, code, bob.playerId)).teenPatti!;
    const handId = bobSees.handId!;
    expect(bobSees).toMatchObject({ canSee: true, canChaal: true, canRaise: false, canPack: true, seeCost: 20, chaalCost: 20 });
    expect(bobSees.yourCards).toEqual([]);
    expect((await viewOf(env.svc, code, cara.playerId)).teenPatti!.canSee).toBe(false);

    // Rejected actions are mapped to room errors and leave the table untouched.
    await expectRoomError(env.svc.submitAction({ code, playerId: host.playerId, action: { handId, type: "chaal" } }), "NOT_YOUR_TURN");
    await expectRoomError(env.svc.submitAction({ code, playerId: bob.playerId, action: { handId: "wrong", type: "see" } }), "STALE_HAND");
    await expectRoomError(env.svc.submitAction({ code, playerId: bob.playerId, action: { handId, type: "nonsense" } }), "INVALID_ACTION");
    await expectRoomError(env.svc.submitAction({ code, playerId: bob.playerId, action: { handId, type: "raise" } }), "CANNOT_RAISE");
    expect((await viewOf(env.svc, code, host.playerId)).teenPatti!.pot).toBe(60);

    // Bob sees (pays 20, remains on turn), then plays a seen chaal (2 × stake = 40).
    await env.svc.submitAction({ code, playerId: bob.playerId, action: { handId, type: "see" } });
    const bobSeen = (await viewOf(env.svc, code, bob.playerId)).teenPatti!;
    expect(bobSeen.yourCards).toHaveLength(3);
    expect(bobSeen.yourHandName).not.toBeNull();
    expect(bobSeen.actingPlayerId).toBe(bob.playerId);
    expect(bobSeen.players.find((p) => p.id === bob.playerId)).toMatchObject({ seen: true, chips: 160, committed: 40 });
    expect(bobSeen.pot).toBe(80);
    const caraView = (await viewOf(env.svc, code, cara.playerId)).teenPatti!;
    expect(caraView.players.find((p) => p.id === bob.playerId)!.cards).toBeNull();
    expect(JSON.stringify(caraView)).not.toContain('"rank"');

    await env.svc.submitAction({ code, playerId: bob.playerId, action: { handId, type: "chaal" } });
    const afterChaal = (await viewOf(env.svc, code, bob.playerId)).teenPatti!;
    expect(afterChaal.pot).toBe(120);
    expect(afterChaal.players.find((p) => p.id === bob.playerId)).toMatchObject({ chips: 120, committed: 80 });
    expect(afterChaal.actingPlayerId).toBe(cara.playerId);

    await env.svc.submitAction({ code, playerId: cara.playerId, action: { handId, type: "pack" } });
    await env.svc.submitAction({ code, playerId: host.playerId, action: { handId, type: "pack" } });
    const settled = await viewOf(env.svc, code, host.playerId);
    const tp = settled.teenPatti!;
    expect(tp.phase).toBe("HAND_COMPLETE");
    expect(tp.roundResult).toMatchObject({
      handId,
      handNumber: 1,
      reason: "last_player",
      showdown: false,
      totalPot: 120,
      winners: [{ playerId: bob.playerId, amount: 120, handName: null }],
    });
    expect(tp.players.find((p) => p.id === bob.playerId)!.chips).toBe(240);
    expect(tp.players.find((p) => p.id === host.playerId)!.chips).toBe(180);
    expect(tp.players.find((p) => p.id === cara.playerId)!.chips).toBe(180);
    expect(settled.room.status).toBe("waiting");
    expect(settled.room.pause).toBeNull();
    expect(settled.chat.some((m) => m.text === "Bob takes the pot of 120 — everyone else packed.")).toBe(true);
    const ledger = await env.svc.getLedger(code);
    expect(ledger).toHaveLength(1);
    expect(ledger[0]).toMatchObject({
      gameType: "teen-patti",
      handId,
      potTotal: 120,
      winners: [{ playerId: bob.playerId, amount: 120 }],
      game: {
        gameType: "teen-patti",
        reason: "last_player",
        winners: [{ playerId: bob.playerId, name: "Bob", amount: 120, handName: null }],
      },
    });

    // Next hand: boots are collected again, stacks carry over, the button rotates.
    await env.svc.startGame({ code, playerId: host.playerId });
    const second = (await viewOf(env.svc, code, host.playerId)).teenPatti!;
    expect(second.handNumber).toBe(2);
    expect(second.phase).toBe("BETTING");
    expect(second.pot).toBe(60);
    expect(second.dealerId).toBe(bob.playerId);
    expect(second.actingPlayerId).toBe(cara.playerId);
    expect(second.players.map((p) => [p.id, p.chips])).toEqual([
      [host.playerId, 160],
      [bob.playerId, 220],
      [cara.playerId, 160],
    ]);
    expect(second.players.every((p) => p.inHand && !p.seen && p.cards === null)).toBe(true);
    expect(JSON.stringify((await viewOf(env.svc, code, host.playerId)).teenPatti)).not.toContain('"rank"');
  });

  test("departure pauses a short table, preserves the room, then recovers; timeout auto-packs", async () => {
    const env = makeEnv();
    const host = await env.svc.createRoom({
      name: "Alice",
      gameType: "teen-patti",
      settings: { boot: 10, buyIn: 200, chaalLimit: 80, maxPlayers: 2, turnSeconds: 15 },
    });
    const code = host.room.code;
    const bob = await env.svc.joinRoom({ code, name: "Bob" });
    await env.svc.startGame({ code, playerId: host.playerId });
    const start = (await viewOf(env.svc, code, host.playerId)).teenPatti!;
    expect(start.actingPlayerId).toBe(bob.playerId);
    const handId = start.handId!;
    await env.svc.submitAction({ code, playerId: bob.playerId, action: { handId, type: "chaal" } });
    expect((await viewOf(env.svc, code, host.playerId)).teenPatti!.pot).toBe(30);

    // Bob leaves while it is Alice's turn: he is auto-packed and the sole survivor takes the pot.
    await env.svc.leave({ code, playerId: bob.playerId });
    const paused = await viewOf(env.svc, code, host.playerId);
    expect(paused.teenPatti!.phase).toBe("HAND_COMPLETE");
    expect(paused.teenPatti!.roundResult).toMatchObject({
      reason: "last_player",
      totalPot: 30,
      winners: [{ playerId: host.playerId, amount: 30 }],
    });
    expect(paused.room.pause).toEqual({ reason: "insufficient_players", minimumPlayers: 2, readyPlayers: 1 });
    expect(paused.chat.some((m) => m.text === "Bob left the table.")).toBe(true);
    expect(paused.chat.some((m) => m.text.includes("forfeited"))).toBe(true);
    await expectRoomError(env.svc.startGame({ code, playerId: host.playerId }), "NOT_ENOUGH_PLAYERS");

    // A new player fills the open seat and the pause clears.
    const cara = await env.svc.joinRoom({ code, name: "Cara" });
    expect(cara.spectator).toBe(false);
    const recovered = await viewOf(env.svc, code, host.playerId);
    expect(recovered.room.pause).toBeNull();
    expect(recovered.room.players.map((p) => p.name).sort()).toEqual(["Alice", "Cara"]);
    await env.svc.startGame({ code, playerId: host.playerId });
    const second = (await viewOf(env.svc, code, host.playerId)).teenPatti!;
    expect(second.handNumber).toBe(2);
    expect(second.phase).toBe("BETTING");
    // Dealer rotates from Alice to Cara, so Alice acts first.
    expect(second.dealerId).toBe(cara.playerId);
    expect(second.actingPlayerId).toBe(host.playerId);

    // Turn clock expiry: sweep auto-packs Alice and Cara takes the pot.
    env.advance(15_000 + 10);
    await env.svc.sweep();
    const afterTimeout = (await viewOf(env.svc, code, host.playerId)).teenPatti!;
    expect(afterTimeout.phase).toBe("HAND_COMPLETE");
    expect(afterTimeout.roundResult).toMatchObject({
      reason: "last_player",
      totalPot: 20,
      winners: [{ playerId: cara.playerId, amount: 20 }],
    });
    expect(afterTimeout.players.find((p) => p.id === host.playerId)!.packed).toBe(true);
    expect(afterTimeout.lastAction).toMatchObject({ type: "timeout", playerId: host.playerId });
    expect((await viewOf(env.svc, code, host.playerId)).room.pause).toBeNull();
  });

  test("pending side-show survives refresh, reconnect and a service restart; only the defender can accept", async () => {
    const env = makeEnv();
    const { code, ids, handId, members } = await rigStartedTeenPatti(env, ["Alice", "Bob", "Cara"]);
    const [aliceId, bobId, caraId] = ids;
    const requestedAt = env.now();

    await env.svc.submitAction({ code, playerId: aliceId, action: { handId, type: "sideshow" } });
    const expectedRequest = { challengerId: aliceId, defenderId: caraId, amount: 20, requestedAt };

    const aliceView = (await viewOf(env.svc, code, aliceId)).teenPatti!;
    expect(aliceView.sideShowRequest).toEqual(expectedRequest);
    expect(aliceView).toMatchObject({
      phase: "BETTING",
      actingPlayerId: caraId,
      actionDeadline: requestedAt + 20_000,
      pot: 50,
      sideShow: null,
      canSideshow: false,
      canAcceptSideshow: false,
      canRefuseSideshow: false,
      sideShowTargetId: null,
    });
    expect(aliceView.players.find((p) => p.id === aliceId)).toMatchObject({ chips: 170, committed: 30 });

    const caraView = (await viewOf(env.svc, code, caraId)).teenPatti!;
    expect(caraView.sideShowRequest).toEqual(expectedRequest);
    expect(caraView).toMatchObject({
      actingPlayerId: caraId,
      actionDeadline: requestedAt + 20_000,
      canAcceptSideshow: true,
      canRefuseSideshow: true,
      canSee: false,
      canChaal: false,
      canPack: false,
      sideShow: null,
    });
    expect(caraView.players.find((p) => p.id === aliceId)!.cards).toBeNull();
    expect(caraView.players.find((p) => p.id === caraId)!.cards).toHaveLength(3);

    const bobView = (await viewOf(env.svc, code, bobId)).teenPatti!;
    expect(bobView.sideShowRequest).toEqual(expectedRequest);
    expect(bobView).toMatchObject({ canAcceptSideshow: false, canRefuseSideshow: false, sideShow: null });
    expect(bobView.players.every((p) => p.cards === null)).toBe(true);
    expect(JSON.stringify(bobView)).not.toContain('"rank"');

    await expectRoomError(
      env.svc.submitAction({ code, playerId: aliceId, action: { handId, type: "sideshow" } }),
      "NOT_YOUR_TURN",
    );
    await expectRoomError(
      env.svc.submitAction({ code, playerId: bobId, action: { handId, type: "sideshow_accept" } }),
      "NOT_YOUR_TURN",
    );
    await expectRoomError(
      env.svc.submitAction({ code, playerId: caraId, action: { handId, type: "chaal" } }),
      "SIDESHOW_PENDING",
    );

    // Refresh the snapshot, then simulate a socket drop and token resume while the request is pending.
    const refreshed = (await viewOf(env.svc, code, caraId)).teenPatti!;
    expect(refreshed.sideShowRequest).toEqual(expectedRequest);
    await env.svc.attachSocket(code, caraId, "sock-cara");
    await env.svc.detachSocket("sock-cara");
    const offline = (await viewOf(env.svc, code, caraId)).teenPatti!;
    expect(offline.sideShowRequest).toEqual(expectedRequest);
    expect(offline.actionDeadline).toBe(requestedAt + 20_000);
    const resumed = await env.svc.resumeRoom({ code, playerToken: members[2]!.token });
    expect(resumed.playerId).toBe(caraId);
    const afterResume = (await viewOf(env.svc, code, caraId)).teenPatti!;
    expect(afterResume.sideShowRequest).toEqual(expectedRequest);
    expect(afterResume.canAcceptSideshow).toBe(true);

    // A cold service restart restores the pending request, clock and privacy.
    await env.svc.stop();
    const restarted = env.newService();
    await restarted.start();
    try {
      const restartedCara = (await restarted.getRoomView(code, caraId))!.teenPatti!;
      expect(restartedCara.sideShowRequest).toEqual(expectedRequest);
      expect(restartedCara.actionDeadline).toBe(requestedAt + 20_000);
      expect(restartedCara.canAcceptSideshow).toBe(true);
      expect(restartedCara.canRefuseSideshow).toBe(true);
      expect(restartedCara.players.find((p) => p.id === aliceId)!.cards).toBeNull();

      env.advance(1_000);
      await restarted.submitAction({ code, playerId: caraId, action: { handId, type: "sideshow_accept" } });
      const afterAcceptBob = (await restarted.getRoomView(code, bobId))!.teenPatti!;
      expect(afterAcceptBob.sideShowRequest).toBeNull();
      expect(afterAcceptBob.sideShow).toMatchObject({
        challengerId: aliceId,
        defenderId: caraId,
        winnerId: caraId,
        loserId: aliceId,
        tie: true,
      });
      expect(afterAcceptBob.sideShow!.challengerCards).toEqual([]);
      expect(afterAcceptBob.sideShow!.defenderCards).toEqual([]);
      expect(afterAcceptBob.players.every((p) => p.cards === null)).toBe(true);
      expect(JSON.stringify(afterAcceptBob)).not.toContain('"rank"');
      expect(afterAcceptBob.players.find((p) => p.id === aliceId)).toMatchObject({
        packed: true,
        chips: 170,
        committed: 30,
      });
      expect(afterAcceptBob.players.find((p) => p.id === caraId)).toMatchObject({
        packed: false,
        chips: 190,
        committed: 10,
      });
      expect(afterAcceptBob).toMatchObject({
        phase: "BETTING",
        actingPlayerId: bobId,
        actionDeadline: env.now() + 20_000,
        pot: 50,
        lastAction: { type: "sideshow_accept", playerId: caraId, amount: 0 },
      });

      const aliceAfter = (await restarted.getRoomView(code, aliceId))!.teenPatti!;
      expect(aliceAfter.sideShow!.challengerCards).toHaveLength(3);
      expect(aliceAfter.sideShow!.defenderCards).toHaveLength(3);
      const caraAfter = (await restarted.getRoomView(code, caraId))!.teenPatti!;
      expect(caraAfter.sideShow!.challengerCards).toHaveLength(3);
      expect(caraAfter.sideShow!.defenderCards).toHaveLength(3);
      const chat = (await restarted.getRoomView(code, bobId))!.chat.map((m) => m.text).join("\n");
      expect(chat).toContain("requested a side-show");
      expect(chat).toContain("accepted the side-show");
    } finally {
      await restarted.stop();
    }
  });

  test("pending side-show timeout and defender departure are refusals handled by the room layer", async () => {
    // Timeout sweep counts as a refusal: the defender stays in, the challenger's stake stays in the pot.
    const timedEnv = makeEnv();
    const timed = await rigStartedTeenPatti(timedEnv, ["Alice", "Bob", "Cara"]);
    const [timedAlice, timedBob, timedCara] = timed.ids;
    await timedEnv.svc.submitAction({ code: timed.code, playerId: timedAlice, action: { handId: timed.handId, type: "sideshow" } });
    timedEnv.advance(20_000 + 10);
    await timedEnv.svc.sweep();
    const afterTimeoutView = await viewOf(timedEnv.svc, timed.code, timedBob);
    const afterTimeout = afterTimeoutView.teenPatti!;
    expect(afterTimeout.sideShowRequest).toBeNull();
    expect(afterTimeout.sideShow).toBeNull();
    expect(afterTimeout.players.find((p) => p.id === timedCara)).toMatchObject({ packed: false, sittingOut: false });
    expect(afterTimeout.players.find((p) => p.id === timedAlice)).toMatchObject({ packed: false, chips: 170, committed: 30 });
    expect(afterTimeout).toMatchObject({
      phase: "BETTING",
      actingPlayerId: timedBob,
      actionDeadline: timedEnv.now() + 20_000,
      pot: 50,
      lastAction: { type: "sideshow_refuse", playerId: timedCara, amount: 0, reason: "timeout" },
    });
    expect(afterTimeoutView.chat.some((m) => m.text.includes("refused") && m.text.includes("side-show"))).toBe(true);
    expect(afterTimeoutView.chat.some((m) => m.text.includes("ran out of time"))).toBe(false);

    // The defender leaving counts as a refusal and passes the turn to the next active player after the challenger.
    const leaveEnv = makeEnv();
    const leaving = await rigStartedTeenPatti(leaveEnv, ["Alice", "Bob", "Cara"]);
    const [leaveAlice, leaveBob, leaveCara] = leaving.ids;
    await leaveEnv.svc.submitAction({ code: leaving.code, playerId: leaveAlice, action: { handId: leaving.handId, type: "sideshow" } });
    await leaveEnv.svc.leave({ code: leaving.code, playerId: leaveCara });
    const afterLeaveView = await viewOf(leaveEnv.svc, leaving.code, leaveBob);
    const afterLeave = afterLeaveView.teenPatti!;
    expect(afterLeave.sideShowRequest).toBeNull();
    expect(afterLeave.sideShow).toBeNull();
    expect(afterLeave.players.find((p) => p.id === leaveCara)).toMatchObject({ packed: true, sittingOut: true });
    expect(afterLeave.players.find((p) => p.id === leaveAlice)).toMatchObject({ packed: false, chips: 170, committed: 30 });
    expect(afterLeave).toMatchObject({
      phase: "BETTING",
      actingPlayerId: leaveBob,
      actionDeadline: leaveEnv.now() + 20_000,
      pot: 50,
      lastAction: { type: "forced", playerId: leaveCara, amount: 0 },
    });
    expect(afterLeaveView.room.players.some((p) => p.id === leaveCara)).toBe(false);
    expect(afterLeaveView.chat.some((m) => m.text.includes("side-show") && m.text.includes("refused"))).toBe(true);
  });
});
