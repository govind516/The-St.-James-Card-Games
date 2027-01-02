import {
  AuditLogger,
  MemoryRepository,
  MemoryStateStore,
  PokerGameAdapter,
  RoomService,
  RoomError,
  createGameAdapter,
  type AuditEvent,
} from "../src/testing";
import {
  DEFAULT_SETTINGS,
  PokerEngine,
  type GameRoomContext,
  type PokerPublicState,
  type RoomSettings,
  type RoomView,
  type TableState,
} from "@stj/shared";
import { compareHandStates, handFromAudit, replayHand } from "../src/replay";

interface Env {
  service: RoomService;
  store: MemoryStateStore;
  repo: MemoryRepository;
  audit: AuditLogger;
  now(): number;
  setNow(v: number): void;
  advance(ms: number): void;
}

function makeEnv(overrides: { reconnectGraceMs?: number; handDelayMs?: number } = {}): Env {
  let current = 1_700_000_000_000;
  const store = new MemoryStateStore();
  const repo = new MemoryRepository();
  const audit = new AuditLogger({ dir: null });
  audit.addSink((ev: AuditEvent) => {
    void repo.recordAudit(ev);
  });
  const service = new RoomService({
    store,
    repo,
    audit,
    adapter: createGameAdapter("holdem"),
    config: {
      reconnectGraceMs: overrides.reconnectGraceMs ?? 1000,
      handDelayMs: overrides.handDelayMs ?? 2000,
      roomTtlMs: 60_000,
      deadlineTickMs: 50,
    },
    clock: () => current,
    log: { debug() {}, info() {}, warn() {}, error() {} },
  });
  return {
    service,
    store,
    repo,
    audit,
    now: () => current,
    setNow: (v) => {
      current = v;
    },
    advance: (ms) => {
      current += ms;
    },
  };
}

async function viewOf(env: Env, code: string, playerId: string): Promise<RoomView> {
  const view = await env.service.getRoomView(code, playerId);
  if (!view) throw new Error(`No view for ${playerId} in ${code}`);
  return view;
}

function pokerOf(view: RoomView): PokerPublicState {
  if (!view.poker) throw new Error("View has no poker state");
  return view.poker;
}

async function setupRoom(env: Env, names: string[], settings?: Partial<RoomSettings>) {
  const host = await env.service.createRoom({ name: names[0]!, settings });
  const code = host.room.code;
  const members: Array<{ id: string; token: string; name: string }> = [
    { id: host.playerId, token: host.token, name: names[0]! },
  ];
  for (const name of names.slice(1)) {
    const joined = await env.service.joinRoom({ code, name });
    members.push({ id: joined.playerId, token: joined.token, name });
  }
  return { code, members, hostId: host.playerId };
}

/** Everyone checks or calls until the hand settles; returns the last acting player's view. */
async function playCheckDown(env: Env, code: string, viewerId: string): Promise<RoomView> {
  for (let i = 0; i < 80; i++) {
    const view = await viewOf(env, code, viewerId);
    const poker = pokerOf(view);
    if (poker.phase === "HAND_COMPLETE") return view;
    if (!poker.actingPlayerId) throw new Error(`No acting player in phase ${poker.phase}`);
    const actorView = await viewOf(env, code, poker.actingPlayerId);
    const legal = pokerOf(actorView).legalActions;
    const pick =
      legal.find((a) => a.type === "check") ?? legal.find((a) => a.type === "call") ?? legal.find((a) => a.type === "fold");
    if (!pick) throw new Error(`No legal action for ${poker.actingPlayerId}: ${JSON.stringify(legal)}`);
    await env.service.submitAction({
      code,
      playerId: poker.actingPlayerId,
      action: { handId: poker.handId, type: pick.type },
    });
  }
  throw new Error("Hand did not complete");
}

async function expectRoomError(promise: Promise<unknown>, code: string): Promise<RoomError> {
  try {
    await promise;
  } catch (err) {
    expect(err).toBeInstanceOf(RoomError);
    expect((err as RoomError).code).toBe(code);
    return err as RoomError;
  }
  throw new Error(`Expected RoomError ${code} but call succeeded`);
}

