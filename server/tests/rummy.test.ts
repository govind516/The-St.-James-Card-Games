import { DEFAULT_RUMMY_SETTINGS, RummyEngine, rummyHandWins, type RummyCard, type RummyState, type RoomView } from "@stj/shared";
import { AuditLogger, MemoryRepository, MemoryStateStore, RoomError, RoomService, RummyGameAdapter, rummyTestDealEnabled } from "../src/testing";

function card(suit: RummyCard["suit"], rank: RummyCard["rank"], id = `${suit}${rank}`): RummyCard { return { suit, rank, id }; }

function service() {
  let now = 1_700_000_000_000;
  const svc = new RoomService({
    store: new MemoryStateStore(), repo: new MemoryRepository(), audit: new AuditLogger({ dir: null }),
    adapter: new RummyGameAdapter(), config: { reconnectGraceMs: 1000, handDelayMs: 2000, roomTtlMs: 60_000, deadlineTickMs: 50 },
    clock: () => now, log: { debug() {}, info() {}, warn() {}, error() {} },
  });
  return { svc, advance: (n: number) => { now += n; }, now: () => now };
}
async function viewOf(svc: RoomService, code: string, id: string): Promise<RoomView> {
  const view = await svc.getRoomView(code, id);
  if (!view) throw new Error("Room view missing");
  return view;
}

