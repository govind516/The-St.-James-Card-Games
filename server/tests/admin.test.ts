import type { AdminStatsResponse, GameType, RoomStatus } from "@stj/shared";
import { loadConfig, type ServerConfig } from "../src/config";
import { AuditLogger, MemoryRepository, createApp, type AppInstance, type AuditEvent } from "../src/testing";
import type { RoomRuntime } from "../src/room/types";

const DAY_MS = 24 * 60 * 60 * 1000;
const TOKEN = "steward-test-token-9f3a";

function baseConfig(overrides: Partial<ServerConfig> = {}): ServerConfig {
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

interface Harness {
  app: AppInstance;
  port: number;
  clock: { now(): number; advance(ms: number): void };
  close(): Promise<void>;
}

async function startHarness(
  configOverrides: Partial<ServerConfig> = {},
  options: { repo?: MemoryRepository; startClockAt?: number } = {},
): Promise<Harness> {
  let current = options.startClockAt ?? Date.now();
  const app = await createApp({
    config: baseConfig(configOverrides),
    audit: new AuditLogger({ dir: null }),
    clock: () => current,
    repo: options.repo,
  });
  await app.start();
  await new Promise<void>((resolve) => app.httpServer.listen(0, "127.0.0.1", () => resolve()));
  const address = app.httpServer.address();
  if (!address || typeof address === "string") throw new Error("no address");
  return {
    app,
    port: address.port,
    clock: {
      now: () => current,
      advance(ms) {
        current += ms;
      },
    },
    close: () => app.close(),
  };
}

function seat(id: string, name: string, index: number) {
  return {
    id,
    name,
    seat: index,
    token: `tok-${id}-secret`,
    isHost: index === 0,
    connected: true,
    sittingOut: false,
    joinedAt: 0,
    disconnectedAt: null,
    graceUntil: null,
    socketId: null,
  };
}

function spectator(id: string, name: string) {
  return {
    id,
    name,
    token: `tok-${id}-secret`,
    joinedAt: 0,
    connected: true,
    disconnectedAt: null,
    graceUntil: null,
    socketId: null,
  };
}

function makeRoom(input: {
  code: string;
  gameType: GameType;
  createdAt: number;
  updatedAt: number;
  status?: RoomStatus;
  seats: Array<{ id: string; name: string }>;
  spectators?: Array<{ id: string; name: string }>;
}): RoomRuntime {
  return {
    code: input.code,
    gameType: input.gameType,
    hostId: input.seats[0]?.id ?? "p-none",
    status: input.status ?? "waiting",
    settings: {} as RoomRuntime["settings"],
    createdAt: input.createdAt,
    updatedAt: input.updatedAt,
    version: 1,
    seats: input.seats.map((s, i) => ({ ...seat(s.id, s.name, i), joinedAt: input.createdAt })),
    spectators: (input.spectators ?? []).map((s) => ({ ...spectator(s.id, s.name), joinedAt: input.createdAt })),
    chat: [],
    poker: null,
    nextHandAt: null,
    pendingRemovals: [],
    lastFinalizedHandId: null,
    lastActivityAt: input.updatedAt,
    closed: false,
  };
}

function roundState(input: {
  gameType: GameType;
  roundId: string;
  roundNumber: number;
  completedAt: number;
  totalPot: number;
  actions: Array<{ timestamp: number }>;
}): unknown {
  return {
    gameType: input.gameType,
    roundId: input.roundId,
    roundNumber: input.roundNumber,
    completedAt: input.completedAt,
    actions: input.actions.map((a, i) => ({
      seq: i + 1,
      playerId: "p1",
      type: "play",
      amount: 0,
      streetTotal: 0,
      street: null,
      timestamp: a.timestamp,
    })),
    roundResult: {
      roundId: input.roundId,
      roundNumber: input.roundNumber,
      completedAt: input.completedAt,
      totalPot: input.totalPot,
      winners: [{ playerId: "p1", amount: input.totalPot }],
      winnerId: "p1",
    },
  };
}

let auditSeq = 0;
function makeAudit(input: {
  type: string;
  ts: number;
  roomCode: string | null;
  name?: string;
  gameType?: GameType;
  spectator?: boolean;
  playerId?: string;
}): AuditEvent {
  return {
    id: `audit-test-${++auditSeq}`,
    ts: input.ts,
    iso: new Date(input.ts).toISOString(),
    roomCode: input.roomCode,
    handId: null,
    playerId: input.playerId ?? null,
    type: input.type,
    data:
      input.name !== undefined
        ? { name: input.name, gameType: input.gameType, spectator: input.spectator ?? false }
        : undefined,
  };
}

describe("steward's ledger (admin dashboard)", () => {
  jest.setTimeout(30_000);

  test("ADMIN_TOKEN is trimmed and blank/unset disables the dashboard", () => {
    expect(loadConfig({}).adminToken).toBeNull();
    expect(loadConfig({ ADMIN_TOKEN: "   " }).adminToken).toBeNull();
    expect(loadConfig({ ADMIN_TOKEN: "  ledger-pass  " }).adminToken).toBe("ledger-pass");
  });

  test("MemoryRepository aggregates all-time, today, per-game, daily and recent ledger data", async () => {
    const repo = new MemoryRepository();
    await repo.init();
    const now = Date.UTC(2026, 4, 20, 12, 0, 0);
    const todayMorning = now - 3 * 60 * 60 * 1000;
    const threeDaysAgo = now - 3 * DAY_MS;

    const roomA = makeRoom({
      code: "UNOAAA",
      gameType: "uno",
      createdAt: todayMorning,
      updatedAt: todayMorning + 10 * 60 * 1000,
      status: "in_progress",
      seats: [
        { id: "a1", name: "Alice" },
        { id: "a2", name: "Bob" },
      ],
      spectators: [{ id: "a3", name: "Cara" }],
    });
    const roomB = makeRoom({
      code: "POKBBB",
      gameType: "holdem",
      createdAt: threeDaysAgo,
      updatedAt: threeDaysAgo + 5 * 60 * 1000,
      status: "closed",
      seats: [
        { id: "b1", name: "Eve" },
        { id: "b2", name: "Frank" },
      ],
    });
    const roomC = makeRoom({
      code: "RUMCCC",
      gameType: "rummy",
      createdAt: todayMorning + 2 * 60 * 60 * 1000,
      updatedAt: todayMorning + 2 * 60 * 60 * 1000 + 10 * 60 * 1000,
      status: "waiting",
      seats: [{ id: "c1", name: "Dev" }],
    });
    for (const room of [roomA, roomB, roomC]) {
      await repo.saveRoomSummary(room);
      await repo.syncRoomPlayers(room);
    }

    // Uno: two completed hands today + one still in progress (must not count).
    await repo.recordHandStart(roomA, roundState({ gameType: "uno", roundId: "uno-1", roundNumber: 1, completedAt: now, totalPot: 0, actions: [] }));
    await repo.recordHandComplete(
      roomA,
      roundState({
        gameType: "uno",
        roundId: "uno-1",
        roundNumber: 1,
        completedAt: todayMorning + 5 * 60 * 1000,
        totalPot: 120,
        actions: [{ timestamp: todayMorning + 60_000 }, { timestamp: todayMorning + 120_000 }, { timestamp: todayMorning + 180_000 }],
      }),
    );
    await repo.recordHandComplete(
      roomA,
      roundState({
        gameType: "uno",
        roundId: "uno-2",
        roundNumber: 2,
        completedAt: todayMorning + 7 * 60 * 1000,
        totalPot: 80,
        actions: [{ timestamp: todayMorning + 400_000 }, { timestamp: todayMorning + 420_000 }],
      }),
    );
    await repo.recordHandStart(roomA, roundState({ gameType: "uno", roundId: "uno-3", roundNumber: 3, completedAt: now, totalPot: 0, actions: [] }));

    // Hold'em: one hand three days ago — included in all-time but not today.
    await repo.recordHandComplete(
      roomB,
      roundState({
        gameType: "holdem",
        roundId: "holdem-1",
        roundNumber: 1,
        completedAt: threeDaysAgo + 5 * 60 * 1000,
        totalPot: 300,
        actions: [{ timestamp: threeDaysAgo + 60_000 }, { timestamp: threeDaysAgo + 120_000 }],
      }),
    );

    const events: AuditEvent[] = [
      makeAudit({ type: "room_created", ts: threeDaysAgo, roomCode: roomB.code, name: "Eve", gameType: "holdem" }),
      makeAudit({ type: "room_joined", ts: threeDaysAgo + 60_000, roomCode: roomB.code, name: "Frank", gameType: "holdem" }),
      makeAudit({ type: "room_created", ts: todayMorning, roomCode: roomA.code, name: "Alice", gameType: "uno" }),
      makeAudit({ type: "room_joined", ts: todayMorning + 60_000, roomCode: roomA.code, name: "Bob", gameType: "uno" }),
      makeAudit({ type: "room_joined", ts: todayMorning + 120_000, roomCode: roomA.code, name: "Cara", gameType: "uno", spectator: true }),
      makeAudit({ type: "hand_complete", ts: todayMorning + 5 * 60 * 1000, roomCode: roomA.code, gameType: "uno" }),
      makeAudit({ type: "room_created", ts: todayMorning + 2 * 60 * 60 * 1000, roomCode: roomC.code, name: "Dev", gameType: "rummy" }),
    ];
    for (const event of events) await repo.recordAudit(event);

    const stats = await repo.getStats({ now, days: 14 });

    expect(stats.totals).toEqual({
      rooms: 3,
      handsPlayed: 3,
      actions: 7,
      players: 6,
      auditEvents: 7,
      potTotal: 500,
    });
    expect(stats.today).toEqual({ rooms: 2, hands: 2, actions: 5, players: 4, potTotal: 200 });

    const byGame = new Map(stats.byGame.map((row) => [row.gameType, row]));
    expect(stats.byGame.map((row) => row.gameType)).toEqual(["holdem", "uno", "rummy", "teen-patti", "callbreak"]);
    expect(byGame.get("holdem")).toMatchObject({ rooms: 1, hands: 1, players: 2, potTotal: 300 });
    expect(byGame.get("uno")).toMatchObject({ rooms: 1, hands: 2, players: 3, potTotal: 200 });
    expect(byGame.get("rummy")).toMatchObject({ rooms: 1, hands: 0, players: 1, potTotal: 0 });
    expect(byGame.get("teen-patti")).toMatchObject({ rooms: 0, hands: 0, players: 0, potTotal: 0 });
    expect(byGame.get("callbreak")).toMatchObject({ rooms: 0, hands: 0, players: 0, potTotal: 0 });

    expect(stats.daily).toHaveLength(14);
    expect(stats.daily[0]!.date).toBe("2026-05-07");
    expect(stats.daily[13]!.date).toBe("2026-05-20");
    const daily = new Map(stats.daily.map((point) => [point.date, point]));
    expect(daily.get("2026-05-17")).toEqual({ date: "2026-05-17", rooms: 1, hands: 1 });
    expect(daily.get("2026-05-20")).toEqual({ date: "2026-05-20", rooms: 2, hands: 2 });
    expect(daily.get("2026-05-19")).toEqual({ date: "2026-05-19", rooms: 0, hands: 0 });
    expect(stats.daily.reduce((sum, point) => sum + point.rooms, 0)).toBe(3);
    expect(stats.daily.reduce((sum, point) => sum + point.hands, 0)).toBe(3);

    expect(stats.recentRooms.map((room) => room.code)).toEqual(["RUMCCC", "UNOAAA", "POKBBB"]);
    const recentUno = stats.recentRooms.find((room) => room.code === "UNOAAA")!;
    expect(recentUno).toMatchObject({ gameType: "uno", status: "in_progress", players: 2, hands: 2, createdAt: todayMorning });
    expect(stats.recentRooms.find((room) => room.code === "POKBBB")).toMatchObject({ players: 2, hands: 1, status: "closed" });
    expect(stats.recentRooms.find((room) => room.code === "RUMCCC")).toMatchObject({ players: 1, hands: 0 });

    expect(stats.recentEvents).toHaveLength(7);
    expect(stats.recentEvents[0]).toEqual({ type: "room_created", roomCode: "RUMCCC", createdAt: todayMorning + 2 * 60 * 60 * 1000 });
    expect(stats.recentEvents[1]).toEqual({ type: "hand_complete", roomCode: "UNOAAA", createdAt: todayMorning + 5 * 60 * 1000 });
    expect(stats.recentEvents[6]).toEqual({ type: "room_created", roomCode: "POKBBB", createdAt: threeDaysAgo });

    const week = await repo.getStats({ now, days: 7 });
    expect(week.daily).toHaveLength(7);
    expect(week.daily[6]!.date).toBe("2026-05-20");
    expect(week.daily[0]!.date).toBe("2026-05-14");
  });

  test("GET /api/admin/stats is hidden when ADMIN_TOKEN is unset", async () => {
    const h = await startHarness();
    try {
      const variants: Array<Record<string, string>> = [{}, { Authorization: `Bearer ${TOKEN}` }];
      for (const headers of variants) {
        const res = await fetch(`http://127.0.0.1:${h.port}/api/admin/stats`, { headers });
        expect(res.status).toBe(404);
        expect(res.headers.get("cache-control")).toBe("no-store");
        const body = (await res.json()) as { ok: boolean; error: { code: string } };
        expect(body).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
      }
    } finally {
      await h.close();
    }
  });

  test("GET /api/admin/stats requires the bearer passphrase and never leaks player details", async () => {
    const h = await startHarness({ adminToken: TOKEN });
    try {
      const url = `http://127.0.0.1:${h.port}/api/admin/stats`;

      const missing = await fetch(url);
      expect(missing.status).toBe(401);
      const wrong = await fetch(url, { headers: { Authorization: `Bearer not-the-token` } });
      expect(wrong.status).toBe(401);
      const malformed = await fetch(url, { headers: { Authorization: TOKEN } });
      expect(malformed.status).toBe(401);
      for (const res of [missing, wrong, malformed]) {
        expect(res.headers.get("cache-control")).toBe("no-store");
        const body = (await res.json()) as { ok: boolean; error: { code: string } };
        expect(body).toMatchObject({ ok: false, error: { code: "UNAUTHORIZED" } });
      }

      // Seed real live rooms through the room service so store + repository + audit run end to end.
      const holdem = await h.app.roomService.createRoom({ name: "Alice", gameType: "holdem" });
      await h.app.roomService.joinRoom({ code: holdem.room.code, name: "Bob" });
      const uno = await h.app.roomService.createRoom({ name: "Cara", gameType: "uno" });
      await h.app.roomService.joinRoom({ code: uno.room.code, name: "Dev" });

      const res = await fetch(url, { headers: { Authorization: `Bearer ${TOKEN}` } });
      expect(res.status).toBe(200);
      expect(res.headers.get("cache-control")).toBe("no-store");
      const raw = await res.text();
      const body = JSON.parse(raw) as AdminStatsResponse;
      expect(body.ok).toBe(true);
      const data = body.data;

      expect(data.service).toEqual({ store: "memory", repository: "memory", game: "holdem" });
      expect(data.auditRetentionDays).toBe(30);
      expect(typeof data.generatedAt).toBe("number");
      expect(data.uptimeSeconds).toBeGreaterThanOrEqual(0);
      expect(data.totals).toMatchObject({ rooms: 2, players: 4, handsPlayed: 0 });
      expect(data.today).toMatchObject({ rooms: 2, players: 4 });
      expect(data.live).toEqual({ rooms: 2, players: 4, spectators: 0, connected: 4, inProgress: 0 });
      expect(data.liveRooms).toHaveLength(2);
      expect(data.liveRooms.map((room) => room.code).sort()).toEqual([holdem.room.code, uno.room.code].sort());
      expect(data.liveRooms.find((room) => room.code === holdem.room.code)).toMatchObject({
        gameType: "holdem",
        status: "waiting",
        players: 2,
        spectators: 0,
        connected: 2,
      });

      const byGame = new Map(data.byGame.map((row) => [row.gameType, row]));
      expect(byGame.get("holdem")).toMatchObject({ rooms: 1, liveRooms: 1, players: 2 });
      expect(byGame.get("uno")).toMatchObject({ rooms: 1, liveRooms: 1, players: 2 });
      expect(byGame.get("rummy")).toMatchObject({ rooms: 0, liveRooms: 0 });
      expect(data.recentRooms).toHaveLength(2);
      expect(data.recentEvents.length).toBeGreaterThanOrEqual(4);
      expect(data.recentEvents.some((event) => event.type === "room_created")).toBe(true);
      expect(data.daily).toHaveLength(14);
      expect(data.daily[13]!.rooms).toBe(2);

      // Names, seat tokens and the passphrase must never appear in the payload.
      for (const sensitive of ["Alice", "Bob", "Cara", "Dev", holdem.token, uno.token, TOKEN]) {
        expect(raw).not.toContain(sensitive);
      }
    } finally {
      await h.close();
    }
  });

  test("admin live-table reads are cached briefly, coalesce polls, and are not cached on store failure", async () => {
    const h = await startHarness({ adminToken: TOKEN });
    try {
      const url = `http://127.0.0.1:${h.port}/api/admin/stats`;
      const auth = { Authorization: `Bearer ${TOKEN}` };
      await h.app.roomService.createRoom({ name: "Alice", gameType: "holdem" });
      const listSpy = jest.spyOn(h.app.store, "listRoomCodes");
      const getSpy = jest.spyOn(h.app.store, "getRoom");
      listSpy.mockClear();
      getSpy.mockClear();

      // A failed store read still serves repo stats, but must not poison the cache.
      listSpy.mockRejectedValueOnce(new Error("redis down"));
      const degraded = await fetch(url, { headers: auth });
      expect(degraded.status).toBe(200);
      expect(degraded.headers.get("cache-control")).toBe("no-store");
      const degradedBody = (await degraded.json()) as AdminStatsResponse;
      expect(degradedBody.data.live.rooms).toBe(0);
      expect(listSpy).toHaveBeenCalledTimes(1);
      expect(getSpy).toHaveBeenCalledTimes(0);

      const first = await fetch(url, { headers: auth });
      expect(first.status).toBe(200);
      const firstBody = (await first.json()) as AdminStatsResponse;
      expect(firstBody.data.live.rooms).toBe(1);
      expect(listSpy).toHaveBeenCalledTimes(2);
      expect(getSpy).toHaveBeenCalledTimes(1);

      // Polling again within 15 seconds reuses the live snapshot: zero store reads.
      const second = await fetch(url, { headers: auth });
      expect(second.status).toBe(200);
      const secondBody = (await second.json()) as AdminStatsResponse;
      expect(secondBody.data.live.rooms).toBe(1);
      expect(listSpy).toHaveBeenCalledTimes(2);
      expect(getSpy).toHaveBeenCalledTimes(1);

      h.clock.advance(15_000);
      const third = await fetch(url, { headers: auth });
      expect(third.status).toBe(200);
      expect(listSpy).toHaveBeenCalledTimes(3);
      expect(getSpy).toHaveBeenCalledTimes(2);
    } finally {
      await h.close();
    }
  });

  test("wrong admin passphrases are rate limited per IP and recover after the window", async () => {
    const h = await startHarness({ adminToken: TOKEN });
    try {
      const url = `http://127.0.0.1:${h.port}/api/admin/stats`;
      const attempt = (token: string) => fetch(url, { headers: { Authorization: `Bearer ${token}` } });

      for (let i = 0; i < 15; i++) {
        expect((await attempt("wrong-passphrase")).status).toBe(401);
      }
      const limited = await attempt("wrong-passphrase");
      expect(limited.status).toBe(429);
      expect(Number(limited.headers.get("retry-after"))).toBeGreaterThanOrEqual(1);
      const limitedBody = (await limited.json()) as { ok: boolean; error: { code: string } };
      expect(limitedBody).toMatchObject({ ok: false, error: { code: "RATE_LIMITED" } });

      // Even the correct passphrase is refused while the IP bucket is empty.
      expect((await attempt(TOKEN)).status).toBe(429);

      h.clock.advance(61_000);
      expect((await attempt(TOKEN)).status).toBe(200);
    } finally {
      await h.close();
    }
  });
});