describe("room lobby", () => {
  test("create, join, nickname uniqueness, waiting list and capacity changes", async () => {
    const env = makeEnv();
    const host = await env.service.createRoom({ name: "  Alice  ", settings: { maxPlayers: 2, buyIn: 500 } });
    const code = host.room.code;
    expect(code).toMatch(/^[A-Z0-9]{6}$/);
    const hostView = await viewOf(env, code, host.playerId);
    expect(hostView.room.youAreHost).toBe(true);
    expect(hostView.room.settings).toMatchObject({ maxPlayers: 2, buyIn: 500, smallBlind: 10, bigBlind: 20 });
    expect(hostView.room.players).toHaveLength(1);
    expect(hostView.room.players[0]).toMatchObject({ name: "Alice", seat: 0, isHost: true });
    // Tokens of other members are never exposed.
    expect(hostView.room.yourToken).toBe(host.token);

    const bob = await env.service.joinRoom({ code: code.toLowerCase(), name: "Bob" });
    expect(bob.spectator).toBe(false);
    await expectRoomError(env.service.joinRoom({ code, name: "bob" }), "NAME_TAKEN");
    await expectRoomError(env.service.joinRoom({ code, name: "   " }), "INVALID_NAME");

    const cara = await env.service.joinRoom({ code, name: "Cara" });
    expect(cara.spectator).toBe(true);
    const bobView = await viewOf(env, code, bob.playerId);
    expect(bobView.room.spectators.map((s) => s.name)).toEqual(["Cara"]);
    expect(JSON.stringify(bobView)).not.toContain(cara.token);
    expect(JSON.stringify(bobView)).not.toContain(host.token);
    const caraView = await viewOf(env, code, cara.playerId);
    expect(caraView.room.players.map((p) => p.name)).toEqual(["Alice", "Bob"]);
    expect(JSON.stringify(caraView)).not.toContain(host.token);
    expect(JSON.stringify(caraView)).not.toContain(bob.token);

    // Only the host can change settings, and capacity cannot drop below the seated count.
    await expectRoomError(
      env.service.updateSettings({ code, playerId: bob.playerId, settings: { maxPlayers: 4 } }),
      "NOT_HOST",
    );
    await expectRoomError(
      env.service.updateSettings({ code, playerId: host.playerId, settings: { maxPlayers: 1 } }),
      "INVALID_SETTINGS",
    );
    await expectRoomError(
      env.service.updateSettings({ code, playerId: host.playerId, settings: { bigBlind: 50, smallBlind: 100 } }),
      "INVALID_SETTINGS",
    );
    // Raising capacity seats the waiting spectator.
    await env.service.updateSettings({ code, playerId: host.playerId, settings: { maxPlayers: 4 } });
    const after = await viewOf(env, code, cara.playerId);
    expect(after.room.spectators).toHaveLength(0);
    expect(after.room.players.map((p) => p.name).sort()).toEqual(["Alice", "Bob", "Cara"]);
    // A host is always present in the public view.
    expect(after.room.players.filter((p) => p.isHost)).toHaveLength(1);
  });

  test("kick, leave, host transfer and room closure", async () => {
    const env = makeEnv();
    const { code, members } = await setupRoom(env, ["Alice", "Bob", "Cara"]);
    const [alice, bob, cara] = members as [
      { id: string; token: string; name: string },
      { id: string; token: string; name: string },
      { id: string; token: string; name: string },
    ];
    await expectRoomError(env.service.kick({ code, playerId: bob.id, targetId: cara.id }), "NOT_HOST");
    await expectRoomError(env.service.kick({ code, playerId: alice.id, targetId: alice.id }), "CANNOT_KICK_HOST");
    await expectRoomError(env.service.kick({ code, playerId: alice.id, targetId: "nobody" }), "NOT_IN_ROOM");
    await env.service.kick({ code, playerId: alice.id, targetId: cara.id });
    await expect(env.service.getRoomView(code, cara.id)).resolves.toBeNull();
    expect(env.audit.recent({ roomCode: code }).some((e) => e.type === "player_kicked" && e.playerId === cara.id)).toBe(true);

    // Host leaves: the next connected seat becomes host.
    await env.service.leave({ code, playerId: alice.id });
    const bobView = await viewOf(env, code, bob.id);
    expect(bobView.room.youAreHost).toBe(true);
    expect(bobView.room.hostId).toBe(bob.id);
    expect(pokerOf(bobView).players.find((p) => p.id === bob.id)?.isHost).toBe(true);

    // Last player leaves: the room is closed and removed.
    const result = await env.service.leave({ code, playerId: bob.id });
    expect(result.closed).toBe(true);
    await expect(env.service.getRoomView(code, bob.id)).resolves.toBeNull();
    await expect(env.store.getRoom(code)).resolves.toBeNull();
    expect(env.audit.recent({ roomCode: code }).some((e) => e.type === "room_closed")).toBe(true);
    await expectRoomError(env.service.joinRoom({ code, name: "Late" }), "ROOM_NOT_FOUND");
  });

  test("room codes are unique, unknown codes and bad tokens are rejected", async () => {
    const env = makeEnv();
    const codes = new Set<string>();
    for (let i = 0; i < 25; i++) {
      const created = await env.service.createRoom({ name: `Host${i}` });
      codes.add(created.room.code);
    }
    expect(codes.size).toBe(25);
    await expectRoomError(env.service.joinRoom({ code: "ZZZZZZ", name: "Bob" }), "ROOM_NOT_FOUND");
    await expectRoomError(env.service.joinRoom({ code: "bad!", name: "Bob" }), "ROOM_NOT_FOUND");
    const [code] = Array.from(codes);
    await expectRoomError(env.service.resumeRoom({ code, playerToken: "not-a-token" }), "INVALID_TOKEN");
    // Spectator join is still possible when the game is not running but full.
    const host = await env.service.createRoom({ name: "Full", settings: { maxPlayers: 2 } });
    await env.service.joinRoom({ code: host.room.code, name: "Second" });
    const third = await env.service.joinRoom({ code: host.room.code, name: "Third" });
    expect(third.spectator).toBe(true);
  });

  test("chat is validated, trimmed, length-capped and audited", async () => {
    const env = makeEnv();
    const { code, members } = await setupRoom(env, ["Alice", "Bob"]);
    const [alice, bob] = members as [{ id: string; token: string; name: string }, { id: string; token: string; name: string }];
    await expectRoomError(env.service.sendChat({ code, playerId: alice.id, text: "   " }), "INVALID_MESSAGE");
    await expectRoomError(env.service.sendChat({ code, playerId: "ghost", text: "hi" }), "NOT_IN_ROOM");
    const message = await env.service.sendChat({ code, playerId: bob.id, text: "  hello\u0007  there  " });
    expect(message).toMatchObject({ name: "Bob", text: "hello there", kind: "chat", playerId: bob.id });
    // Over-long messages are rejected rather than silently truncated.
    await expectRoomError(env.service.sendChat({ code, playerId: alice.id, text: "x".repeat(241) }), "INVALID_MESSAGE");
    await expectRoomError(env.service.sendChat({ code, playerId: alice.id, text: "x".repeat(500) }), "INVALID_MESSAGE");
    const exact = await env.service.sendChat({ code, playerId: alice.id, text: "z".repeat(240) });
    expect(exact.text).toHaveLength(240);
    const view = await viewOf(env, code, alice.id);
    expect(view.chat.some((m) => m.id === message.id)).toBe(true);
    expect(env.audit.recent({ roomCode: code }).filter((e) => e.type === "chat")).toHaveLength(2);
  });

  test("pre-start settings update resets stacks; settings lock once the first hand is dealt", async () => {
    const env = makeEnv();
    const { code, members } = await setupRoom(env, ["Alice", "Bob"], { buyIn: 200 });
    const [alice] = members as [{ id: string; token: string; name: string }];
    let view = await viewOf(env, code, alice.id);
    expect(pokerOf(view).players.map((p) => p.chips)).toEqual([200, 200]);
    await env.service.updateSettings({
      code,
      playerId: alice.id,
      settings: { buyIn: 1000, smallBlind: 25, bigBlind: 50, maxPlayers: 4, turnSeconds: 45 },
    });
    view = await viewOf(env, code, alice.id);
    expect(view.room.settings).toEqual({ buyIn: 1000, smallBlind: 25, bigBlind: 50, maxPlayers: 4, turnSeconds: 45, autoRebuy: true });
    expect(pokerOf(view).players.map((p) => p.chips)).toEqual([1000, 1000]);
    await env.service.startGame({ code, playerId: alice.id });
    await expectRoomError(
      env.service.updateSettings({ code, playerId: alice.id, settings: { buyIn: 500 } }),
      "SETTINGS_LOCKED",
    );
  });
});

