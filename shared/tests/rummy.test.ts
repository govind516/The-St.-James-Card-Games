import { createDeck, RummyEngine, rummyHandWins, type GameRoomContext, type RummyCard, type RummySettings, type RummyState } from "../src/index";

const settings: RummySettings = { variant: "indian", maxPlayers: 2, turnSeconds: 45 };
const room: GameRoomContext<RummySettings> = {
  code: "SIM001", gameType: "rummy", hostId: "p1", settings,
  seats: [
    { id: "p1", name: "Ada", seat: 0, isHost: true, connected: true, sittingOut: false },
    { id: "p2", name: "Bea", seat: 1, isHost: false, connected: true, sittingOut: false },
  ],
};
const initial: RummyState = {
  roomCode: room.code, gameType: "rummy", variant: "indian", roundId: null, roundNumber: 0, phase: "WAITING", settings,
  deck: [], deckOrder: [], discard: [],
  players: room.seats.map((p) => ({ ...p, forfeited: false, hand: [] })),
  actingPlayerId: null, actionDeadline: null, turnSeq: 0, actionSeq: 0, winnerId: null, lastAction: null, actions: [], startedAt: 0, completedAt: null,
};

function assertInventory(state: RummyState): void {
  const current = [...state.deck, ...state.discard, ...state.players.flatMap((player) => player.hand)];
  expect(current).toHaveLength(state.deckOrder.length);
  expect(new Set(current.map((card) => card.id)).size).toBe(current.length);
  expect(current.map((card) => card.id).sort()).toEqual(state.deckOrder.map((card) => card.id).sort());
}

function rummyCard(suit: RummyCard["suit"], rank: RummyCard["rank"]): RummyCard {
  return { id: `sim-${rank}${suit}`, suit, rank };
}

describe("Rummy shuffle and declaration simulation", () => {
  test("a card taken from the discard pile cannot be discarded in the same turn", () => {
    const started = new RummyEngine(structuredClone(initial)).startRound(room, 1000).state;
    const engine = RummyEngine.fromState(started);
    const taken = started.discard.at(-1)!;
    const afterDraw = engine.applyAction("p1", { roundId: started.roundId!, type: "draw", source: "discard" }, 1001);
    expect(afterDraw.players[0]!.hand.some((card) => card.id === taken.id)).toBe(true);
    expect(() => engine.applyAction("p1", { roundId: started.roundId!, type: "discard", cardId: taken.id }, 1002)).toThrow(/cannot discard the card just taken from the discard pile/i);
    expect(engine.getState()).toMatchObject({ phase: "DISCARD", actingPlayerId: "p1" });
    const other = afterDraw.players[0]!.hand.find((card) => card.id !== taken.id)!;
    expect(() => engine.applyAction("p1", { roundId: started.roundId!, type: "discard", cardId: other.id }, 1002)).not.toThrow();
  });

  test("Indian rounds keep all 104 cards unique through a stock reshuffle and only valid declarations win", () => {
    const unsafeRandom = jest.spyOn(Math, "random").mockImplementation(() => { throw new Error("Rummy must not use Math.random"); });
    try {
      const basicSettings = { ...settings, variant: "basic" as const };
      const basicRoom = { ...room, settings: basicSettings };
      const basicInitial = { ...structuredClone(initial), variant: "basic" as const, settings: basicSettings };
      const basicStarted = new RummyEngine(basicInitial).startRound(basicRoom, 900).state;
      expect(basicStarted.deckOrder).toHaveLength(52);
      assertInventory(basicStarted);

      const started = new RummyEngine(structuredClone(initial)).startRound(room, 1000).state;
      expect(started.deckOrder).toHaveLength(104);
      expect(started.deck).toHaveLength(77);
      assertInventory(started);

      const engine = RummyEngine.fromState(started);
      let state = started;
      let reshuffled = false;
      for (let turn = 0; turn < 84; turn++) {
        if (state.deck.length === 0 && state.discard.length >= 2) reshuffled = true;
        const playerId = state.actingPlayerId!;
        state = engine.applyAction(playerId, { roundId: state.roundId!, type: "draw", source: "deck" }, 1001 + turn * 2);
        assertInventory(state);
        const drawnCardId = state.players.find((player) => player.id === playerId)!.hand.at(-1)!.id;
        state = engine.applyAction(playerId, { roundId: state.roundId!, type: "discard", cardId: drawnCardId }, 1002 + turn * 2);
        assertInventory(state);
      }
      expect(reshuffled).toBe(true);
      expect(unsafeRandom).not.toHaveBeenCalled();

      const validThirteen = [
        rummyCard("c", "2"), rummyCard("c", "3"), rummyCard("c", "4"),
        rummyCard("d", "5"), rummyCard("d", "6"), rummyCard("d", "7"),
        rummyCard("c", "9"), rummyCard("d", "9"), rummyCard("h", "9"),
        rummyCard("s", "T"), rummyCard("s", "J"), rummyCard("s", "Q"), rummyCard("s", "K"),
      ];
      const invalidThirteen = [
        rummyCard("c", "2"), rummyCard("c", "4"), rummyCard("c", "6"), rummyCard("c", "8"), rummyCard("c", "T"), rummyCard("c", "Q"),
        rummyCard("d", "3"), rummyCard("d", "5"), rummyCard("d", "7"), rummyCard("d", "9"), rummyCard("d", "J"), rummyCard("d", "K"), rummyCard("d", "A"),
      ];
      const extra = rummyCard("h", "2");
      expect(rummyHandWins(validThirteen, "indian")).toBe(true);
      expect(rummyHandWins(invalidThirteen, "indian")).toBe(false);

      const setHand = (hand: RummyCard[]) => ({
        ...started, phase: "DISCARD" as const, actingPlayerId: "p1",
        players: started.players.map((player) => player.id === "p1" ? { ...player, hand } : player),
      });
      const invalidEngine = RummyEngine.fromState(setHand([...invalidThirteen, extra]));
      expect(() => invalidEngine.applyAction("p1", { roundId: started.roundId!, type: "declare", cardId: extra.id }, 2000)).toThrow("does not meet the selected Rummy rules");
      expect(invalidEngine.getState()).toMatchObject({ phase: "DISCARD", winnerId: null });

      const validEngine = RummyEngine.fromState(setHand([...validThirteen, extra]));
      const winner = validEngine.applyAction("p1", { roundId: started.roundId!, type: "declare", cardId: extra.id }, 2000);
      expect(winner).toMatchObject({ phase: "ROUND_COMPLETE", winnerId: "p1" });
    } finally {
      unsafeRandom.mockRestore();
    }
  });
});
