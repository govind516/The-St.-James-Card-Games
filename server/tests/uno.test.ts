import { io, type Socket } from "socket.io-client";
import {
  UNO_COLORS,
  UNO_DECK_SIZE,
  createUnoDeck,
  type Ack,
  type CreateRoomResult,
  type GameType,
  type JoinRoomResult,
  type RoomLookupResult,
  type RoomSettings,
  type RoomView,
  type UnoAction,
  type UnoCard,
  type UnoColor,
  type UnoPublicState,
  type UnoSettings,
  type UnoState,
} from "@stj/shared";
import {
  AuditLogger,
  MemoryRepository,
  MemoryStateStore,
  RoomError,
  RoomService,
  createAllGameAdapters,
  createApp,
  type AppInstance,
} from "../src/testing";
import type { ServerConfig } from "../src/config";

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
  audit.addSink((ev) => {
    void repo.recordAudit(ev);
  });
  const service = new RoomService({
    store,
    repo,
    audit,
    adapters: createAllGameAdapters(),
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

interface Member {
  id: string;
  token: string;
  name: string;
}

async function setupUno(
  env: Env,
  names: string[],
  settings: Partial<UnoSettings> = {},
): Promise<{ code: string; members: Member[] }> {
  const host = await env.service.createRoom({
    name: names[0]!,
    gameType: "uno",
    settings: { maxPlayers: Math.max(2, names.length), ...settings },
  });
  const code = host.room.code;
  const members: Member[] = [{ id: host.playerId, token: host.token, name: names[0]! }];
  for (const name of names.slice(1)) {
    const joined = await env.service.joinRoom({ code, name });
    members.push({ id: joined.playerId, token: joined.token, name });
  }
  return { code, members };
}

async function viewOf(env: Env, code: string, playerId: string): Promise<RoomView> {
  const view = await env.service.getRoomView(code, playerId);
  if (!view) throw new Error(`No view for ${playerId} in ${code}`);
  return view;
}

function unoOf(view: RoomView): UnoPublicState {
  if (!view.uno) throw new Error("View has no UNO state");
  return view.uno;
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

function inventoryFromView(view: UnoPublicState): number {
  return view.drawPileCount + view.discardCount + view.players.reduce((sum, p) => sum + p.cardCount, 0);
}

interface RigOptions {
  hands: Record<string, string[]>;
  discard: string[];
  topDraws?: string[];
  patch?: Partial<UnoState>;
}

/** Replace the persisted authoritative state of an in-progress UNO room with a legal rigged deal. */
async function rigRoom(store: MemoryStateStore, code: string, now: number, opts: RigOptions): Promise<UnoState> {
  const room = (await store.getRoom(code))!;
  const state = room.poker as UnoState;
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
  state.players = state.players.map((p) => ({
    ...p,
    inRound: true,
    forfeited: false,
    sittingOut: false,
    connected: true,
    hand: (opts.hands[p.id] ?? []).map(take),
  }));
  state.discard = opts.discard.map(take);
  const topDraws = (opts.topDraws ?? []).map(take);
  state.deck = [...all.filter((c) => !used.has(c.id)).map((c) => ({ ...c })), ...topDraws.slice().reverse()];
  Object.assign(state, {
    phase: "AWAITING_PLAY",
    currentColor: "red",
    direction: 1,
    pendingWildPlayerId: null,
    initialWild: false,
    pendingUnoPlayerId: null,
    unoCalled: false,
    drawnCardId: null,
    drewThisTurn: false,
    pendingDraw: 0,
    pendingDrawType: null,
    actionDeadline: now + 30_000,
    turnSeq: 0,
    actionSeq: 0,
    lastAction: null,
    actions: [],
    roundResult: null,
    matchWinnerId: null,
    completedAt: null,
    reshuffleCount: 0,
    ...opts.patch,
  });
  room.lastFinalizedHandId = null;
  await store.saveRoom(room, 60_000);
  return structuredClone(state);
}

/** Drive a live UNO round to completion through the public RoomService API. */
async function playLiveRound(env: Env, code: string, memberIds: string[]) {
  let guard = 0;
  let windows = 0;
  let challenges = 0;
  for (;;) {
    if (guard++ > 3000) throw new Error("UNO round did not terminate");
    const view = await viewOf(env, code, memberIds[0]!);
    const uno = unoOf(view);
    if (uno.phase === "ROUND_COMPLETE") return { view, windows, challenges, steps: guard };
    const roundId = uno.roundId!;
    if (uno.phase === "AWAITING_WILD_COLOR") {
      const actorId = uno.pendingWildPlayerId!;
      const color = UNO_COLORS[guard % UNO_COLORS.length]! as UnoColor;
      await env.service.submitAction({ code, playerId: actorId, action: { roundId, type: "choose_color", color } });
    } else if (uno.phase === "AWAITING_UNO_CHALLENGE") {
      windows += 1;
      const pending = uno.pendingUnoPlayerId!;
      const challenger = uno.players.find((p) => p.inRound && !p.forfeited && p.id !== pending);
      if (!challenger) throw new Error("no challenger available in UNO challenge window");
      await env.service.submitAction({
        code,
        playerId: challenger.id,
        action: { roundId, type: "challenge_uno", targetId: pending },
      });
      challenges += 1;
    } else if (uno.phase === "AWAITING_PLAY") {
      const actorId = uno.currentPlayerId!;
      const actorView = unoOf(await viewOf(env, code, actorId));
      const willBeOne = actorView.yourHand.length === 2;
      // Deliberately miss the first UNO call so the challenge/penalty path is exercised.
      const skipCall = windows === 0;
      if (willBeOne && actorView.canCallUno && actorView.legalCardIds.length > 0 && !skipCall) {
        await env.service.submitAction({ code, playerId: actorId, action: { roundId, type: "call_uno" } });
      } else if (actorView.legalCardIds.length > 0) {
        await env.service.submitAction({
          code,
          playerId: actorId,
          action: { roundId, type: "play", cardId: actorView.legalCardIds[0]! },
        });
      } else if (actorView.canDraw) {
        await env.service.submitAction({ code, playerId: actorId, action: { roundId, type: "draw" } });
      } else if (actorView.canPass) {
        await env.service.submitAction({ code, playerId: actorId, action: { roundId, type: "pass" } });
      } else {
        throw new Error(`actor ${actorId} has no available UNO action in ${uno.phase}`);
      }
    } else {
      throw new Error(`unexpected UNO phase ${uno.phase}`);
    }
  }
}

describe("UNO through the generic room layer", () => {
  test("UNO rooms use the shared lobby, settings and lookup; poker rooms are unaffected", async () => {
    const env = makeEnv();
    const host = await env.service.createRoom({
      name: "Alice",
      gameType: "uno",
      settings: { maxPlayers: 2, stacking: true, jumpIn: true, turnSeconds: 20 },
    });
    const code = host.room.code;
    expect(code).toMatch(/^[A-Z0-9]{6}$/);
    expect(host.room.gameType).toBe("uno");
    expect(host.room.settings).toMatchObject({
      stacking: true,
      jumpIn: true,
      mustCallUno: true,
      maxPlayers: 2,
      turnSeconds: 20,
      playToPoints: false,
    });
    expect((host.room.settings as UnoSettings).unoPenaltyCards).toBe(2);
    expect((host.room.settings as UnoSettings).unoChallengeSeconds).toBe(3);
    expect((host.room.settings as UnoSettings).stacking).toBe(true);

    // Join-by-cipher lookup resolves the game type from the code, case-insensitively.
    await expect(env.service.lookupRoom(code.toLowerCase())).resolves.toEqual({ code, gameType: "uno", status: "waiting" });
    await expect(env.service.lookupRoom("ZZZZZZ")).rejects.toMatchObject({ code: "ROOM_NOT_FOUND" });
    await expect(env.service.lookupRoom("bad")).rejects.toMatchObject({ code: "ROOM_NOT_FOUND" });

    const hostView = await viewOf(env, code, host.playerId);
    expect(hostView.room.gameType).toBe("uno");
    expect(hostView.uno).not.toBeNull();
    expect(hostView.poker).toBeNull();
    expect(unoOf(hostView).phase).toBe("WAITING");
    expect(unoOf(hostView).settings.stacking).toBe(true);
    expect(unoOf(hostView).yourHand).toEqual([]);
    expect(unoOf(hostView).legalCardIds).toEqual([]);

    const bob = await env.service.joinRoom({ code, name: "Bob" });
    expect(bob.spectator).toBe(false);
    const third = await env.service.joinRoom({ code, name: "Cara" });
    expect(third.spectator).toBe(true); // capacity 2

    // Host-only settings; changing them announces on the shared chat and audit trail.
    await expectRoomError(env.service.updateSettings({ code, playerId: bob.playerId, settings: { maxPlayers: 4 } }), "NOT_HOST");
    await env.service.updateSettings({ code, playerId: host.playerId, settings: { stacking: false, maxPlayers: 3 } });
    const after = await viewOf(env, code, third.playerId);
    expect(unoOf(after).settings.stacking).toBe(false);
    expect(after.room.players).toHaveLength(3);
    expect(after.room.spectators).toHaveLength(0);
    expect(after.chat.some((m) => m.kind === "system" && /UNO charter/.test(m.text))).toBe(true);
    const settingsAudit = env.audit.recent({ roomCode: code }).filter((e) => e.type === "settings_updated");
    expect(settingsAudit).toHaveLength(1);
    expect(settingsAudit[0]!.data).toMatchObject({ gameType: "uno", settings: { stacking: false, maxPlayers: 3 } });
    // Capacity can never be lowered under the currently seated players.
    await expectRoomError(
      env.service.updateSettings({ code, playerId: host.playerId, settings: { maxPlayers: 2 } }),
      "INVALID_SETTINGS",
    );

    // Invalid UNO settings are rejected by the shared settings error path.
    await expectRoomError(
      env.service.updateSettings({ code, playerId: host.playerId, settings: { maxPlayers: 11 } }),
      "INVALID_SETTINGS",
    );
    await expectRoomError(
      env.service.updateSettings({ code, playerId: host.playerId, settings: { stacking: "yes" as unknown as boolean } }),
      "INVALID_SETTINGS",
    );

    // Starting a UNO round deals real cards; the 108-card inventory holds across views.
    await env.service.startGame({ code, playerId: host.playerId });
    const bobView = await viewOf(env, code, bob.playerId);
    const uno = unoOf(bobView);
    expect(["AWAITING_PLAY", "AWAITING_WILD_COLOR"]).toContain(uno.phase);
    expect(uno.roundNumber).toBe(1);
    expect(uno.roundId).toBe(`${code}-R0001`);
    expect(inventoryFromView(uno)).toBe(UNO_DECK_SIZE);
    expect(uno.yourHand.length).toBe(uno.players.find((p) => p.id === bob.playerId)!.cardCount);
    expect(JSON.stringify(bobView)).not.toContain("deckOrder");
    expect(JSON.stringify(bobView)).not.toContain('"deck"');

    // Poker rooms still default and route to the poker engine in the same service.
    const pokerHost = await env.service.createRoom({ name: "Carol" });
    expect(pokerHost.room.gameType).toBe("holdem");
    expect(pokerHost.room.settings).toMatchObject({ buyIn: 500, smallBlind: 10, bigBlind: 20 });
    await expect(env.service.lookupRoom(pokerHost.room.code)).resolves.toMatchObject({ gameType: "holdem" });
    const pokerView = await viewOf(env, pokerHost.room.code, pokerHost.playerId);
    expect(pokerView.poker).not.toBeNull();
    expect(pokerView.uno).toBeNull();
    const rummyHost = await env.service.createRoom({ name: "Dan", gameType: "rummy" as GameType });
    expect(rummyHost.room.gameType).toBe("rummy");
    const rummyView = await viewOf(env, rummyHost.room.code, rummyHost.playerId);
    expect(rummyView.rummy).not.toBeNull();
    expect(rummyView.poker).toBeNull();
  });

  test("a full live UNO round is validated, audited with room+round ids, settled and recorded in the ledger", async () => {
    const env = makeEnv();
    const { code, members } = await setupUno(env, ["Alice", "Bob"], { turnSeconds: 30 });
    const [alice, bob] = members as [Member, Member];
    await env.service.startGame({ code, playerId: alice.id });
    const startView = await viewOf(env, code, alice.id);
    const roundId = unoOf(startView).roundId!;
    expect(roundId).toBe(`${code}-R0001`);

    const handStart = env.audit.recent({ roomCode: code }).find((e) => e.type === "hand_start");
    expect(handStart).toBeDefined();
    expect(handStart!.handId).toBe(roundId);
    expect(handStart!.roomCode).toBe(code);
    expect(handStart!.data).toMatchObject({ gameType: "uno", roundId, roundNumber: 1 });
    const handStartData = handStart!.data as Record<string, unknown>;
    expect((handStartData.deckOrder as unknown[]).length).toBe(UNO_DECK_SIZE);
    expect(handStartData.hands).toMatchObject({ [alice.id]: expect.any(Number), [bob.id]: expect.any(Number) });

    // An illegal action is rejected, leaves state untouched and is audited against the round id.
    const before = JSON.stringify((await env.store.getRoom(code))!.poker);
    const first = unoOf(startView);
    let illegal: { playerId: string; action: UnoAction } | null = null;
    if (first.phase === "AWAITING_PLAY") {
      const actorId = first.currentPlayerId!;
      illegal = { playerId: actorId, action: { roundId, type: "play", cardId: "not-a-real-card" } };
      await expectRoomError(env.service.submitAction({ code, playerId: actorId, action: illegal.action }), "CARD_NOT_IN_HAND");
    } else {
      const actorId = first.pendingWildPlayerId!;
      illegal = { playerId: actorId, action: { roundId, type: "choose_color", color: "purple" as UnoColor } };
      await expectRoomError(env.service.submitAction({ code, playerId: actorId, action: illegal.action }), "INVALID_COLOR");
    }
    await expectRoomError(
      env.service.submitAction({ code, playerId: bob.id, action: { roundId: "STALE-ROUND", type: "draw" } as UnoAction }),
      "STALE_ROUND",
    );
    expect(JSON.stringify((await env.store.getRoom(code))!.poker)).toBe(before);
    const rejected = env.audit.recent({ roomCode: code, handId: roundId }).filter((e) => e.type === "action_rejected");
    expect(rejected).toHaveLength(2);
    expect(rejected.map((e) => (e.data as { code: string }).code)).toEqual([
      illegal.action.type === "play" ? "CARD_NOT_IN_HAND" : "INVALID_COLOR",
      "STALE_ROUND",
    ]);
    expect(rejected.every((e) => e.roomCode === code && e.handId === roundId)).toBe(true);

    const result = await playLiveRound(env, code, [alice.id, bob.id]);
    expect(result.windows).toBeGreaterThanOrEqual(1);
    expect(result.challenges).toBeGreaterThanOrEqual(1);
    const finalUno = unoOf(result.view);
    expect(finalUno.phase).toBe("ROUND_COMPLETE");
    expect(finalUno.roundResult).not.toBeNull();
    expect(result.view.room.nextHandAt).toBeNull(); // single-round default ends the game
    expect(result.view.room.status).toBe("waiting");
    expect(inventoryFromView(finalUno)).toBe(UNO_DECK_SIZE);
    // Same round from the opponent's perspective; inventory is identical and yourHand stays private.
    const otherUno = unoOf(await viewOf(env, code, bob.id));
    expect(inventoryFromView(otherUno)).toBe(UNO_DECK_SIZE);
    expect(otherUno.roundResult).toEqual(finalUno.roundResult);
    expect(JSON.stringify(result.view)).not.toContain("deckOrder");

    // Every accepted action is audited with room code + round id and a compact record.
    const events = env.audit.recent({ roomCode: code, handId: roundId });
    const actions = events.filter((e) => e.type === "action");
    expect(actions.length).toBeGreaterThan(0);
    for (const [i, ev] of actions.entries()) {
      expect(ev.roomCode).toBe(code);
      expect(ev.handId).toBe(roundId);
      expect(ev.data).toMatchObject({ accepted: true, gameType: "uno", handNumber: 1 });
      const record = (ev.data as { record: Record<string, unknown> }).record;
      expect(record).toMatchObject({ roundId, seq: i + 1 });
      expect(record).toHaveProperty("type");
      expect(record).toHaveProperty("playerId");
    }
    expect(actions.some((e) => (e.data as { record: { type: string } }).record.type === "challenge_uno")).toBe(true);

    const complete = env.audit.recent({ roomCode: code, handId: roundId }).filter((e) => e.type === "hand_complete");
    expect(complete).toHaveLength(1);
    const completeData = complete[0]!.data as Record<string, any>;
    expect(completeData.gameType).toBe("uno");
    expect(completeData.handId).toBe(roundId);
    expect(completeData.winners).toEqual(finalUno.roundResult!.matchComplete ? completeData.winners : []);
    expect(completeData.winners[0]).toMatchObject({ playerId: finalUno.roundResult!.winnerId, amount: finalUno.roundResult!.pointsAwarded });
    expect(completeData.game).toMatchObject({
      roundId,
      roundNumber: 1,
      winnerId: finalUno.roundResult!.winnerId,
      pointsAwarded: finalUno.roundResult!.pointsAwarded,
      matchComplete: true,
      autoNextRound: false,
    });

    // Timeline order: hand_start before every action, hand_complete last.
    const types = events.map((e) => e.type);
    expect(types[0]).toBe("hand_start");
    expect(types[types.length - 1]).toBe("hand_complete");

    // Ledger row persisted through the generic repository path.
    const ledger = await env.service.getLedger(code);
    expect(ledger).toHaveLength(1);
    expect(ledger[0]).toMatchObject({
      gameType: "uno",
      handId: roundId,
      roomCode: code,
      handNumber: 1,
      board: [],
      potTotal: finalUno.roundResult!.pointsAwarded,
      winners: [{ playerId: finalUno.roundResult!.winnerId, amount: finalUno.roundResult!.pointsAwarded }],
      completedAt: env.now(),
      game: {
        gameType: "uno",
        winnerId: finalUno.roundResult!.winnerId,
        pointsAwarded: finalUno.roundResult!.pointsAwarded,
        scores: finalUno.roundResult!.scores,
        reason: finalUno.roundResult!.reason,
      },
    });
    expect(ledger[0]!.actions.map((a) => a.type)).toEqual(
      (finalUno.actions as Array<{ type: string }>).map((a) => a.type),
    );
  });

  test("UNO turn clock, challenge window, disconnect grace and host migration reuse the shared layer", async () => {
    const env = makeEnv({ reconnectGraceMs: 1000 });
    const { code, members } = await setupUno(env, ["Alice", "Bob"], { turnSeconds: 20, unoChallengeSeconds: 3 });
    const [alice, bob] = members as [Member, Member];
    await env.service.startGame({ code, playerId: alice.id });
    const startState = (await env.store.getRoom(code))!.poker as UnoState;
    const roundId = startState.roundId!;
    void roundId;

    // 1. Turn clock: not before the deadline, auto-action exactly at it.
    const rigged = await rigRoom(env.store, code, env.now(), {
      hands: { [bob.id]: ["green-5-a", "green-6-a"], [alice.id]: ["green-1-a", "green-2-a"] },
      discard: ["red-5-a"],
      patch: { currentPlayerId: bob.id, currentColor: "red" },
    });
    const deadline = rigged.actionDeadline!;
    env.setNow(deadline - 1);
    await env.service.sweep(env.now());
    expect(unoOf(await viewOf(env, code, alice.id)).currentPlayerId).toBe(bob.id);
    expect(env.audit.recent({ roomCode: code }).filter((e) => e.type === "timeout")).toHaveLength(0);
    env.setNow(deadline + 1);
    await env.service.sweep(env.now());
    const afterClock = unoOf(await viewOf(env, code, alice.id));
    expect(afterClock.phase).toBe("AWAITING_PLAY");
    expect(afterClock.currentPlayerId).toBe(alice.id);
    expect(afterClock.players.find((p) => p.id === bob.id)!.cardCount).toBe(3);
    expect(inventoryFromView(afterClock)).toBe(UNO_DECK_SIZE);
    const timeouts = env.audit.recent({ roomCode: code }).filter((e) => e.type === "timeout");
    expect(timeouts).toHaveLength(1);
    expect(timeouts[0]).toMatchObject({
      roomCode: code,
      handId: rigged.roundId,
      playerId: bob.id,
      data: { gameType: "uno", autoAction: "draw_pass", handNumber: 1, deadline },
    });

    // 2. UNO challenge window: opening it via a play, then letting the window expire.
    const rigged2 = await rigRoom(env.store, code, env.now(), {
      hands: { [bob.id]: ["red-6-a", "blue-2-a"], [alice.id]: ["green-1-a", "red-8-a", "blue-3-a"] },
      discard: ["red-5-a"],
      patch: { currentPlayerId: bob.id, currentColor: "red" },
    });
    await env.service.submitAction({ code, playerId: bob.id, action: { roundId: rigged2.roundId!, type: "play", cardId: "red-6-a" } });
    const windowView = unoOf(await viewOf(env, code, alice.id));
    expect(windowView.phase).toBe("AWAITING_UNO_CHALLENGE");
    expect(windowView.pendingUnoPlayerId).toBe(bob.id);
    expect(windowView.actionDeadline).toBe(env.now() + 3000);
    expect(windowView.canChallengeUno).toBe(true);
    expect(inventoryFromView(windowView)).toBe(UNO_DECK_SIZE);
    env.advance(2999);
    await env.service.sweep(env.now());
    expect(unoOf(await viewOf(env, code, alice.id)).phase).toBe("AWAITING_UNO_CHALLENGE");
    env.advance(2);
    await env.service.sweep(env.now());
    const afterWindow = unoOf(await viewOf(env, code, alice.id));
    expect(afterWindow.phase).toBe("AWAITING_PLAY");
    expect(afterWindow.pendingUnoPlayerId).toBeNull();
    expect(afterWindow.currentPlayerId).toBe(alice.id);
    expect(afterWindow.players.find((p) => p.id === bob.id)!.cardCount).toBe(1);
    expect(inventoryFromView(afterWindow)).toBe(UNO_DECK_SIZE);
    const windowTimeout = env.audit.recent({ roomCode: code }).filter((e) => e.type === "timeout").pop()!;
    expect(windowTimeout).toMatchObject({
      roomCode: code,
      handId: rigged2.roundId,
      playerId: bob.id,
      data: { gameType: "uno", autoAction: "uno_window_expired", handNumber: 1 },
    });

    // 3. Challenge action: offending player draws the 2-card penalty; audit has room+round ids.
    const rigged3 = await rigRoom(env.store, code, env.now(), {
      hands: { [bob.id]: ["red-6-a", "blue-2-a"], [alice.id]: ["green-1-a", "red-8-a", "blue-3-a"] },
      discard: ["red-5-a"],
      topDraws: ["yellow-1-a", "yellow-2-a"],
      patch: { currentPlayerId: bob.id, currentColor: "red" },
    });
    await env.service.submitAction({ code, playerId: bob.id, action: { roundId: rigged3.roundId!, type: "play", cardId: "red-6-a" } });
    await env.service.submitAction({
      code,
      playerId: alice.id,
      action: { roundId: rigged3.roundId!, type: "challenge_uno", targetId: bob.id },
    });
    const afterChallenge = unoOf(await viewOf(env, code, alice.id));
    expect(afterChallenge.phase).toBe("AWAITING_PLAY");
    expect(afterChallenge.players.find((p) => p.id === bob.id)!.cardCount).toBe(3);
    expect(afterChallenge.currentPlayerId).toBe(alice.id);
    expect(inventoryFromView(afterChallenge)).toBe(UNO_DECK_SIZE);
    const challengeAudit = env.audit
      .recent({ roomCode: code, handId: rigged3.roundId! })
      .filter((e) => e.type === "action")
      .map((e) => (e.data as { record: Record<string, unknown> }).record)
      .find((r) => r.type === "challenge_uno");
    expect(challengeAudit).toMatchObject({ roundId: rigged3.roundId, playerId: alice.id, drawCount: 2, penaltyTargetId: bob.id });

    // 4. Chat and connection state flow through the same room layer for UNO.
    await env.service.attachSocket(code, alice.id, "sock-alice");
    await env.service.attachSocket(code, bob.id, "sock-bob");
    const chat = await env.service.sendChat({ code, playerId: bob.id, text: "  good   luck  " });
    expect(chat).toMatchObject({ roomCode: code, playerId: bob.id, name: "Bob", text: "good luck", kind: "chat" });
    expect((await viewOf(env, code, alice.id)).chat.some((m) => m.id === chat.id)).toBe(true);
    const chatAudit = env.audit.recent({ roomCode: code }).find((e) => e.type === "chat");
    expect(chatAudit).toBeDefined();
    expect(chatAudit?.data).toBeUndefined();
    expect(JSON.stringify(env.audit.recent({ roomCode: code }))).not.toContain("good luck");
    await env.service.detachSocket("sock-alice");
    const aliceDisconnected = await viewOf(env, code, bob.id);
    expect(aliceDisconnected.room.players.find((p) => p.id === alice.id)).toMatchObject({ connected: false });
    expect(unoOf(aliceDisconnected).players.find((p) => p.id === alice.id)!.connected).toBe(false);
    expect(env.audit.recent({ roomCode: code }).some((e) => e.type === "player_disconnected" && e.playerId === alice.id)).toBe(true);
    const resumed = await env.service.resumeRoom({ code, playerToken: alice.token });
    expect(resumed.wasDisconnected).toBe(true);
    expect(unoOf(await viewOf(env, code, bob.id)).players.find((p) => p.id === alice.id)!.connected).toBe(true);
    expect(
      env.audit.recent({ roomCode: code }).some((e) => e.type === "room_resumed" && e.playerId === alice.id && e.data?.wasDisconnected === true),
    ).toBe(true);

    // 5. Alice leaves mid-round: grace/settlement path forfeits her and Bob becomes host.
    await env.service.attachSocket(code, alice.id, "sock-alice");
    // Free both turns to rig a clean state where Bob is safe and Alice is current with cards.
    const rigged4 = await rigRoom(env.store, code, env.now(), {
      hands: { [bob.id]: ["red-7-a", "blue-4-a"], [alice.id]: ["red-6-a", "blue-2-a"] },
      discard: ["red-5-a"],
      patch: { currentPlayerId: alice.id, currentColor: "red" },
    });
    const left = await env.service.leave({ code, playerId: alice.id });
    expect(left.closed).toBe(false);
    const bobView = await viewOf(env, code, bob.id);
    expect(bobView.room.hostId).toBe(bob.id);
    expect(bobView.room.youAreHost).toBe(true);
    expect(bobView.room.players.map((p) => p.id)).toEqual([bob.id]);
    const afterLeave = unoOf(bobView);
    // Only Bob remains active, so the round settles in his favour as last player standing.
    expect(afterLeave.phase).toBe("ROUND_COMPLETE");
    expect(afterLeave.roundResult).toMatchObject({ winnerId: bob.id, reason: "last_player", matchComplete: true });
    expect(bobView.room.pause).toMatchObject({ minimumPlayers: 2, readyPlayers: 1 });
    expect(inventoryFromView(afterLeave)).toBe(UNO_DECK_SIZE);
    const leaveEvents = env.audit.recent({ roomCode: code });
    expect(leaveEvents.some((e) => e.type === "forced_fold" && e.handId === rigged4.roundId && e.playerId === alice.id && (e.data as any).gameType === "uno")).toBe(true);
    expect(leaveEvents.some((e) => e.type === "room_left" && e.playerId === alice.id && (e.data as any).newHostId === bob.id)).toBe(true);
    expect(leaveEvents.some((e) => e.type === "hand_complete" && e.handId === rigged4.roundId)).toBe(true);
    const rejoin = await env.service.joinRoom({ code, name: "Cara" });
    expect(rejoin.spectator).toBe(false);
    expect((await viewOf(env, code, bob.id)).room.pause).toBeNull();
  });

  test("reconnect grace expiry forfeits an absent UNO player and settles the round without corrupting state", async () => {
    const env = makeEnv({ reconnectGraceMs: 1000 });
    const { code, members } = await setupUno(env, ["Alice", "Bob"]);
    const [alice, bob] = members as [Member, Member];
    await env.service.startGame({ code, playerId: alice.id });
    await rigRoom(env.store, code, env.now(), {
      hands: { [alice.id]: ["red-6-a", "blue-2-a"], [bob.id]: ["red-7-a", "blue-4-a"] },
      discard: ["red-5-a"],
      patch: { currentPlayerId: alice.id, currentColor: "red" },
    });
    await env.service.attachSocket(code, alice.id, "sock-a");
    await env.service.attachSocket(code, bob.id, "sock-b");
    await env.service.detachSocket("sock-a");
    expect((await viewOf(env, code, bob.id)).room.players.find((p) => p.id === alice.id)!.graceUntil).toBe(env.now() + 1000);
    env.advance(1001);
    await env.service.sweep(env.now());
    const view = await viewOf(env, code, bob.id);
    expect(view.room.players.find((p) => p.id === alice.id)).toMatchObject({ sittingOut: true, connected: false });
    const uno = unoOf(view);
    expect(uno.phase).toBe("ROUND_COMPLETE");
    expect(uno.roundResult).toMatchObject({ winnerId: bob.id, reason: "last_player" });
    expect(inventoryFromView(uno)).toBe(UNO_DECK_SIZE);
    expect(view.room.status).toBe("waiting");
    expect(view.room.pause).toMatchObject({ minimumPlayers: 2, readyPlayers: 1 });
    expect(view.chat.some((message) => message.text.includes("Alice missed their reconnect window") && message.timestamp === env.now())).toBe(true);
    expect(view.room.nextHandAt).toBeNull();
    const events = env.audit.recent({ roomCode: code });
    expect(events.some((e) => e.type === "grace_expired" && e.playerId === alice.id && (e.data as any).gameType === "uno")).toBe(true);
    expect(events.some((e) => e.type === "forced_fold" && e.playerId === alice.id && (e.data as any).reason === "reconnect_grace_expired")).toBe(true);
    expect(events.some((e) => e.type === "hand_complete" && (e.data as any).gameType === "uno")).toBe(true);
    const cara = await env.service.joinRoom({ code, name: "Cara" });
    expect(cara.spectator).toBe(false);
    const recovered = await viewOf(env, code, bob.id);
    expect(recovered.room.pause).toBeNull();
    expect(recovered.room.hostId).toBe(bob.id);
  });
});

/* ------------------------------------------------------------------ */
/* Socket-level concurrency                                            */
/* ------------------------------------------------------------------ */

interface SocketClient {
  socket: Socket;
  emitAck<T = unknown>(event: string, payload?: unknown): Promise<Ack<T>>;
  close(): void;
}

interface SocketHarness {
  app: AppInstance;
  now(): number;
  connect(): Promise<SocketClient>;
  close(): Promise<void>;
}

function socketTestConfig(overrides: Partial<ServerConfig> = {}): ServerConfig {
  return {
    port: 0,
    host: "127.0.0.1",
    databaseUrl: null,
    redisUrl: null,
    reconnectGraceMs: 60_000,
    handDelayMs: 5_000,
    deadlineTickMs: 100,
    roomTtlMs: 600_000,
    auditLogDir: null,
    auditLogRetentionDays: 30,
    clientDistDir: null,
    corsOrigin: "*",
    trustedProxies: [],
    adminToken: null,
    nodeEnv: "test",
    ...overrides,
  };
}

async function startSocketHarness(): Promise<SocketHarness> {
  let current = 1_700_000_000_000;
  const audit = new AuditLogger({ dir: null });
  const app = await createApp({ config: socketTestConfig(), audit, clock: () => current });
  await app.start();
  await new Promise<void>((resolve) => app.httpServer.listen(0, "127.0.0.1", () => resolve()));
  const address = app.httpServer.address();
  if (!address || typeof address === "string") throw new Error("no address");
  const port = address.port;
  const clients: SocketClient[] = [];
  return {
    app,
    now: () => current,
    async connect() {
      const socket = io(`http://127.0.0.1:${port}`, {
        transports: ["websocket"],
        forceNew: true,
        reconnection: false,
      });
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("connect timeout")), 4000);
        socket.once("connect", () => {
          clearTimeout(timer);
          resolve();
        });
        socket.once("connect_error", (err) => {
          clearTimeout(timer);
          reject(err);
        });
      });
      const client: SocketClient = {
        socket,
        emitAck<T = unknown>(event: string, payload: unknown = {}) {
          return new Promise<Ack<T>>((resolve) => {
            const timer = setTimeout(
              () => resolve({ ok: false, error: { code: "TIMEOUT", message: "ack timeout" } } as Ack<T>),
              6000,
            );
            socket.emit(event, payload, (res: Ack<T>) => {
              clearTimeout(timer);
              resolve(res ?? ({ ok: false, error: { code: "NO_ACK", message: "empty ack" } } as Ack<T>));
            });
          });
        },
        close() {
          socket.close();
        },
      };
      clients.push(client);
      return client;
    },
    async close() {
      for (const c of clients) c.close();
      await app.close();
    },
  };
}