describe("dealing, privacy and turn order", () => {
  test("only the host starts, at least two players are needed and the clock is absolute", async () => {
    const env = makeEnv();
    const solo = await setupRoom(env, ["Alice"]);
    await expectRoomError(env.service.startGame({ code: solo.code, playerId: solo.hostId }), "NOT_ENOUGH_PLAYERS");

    const { code, members } = await setupRoom(env, ["Alice", "Bob", "Cara"], { turnSeconds: 30 });
    const [alice, bob, cara] = members as [
      { id: string; token: string; name: string },
      { id: string; token: string; name: string },
      { id: string; token: string; name: string },
    ];
    await expectRoomError(env.service.startGame({ code, playerId: bob.id }), "NOT_HOST");
    const startedAt = env.now();
    await env.service.startGame({ code, playerId: alice.id });
    const aliceView = await viewOf(env, code, alice.id);
    const poker = pokerOf(aliceView);
    expect(aliceView.room.status).toBe("in_progress");
    expect(poker.phase).toBe("PREFLOP");
    expect(poker.handId).toBe(`${code}-H0001`);
    expect(poker.handNumber).toBe(1);
    // 3-handed: dealer Alice, SB Bob, BB Cara, first to act is Alice (next after BB).
    expect(poker.dealerId).toBe(alice.id);
    expect(poker.smallBlindId).toBe(bob.id);
    expect(poker.bigBlindId).toBe(cara.id);
    expect(poker.actingPlayerId).toBe(alice.id);
    expect(poker.actionDeadline).toBe(startedAt + 30_000);
    expect(poker.currentBet).toBe(20);
    expect(poker.pot).toBe(30);
    expect(poker.board).toEqual([]);
    await expectRoomError(env.service.startGame({ code, playerId: alice.id }), "ALREADY_RUNNING");

    // Audit hand_start is replayable: full shuffled deck and starting stacks.
    const handStart = env.audit.recent({ roomCode: code, handId: poker.handId! }).find((e) => e.type === "hand_start");
    expect(handStart).toBeDefined();
    const deck = handStart!.data!.deckOrder as unknown[];
    expect(deck).toHaveLength(52);
    expect(new Set(deck.map((c) => JSON.stringify(c))).size).toBe(52);
    expect(handStart!.data!.stacks).toEqual({ [alice.id]: 500, [bob.id]: 500, [cara.id]: 500 });
  });

  test("private hole cards: each viewer sees only their own two cards and never the deck", async () => {
    const env = makeEnv();
    const { code, members } = await setupRoom(env, ["Alice", "Bob", "Cara", "Dan"]);
    await env.service.startGame({ code, playerId: members[0]!.id });
    const allHoleCards: string[] = [];
    for (const member of members) {
      const view = await viewOf(env, code, member.id);
      const poker = pokerOf(view);
      expect(poker.yourCards).toHaveLength(2);
      expect(poker.legalActions.length > 0).toBe(poker.actingPlayerId === member.id);
      const visible = poker.players.filter((p) => p.holeCards !== null);
      expect(visible.map((p) => p.id)).toEqual([member.id]);
      expect(visible[0]!.holeCards).toHaveLength(2);
      expect(poker.players.filter((p) => p.revealed)).toHaveLength(0);
      for (const c of poker.yourCards) allHoleCards.push(`${c.rank}${c.suit}`);
      const serialized = JSON.stringify(view);
      expect(serialized).not.toContain("deckOrder");
      expect(serialized).not.toMatch(/"deck"/);
      expect(serialized).not.toContain("totalCommitted\":-");
    }
    // 4 players x 2 cards, all distinct.
    expect(new Set(allHoleCards).size).toBe(8);
  });

  test("illegal actions are rejected, audited and leave state untouched", async () => {
    const env = makeEnv();
    const { code, members } = await setupRoom(env, ["Alice", "Bob", "Cara"]);
    const [alice, bob, cara] = members as [
      { id: string; token: string; name: string },
      { id: string; token: string; name: string },
      { id: string; token: string; name: string },
    ];
    // No hand yet.
    await expectRoomError(env.service.submitAction({ code, playerId: alice.id, action: { handId: "x", type: "check" } }), "NO_ACTIVE_HAND");
    await env.service.startGame({ code, playerId: alice.id });
    const before = JSON.stringify((await env.store.getRoom(code))!.poker);
    const handId = pokerOf(await viewOf(env, code, alice.id)).handId!;

    await expectRoomError(env.service.submitAction({ code, playerId: bob.id, action: { handId, type: "call" } }), "NOT_YOUR_TURN");
    await expectRoomError(env.service.submitAction({ code, playerId: alice.id, action: { handId, type: "check" } }), "CHECK_NOT_ALLOWED");
    await expectRoomError(env.service.submitAction({ code, playerId: alice.id, action: { handId, type: "raise", amount: 25 } }), "INVALID_AMOUNT");
    await expectRoomError(env.service.submitAction({ code, playerId: alice.id, action: { handId, type: "raise", amount: 40.5 } }), "INVALID_AMOUNT");
    await expectRoomError(env.service.submitAction({ code, playerId: alice.id, action: { handId: "OLD-HAND", type: "call" } }), "STALE_HAND");
    await expectRoomError(env.service.submitAction({ code, playerId: alice.id, action: { handId, type: "dance" } }), "INVALID_ACTION");
    await expectRoomError(env.service.submitAction({ code, playerId: alice.id, action: null }), "INVALID_ACTION");

    const afterRejects = JSON.stringify((await env.store.getRoom(code))!.poker);
    expect(afterRejects).toBe(before);
    const rejected = env.audit.recent({ roomCode: code, handId }).filter((e) => e.type === "action_rejected");
    expect(rejected.map((e) => (e.data as { code: string }).code)).toEqual([
      "NOT_YOUR_TURN",
      "CHECK_NOT_ALLOWED",
      "INVALID_AMOUNT",
      "INVALID_AMOUNT",
      "STALE_HAND",
      "INVALID_ACTION",
      "INVALID_ACTION",
    ]);
    expect(rejected.every((e) => e.playerId !== null && e.handId === handId)).toBe(true);

    // A legal action is recorded and audited.
    await env.service.submitAction({ code, playerId: alice.id, action: { handId, type: "call" } });
    const view = await viewOf(env, code, bob.id);
    expect(pokerOf(view).actingPlayerId).toBe(bob.id);
    expect(pokerOf(view).pot).toBe(50);
    const accepted = env.audit.recent({ roomCode: code, handId }).filter((e) => e.type === "action");
    expect(accepted).toHaveLength(1);
    expect(accepted[0]).toMatchObject({ playerId: alice.id, data: { accepted: true } });
    // Not the acting player's cards stay hidden from Bob.
    expect(pokerOf(view).players.find((p) => p.id === alice.id)?.holeCards).toBeNull();

    // Cara is not seated → not a thing; add a spectator mid-hand and try to act.
    const spec = await env.service.joinRoom({ code, name: "Watcher" });
    expect(spec.spectator).toBe(true);
    await expectRoomError(env.service.submitAction({ code, playerId: spec.playerId, action: { handId, type: "fold" } }), "NOT_SEATED");
  });
});

