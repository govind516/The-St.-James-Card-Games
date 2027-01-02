import {
  PokerEngine,
  cardFromString,
  createDeck,
  type Card,
  type GameAction,
  type RoomSettings,
} from "@stj/shared";

const SETTINGS: RoomSettings = { buyIn: 500, smallBlind: 10, bigBlind: 20, maxPlayers: 6, turnSeconds: 30, autoRebuy: true };

/** Build a valid 52-card deck whose top cards are exactly `top`, in order. */
function riggedDeck(top: string[]): Card[] {
  const topCards = top.map(cardFromString);
  const used = new Set(topCards.map((c) => `${c.rank}${c.suit}`));
  const rest = createDeck().filter((c) => !used.has(`${c.rank}${c.suit}`));
  const deck = [...topCards, ...rest];
  if (deck.length !== 52 || new Set(deck.map((c) => `${c.rank}${c.suit}`)).size !== 52) {
    throw new Error("riggedDeck: cards must be unique");
  }
  return deck;
}

/** Picks burn cards that don't collide with the scripted hands/board. */
function burnCards(holesAndBoard: string[], count: number): string[] {
  const used = new Set(holesAndBoard);
  return ["2c", "3c", "4c", "5c", "6c", "2d", "3d", "4d", "5d", "6d", "2h", "3h", "4h", "5h", "6h"]
    .filter((c) => !used.has(c))
    .slice(0, count);
}

/** Top of deck for a 2-player hand: [BB1, BTN1, BB2, BTN2, burn, flop1..3, burn, turn, burn, river] */
function headsupTop(holeBB: [string, string], holeBTN: [string, string], board: string[]): string[] {
  const holes = [holeBB[0], holeBTN[0], holeBB[1], holeBTN[1]];
  const [b1, b2, b3] = burnCards([...holes, ...board], 3) as [string, string, string];
  return [...holes, b1, board[0]!, board[1]!, board[2]!, b2, board[3]!, b3, board[4]!];
}

/** Top of deck for 3 players, dealer seat 0: deal order SB, BB, BTN twice. */
function threeWayTop(
  holeSB: [string, string],
  holeBB: [string, string],
  holeBTN: [string, string],
  board: string[],
): string[] {
  const holes = [holeSB[0], holeBB[0], holeBTN[0], holeSB[1], holeBB[1], holeBTN[1]];
  const [b1, b2, b3] = burnCards([...holes, ...board], 3) as [string, string, string];
  return [...holes, b1, board[0]!, board[1]!, board[2]!, b2, board[3]!, b3, board[4]!];
}

function makeEngine(
  players: Array<{ id: string; chips: number; seat?: number }>,
  settings: Partial<RoomSettings> = {},
  roomCode = "TEST01",
): PokerEngine {
  return new PokerEngine({
    roomCode,
    settings: { ...SETTINGS, ...settings },
    players: players.map((p, i) => ({ id: p.id, name: p.id.toUpperCase(), seat: p.seat ?? i, chips: p.chips })),
  });
}

function act(engine: PokerEngine, playerId: string, type: GameAction["type"], amount?: number, now = 10_000) {
  return engine.applyAction(playerId, { handId: engine.handId!, type, amount }, now);
}

function autoActUntilComplete(engine: PokerEngine, prefer: "check" | "call" | "allin" = "call") {
  let guard = 0;
  while (engine.isHandActive()) {
    if (guard++ > 500) throw new Error("hand did not terminate");
    const actor = engine.getState().actingPlayerId!;
    const legal = engine.getLegalActions(actor);
    const pick =
      (prefer === "check" && legal.find((a) => a.type === "check")) ||
      (prefer === "allin" && legal.find((a) => a.type === "allin")) ||
      legal.find((a) => a.type === "check") ||
      legal.find((a) => a.type === "call") ||
      legal.find((a) => a.type === "allin");
    if (!pick) throw new Error(`no auto action for ${actor}: ${JSON.stringify(legal)}`);
    act(engine, actor, pick.type, "amount" in pick ? (pick as { amount?: number }).amount : undefined);
  }
}

