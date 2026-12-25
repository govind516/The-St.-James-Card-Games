import { rummyHandWins, type RummyCard, type RoomView } from "@stj/shared";
import { AuditLogger, MemoryRepository, MemoryStateStore, RoomError, RoomService, RummyGameAdapter } from "../src/testing";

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