function okData<T>(res: Ack<T>): T {
  if (!res.ok || !("data" in res)) throw new Error(`expected ok ack, got ${JSON.stringify(res)}`);
  return res.data;
}

describe("UNO socket concurrency", () => {
  jest.setTimeout(20_000);

  test("near-simultaneous plays from multiple sockets serialize: no double-plays, no turn corruption", async () => {
    const h = await startSocketHarness();
    try {
      const alice = await h.connect();
      const bob = await h.connect();
      const created = okData<CreateRoomResult>(
        await alice.emitAck<CreateRoomResult>("room:create", {
          name: "Alice",
          gameType: "uno",
          settings: { maxPlayers: 2, turnSeconds: 30 },
        }),
      );
      const code = created.code;
      expect(created.room.poker).toBeNull();
      expect(created.room.uno).not.toBeNull();
      expect(created.room.room.gameType).toBe("uno");
      const aliceId = created.playerId;

      // Cipher lookup over the socket transport resolves the room's game type.
      const lookedUp = okData<RoomLookupResult>(await bob.emitAck<RoomLookupResult>("room:lookup", { code: code.toLowerCase() }));
      expect(lookedUp).toEqual({ code, gameType: "uno", status: "waiting" });

      const joined = okData<JoinRoomResult>(await bob.emitAck<JoinRoomResult>("room:join", { code, name: "Bob" }));
      const bobId = joined.playerId;
      const started = okData<RoomView>(await alice.emitAck<RoomView>("game:start", {}));
      const roundId = started.uno!.roundId!;
      expect(started.uno!.players).toHaveLength(2);

      // Rig a deterministic live position: Bob to act with three playable cards.
      await rigRoom(h.app.store as MemoryStateStore, code, h.now(), {
        hands: { [bobId]: ["red-6-a", "red-7-a", "blue-2-a"], [aliceId]: ["red-8-a", "red-9-a", "green-3-a"] },
        discard: ["red-5-a"],
        patch: { currentPlayerId: bobId, currentColor: "red" },
      });

      // 1. Same player fires two different plays at once.
      const [r1, r2] = await Promise.all([
        bob.emitAck<{ accepted: true }>("game:action", { code, action: { roundId, type: "play", cardId: "red-6-a" } }),
        bob.emitAck<{ accepted: true }>("game:action", { code, action: { roundId, type: "play", cardId: "red-7-a" } }),
      ]);
      const okCount = [r1, r2].filter((r) => r.ok).length;
      expect(okCount).toBe(1);
      const failed = [r1, r2].find((r) => !r.ok) as { ok: false; error: { code: string } };
      expect(["NOT_YOUR_TURN", "CARD_NOT_IN_HAND", "ILLEGAL_CARD"]).toContain(failed.error.code);
      let state = (await h.app.store.getRoom(code))!.poker as UnoState;
      expect(state.phase).toBe("AWAITING_PLAY");
      expect(state.actionSeq).toBe(1);
      expect(state.actions.filter((a) => a.type === "play")).toHaveLength(1);
      expect(state.players.find((p) => p.id === bobId)!.hand).toHaveLength(2);
      expect(state.players.find((p) => p.id === aliceId)!.hand).toHaveLength(3);
      expect(state.discard.map((c) => c.id)).toEqual(["red-5-a", state.discard[1]!.id]);
      expect(["red-6-a", "red-7-a"]).toContain(state.discard[1]!.id);
      expect(state.currentPlayerId).toBe(aliceId);
      expect(state.actingPlayerId).toBe(aliceId);
      expect(state.actionDeadline).toBe(h.now() + 30_000);
      expect(state.discard.length + state.deck.length + state.players.reduce((n, p) => n + p.hand.length, 0)).toBe(UNO_DECK_SIZE);
      const acceptedAudit = h.app.audit.recent({ roomCode: code, handId: roundId }).filter((e) => e.type === "action");
      expect(acceptedAudit).toHaveLength(1);
      expect(h.app.audit.recent({ roomCode: code, handId: roundId }).filter((e) => e.type === "action_rejected").length).toBeGreaterThanOrEqual(1);

      // 2. Both sockets fire at once: the legal play is accepted, the out-of-turn/illegal one rejected.
      await rigRoom(h.app.store as MemoryStateStore, code, h.now(), {
        hands: { [aliceId]: ["red-8-a", "red-9-a", "green-3-a"], [bobId]: ["blue-2-a", "blue-3-a", "blue-4-a"] },
        discard: ["red-5-a"],
        patch: { currentPlayerId: aliceId, currentColor: "red" },
      });
      const [aRes, bRes] = await Promise.all([
        alice.emitAck<{ accepted: true }>("game:action", { code, action: { roundId, type: "play", cardId: "red-8-a" } }),
        bob.emitAck<{ accepted: true }>("game:action", { code, action: { roundId, type: "play", cardId: "blue-2-a" } }),
      ]);
      expect(aRes.ok).toBe(true);
      expect(bRes.ok).toBe(false);
      if (!bRes.ok) expect(["NOT_YOUR_TURN", "ILLEGAL_CARD"]).toContain(bRes.error.code);
      state = (await h.app.store.getRoom(code))!.poker as UnoState;
      expect(state.actionSeq).toBe(1);
      expect(state.actions).toHaveLength(1);
      expect(state.actions[0]).toMatchObject({ type: "play", playerId: aliceId, card: { id: "red-8-a" } });
      expect(state.discard).toHaveLength(2);
      expect(state.discard[1]!.id).toBe("red-8-a");
      expect(state.players.find((p) => p.id === aliceId)!.hand.map((c) => c.id)).toEqual(["red-9-a", "green-3-a"]);
      expect(state.players.find((p) => p.id === bobId)!.hand).toHaveLength(3);
      expect(state.currentPlayerId).toBe(bobId);
      expect(state.actingPlayerId).toBe(bobId);
      expect(state.currentColor).toBe("red");
      expect(state.phase).toBe("AWAITING_PLAY");
      // Both clients converge on the same authoritative snapshot.
      const [aliceView, bobView] = await Promise.all([
        h.app.roomService.getRoomView(code, aliceId),
        h.app.roomService.getRoomView(code, bobId),
      ]);
      expect(aliceView?.uno?.roundId).toBe(roundId);
      expect(bobView?.uno?.roundId).toBe(roundId);
      expect(aliceView?.uno?.discardCount).toBe(bobView?.uno?.discardCount);
      expect(aliceView?.uno?.players).toEqual(bobView?.uno?.players);
      expect(aliceView?.uno?.yourHand.map((c) => c.id)).toEqual(["red-9-a", "green-3-a"]);
      expect(bobView?.uno?.yourHand.map((c) => c.id)).toEqual(["blue-2-a", "blue-3-a", "blue-4-a"]);
      // Audited: exactly two accepted actions for the two serialized rounds, no phantom actions.
      expect(h.app.audit.recent({ roomCode: code, handId: roundId }).filter((e) => e.type === "action")).toHaveLength(2);
    } finally {
      await h.close();
    }
  });
});