describe("PokerEngine — blinds, order, basics", () => {
  test("heads-up: dealer posts small blind and acts first preflop", () => {
    const e = makeEngine([{ id: "a", chips: 500 }, { id: "b", chips: 500 }]);
    expect(e.startHand(1000)).toBe(true);
    const s = e.getState();
    expect(s.phase).toBe("PREFLOP");
    expect(s.dealerId).toBe("a");
    expect(s.smallBlindId).toBe("a");
    expect(s.bigBlindId).toBe("b");
    expect(s.currentBet).toBe(20);
    expect(e.getPlayer("a")!.currentBet).toBe(10);
    expect(e.getPlayer("b")!.currentBet).toBe(20);
    expect(s.actingPlayerId).toBe("a");
    expect(s.actionDeadline).toBe(31_000);
    // Hole cards unique, 2 each.
    const all = [...e.getPlayer("a")!.holeCards, ...e.getPlayer("b")!.holeCards].map((c) => `${c.rank}${c.suit}`);
    expect(new Set(all).size).toBe(4);
    expect(e.checkChipConservation(1000).ok).toBe(true);
  });

  test("three-handed: dealer, SB, BB and UTG action order is correct", () => {
    const e = makeEngine([{ id: "a", chips: 500 }, { id: "b", chips: 500 }, { id: "c", chips: 500 }]);
    e.startHand(1000);
    const s = e.getState();
    expect(s.dealerId).toBe("a");
    expect(s.smallBlindId).toBe("b");
    expect(s.bigBlindId).toBe("c");
    expect(s.actingPlayerId).toBe("a"); // next after BB
    act(e, "a", "call");
    expect(e.getState().actingPlayerId).toBe("b");
    act(e, "b", "call");
    expect(e.getState().actingPlayerId).toBe("c");
    act(e, "c", "check");
    // Flop: first actor is left of the dealer.
    expect(e.getState().phase).toBe("FLOP");
    expect(e.getState().board).toHaveLength(3);
    expect(e.getState().actingPlayerId).toBe("b");
  });

  test("folding everyone to the big blind awards the pot without a showdown", () => {
    const e = makeEngine([{ id: "a", chips: 500 }, { id: "b", chips: 500 }, { id: "c", chips: 500 }]);
    e.startHand(1000);
    act(e, "a", "fold");
    act(e, "b", "fold");
    const s = e.getState();
    expect(s.phase).toBe("HAND_COMPLETE");
    expect(s.showdown).toBeNull();
    expect(s.winners).toEqual([{ playerId: "c", amount: 30 }]);
    expect(e.getPlayer("c")!.chips).toBe(510);
    expect(e.getPlayer("a")!.chips).toBe(500);
    expect(e.getPlayer("b")!.chips).toBe(490);
    expect(e.getPlayer("a")!.revealed).toBe(true);
    expect(e.getPlayer("b")!.revealed).toBe(true);
    expect(e.getPlayer("c")!.revealed).toBe(true);
    expect(e.checkChipConservation(1500).ok).toBe(true);
  });

  test("a full check-down deals all five board cards and reveals every remaining hand", () => {
    const e = makeEngine([{ id: "a", chips: 500 }, { id: "b", chips: 500 }]);
    e.startHand(1000, {
      forcedDeck: riggedDeck(headsupTop(["Ah", "Kd"], ["Qs", "Qc"], ["2d", "7c", "9h", "Jc", "3s"])),
    });
    // Preflop: a calls 10, b checks.
    act(e, "a", "call");
    act(e, "b", "check");
    expect(e.getState().phase).toBe("FLOP");
    // Postflop heads-up starts with the BB (b).
    expect(e.getState().actingPlayerId).toBe("b");
    for (const street of ["FLOP", "TURN", "RIVER"]) {
      expect(e.getState().phase).toBe(street);
      act(e, "b", "check");
      act(e, "a", "check");
    }
    const s = e.getState();
    expect(s.phase).toBe("HAND_COMPLETE");
    expect(s.board.map((c) => `${c.rank}${c.suit}`)).toEqual(["2d", "7c", "9h", "Jc", "3s"]);
    expect(s.showdown).not.toBeNull();
    // a (button, Qs Qc) makes a pair of queens; b (Ah Kd) only has ace-high.
    expect(s.showdown!.winners).toEqual([{ playerId: "a", amount: 40 }]);
    expect(s.showdown!.players.map((p) => p.playerId).sort()).toEqual(["a", "b"]);
    expect(e.getPlayer("a")!.revealed).toBe(true);
    expect(e.getPlayer("b")!.revealed).toBe(true);
    expect(e.getPlayer("a")!.chips).toBe(520);
    expect(e.getPlayer("b")!.chips).toBe(480);
    expect(e.checkChipConservation(1000).ok).toBe(true);
  });
});