describe("hand lifecycle", () => {
  test("a full hand settles and waits for the host before another deal", async () => {
    const env = makeEnv();
    const { code, members } = await setupRoom(env, ["Alice", "Bob", "Cara"], { turnSeconds: 20 });
    const [alice, bob, cara] = members as [
      { id: string; token: string; name: string },
      { id: string; token: string; name: string },
      { id: string; token: string; name: string },
    ];
    await env.service.startGame({ code, playerId: alice.id });
    expect((await env.service.getLedger(code)).length).toBe(0);

    const finalView = await playCheckDown(env, code, alice.id);
    const finalPoker = pokerOf(finalView);
    expect(finalPoker.phase).toBe("HAND_COMPLETE");
    expect(finalPoker.board).toHaveLength(5);
    expect(finalPoker.showdown).not.toBeNull();
    expect(finalPoker.showdown!.players.map((p) => p.playerId).sort()).toEqual([alice.id, bob.id, cara.id].sort());
    const totalWon = finalPoker.winners.reduce((s, w) => s + w.amount, 0);
    expect(totalWon).toBe(60);
    // Actions were auto-advanced; every viewer now sees all showdown cards and the winner announcement data.
    for (const m of members) {
      const v = await viewOf(env, code, m.id);
      for (const p of pokerOf(v).players) {
        expect(p.holeCards).toHaveLength(2);
        expect(p.revealed).toBe(true);
        expect(p.handDescription).toBeTruthy();
      }
      expect(pokerOf(v).legalActions).toEqual([]);
      expect(pokerOf(v).actingPlayerId).toBeNull();
      expect(pokerOf(v).actionDeadline).toBeNull();
    }

    // Ledger + DB hand row.
    const ledger = await env.service.getLedger(code);
    expect(ledger).toHaveLength(1);
    expect(ledger[0]).toMatchObject({
      gameType: "holdem",
      roomCode: code,
      handNumber: 1,
      potTotal: 60,
      winners: finalPoker.winners,
      board: finalPoker.board,
      game: {
        gameType: "holdem",
        handId: finalPoker.handId,
        board: finalPoker.board,
        showdown: expect.objectContaining({
          winners: finalPoker.showdown!.winners,
          players: finalPoker.showdown!.players.map((p) => ({ playerId: p.playerId, handName: p.handName, handDescription: p.handDescription, won: p.won })),
        }),
      },
    });
    expect(JSON.stringify(ledger[0])).not.toContain("holeCards");
    expect(JSON.stringify(ledger[0])).not.toContain("bestFive");
    expect(ledger[0]!.actions.map((a) => a.type)).toEqual(finalPoker.actions.map((a) => a.type));
    expect(ledger[0]!.completedAt).toBe(env.now());

    expect(finalView.room.status).toBe("waiting");
    expect(finalView.room.nextHandAt).toBeNull();
    env.advance(2000);
    await env.service.sweep(env.now());
    expect(pokerOf(await viewOf(env, code, alice.id)).phase).toBe("HAND_COMPLETE");
    await env.service.startGame({ code, playerId: alice.id });
    const nextView = await viewOf(env, code, alice.id);
    const nextPoker = pokerOf(nextView);
    expect(nextPoker.phase).toBe("PREFLOP");
    expect(nextPoker.handNumber).toBe(2);
    expect(nextPoker.handId).toBe(`${code}-H0002`);
    // Dealer rotated clockwise from Alice to Bob; stacks carried over.
    expect(nextPoker.dealerId).toBe(bob.id);
    expect(nextPoker.pot).toBe(30);
    expect(nextView.room.nextHandAt).toBeNull();
    const chipsAfter = nextPoker.players.reduce((s, p) => s + p.chips + p.currentBet, 0);
    expect(chipsAfter).toBe(1500);
    expect(env.audit.recent({ roomCode: code }).filter((e) => e.type === "hand_start")).toHaveLength(2);

    // Replay hand #1 from its audit trail and compare with the recorded result.
    const events = env.audit.recent({ roomCode: code });
    const handId = finalPoker.handId!;
    const rebuilt = handFromAudit(events, handId);
    expect(rebuilt).not.toBeNull();
    const replayed = replayHand(rebuilt!.start, rebuilt!.steps, rebuilt!.startedAt);
    expect(replayed.errors).toEqual([]);
    expect(replayed.ok).toBe(true);
    const complete = rebuilt!.completed!.data as Record<string, unknown>;
    expect(replayed.state.board).toEqual(complete.board);
    expect(replayed.state.winners).toEqual(complete.winners);
    expect(replayed.state.pots).toEqual(complete.pots);
    expect(replayed.state.actions.map((a) => a.type)).toEqual(
      (complete.actions as Array<{ type: string }>).map((a) => a.type),
    );
  });

  test("turn clock: auto-check with nothing owed, auto-fold facing a bet, never before the deadline", async () => {
    const env = makeEnv();
    const { code, members } = await setupRoom(env, ["Alice", "Bob"], { turnSeconds: 30 });
    const [alice, bob] = members as [{ id: string; token: string; name: string }, { id: string; token: string; name: string }];
    const t0 = env.now();
    await env.service.startGame({ code, playerId: alice.id });
    // Heads-up: Alice (button/SB) acts first; deadline is absolute.
    let view = await viewOf(env, code, alice.id);
    expect(pokerOf(view).actingPlayerId).toBe(alice.id);
    expect(pokerOf(view).actionDeadline).toBe(t0 + 30_000);

    env.advance(1000);
    await env.service.sweep(t0 + 29_999); // not yet due
    expect(pokerOf(await viewOf(env, code, alice.id)).actingPlayerId).toBe(alice.id);
    await env.service.submitAction({ code, playerId: alice.id, action: { handId: pokerOf(view).handId, type: "call" } });
    view = await viewOf(env, code, bob.id);
    // Bob (BB) has the option; his clock started when action reached him.
    expect(pokerOf(view).actingPlayerId).toBe(bob.id);
    expect(pokerOf(view).actionDeadline).toBe(env.now() + 30_000);
    const bobDeadline = pokerOf(view).actionDeadline!;

    env.setNow(bobDeadline + 1);
    await env.service.sweep(env.now());
    view = await viewOf(env, code, bob.id);
    expect(pokerOf(view).phase).toBe("FLOP");
    expect(pokerOf(view).board).toHaveLength(3);
    expect(pokerOf(view).players.find((p) => p.id === bob.id)?.folded).toBe(false);
    expect(pokerOf(view).actingPlayerId).toBe(bob.id); // heads-up: BB first postflop
    const timeoutCheck = env.audit.recent({ roomCode: code }).filter((e) => e.type === "timeout");
    expect(timeoutCheck).toHaveLength(1);
    expect(timeoutCheck[0]).toMatchObject({ playerId: bob.id, data: { autoAction: "check", autoAmount: 0 } });

    // Postflop: Bob bets the minimum, Alice faces a bet and times out → auto-fold.
    await env.service.submitAction({ code, playerId: bob.id, action: { handId: pokerOf(view).handId, type: "bet", amount: 20 } });
    view = await viewOf(env, code, alice.id);
    expect(pokerOf(view).actingPlayerId).toBe(alice.id);
    expect(pokerOf(view).currentBet).toBe(20);
    env.setNow(pokerOf(view).actionDeadline! + 5);
    await env.service.sweep(env.now());
    const finalView = await viewOf(env, code, alice.id);
    const finalPoker = pokerOf(finalView);
    const originalFinal = structuredClone((await env.store.getRoom(code))!.poker!);
    expect(finalPoker.phase).toBe("HAND_COMPLETE");
    expect(finalPoker.showdown).toBeNull();
    expect(finalPoker.players.find((p) => p.id === alice.id)?.folded).toBe(true);
    expect(finalPoker.winners).toEqual([{ playerId: bob.id, amount: 60 }]);
    expect(finalPoker.players.reduce((s, p) => s + p.chips, 0)).toBe(1000);
    const timeouts = env.audit.recent({ roomCode: code }).filter((e) => e.type === "timeout");
    expect(timeouts).toHaveLength(2);
    expect(timeouts[1]).toMatchObject({ playerId: alice.id, data: { autoAction: "fold" } });
    const ledger = await env.service.getLedger(code);
    expect(ledger).toHaveLength(1);
    expect(ledger[0]!.winners).toEqual([{ playerId: bob.id, amount: 60 }]);

    // Replaying the audited hand reproduces the timeout-driven result too.
    const rebuilt = handFromAudit(env.audit.recent({ roomCode: code }), finalPoker.handId!);
    expect(rebuilt).not.toBeNull();
    const replayed = replayHand(rebuilt!.start, rebuilt!.steps, rebuilt!.startedAt);
    expect(replayed.ok).toBe(true);
    expect(replayed.errors).toEqual([]);
    expect(replayed.state.winners).toEqual(finalPoker.winners);
    expect(compareHandStates(originalFinal, replayed.state)).toEqual([]);
  });
});

