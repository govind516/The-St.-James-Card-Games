import request from "supertest";
import type { PokerPublicState, UnoState } from "@stj/shared";
import {
  AuditLogger,
  MemoryRepository,
  MemoryStateStore,
  RoomService,
  createAllGameAdapters,
  createApp,
} from "../src/testing";
import type { StateStore } from "../src/infra/stateStore";
import type { RoomEvent, RoomRuntime } from "../src/room/types";
import { loadConfig, type ServerConfig } from "../src/config";

/** Deferred timer queue driven by the same manual clock the service reads. */
class ManualTimers {
  now = 1_700_000_000_000;
  private nextId = 1;
  private readonly tasks = new Map<number, { at: number; cb: () => void }>();

  setTimeout = (cb: () => void, ms: number): unknown => {
    const id = this.nextId++;
    this.tasks.set(id, { at: this.now + Math.max(0, ms), cb });
    return id;
  };

  clearTimeout = (handle: unknown): void => {
    this.tasks.delete(handle as number);
  };

  get pendingCount(): number {
    return this.tasks.size;
  }

  nextDueAt(): number | null {
    let earliest: number | null = null;
    for (const task of this.tasks.values()) {
      if (earliest === null || task.at < earliest) earliest = task.at;
    }
    return earliest;
  }

  async advance(ms: number): Promise<void> {
    this.now += ms;
    await this.flush();
  }

  private async flush(): Promise<void> {
    for (let guard = 0; guard < 200; guard++) {
      await settle();
      let next: [number, { at: number; cb: () => void }] | null = null;
      for (const entry of this.tasks) {
        if (entry[1].at <= this.now && (!next || entry[1].at < next[1].at)) next = entry;
      }
      if (!next) {
        await settle();
        return;
      }
      this.tasks.delete(next[0]);
      next[1].cb();
    }
    throw new Error("manual scheduler did not settle");
  }
}

async function settle(): Promise<void> {
  for (let i = 0; i < 10; i++) await new Promise<void>((resolve) => setImmediate(resolve));
}

/** Counting/fault-injecting wrapper around the in-memory store (never Redis). */
class TestStore implements StateStore {
  readonly kind = "memory" as const;
  counts: Record<string, number> = {};
  failListRoomCodes = 0;
  failGetRoom = 0;
  failSaveRoom = 0;
  failAcquireLock = 0;
  failReleaseLock = 0;
  failPublish = 0;

  constructor(readonly raw: MemoryStateStore) {}

  private hit(name: string): void {
    this.counts[name] = (this.counts[name] ?? 0) + 1;
  }

  reset(): void {
    this.counts = {};
  }

  total(): number {
    return Object.values(this.counts).reduce((sum, n) => sum + n, 0);
  }

  private fail(flag: "failListRoomCodes" | "failGetRoom" | "failSaveRoom" | "failAcquireLock" | "failReleaseLock" | "failPublish"): void {
    if (this[flag] > 0) {
      this[flag] -= 1;
      throw new Error(`redis unavailable (${flag})`);
    }
  }

  async init(): Promise<void> {
    this.hit("init");
    await this.raw.init();
  }

  async getRoom(code: string): Promise<RoomRuntime | null> {
    this.hit("getRoom");
    this.fail("failGetRoom");
    return this.raw.getRoom(code);
  }

  async saveRoom(room: RoomRuntime, ttlMs: number): Promise<void> {
    this.hit("saveRoom");
    this.fail("failSaveRoom");
    await this.raw.saveRoom(room, ttlMs);
  }

  async deleteRoom(code: string): Promise<void> {
    this.hit("deleteRoom");
    await this.raw.deleteRoom(code);
  }

  async listRoomCodes(): Promise<string[]> {
    this.hit("listRoomCodes");
    this.fail("failListRoomCodes");
    return this.raw.listRoomCodes();
  }

  async acquireLock(key: string, ttlMs: number, token: string): Promise<boolean> {
    this.hit("acquireLock");
    this.fail("failAcquireLock");
    return this.raw.acquireLock(key, ttlMs, token);
  }

  async releaseLock(key: string, token: string): Promise<void> {
    this.hit("releaseLock");
    this.fail("failReleaseLock");
    await this.raw.releaseLock(key, token);
  }