describe("PokerEngine — action legality", () => {
  test("rejects check facing a bet, call with nothing to call, and out-of-turn actions", () => {
    const e = makeEngine([{ id: "a", chips: 500 }, { id: "b", chips: 500 }]);
    e.startHand(1000);
    expect(() => act(e, "a", "check")).toThrow(/Cannot check/);
    expect(() => act(e, "b", "call")).toThrow(/not your turn/i);
    expect(() => e.applyAction("a", { handId: "WRONG", type: "call" }, 1000)).toThrow(/older hand/i);
    act(e, "a", "call");
    act(e, "b", "check");
    // Postflop, b acts first; a cannot act out of turn.
    expect(() => act(e, "a", "check")).toThrow(/not your turn/i);
    act(e, "b", "check");
    expect(() => act(e, "a", "call")).toThrow(/Nothing to call/);
    // State was not mutated by rejected actions.
    expect(e.getState().phase).toBe("FLOP");
    expect(e.getState().actingPlayerId).toBe("a");
  });

  test("enforces minimum bet and minimum raise sizes", () => {
    const e = makeEngine([{ id: "a", chips: 1000 }, { id: "b", chips: 1000 }, { id: "c", chips: 1000 }]);
    e.startHand(1000);
    // Preflop minimum raise is to 40 (BB 20 + raise size 20).
    expect(() => act(e, "a", "raise", 39)).toThrow(/Minimum raise is to 40/);
    expect(() => act(e, "a", "raise", 30)).toThrow(/Minimum raise/);
    act(e, "a", "raise", 40);
    expect(e.getState().currentBet).toBe(40);
    expect(e.getState().lastRaiseSize).toBe(20);
    // Next raise must be to at least 60.
    expect(() => act(e, "b", "raise", 59)).toThrow(/Minimum raise is to 60/);
    act(e, "b", "raise", 100); // increment 60
    expect(e.getState().lastRaiseSize).toBe(60);
    expect(() => act(e, "c", "raise", 159)).toThrow(/Minimum raise is to 160/);
    act(e, "c", "raise", 160);
    expect(e.getState().currentBet).toBe(160);
    // Facing 160: call amounts. Fold path also validated below.
    act(e, "a", "call");
    act(e, "b", "call");
    // Flop: no bet yet.
    expect(e.getState().phase).toBe("FLOP");
    expect(e.getState().currentBet).toBe(0);
    expect(() => act(e, "b", "bet", 10)).toThrow(/Minimum bet is 20/);
    expect(() => act(e, "b", "raise", 40)).toThrow(/no bet to raise/i);
    act(e, "b", "bet", 20);
    expect(e.getState().currentBet).toBe(20);
    expect(() => act(e, "c", "bet", 20)).toThrow(/already a bet/i);
  });

  test("rejects fractional, negative and oversized wagers", () => {
    const e = makeEngine([{ id: "a", chips: 500 }, { id: "b", chips: 500 }]);
    e.startHand(1000);
    expect(() => act(e, "a", "raise", 40.5)).toThrow(/whole number/);
    expect(() => act(e, "a", "raise", -100)).toThrow(/positive/);
    expect(() => act(e, "a", "raise", 10_000)).toThrow(/exceeds your stack/);
    expect(() => act(e, "a", "bet", 50)).toThrow(/already a bet/i);
    expect(() => act(e, "a", "dance" as never, 50)).toThrow();
  });

  test("an all-in under-raise does not reopen betting for players who already acted", () => {
    const e = makeEngine([{ id: "a", chips: 500 }, { id: "b", chips: 70 }, { id: "c", chips: 500 }]);
    e.startHand(1000);
    // a raises to 60 (full raise: 20 -> 60, size 40). Min re-raise would be to 100.
    act(e, "a", "raise", 60);
    // b (SB, 70 total, 10 posted) shoves 60 more -> all-in for 70, below min raise to 100.
    act(e, "b", "allin");
    expect(e.getPlayer("b")!.allIn).toBe(true);
    expect(e.getState().currentBet).toBe(70);
    // c calls 70.
    const cLegal = e.getLegalActions("c");
    expect(cLegal.some((x) => x.type === "call")).toBe(true);
    act(e, "c", "call");
    // a already acted and faces an under-raise: may call or fold, never raise.
    expect(e.getState().actingPlayerId).toBe("a");
    const aLegal = e.getLegalActions("a");
    expect(aLegal.map((x) => x.type)).toEqual(["fold", "call"]);
    expect(() => act(e, "a", "raise", 200)).toThrow(/not been reopened/);
    expect(() => act(e, "a", "allin")).toThrow(/not been reopened/);
    act(e, "a", "call");
    expect(e.getState().phase).toBe("FLOP");
    // On the flop betting is fresh for everyone still with chips.
    const postflopActor = e.getState().actingPlayerId!;
    expect(e.getLegalActions(postflopActor).some((x) => x.type === "bet")).toBe(true);
    expect(e.checkChipConservation(1070).ok).toBe(true);
  });

  test("a full re-raise reopens betting for players who already acted", () => {
    const e = makeEngine([{ id: "a", chips: 2000 }, { id: "b", chips: 2000 }, { id: "c", chips: 500 }]);
    e.startHand(1000);
    act(e, "a", "raise", 60);
    act(e, "b", "raise", 100); // full raise to 100
    // c shoves 500 all-in — a full raise of 400, so betting reopens for a.
    act(e, "c", "allin");
    expect(e.getLegalActions("a").some((x) => x.type === "raise")).toBe(true);
    act(e, "a", "call");
    expect(e.getState().actingPlayerId).toBe("b");
    // b already acted, but a full raise reopened betting: raising is legal again.
    const bLegal = e.getLegalActions("b");
    expect(bLegal.find((x) => x.type === "raise")).toEqual({ type: "raise", min: 900, max: 2000 });
    expect(() => act(e, "b", "raise", 800)).toThrow(/Minimum raise is to 900/);
    act(e, "b", "raise", 900);
    expect(e.getState().currentBet).toBe(900);
    expect(e.getState().lastRaiseSize).toBe(400);
    act(e, "a", "fold");
    // c is all-in and b has matched everything: board runs out to showdown.
    expect(e.getState().phase).toBe("HAND_COMPLETE");
    expect(e.checkChipConservation(4500).ok).toBe(true);
  });

  test("all-in for less than the call is accepted as a call", () => {
    const e = makeEngine([{ id: "a", chips: 500 }, { id: "b", chips: 30 }]);
    e.startHand(1000);
    // b is BB with 20 posted, 10 left. a raises to 100. b can only call all-in 10.
    act(e, "a", "raise", 100);
    const legal = e.getLegalActions("b");
    expect(legal.find((x) => x.type === "call")).toEqual({ type: "call", amount: 10 });
    act(e, "b", "allin");
    expect(e.getPlayer("b")!.allIn).toBe(true);
    expect(e.getState().pot).toBe(130); // 100 + 30
  });
});