describe("disconnects, reconnect grace and spectators", () => {
  test("grace holds the seat; resuming clears it; expiry folds and sits out until reconnect", async () => {
    const env = makeEnv({ reconnectGraceMs: 1000, handDelayMs: 2000 });
    const { code, members } = await setupRoom(env, ["Alice", "Bob", "Cara"]);
    const [alice, bob, cara] = members as [
      { id: string; token: string; name: string },
      { id: string; token: string; name: string },
      { id: string; token: string; name: string },
    ];
    await env.service.startGame({ code, playerId: alice.id });
    for (const m of members) await env.service.attachSocket(code, m.id, `sock-${m.id}`);

    // Bob disconnects (not acting). Seat is held with a grace deadline.
    await env.service.detachSocket(`sock-${bob.id}`);
    let bobView = await viewOf(env, code, bob.id);
    expect(bobView.room.players.find((p) => p.id === bob.id)).toMatchObject({ connected: false, sittingOut: false, graceUntil: env.now() + 1000 });
    expect(pokerOf(bobView).players.find((p) => p.id === bob.id)?.connected).toBe(false);
    expect(pokerOf(await viewOf(env, code, cara.id)).actingPlayerId).toBe(alice.id); // Bob still has cards

    // Reconnect before expiry: flag cleared, no fold, not sitting out.
    env.advance(500);
    await env.service.resumeRoom({ code, playerToken: bob.token });
    await env.service.attachSocket(code, bob.id, `sock-${bob.id}-2`);
    bobView = await viewOf(env, code, bob.id);
    expect(bobView.room.players.find((p) => p.id === bob.id)).toMatchObject({ connected: true, sittingOut: false, graceUntil: null });
    expect(pokerOf(bobView).players.find((p) => p.id === bob.id)?.folded).toBe(false);

    // Disconnect again and let grace expire mid-hand.
    await env.service.detachSocket(`sock-${bob.id}-2`);
    env.advance(1001);
    await env.service.sweep(env.now());
    const afterExpiry = await viewOf(env, code, cara.id);
    const bobPoker = pokerOf(afterExpiry).players.find((p) => p.id === bob.id)!;
    expect(bobPoker.folded).toBe(true);
    expect(bobPoker.sittingOut).toBe(true);
    expect(afterExpiry.room.players.find((p) => p.id === bob.id)).toMatchObject({ connected: false, sittingOut: true, graceUntil: null });
    expect(env.audit.recent({ roomCode: code }).some((e) => e.type === "forced_fold" && e.playerId === bob.id)).toBe(true);
    expect(env.audit.recent({ roomCode: code }).some((e) => e.type === "grace_expired" && e.playerId === bob.id)).toBe(true);

    // The hand continues between Alice and Cara; finish it (checks/calls).
    await playCheckDown(env, code, alice.id);
    const settled = await viewOf(env, code, alice.id);
    expect(settled.room.nextHandAt).toBeNull();
    expect(pokerOf(settled).phase).toBe("HAND_COMPLETE");
    await env.service.startGame({ code, playerId: alice.id });
    env.advance(2000);
    await env.service.sweep(env.now());
    const hand2 = await viewOf(env, code, cara.id);
    expect(pokerOf(hand2).phase).toBe("PREFLOP");
    expect(pokerOf(hand2).handNumber).toBe(2);
    const dealtIds = pokerOf(hand2).players.filter((p) => p.holeCards !== null).map((p) => p.id);
    // Only the acting player's cards are visible, so inspect via each viewer's own cards.
    const bobHand2 = await viewOf(env, code, bob.id);
    expect(bobHand2.poker!.yourCards).toEqual([]);
    expect(bobHand2.room.players.find((p) => p.id === bob.id)?.sittingOut).toBe(true);
    const aliceDealt = pokerOf(await viewOf(env, code, alice.id)).yourCards.length === 2;
    const caraDealt = pokerOf(await viewOf(env, code, cara.id)).yourCards.length === 2;
    expect(aliceDealt).toBe(true);
    expect(caraDealt).toBe(true);
    expect(dealtIds.length).toBeGreaterThan(0);

    // Bob comes back mid-hand: not dealt this hand, sittingOut cleared, dealt in the next one.
    const resumed = await env.service.resumeRoom({ code, playerToken: bob.token });
    expect(resumed.wasDisconnected).toBe(true);
    bobView = await viewOf(env, code, bob.id);
    expect(bobView.room.players.find((p) => p.id === bob.id)).toMatchObject({ connected: true, sittingOut: false });
    expect(bobView.poker!.yourCards).toEqual([]);
    await playCheckDown(env, code, alice.id);
    const afterHand2 = await viewOf(env, code, bob.id);
    expect(afterHand2.room.nextHandAt).toBeNull();
    expect(pokerOf(afterHand2).phase).toBe("HAND_COMPLETE");
    await env.service.startGame({ code, playerId: alice.id });
    env.advance(2000);
    await env.service.sweep(env.now());
    for (const m of members) {
      const v = await viewOf(env, code, m.id);
      expect(v.poker!.handNumber).toBe(3);
      expect(v.poker!.yourCards).toHaveLength(2);
    }
    expect(env.audit.recent({ roomCode: code }).some((e) => e.type === "room_resumed" && e.playerId === bob.id)).toBe(true);
  });

  test("a disconnected spectator is dropped after grace while connected waiters stay", async () => {
    const env = makeEnv({ reconnectGraceMs: 800 });
    const { code, members } = await setupRoom(env, ["Alice", "Bob"], { maxPlayers: 2 });
    const watcher = await env.service.joinRoom({ code, name: "Watcher" });
    const lurker = await env.service.joinRoom({ code, name: "Lurker" });
    expect(watcher.spectator).toBe(true);
    expect(lurker.spectator).toBe(true);
    await env.service.attachSocket(code, lurker.playerId, "sock-lurker");
    await env.service.detachSocket("sock-lurker");
    env.advance(801);
    await env.service.sweep(env.now());
    const view = await viewOf(env, code, members[0]!.id);
    expect(view.room.spectators.map((s) => s.name)).toEqual(["Watcher"]);
    await expect(env.service.getRoomView(code, lurker.playerId)).resolves.toBeNull();
    expect(env.audit.recent({ roomCode: code }).some((e) => e.type === "grace_expired" && e.playerId === lurker.playerId)).toBe(true);
  });

  test("mid-hand joiners watch, are seated for the next hand, and leavers are folded out and removed", async () => {
    const env = makeEnv({ handDelayMs: 1000 });
    const { code, members } = await setupRoom(env, ["Alice", "Bob"], { maxPlayers: 4 });
    const [alice, bob] = members as [{ id: string; token: string; name: string }, { id: string; token: string; name: string }];
    await env.service.startGame({ code, playerId: alice.id });
    const hand1 = pokerOf(await viewOf(env, code, alice.id)).handId!;

    // Cara joins during the active hand: spectator, no cards, cannot act, can chat.
    const cara = await env.service.joinRoom({ code, name: "Cara" });
    expect(cara.spectator).toBe(true);
    let caraView = await viewOf(env, code, cara.playerId);
    expect(caraView.room.spectators.map((s) => s.name)).toEqual(["Cara"]);
    expect(caraView.poker!.players.some((p) => p.id === cara.playerId)).toBe(false);
    expect(caraView.poker!.yourCards).toEqual([]);
    await expectRoomError(env.service.submitAction({ code, playerId: cara.playerId, action: { handId: hand1, type: "call" } }), "NOT_SEATED");
    const msg = await env.service.sendChat({ code, playerId: cara.playerId, text: "good luck" });
    expect(msg.name).toBe("Cara");

    await playCheckDown(env, code, alice.id);
    expect(pokerOf(await viewOf(env, code, alice.id)).phase).toBe("HAND_COMPLETE");
    expect((await viewOf(env, code, alice.id)).room.nextHandAt).toBeNull();
    await env.service.startGame({ code, playerId: alice.id });
    // Hand 2: Cara was promoted before the deal, so she is dealt in.
    caraView = await viewOf(env, code, cara.playerId);
    expect(caraView.room.spectators).toHaveLength(0);
    expect(caraView.room.players.map((p) => p.name).sort()).toEqual(["Alice", "Bob", "Cara"]);
    expect(caraView.poker!.handNumber).toBe(2);
    expect(caraView.poker!.yourCards).toHaveLength(2);
    const seat2 = caraView.room.players.find((p) => p.id === cara.playerId)!;
    expect(seat2.seat).toBe(2);

    // Bob (first to act in this 3-handed hand) leaves mid-hand: auto-folded,
    // the hand continues between Alice and Cara, and Bob is dropped from the engine.
    const hand2Poker = pokerOf(await viewOf(env, code, alice.id));
    expect(hand2Poker.actingPlayerId).toBe(bob.id);
    await env.service.leave({ code, playerId: bob.id });
    await expect(env.service.getRoomView(code, bob.id)).resolves.toBeNull();
    const during = await viewOf(env, code, alice.id);
    expect(during.room.pause).toBeNull();
    expect(during.room.players.map((p) => p.name).sort()).toEqual(["Alice", "Cara"]);
    expect(pokerOf(during).players.find((p) => p.id === bob.id)?.folded).toBe(true);

    await playCheckDown(env, code, alice.id);
    const hand2Done = await viewOf(env, code, alice.id);
    const enginePlayers = pokerOf(hand2Done).players.map((p) => p.id);
    expect(enginePlayers).not.toContain(bob.id);
    expect(enginePlayers.sort()).toEqual([alice.id, cara.playerId].sort());
    expect(hand2Done.room.nextHandAt).toBeNull();
    expect(pokerOf(hand2Done).phase).toBe("HAND_COMPLETE");
    await env.service.startGame({ code, playerId: alice.id });
    env.advance(1000);
    await env.service.sweep(env.now());
    const hand3 = await viewOf(env, code, cara.playerId);
    expect(pokerOf(hand3).handNumber).toBe(3);
    expect(pokerOf(hand3).players.map((p) => p.id).sort()).toEqual([alice.id, cara.playerId].sort());

    // Host leaves mid-hand: host moves to the remaining connected seat immediately.
    await env.service.leave({ code, playerId: alice.id });
    const postHost = await viewOf(env, code, cara.playerId);
    expect(postHost.room.youAreHost).toBe(true);
    expect(postHost.room.hostId).toBe(cara.playerId);
    expect(pokerOf(postHost).players.find((p) => p.id === cara.playerId)?.isHost).toBe(true);
    // Remaining player folds the hand via leave would close the room; instead finish the hand heads-up? Alice left, so only Cara remains → hand should already be over.
    const afterHostLeft = await viewOf(env, code, cara.playerId);
    expect(pokerOf(afterHostLeft).phase).toBe("HAND_COMPLETE");
    expect(pokerOf(afterHostLeft).winners[0]!.playerId).toBe(cara.playerId);
    expect(afterHostLeft.room.status).toBe("waiting");
    expect(afterHostLeft.room.nextHandAt).toBeNull();
    // A new player joins, but the newly elected host still has to deal.
    const dan = await env.service.joinRoom({ code, name: "Dan" });
    expect(dan.spectator).toBe(false);
    expect((await viewOf(env, code, cara.playerId)).room.nextHandAt).toBeNull();
    await env.service.startGame({ code, playerId: cara.playerId });
    expect(pokerOf(await viewOf(env, code, cara.playerId)).handNumber).toBe(4);
  });

  test("a heads-up leaver folds immediately, settles the hand and the ledger records it", async () => {
    const env = makeEnv();
    const { code, members } = await setupRoom(env, ["Alice", "Bob"]);
    const [alice, bob] = members as [{ id: string; token: string; name: string }, { id: string; token: string; name: string }];
    await env.service.startGame({ code, playerId: alice.id });
    // It is Alice's turn; Bob leaves → auto-fold, Alice wins the blinds.
    await env.service.leave({ code, playerId: bob.id });
    const view = await viewOf(env, code, alice.id);
    expect(pokerOf(view).phase).toBe("HAND_COMPLETE");
    expect(pokerOf(view).winners).toEqual([{ playerId: alice.id, amount: 30 }]);
    expect(view.room.status).toBe("waiting");
    expect(view.room.pause).toMatchObject({ reason: "insufficient_players", minimumPlayers: 2, readyPlayers: 1 });
    expect(view.chat.some((message) => message.text === "Bob left the table." && message.timestamp === env.now())).toBe(true);
    const ledger = await env.service.getLedger(code);
    expect(ledger).toHaveLength(1);
    expect(ledger[0]!.winners).toEqual([{ playerId: alice.id, amount: 30 }]);
    // A second player joins later; the host explicitly starts the next hand.
    const cara = await env.service.joinRoom({ code, name: "Cara" });
    expect(cara.spectator).toBe(false);
    expect((await viewOf(env, code, alice.id)).room).toMatchObject({ nextHandAt: null, pause: null });
    await env.service.startGame({ code, playerId: alice.id });
    env.advance(2000);
    await env.service.sweep(env.now());
    const hand2 = await viewOf(env, code, alice.id);
    expect(pokerOf(hand2).handNumber).toBe(2);
    expect(pokerOf(hand2).players.map((p) => p.id).sort()).toEqual([alice.id, cara.playerId].sort());
  });

  test("expired reconnect seat can be reclaimed at capacity and the pause clears without reload", async () => {
    const env = makeEnv({ reconnectGraceMs: 1000 });
    const { code, members } = await setupRoom(env, ["Alice", "Bob"], { maxPlayers: 2 });
    const [alice, bob] = members as [{ id: string; token: string; name: string }, { id: string; token: string; name: string }];
    await env.service.startGame({ code, playerId: alice.id });
    await env.service.attachSocket(code, alice.id, "sock-paused-alice");
    await env.service.attachSocket(code, bob.id, "sock-paused-bob");
    await env.service.detachSocket(`sock-paused-bob`);
    env.advance(1001);
    await env.service.sweep(env.now());
    const paused = await viewOf(env, code, alice.id);
    expect(paused.room.pause).toMatchObject({ minimumPlayers: 2, readyPlayers: 1 });
    expect(pokerOf(paused).phase).toBe("HAND_COMPLETE");
    await expectRoomError(env.service.startGame({ code, playerId: alice.id }), "NOT_ENOUGH_PLAYERS");

    const cara = await env.service.joinRoom({ code, name: "Cara" });
    expect(cara.spectator).toBe(false);
    const resumed = await viewOf(env, code, alice.id);
    expect(resumed.room.pause).toBeNull();
    expect(resumed.room.players.map((p) => p.name).sort()).toEqual(["Alice", "Cara"]);
    expect(resumed.chat.some((message) => message.text.includes("Bob's expired seat was released for Cara.") && message.timestamp === env.now())).toBe(true);
    await env.service.startGame({ code, playerId: alice.id });
    expect(pokerOf(await viewOf(env, code, cara.playerId)).phase).toBe("PREFLOP");
  });
});