  async publish(event: RoomEvent): Promise<void> {
    this.hit("publish");
    this.fail("failPublish");
    await this.raw.publish(event);
  }

  async subscribe(handler: (event: RoomEvent) => void): Promise<void> {
    this.hit("subscribe");
    await this.raw.subscribe(handler);
  }

  async close(): Promise<void> {
    this.hit("close");
    await this.raw.close();
  }
}

interface SchedulerEnv {
  timers: ManualTimers;
  raw: MemoryStateStore;
  store: TestStore;
  repo: MemoryRepository;
  audit: AuditLogger;
  service: RoomService;
}

function makeSchedulerEnv(options: {
  timers?: ManualTimers;
  raw?: MemoryStateStore;
  deadlineTickMs?: number;
  reconnectGraceMs?: number;
  started?: boolean;
} = {}): SchedulerEnv & { start(): Promise<void> } {
  const timers = options.timers ?? new ManualTimers();
  const raw = options.raw ?? new MemoryStateStore();
  const store = new TestStore(raw);
  const repo = new MemoryRepository();
  const audit = new AuditLogger({ dir: null });
  const service = new RoomService({
    store,
    repo,
    audit,
    adapters: createAllGameAdapters(),
    config: {
      reconnectGraceMs: options.reconnectGraceMs ?? 1000,
      handDelayMs: 2000,
      roomTtlMs: 60_000,
      deadlineTickMs: options.deadlineTickMs ?? 50,
    },
    clock: () => timers.now,
    timers,
    log: { debug() {}, info() {}, warn() {}, error() {} },
  });
  return {
    timers,
    raw,
    store,
    repo,
    audit,
    service,
    async start() {
      await service.start();
    },
  };
}

async function setupPoker(
  env: SchedulerEnv,
  names: ["Alice", "Bob"] = ["Alice", "Bob"],
  settings: { maxPlayers?: number; turnSeconds?: number } = {},
) {
  const host = await env.service.createRoom({ name: names[0], settings });
  const code = host.room.code;
  const bob = await env.service.joinRoom({ code, name: names[1] });
  const aliceId = host.playerId;
  const bobId = bob.playerId;
  await env.service.startGame({ code, playerId: aliceId });
  const stored = (await env.raw.getRoom(code))!;
  const poker = stored.poker as PokerPublicState;
  return {
    code,
    aliceId,
    bobId,
    aliceToken: host.token,
    bobToken: bob.token,
    deadline: poker.actionDeadline!,
  };
}

async function setupUno(
  env: SchedulerEnv,
  settings: { maxPlayers?: number; turnSeconds?: number } = {},
) {
  const turnSeconds = settings.turnSeconds ?? 20;
  const host = await env.service.createRoom({
    name: "Alice",
    gameType: "uno",
    settings: { maxPlayers: 2, ...settings, turnSeconds },
  });
  const code = host.room.code;
  const bob = await env.service.joinRoom({ code, name: "Bob" });
  await env.service.startGame({ code, playerId: host.playerId });
  const stored = (await env.raw.getRoom(code))!;
  const uno = stored.poker as UnoState;
  const acting = uno.currentPlayerId!;
  return {
    code,
    aliceId: host.playerId,
    bobId: bob.playerId,
    acting,
    otherId: acting === host.playerId ? bob.playerId : host.playerId,
    turnMs: turnSeconds * 1000,
    deadline: uno.actionDeadline!,
  };
}

function testConfig(overrides: Partial<ServerConfig> = {}): ServerConfig {
  return {
    ...loadConfig({
      NODE_ENV: "test",
      DEADLINE_TICK_MS: "50",
      RECONNECT_GRACE_MS: "60000",
      HAND_DELAY_MS: "5000",
      ROOM_TTL_MS: "600000",
      AUDIT_LOG_DIR: "off",
      CORS_ORIGIN: "*",
    }),
    port: 0,
    host: "127.0.0.1",
    trustedProxies: [],
    clientDistDir: null,
    ...overrides,
  };
}