describe("PokerEngine — pots, side pots and conservation", () => {
  test("side pots with uneven all-ins are built and awarded correctly", () => {
    // 3 players, dealer a, SB b, BB c. Stacks 100 / 200 / 300.
    const e = makeEngine([
      { id: "a", chips: 100 },
      { id: "b", chips: 200 },
      { id: "c", chips: 300 },
    ]);
    e.startHand(1000, {
      forcedDeck: riggedDeck(
        threeWayTop(
          ["Kh", "Ks"], // b: pair of kings (wins side pot)
          ["Qh", "Qs"], // c: pair of queens (loses)
          ["Ah", "As"], // a: pair of aces (wins main pot)
          ["2d", "7c", "9h", "Jc", "3s"],
        ),
      ),
    });
    act(e, "a", "allin"); // 100
    act(e, "b", "allin"); // 200
    act(e, "c", "call"); // calls 200, keeps 100
    const s = e.getState();
    expect(s.phase).toBe("HAND_COMPLETE");
    expect(s.players.find((p) => p.id === "c")!.chips).toBe(100);
    expect(e.getPlayer("c")!.winnings).toBe(0);
    // Pots: main 300 (a,b,c), side 200 (b,c).
    expect(s.pots).toEqual([
      { amount: 300, eligiblePlayerIds: ["a", "b", "c"] },
      { amount: 200, eligiblePlayerIds: ["b", "c"] },
    ]);
    expect(s.winners).toEqual([
      { playerId: "a", amount: 300 },
      { playerId: "b", amount: 200 },
    ]);
    expect(e.getPlayer("a")!.chips).toBe(300);
    expect(e.getPlayer("b")!.chips).toBe(200);
    expect(e.getPlayer("c")!.chips).toBe(100);
    expect(e.checkChipConservation(600).ok).toBe(true);
  });

  test("an uncalled excess bet is returned through a single-eligible side pot", () => {
    // 2 players: BB has only 30 total, button has 500.
    const e = makeEngine([{ id: "a", chips: 500 }, { id: "b", chips: 30 }]);
    e.startHand(1000, {
      forcedDeck: riggedDeck(headsupTop(["Qh", "Qd"], ["Ah", "Kd"], ["2c", "7d", "9h", "Jc", "3s"])),
    });
    // a raises to 500 all-in; b calls all-in for 30.
    act(e, "a", "allin");
    act(e, "b", "allin");
    const s = e.getState();
    expect(s.phase).toBe("HAND_COMPLETE");
    // b wins main pot 60 with queens; a gets the 470 uncalled back.
    expect(e.getPlayer("b")!.winnings).toBe(60);
    expect(e.getPlayer("a")!.winnings).toBe(470);
    expect(e.getPlayer("a")!.chips).toBe(470);
    expect(e.getPlayer("b")!.chips).toBe(60);
    expect(e.checkChipConservation(530).ok).toBe(true);
  });

  test("split pot sends the single odd chip to the first winner left of the button", () => {
    // 3 players, blinds 25/50, all stacks 500. Board plays for a (button) and c (BB) -> tie.
    const e = makeEngine(
      [{ id: "a", chips: 500 }, { id: "b", chips: 500 }, { id: "c", chips: 500 }],
      { smallBlind: 25, bigBlind: 50 },
    );
    e.startHand(1000, {
      forcedDeck: riggedDeck(
        threeWayTop(
          ["2h", "3h"], // b folds
          ["4h", "5h"], // c: plays the board
          ["6h", "7h"], // a: plays the board
          ["Ah", "Kh", "Qh", "Jh", "Th"], // royal flush on board
        ),
      ),
    });
    act(e, "a", "call"); // 50
    act(e, "b", "fold"); // loses 25
    act(e, "c", "check"); // 50
    autoActUntilComplete(e, "check"); // check down the board
    const s = e.getState();
    expect(s.phase).toBe("HAND_COMPLETE");
    // Pot = 50 + 25 + 50 = 125. Tie between a and c; odd chip goes to c (left of button a).
    expect(s.winners).toEqual([
      { playerId: "c", amount: 63 },
      { playerId: "a", amount: 62 },
    ]);
    expect(e.getPlayer("a")!.chips).toBe(512);
    expect(e.getPlayer("b")!.chips).toBe(475);
    expect(e.getPlayer("c")!.chips).toBe(513);
    expect(e.checkChipConservation(1500).ok).toBe(true);
  });

  test("short-stack blind all-in runs the board against the bigger blind", () => {
    const e = makeEngine([{ id: "a", chips: 5 }, { id: "b", chips: 100 }]);
    e.startHand(1000, {
      forcedDeck: riggedDeck(headsupTop(["7c", "2s"], ["Ah", "Ad"], ["Kc", "Qd", "Jh", "9s", "4c"])),
    });
    // a (button/SB) posts 5 all-in, b (BB) posts 20; b has no decision and the board runs out.
    // a (Ah Ad) wins the 10-chip main pot; b gets the 15-chip uncalled side pot back.
    const s = e.getState();
    expect(s.phase).toBe("HAND_COMPLETE");
    expect(s.board).toHaveLength(5);
    expect(s.winners).toEqual([
      { playerId: "b", amount: 15 },
      { playerId: "a", amount: 10 },
    ]);
    expect(e.getPlayer("a")!.chips).toBe(10);
    expect(e.getPlayer("b")!.chips).toBe(95);
    expect(e.checkChipConservation(105).ok).toBe(true);
  });

  test("the short stack wins the main pot while the big stack recovers the side pot", () => {
    // 2 players, a has 500, b has 100; b's aces win main (200), a gets uncalled 400 back.
    const e = makeEngine([{ id: "a", chips: 500 }, { id: "b", chips: 100 }]);
    e.startHand(1000, {
      forcedDeck: riggedDeck(headsupTop(["Ah", "Ad"], ["Kh", "Kd"], ["Qc", "Jd", "9h", "8s", "4c"])),
    });
    act(e, "a", "allin");
    act(e, "b", "allin");
    const s = e.getState();
    expect(s.phase).toBe("HAND_COMPLETE");
    expect(e.getPlayer("b")!.winnings).toBe(200);
    expect(e.getPlayer("a")!.winnings).toBe(400);
    expect(e.getPlayer("a")!.chips).toBe(400);
    expect(e.getPlayer("b")!.chips).toBe(200);
    expect(e.checkChipConservation(600).ok).toBe(true);
  });

  test("conservation holds at every action of a full hand", () => {
    const e = makeEngine([{ id: "a", chips: 300 }, { id: "b", chips: 300 }, { id: "c", chips: 300 }, { id: "d", chips: 300 }]);
    e.startHand(1000);
    expect(e.checkChipConservation(1200).ok).toBe(true);
    // Dealer a, SB b, BB c, UTG d. Raise, call, call, short all-in, then calls.
    act(e, "d", "raise", 60);
    expect(e.checkChipConservation(1200).ok).toBe(true);
    act(e, "a", "call");
    act(e, "b", "call");
    act(e, "c", "allin");
    act(e, "d", "call");
    act(e, "a", "call");
    act(e, "b", "call");
    expect(e.checkChipConservation(1200).ok).toBe(true);
    autoActUntilComplete(e, "check");
    while (e.isHandActive()) autoActUntilComplete(e, "check");
    expect(e.checkChipConservation(1200).ok).toBe(true);
    const total = e.getPlayers().reduce((s, p) => s + p.chips, 0);
    expect(total).toBe(1200);
  });
});