describe("Rummy", () => {
  test("the known-winning-hand browser hook is enabled only in explicit test mode and never in production", () => {
    expect(rummyTestDealEnabled("test", { NODE_ENV: "test", STJ_ENABLE_TEST_RUMMY_DEAL: "1" })).toBe(true);
    expect(rummyTestDealEnabled("production", { NODE_ENV: "production", STJ_ENABLE_TEST_RUMMY_DEAL: "1" })).toBe(false);
    expect(rummyTestDealEnabled("test", { NODE_ENV: "production", STJ_ENABLE_TEST_RUMMY_DEAL: "1" })).toBe(false);
    expect(rummyTestDealEnabled("test", { NODE_ENV: "test" })).toBe(false);
  });
  test("Basic and Indian declarations enforce their meld requirements", () => {
    const basic = [card("c", "2"), card("c", "3"), card("c", "4"), card("c", "7"), card("d", "7"), card("h", "7"), card("s", "7")];
    expect(rummyHandWins(basic, "basic")).toBe(true);
    expect(rummyHandWins(basic.slice(1), "basic")).toBe(false);
    const indian = [
      card("c", "2"), card("c", "3"), card("c", "4"), card("d", "5"), card("d", "6"), card("d", "7"),
      card("c", "9"), card("d", "9"), card("h", "9"), card("s", "T"), card("s", "J"), card("s", "Q"), card("s", "K"),
    ];
    expect(rummyHandWins(indian, "indian")).toBe(true);
    expect(rummyHandWins(indian.slice(1), "indian")).toBe(false);
  });

  test("host starts rounds, hands stay private, and turns draw then discard", async () => {
    const { svc } = service();
    const host = await svc.createRoom({ name: "Alice", gameType: "rummy", settings: { variant: "basic" } });
    const guest = await svc.joinRoom({ code: host.room.code, name: "Bob" });
    await expect(svc.startGame({ code: host.room.code, playerId: guest.playerId })).rejects.toMatchObject({ code: "NOT_HOST" });
    await svc.startGame({ code: host.room.code, playerId: host.playerId });
    const alice = (await viewOf(svc, host.room.code, host.playerId)).rummy!;
    const bob = (await viewOf(svc, host.room.code, guest.playerId)).rummy!;
    expect(alice.yourHand).toHaveLength(7);
    expect(bob.yourHand).toHaveLength(7);
    expect(JSON.stringify(alice)).not.toContain("deckOrder");
    expect(alice.players.find((p) => p.id === guest.playerId)?.cardCount).toBe(7);
    expect(alice.canDraw).toBe(true);
    await svc.submitAction({ code: host.room.code, playerId: host.playerId, action: { roundId: alice.roundId, type: "draw", source: "deck" } });
    const afterDraw = (await viewOf(svc, host.room.code, host.playerId)).rummy!;
    expect(afterDraw.phase).toBe("DISCARD");
    expect(afterDraw.yourHand).toHaveLength(8);
    await svc.submitAction({ code: host.room.code, playerId: host.playerId, action: { roundId: alice.roundId, type: "discard", cardId: afterDraw.yourHand[0]!.id } });
    const afterDiscard = (await viewOf(svc, host.room.code, guest.playerId)).rummy!;
    expect(afterDiscard.phase).toBe("DRAW");
    expect(afterDiscard.actingPlayerId).toBe(guest.playerId);
    expect(afterDiscard.yourHand).toHaveLength(7);
  });

  test("a card just taken from the discard pile cannot be discarded in the same turn", async () => {
    const { svc } = service();
    const host = await svc.createRoom({ name: "Alice", gameType: "rummy", settings: { variant: "basic", maxPlayers: 2 } });
    await svc.joinRoom({ code: host.room.code, name: "Bob" });
    await svc.startGame({ code: host.room.code, playerId: host.playerId });
    const before = (await viewOf(svc, host.room.code, host.playerId)).rummy!;
    const protectedId = before.topCard!.id;
    await svc.submitAction({ code: host.room.code, playerId: host.playerId, action: { roundId: before.roundId, type: "draw", source: "discard" } });
    const drawn = (await viewOf(svc, host.room.code, host.playerId)).rummy!;
    const anotherCard = drawn.yourHand.find((c) => c.id !== protectedId)!;
    await expect(svc.submitAction({ code: host.room.code, playerId: host.playerId, action: { roundId: before.roundId, type: "discard", cardId: protectedId } }))
      .rejects.toMatchObject({ code: "INVALID_ACTION" });
    expect((await viewOf(svc, host.room.code, host.playerId)).rummy?.phase).toBe("DISCARD");
    await svc.submitAction({ code: host.room.code, playerId: host.playerId, action: { roundId: before.roundId, type: "discard", cardId: anotherCard.id } });
    expect((await viewOf(svc, host.room.code, host.playerId)).rummy?.actingPlayerId).not.toBe(host.playerId);
  });

  test("a legal declaration settles a result and the next host round deals cleanly", () => {
    const meld = [card("c", "7"), card("d", "7"), card("h", "7"), card("s", "2"), card("s", "3"), card("s", "4"), card("s", "5")];
    const extra = card("d", "A", "drawn-extra");
    const state: RummyState = {
      roomCode: "RUMMY1", gameType: "rummy", variant: "basic", roundId: "RUMMY1-R0001", roundNumber: 1,
      phase: "DRAW", settings: { ...DEFAULT_RUMMY_SETTINGS, maxPlayers: 2 }, deck: [extra], deckOrder: [extra],
      discard: [card("h", "9", "upcard")], players: [
        { id: "p1", name: "Alice", seat: 0, connected: true, isHost: true, sittingOut: false, forfeited: false, hand: meld },
        { id: "p2", name: "Bob", seat: 1, connected: true, isHost: false, sittingOut: false, forfeited: false, hand: [] },
      ], actingPlayerId: "p1", actionDeadline: 1000, turnSeq: 1, actionSeq: 0, winnerId: null,
      lastAction: null, actions: [], startedAt: 1, completedAt: null,
    };
    const engine = new RummyEngine(state);
    engine.applyAction("p1", { roundId: state.roundId!, type: "draw", source: "deck" }, 10);
    expect(engine.getState().phase).toBe("DISCARD");
    engine.applyAction("p1", { roundId: state.roundId!, type: "declare", cardId: extra.id }, 20);
    expect(engine.getRoundResult()).toMatchObject({ winners: [{ playerId: "p1", amount: 0 }], handNumber: 1 });
    expect(engine.getState().phase).toBe("ROUND_COMPLETE");

    const next = engine.startRound({ code: "RUMMY1", gameType: "rummy", hostId: "p1", settings: state.settings, seats: [
      { id: "p1", name: "Alice", seat: 0, isHost: true, connected: true, sittingOut: false },
      { id: "p2", name: "Bob", seat: 1, isHost: false, connected: true, sittingOut: false },
    ] }, 30);
    expect(next).toMatchObject({ started: true, state: { roundNumber: 2, phase: "DRAW", actingPlayerId: "p1" } });
  });

  test("departure pauses a short table, preserves the invitation, then recovers on a new seat", async () => {
    const { svc } = service();
    const host = await svc.createRoom({ name: "Alice", gameType: "rummy", settings: { variant: "basic", maxPlayers: 2 } });
    const bob = await svc.joinRoom({ code: host.room.code, name: "Bob" });
    await svc.startGame({ code: host.room.code, playerId: host.playerId });
    await svc.leave({ code: host.room.code, playerId: bob.playerId });
    const paused = await viewOf(svc, host.room.code, host.playerId);
    expect(paused.rummy?.phase).toBe("ROUND_COMPLETE");
    expect(paused.room.pause).toMatchObject({ minimumPlayers: 2, readyPlayers: 1 });
    expect(paused.room.code).toBe(host.room.code);
    expect(paused.chat.some((message) => message.text === "Bob left the table." && message.timestamp === paused.serverTime)).toBe(true);
    await expect(svc.startGame({ code: host.room.code, playerId: host.playerId })).rejects.toMatchObject({ code: "NOT_ENOUGH_PLAYERS" });
    const cara = await svc.joinRoom({ code: host.room.code, name: "Cara" });
    expect(cara.spectator).toBe(false);
    expect((await viewOf(svc, host.room.code, host.playerId)).room.pause).toBeNull();
    await svc.startGame({ code: host.room.code, playerId: host.playerId });
    expect((await viewOf(svc, host.room.code, cara.playerId)).rummy?.phase).toBe("DRAW");
  });

  test("expired Rummy discard turn advances and never discards the protected top discard", async () => {
    const { svc, advance } = service();
    const host = await svc.createRoom({ name: "Alice", gameType: "rummy", settings: { variant: "basic", maxPlayers: 2, turnSeconds: 10 } });
    const guest = await svc.joinRoom({ code: host.room.code, name: "Bob" });
    await svc.startGame({ code: host.room.code, playerId: host.playerId });
    const before = (await viewOf(svc, host.room.code, host.playerId)).rummy!;
    const protectedTopDiscard = before.topCard!.id;
    await svc.submitAction({ code: host.room.code, playerId: host.playerId, action: { roundId: before.roundId, type: "draw", source: "discard" } });
    expect((await viewOf(svc, host.room.code, host.playerId)).rummy!.yourHand.some((c) => c.id === protectedTopDiscard)).toBe(true);

    advance(10_001);
    await svc.sweep();
    const after = (await viewOf(svc, host.room.code, host.playerId)).rummy!;
    expect(after.phase).toBe("DRAW");
    expect(after.actingPlayerId).toBe(guest.playerId);
    expect(after.yourHand).toHaveLength(7);
    expect(after.lastAction).toMatchObject({ type: "discard" });
    expect(after.lastAction?.card?.id).not.toBe(protectedTopDiscard);
  });
});