describe("deadline-driven room scheduler", () => {
  jest.setTimeout(20_000);

  test("stays completely idle (no store reads or timers) for empty and waiting rooms", async () => {
    // A room with everyone connected and no active round has no deadline.
    const env = makeSchedulerEnv();
    await env.service.start();
    const host = await env.service.createRoom({ name: "Alice" });
    await env.service.joinRoom({ code: host.room.code, name: "Bob" });
    env.store.reset();

    await env.timers.advance(60_000);

    expect(env.store.total()).toBe(0);
    expect(env.store.counts).toEqual({});
    expect(env.timers.pendingCount).toBe(0);
    await env.service.stop();
  });

  test("stays quiet with real timers (regression for the 150ms poller)", async () => {
    const raw = new MemoryStateStore();
    const store = new TestStore(raw);
    const service = new RoomService({
      store,
      repo: new MemoryRepository(),
      audit: new AuditLogger({ dir: null }),
      adapters: createAllGameAdapters(),
      config: { reconnectGraceMs: 1000, handDelayMs: 2000, roomTtlMs: 60_000, deadlineTickMs: 10 },
      log: { debug() {}, info() {}, warn() {}, error() {} },
    });
    try {
      await service.start();
      store.reset();
      // Empty server.
      await new Promise((resolve) => setTimeout(resolve, 120));
      expect(store.total()).toBe(0);

      // Idle waiting room (no active round, all connected).
      const host = await service.createRoom({ name: "Alice" });
      await service.joinRoom({ code: host.room.code, name: "Bob" });
      store.reset();
      await new Promise((resolve) => setTimeout(resolve, 120));
      expect(store.total()).toBe(0);
    } finally {
      await service.stop();
    }
  });

  test("fires an expired turn clock automatically and schedules the next deadline without polling", async () => {
    const env = makeSchedulerEnv();
    await env.start();
    const { code, acting, turnMs, deadline } = await setupUno(env);
    expect(env.timers.nextDueAt()).toBe(deadline);

    // Up to one millisecond before the deadline: no store work at all.
    env.store.reset();
    await env.timers.advance(turnMs - 1);
    expect(env.store.total()).toBe(0);
    expect(((await env.raw.getRoom(code))!.poker as UnoState).currentPlayerId).toBe(acting);

    // At the deadline the timeout is applied exactly once and the next turn is scheduled.
    await env.timers.advance(1);
    const afterFirst = ((await env.raw.getRoom(code))!.poker as UnoState);
    expect(afterFirst.phase).not.toBe("HAND_COMPLETE");
    expect(env.audit.recent({ roomCode: code }).filter((e) => e.type === "timeout")).toHaveLength(1);
    const nextDeadline = afterFirst.actionDeadline!;
    expect(nextDeadline).toBe(env.timers.now + turnMs);
    expect(env.timers.nextDueAt()).toBe(nextDeadline);

    // The next turn's deadline fires too.
    await env.timers.advance(turnMs);
    expect(env.audit.recent({ roomCode: code }).filter((e) => e.type === "timeout")).toHaveLength(2);
    expect(((await env.raw.getRoom(code))!.poker as UnoState).actionDeadline).toBe(env.timers.now + turnMs);
    await env.service.stop();
  });

  test("retries a failed scheduled sweep with exponential backoff until the turn advances", async () => {
    const env = makeSchedulerEnv({ deadlineTickMs: 50 });
    await env.start();
    const { code, acting, deadline } = await setupUno(env);

    env.store.failGetRoom = 2;
    env.store.reset();
    await env.timers.advance(deadline - env.timers.now); // first attempt fails
    expect(env.store.counts.getRoom).toBe(1);
    expect(((await env.raw.getRoom(code))!.poker as UnoState).currentPlayerId).toBe(acting);
    expect(env.timers.nextDueAt()).toBe(deadline + 50);

    await env.timers.advance(49);
    expect(env.store.counts.getRoom).toBe(1);
    await env.timers.advance(1); // second attempt fails, backoff doubles
    expect(env.store.counts.getRoom).toBe(2);
    expect(env.timers.nextDueAt()).toBe(env.timers.now + 100);
    expect(env.audit.recent({ roomCode: code }).filter((e) => e.type === "timeout")).toHaveLength(0);

    await env.timers.advance(99);
    expect(env.store.counts.getRoom).toBe(2);
    await env.timers.advance(1); // third attempt succeeds
    expect(((await env.raw.getRoom(code))!.poker as UnoState).actionDeadline).toBe(env.timers.now + 20_000);
    expect(env.audit.recent({ roomCode: code }).filter((e) => e.type === "timeout")).toHaveLength(1);
    await env.service.stop();
  });

  test("retries a busy room lock with backoff instead of hammering Redis", async () => {
    const env = makeSchedulerEnv({ deadlineTickMs: 50 });
    await env.start();
    const { code, acting, deadline } = await setupUno(env);
    const lockKey = `room:${code}`;
    expect(await env.raw.acquireLock(lockKey, 60_000, "other-instance")).toBe(true);

    env.store.reset();
    await env.timers.advance(deadline - env.timers.now); // lock busy: one attempt, then back off
    expect(env.store.counts.acquireLock).toBe(1);
    expect(env.timers.nextDueAt()).toBe(deadline + 50);
    expect(((await env.raw.getRoom(code))!.poker as UnoState).currentPlayerId).toBe(acting);

    await env.timers.advance(50); // still busy: second attempt, then longer backoff
    expect(env.store.counts.acquireLock).toBe(2);
    expect(env.timers.nextDueAt()).toBe(env.timers.now + 100);

    await env.raw.releaseLock(lockKey, "other-instance");
    await env.timers.advance(100); // lock free: timeout applies
    expect(((await env.raw.getRoom(code))!.poker as UnoState).actionDeadline).toBe(env.timers.now + 20_000);
    expect(env.audit.recent({ roomCode: code }).filter((e) => e.type === "timeout")).toHaveLength(1);
    // No busy-loop burst: only one lock attempt per scheduled retry.
    expect(env.store.counts.acquireLock).toBe(3);
    await env.service.stop();
  });

  test("retries when persisting the timed-out room fails", async () => {
    const env = makeSchedulerEnv({ deadlineTickMs: 50 });
    await env.start();
    const { code, deadline } = await setupUno(env);

    env.store.failSaveRoom = 1;
    env.store.reset();
    await env.timers.advance(deadline - env.timers.now);
    expect(env.timers.nextDueAt()).toBe(env.timers.now + 50);
    expect(((await env.raw.getRoom(code))!.poker as UnoState).actionDeadline).toBe(deadline);

    await env.timers.advance(50);
    expect(((await env.raw.getRoom(code))!.poker as UnoState).actionDeadline).toBe(env.timers.now + 20_000);
    expect(env.audit.recent({ roomCode: code }).filter((e) => e.type === "timeout").length).toBeGreaterThanOrEqual(1);
    await env.service.stop();
  });

  test("recovers pending deadlines with a one-time startup scan", async () => {
    const timers = new ManualTimers();
    const raw = new MemoryStateStore();
    const writer = makeSchedulerEnv({ timers, raw, started: false });
    const { code, deadline } = await setupUno(writer);
    expect(writer.timers.pendingCount).toBe(0);

    const reader = makeSchedulerEnv({ timers, raw, deadlineTickMs: 50 });
    await reader.start();
    expect(reader.store.counts.listRoomCodes).toBe(1);
    expect(reader.store.counts.getRoom).toBe(1);
    expect(timers.nextDueAt()).toBe(deadline);

    await timers.advance(deadline - timers.now);
    expect(((await raw.getRoom(code))!.poker as UnoState).actionDeadline).toBe(timers.now + 20_000);
    expect(reader.audit.recent({ roomCode: code }).filter((e) => e.type === "timeout")).toHaveLength(1);
    await reader.service.stop();
  });

  test("retries a failed startup scan with backoff and still recovers deadlines", async () => {
    const timers = new ManualTimers();
    const raw = new MemoryStateStore();
    const writer = makeSchedulerEnv({ timers, raw, started: false });
    const { code, deadline } = await setupUno(writer);

    const reader = makeSchedulerEnv({ timers, raw, deadlineTickMs: 50 });
    reader.store.failListRoomCodes = 1;
    await reader.service.start();
    reader.store.reset();
    expect(timers.nextDueAt()).toBe(timers.now + 50);

    await timers.advance(50); // retry scan succeeds and loads the room deadline
    expect(reader.store.counts.listRoomCodes).toBe(1);
    expect(timers.nextDueAt()).toBe(deadline);

    await timers.advance(deadline - timers.now);
    expect(((await raw.getRoom(code))!.poker as UnoState).actionDeadline).toBe(timers.now + 20_000);
    await reader.service.stop();
  });

  test("scheduler handles reconnect grace for seats and spectators, frees expired seats, and never auto-deals next hand", async () => {
    const env = makeSchedulerEnv({ reconnectGraceMs: 1000 });
    await env.start();
    const { code, aliceId, bobId } = await setupPoker(env, ["Alice", "Bob"], { maxPlayers: 2 });
    const watcher = await env.service.joinRoom({ code, name: "Watcher" });
    expect(watcher.spectator).toBe(true);

    await env.service.attachSocket(code, aliceId, "sock-a");
    await env.service.attachSocket(code, bobId, "sock-b");
    await env.service.attachSocket(code, watcher.playerId, "sock-w");
    await env.service.detachSocket("sock-b");
    await env.service.detachSocket("sock-w");

    const storedAfterDetach = (await env.raw.getRoom(code))!;
    expect(storedAfterDetach.seats.find((s) => s.id === bobId)!.graceUntil).toBe(env.timers.now + 1000);
    expect(storedAfterDetach.spectators.find((s) => s.id === watcher.playerId)!.graceUntil).toBe(env.timers.now + 1000);
    expect(env.timers.nextDueAt()).toBe(env.timers.now + 1000);

    await env.timers.advance(1000);
    const expired = (await env.raw.getRoom(code))!;
    expect(expired.spectators.map((s) => s.name)).toEqual([]);
    expect(expired.seats.find((s) => s.id === bobId)).toMatchObject({ connected: false, sittingOut: true, graceUntil: null });
    expect(expired.poker.phase).toBe("HAND_COMPLETE");
    expect(expired.status).toBe("waiting");
    expect(expired.nextHandAt).toBeNull();
    // Settled hand, no active deadline/grace: scheduler goes quiet.
    expect(env.timers.pendingCount).toBe(0);
    env.store.reset();
    expect(env.store.total()).toBe(0);

    // Even after time passes there is no automatic next hand; the host deals.
    await env.timers.advance(60_000);
    expect((await env.raw.getRoom(code))!.poker.handNumber).toBe(1);
    expect((await env.raw.getRoom(code))!.nextHandAt).toBeNull();
    expect(env.store.total()).toBe(0);
    expect(env.timers.pendingCount).toBe(0);

    // An expired seat can still be reclaimed by a new joiner.
    const cara = await env.service.joinRoom({ code, name: "Cara" });
    expect(cara.spectator).toBe(false);
    const afterJoin = (await env.raw.getRoom(code))!;
    expect(afterJoin.seats.map((s) => s.name).sort()).toEqual(["Alice", "Cara"]);
    expect(afterJoin.chat.some((m) => m.text.includes("Bob's expired seat was released for Cara."))).toBe(true);

    // The host can start the next hand, and the new turn deadline is scheduled.
    await env.service.startGame({ code, playerId: aliceId });
    const nextHand = (await env.raw.getRoom(code))!;
    expect(nextHand.poker.handNumber).toBe(2);
    expect(env.timers.nextDueAt()).toBe(nextHand.poker.actionDeadline);
    await env.service.stop();
  });

  test("GET /api/health never reads the live store", async () => {
    const raw = new MemoryStateStore();
    const store = new TestStore(raw);
    const app = await createApp({
      config: testConfig(),
      store,
      audit: new AuditLogger({ dir: null }),
    });
    try {
      await app.start();
      store.reset();
      for (let i = 0; i < 3; i++) {
        const res = await request(app.app).get("/api/health");
        expect(res.status).toBe(200);
        expect(res.body).toMatchObject({ ok: true, store: "memory", repository: "memory", game: "holdem" });
      }
      expect(store.total()).toBe(0);
      expect(store.counts.listRoomCodes).toBeUndefined();
      expect(store.counts.getRoom).toBeUndefined();
    } finally {
      await app.close();
    }
  });
});