describe("PokerEngine — multi-hand lifecycle", () => {
  test("dealer rotates, stacks carry over, and busted players are skipped", () => {
    const e = makeEngine([{ id: "a", chips: 500 }, { id: "b", chips: 500 }, { id: "c", chips: 500 }]);
    e.startHand(1000);
    expect(e.getState().dealerId).toBe("a");
    // a shoves, b & c fold -> a takes blinds (no showdown).
    act(e, "a", "allin");
    act(e, "b", "fold");
    act(e, "c", "fold");
    let s = e.getState();
    expect(s.phase).toBe("HAND_COMPLETE");
    expect(e.getPlayer("a")!.chips).toBe(530);
    expect(e.checkChipConservation(1500).ok).toBe(true);

    // Next hand: dealer moves to b.
    expect(e.startHand(5000)).toBe(true);
    s = e.getState();
    expect(s.dealerId).toBe("b");
    expect(s.handNumber).toBe(2);
    expect(s.handId).toBe("TEST01-H0002");
    expect(s.phase).toBe("PREFLOP");
    expect(e.checkChipConservation(1500).ok).toBe(true);

    // Force an immediate fold-win so we can run more hands.
    const actor = s.actingPlayerId!;
    act(e, actor, "fold");
    autoActUntilComplete(e, "call");
    expect(e.getState().phase).toBe("HAND_COMPLETE");
    expect(e.checkChipConservation(1500).ok).toBe(true);

    // Bust b & c by marking sittingOut -> only a has chips, no new hand starts.
    e.setSittingOut("b", true);
    e.setSittingOut("c", true);
    expect(e.startHand(9000)).toBe(false);
    expect(e.getState().phase).toBe("WAITING");
  });

  test("sitting-out player is auto-folded when action reaches them", () => {
    const e = makeEngine([{ id: "a", chips: 500 }, { id: "b", chips: 500 }, { id: "c", chips: 500 }]);
    e.startHand(1000);
    // a acts first; mark b sitting out before their turn arrives.
    e.setSittingOut("b", true);
    act(e, "a", "call");
    const s = e.getState();
    // b was auto-folded, c is now acting (BB option).
    expect(e.getPlayer("b")!.folded).toBe(true);
    expect(s.actingPlayerId).toBe("c");
    expect(s.actions.some((x) => x.playerId === "b" && x.type === "auto")).toBe(true);
    act(e, "c", "check");
    expect(e.getState().phase).toBe("FLOP");
    expect(e.checkChipConservation(1500).ok).toBe(true);
  });

  test("timeout auto-check when nothing is owed and auto-fold when facing a bet", () => {
    const e = makeEngine([{ id: "a", chips: 500 }, { id: "b", chips: 500 }]);
    e.startHand(1000);
    // Preflop: a owes 10 -> timeout folds.
    const rec1 = e.applyTimeout(40_000);
    expect(rec1!.type).toBe("timeout");
    expect(e.getPlayer("a")!.folded).toBe(true);
    expect(e.getState().phase).toBe("HAND_COMPLETE");
    expect(e.getPlayer("b")!.chips).toBe(510);

    // Hand 2: a is BB now, b (button) calls; a checks (timeout), then b checks flop...
    e.startHand(50_000);
    const s = e.getState();
    expect(s.dealerId).toBe("b");
    e.applyTimeout(80_000); // b owes 10 -> would fold. Instead call manually.
    void s;
  });

  test("timeout checks when there is nothing to call", () => {
    const e = makeEngine([{ id: "a", chips: 500 }, { id: "b", chips: 500 }]);
    e.startHand(1000);
    act(e, "a", "call");
    // b is BB with option; timeout should check, not fold.
    const rec = e.applyTimeout(40_000);
    expect(rec!.type).toBe("timeout");
    expect(e.getPlayer("b")!.folded).toBe(false);
    expect(e.getState().phase).toBe("FLOP");
    // Postflop b acts first with nothing to call; timeout checks.
    e.applyTimeout(70_000);
    expect(e.getPlayer("b")!.folded).toBe(false);
    expect(e.getState().phase).toBe("FLOP");
    expect(e.getState().actingPlayerId).toBe("a");
    e.applyTimeout(100_000);
    expect(e.getState().phase).toBe("TURN");
  });

  test("invalid transitions are rejected by the explicit state machine", () => {
    const e = makeEngine([{ id: "a", chips: 500 }, { id: "b", chips: 500 }]);
    // Cannot start during an active hand.
    e.startHand(1000);
    expect(() => e.startHand(2000)).toThrow(/Cannot start a hand/);
    // Cannot apply actions once complete.
    act(e, "a", "fold");
    expect(e.isHandComplete()).toBe(true);
    expect(() =>
      e.applyAction("a", { handId: e.handId!, type: "call" }, 3000),
    ).toThrow(/no hand accepting actions/i);
  });

  test("a nine-player hand starts and completes with conservation intact", () => {
    const players = Array.from({ length: 9 }, (_, i) => ({ id: `p${i}`, chips: 500 }));
    const e = makeEngine(players);
    e.startHand(1000);
    expect(e.getState().players).toHaveLength(9);
    expect(e.getState().actingPlayerId).toBe("p3"); // dealer p0, SB p1, BB p2, UTG p3
    // Verify action order and termination with a mix of calls/raises/all-ins.
    let guard = 0;
    while (e.isHandActive()) {
      if (guard++ > 1000) throw new Error("hand stalled");
      const actor = e.getState().actingPlayerId!;
      const legal = e.getLegalActions(actor);
      const raise = legal.find((a) => a.type === "raise");
      const call = legal.find((a) => a.type === "call");
      const check = legal.find((a) => a.type === "check");
      if (raise && guard % 5 === 0) act(e, actor, "raise", raise.min);
      else if (call) act(e, actor, "call");
      else if (check) act(e, actor, "check");
      else {
        const allin = legal.find((a) => a.type === "allin");
        if (!allin) throw new Error("no valid action");
        act(e, actor, "allin");
      }
      expect(e.checkChipConservation(4500).ok).toBe(true);
    }
    expect(e.checkChipConservation(4500).ok).toBe(true);
    expect(e.getPlayers().reduce((s, p) => s + p.chips, 0)).toBe(4500);
  });
});