describe("poker auto re-buy", () => {
  interface RebuySeat {
    id: string;
    chips: number;
    connected?: boolean;
    sittingOut?: boolean;
  }

  function makeAdapterTable(
    settingsPatch: Partial<RoomSettings>,
    seats: RebuySeat[],
  ): { room: GameRoomContext<RoomSettings>; state: TableState } {
    const settings: RoomSettings = {
      ...DEFAULT_SETTINGS,
      maxPlayers: 4,
      buyIn: 500,
      ...settingsPatch,
    };
    const room: GameRoomContext<RoomSettings> = {
      code: "REBUY1",
      gameType: "holdem",
      hostId: seats[0]!.id,
      settings,
      seats: seats.map((seat, index) => ({
        id: seat.id,
        name: seat.id.toUpperCase(),
        seat: index,
        isHost: index === 0,
        connected: seat.connected !== false,
        sittingOut: seat.sittingOut === true,
      })),
    };
    const engine = new PokerEngine({
      roomCode: room.code,
      settings,
      players: seats.map((seat, index) => ({
        id: seat.id,
        name: seat.id.toUpperCase(),
        seat: index,
        chips: seat.chips,
        isHost: index === 0,
        connected: seat.connected !== false,
        sittingOut: seat.sittingOut === true,
      })),
    });
    return { room, state: engine.getState() };
  }

  test("adapter tops up active busted seats, announces the re-buy before the next hand and skips inactive seats", () => {
    const adapter = new PokerGameAdapter();
    const { room, state } = makeAdapterTable({ autoRebuy: true }, [
      { id: "a", chips: 0 },
      { id: "b", chips: 0, sittingOut: true },
      { id: "c", chips: 500 },
      { id: "d", chips: 0, connected: false },
    ]);
    const outcome = adapter.startRound(room, state, 1000);
    expect(outcome.started).toBe(true);
    const byId = new Map(outcome.state.players.map((p) => [p.id, p]));
    const stackOf = (id: string) => byId.get(id)!.chips + byId.get(id)!.totalCommitted;
    expect(stackOf("a")).toBe(500);
    expect(byId.get("a")!.holeCards).toHaveLength(2);
    expect(stackOf("c")).toBe(500);
    expect(byId.get("c")!.holeCards).toHaveLength(2);
    // Sitting-out and disconnected busted seats are left untouched and not dealt in.
    expect(byId.get("b")!.chips).toBe(0);
    expect(byId.get("b")!.holeCards).toEqual([]);
    expect(byId.get("d")!.chips).toBe(0);
    expect(byId.get("d")!.holeCards).toEqual([]);
    expect(outcome.events.filter((e) => e.text.includes("re-buys"))).toEqual([
      { kind: "dealer", text: "A re-buys for 500." },
    ]);
    expect(outcome.events[0]).toEqual({ kind: "dealer", text: "A re-buys for 500." });
    expect(outcome.events[1]!.text.startsWith("Hand #1")).toBe(true);
  });

  test("adapter does not top anyone up when no hand will be dealt", () => {
    const adapter = new PokerGameAdapter();
    const { room, state } = makeAdapterTable({ autoRebuy: true }, [
      { id: "a", chips: 0 },
      { id: "b", chips: 0, sittingOut: true },
      { id: "c", chips: 500, connected: false },
    ]);
    const outcome = adapter.startRound(room, state, 1000);
    expect(outcome.started).toBe(false);
    expect(outcome.events).toEqual([]);
    expect(outcome.state.players.find((p) => p.id === "a")!.chips).toBe(0);
    expect(outcome.state.players.find((p) => p.id === "b")!.chips).toBe(0);
  });

  test("adapter with auto re-buy off skips busted seats, deals no re-buy, and warns when too few are funded", () => {
    const adapter = new PokerGameAdapter();
    const threeActive = makeAdapterTable({ autoRebuy: false }, [
      { id: "a", chips: 0 },
      { id: "b", chips: 500 },
      { id: "c", chips: 500 },
    ]);
    const dealt = adapter.startRound(threeActive.room, threeActive.state, 1000);
    expect(dealt.started).toBe(true);
    const byId = new Map(dealt.state.players.map((p) => [p.id, p]));
    expect(byId.get("a")!.chips).toBe(0);
    expect(byId.get("a")!.holeCards).toEqual([]);
    expect(byId.get("b")!.holeCards).toHaveLength(2);
    expect(byId.get("c")!.holeCards).toHaveLength(2);
    expect(dealt.events.some((e) => e.text.includes("re-buys"))).toBe(false);

    const oneFunded = makeAdapterTable({ autoRebuy: false }, [
      { id: "a", chips: 0 },
      { id: "b", chips: 500 },
      { id: "c", chips: 500, sittingOut: true },
    ]);
    const blocked = adapter.startRound(oneFunded.room, oneFunded.state, 1000);
    expect(blocked.started).toBe(false);
    expect(blocked.events).toEqual([]);
    expect(blocked.reason).toMatch(/auto re-buy is off/);
    expect(blocked.state.players.find((p) => p.id === "a")!.chips).toBe(0);
  });

  test("room re-buys a busted heads-up player, announces it, and keeps the winner's stack", async () => {
    const env = makeEnv();
    const { code, members } = await setupRoom(env, ["Alice", "Bob"], { buyIn: 100 });
    const [alice, bob] = members as [
      { id: string; token: string; name: string },
      { id: string; token: string; name: string },
    ];
    await env.service.startGame({ code, playerId: alice.id });
    const handId = pokerOf(await viewOf(env, code, alice.id)).handId!;
    await env.service.submitAction({ code, playerId: alice.id, action: { handId, type: "allin" } });
    await env.service.submitAction({ code, playerId: bob.id, action: { handId, type: "call" } });
    let view = await viewOf(env, code, alice.id);
    const finished = pokerOf(view);
    expect(finished.phase).toBe("HAND_COMPLETE");
    const loser = finished.players.find((p) => p.chips === 0)!;
    const winner = finished.players.find((p) => p.chips > 0)!;
    expect(loser).toBeDefined();
    expect(winner.chips).toBe(200);
    // Busted seats still count as ready while auto re-buy is on.
    expect(view.room.pause).toBeNull();

    const chatBefore = view.chat.length;
    await env.service.startGame({ code, playerId: alice.id });
    view = await viewOf(env, code, alice.id);
    const next = pokerOf(view);
    expect(next.phase).toBe("PREFLOP");
    expect(next.handNumber).toBe(2);
    const loserNow = next.players.find((p) => p.id === loser.id)!;
    const winnerNow = next.players.find((p) => p.id === winner.id)!;
    expect(loserNow.chips + loserNow.totalCommitted).toBe(100);
    expect(winnerNow.chips + winnerNow.totalCommitted).toBe(200);

    const added = view.chat.slice(chatBefore);
    const rebuyLine = `${loser.name} re-buys for 100.`;
    const rebuyMessage = added.find((message) => message.text === rebuyLine);
    expect(rebuyMessage?.kind).toBe("dealer");
    const texts = added.map((message) => message.text);
    expect(texts.findIndex((text) => text === rebuyLine)).toBeLessThan(
      texts.findIndex((text) => text.startsWith("Hand #2")),
    );
    const handStart = env.audit
      .recent({ roomCode: code })
      .filter((event) => event.type === "hand_start")
      .at(-1)!;
    const stacks = handStart.data!.stacks as Record<string, number>;
    expect(stacks[loser.id]).toBe(100);
    expect(stacks[winner.id]).toBe(200);
  });

  test("room with auto re-buy off waits for funded players and lets a busted player buy back in by rejoining", async () => {
    const env = makeEnv();
    const { code, members } = await setupRoom(env, ["Alice", "Bob"], { buyIn: 100 });
    const [alice, bob] = members as [
      { id: string; token: string; name: string },
      { id: string; token: string; name: string },
    ];
    // Turn auto re-buy off from the charter; it is announced and the boolean is validated.
    await env.service.updateSettings({ code, playerId: alice.id, settings: { autoRebuy: false } });
    await expectRoomError(
      env.service.updateSettings({ code, playerId: alice.id, settings: { autoRebuy: "no" } }),
      "INVALID_SETTINGS",
    );
    let view = await viewOf(env, code, alice.id);
    expect(view.room.settings).toMatchObject({ autoRebuy: false });
    expect(view.chat.at(-1)!.text).toContain("auto re-buy off");

    await env.service.startGame({ code, playerId: alice.id });
    const handId = pokerOf(await viewOf(env, code, alice.id)).handId!;
    await env.service.submitAction({ code, playerId: alice.id, action: { handId, type: "allin" } });
    await env.service.submitAction({ code, playerId: bob.id, action: { handId, type: "call" } });
    view = await viewOf(env, code, alice.id);
    const finished = pokerOf(view);
    expect(finished.phase).toBe("HAND_COMPLETE");
    const loser = finished.players.find((p) => p.chips === 0)!;
    const winner = finished.players.find((p) => p.chips > 0)!;
    expect(loser).toBeDefined();
    expect(winner.chips).toBe(200);
    // Only the funded winner is counted as ready, so the view explains the pause.
    expect(view.room.pause).toMatchObject({ reason: "insufficient_players", minimumPlayers: 2, readyPlayers: 1 });

    const chatBefore = view.chat.length;
    const err = await expectRoomError(env.service.startGame({ code, playerId: alice.id }), "NOT_ENOUGH_PLAYERS");
    expect(err.message).toMatch(/auto re-buy is off/);
    view = await viewOf(env, code, alice.id);
    expect(pokerOf(view).handNumber).toBe(1);
    expect(pokerOf(view).players.find((p) => p.id === loser.id)!.chips).toBe(0);
    expect(view.chat.slice(chatBefore).some((message) => /re-buys/.test(message.text))).toBe(false);

    // Leaving and rejoining gives the busted player a fresh buy-in stack.
    const loserName = loser.name;
    await env.service.leave({ code, playerId: loser.id });
    const rejoined = await env.service.joinRoom({ code, name: loserName });
    expect(rejoined.spectator).toBe(false);
    const rejoinedView = await viewOf(env, code, rejoined.playerId);
    expect(pokerOf(rejoinedView).players.find((p) => p.id === rejoined.playerId)!.chips).toBe(100);
    expect(rejoinedView.room.settings).toMatchObject({ autoRebuy: false });
    await env.service.startGame({ code, playerId: rejoinedView.room.hostId });
    const next = pokerOf(await viewOf(env, code, rejoined.playerId));
    expect(next.phase).toBe("PREFLOP");
    expect(next.handNumber).toBe(2);
    const rejoinedNow = next.players.find((p) => p.id === rejoined.playerId)!;
    const winnerNow = next.players.find((p) => p.id === winner.id)!;
    expect(rejoinedNow.chips + rejoinedNow.totalCommitted).toBe(100);
    expect(winnerNow.chips + winnerNow.totalCommitted).toBe(200);
  });
});
