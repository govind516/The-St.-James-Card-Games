import { io, type Socket } from "socket.io-client";
import type { Ack, CreateRoomResult, JoinRoomResult, RoomView } from "@stj/shared";
import { createApp, type AppInstance, type AppOptions } from "../src/testing";
import type { ServerConfig } from "../src/config";
import { AuditLogger } from "../src/audit";
import { RateLimiter } from "../src/rateLimit";
import { loadConfig } from "../src/config";

interface Client {
  socket: Socket;
  emitAck<T = unknown>(event: string, payload?: unknown): Promise<Ack<T>>;
  close(): void;
}

interface Harness {
  app: AppInstance;
  port: number;
  now(): number;
  advance(ms: number): void;
  connect(extraHeaders?: Record<string, string>): Promise<Client>;
  close(): Promise<void>;
}

function testConfig(): ServerConfig {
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
  };
}

async function startHarness(overrides: Partial<AppOptions> = {}): Promise<Harness> {
  let current = 1_700_000_000_000;
  const app = await createApp({
    config: testConfig(),
    audit: new AuditLogger({ dir: null }),
    clock: () => current,
    ...overrides,
  });
  await app.start();
  await new Promise<void>((resolve) => app.httpServer.listen(0, "127.0.0.1", () => resolve()));
  const address = app.httpServer.address();
  if (!address || typeof address === "string") throw new Error("no address");
  const port = address.port;
  const sockets: Socket[] = [];
  return {
    app,
    port,
    now: () => current,
    advance: (ms) => {
      current += ms;
    },
    async connect(extraHeaders?: Record<string, string>) {
      const socket = io(`http://127.0.0.1:${port}`, { transports: ["websocket"], forceNew: true, reconnection: false, extraHeaders });
      sockets.push(socket);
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
      return {
        socket,
        close: () => socket.close(),
        emitAck<T = unknown>(event: string, payload?: unknown): Promise<Ack<T>> {
          return new Promise<Ack<T>>((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error(`ack timeout for ${event}`)), 5000);
            socket.emit(event, payload, (res: Ack<T>) => {
              clearTimeout(timer);
              resolve(res);
            });
          });
        },
      };
    },
    async close() {
      for (const s of sockets) s.close();
      await app.close();
    },
  };
}

function expectOk<T>(res: Ack<T>): T {
  if (!res.ok) throw new Error(`Expected ok but got ${res.error.code}: ${res.error.message}`);
  return (res as { ok: true; data: T }).data;
}

function errCode(res: Ack<unknown>): string {
  return res.ok ? "OK" : res.error.code;
}

function expectErr(res: Ack<unknown>, code: string): void {
  expect(res.ok).toBe(false);
  if (!res.ok) expect(res.error.code).toBe(code);
}

async function httpGet(port: number, path: string): Promise<Response> {
  return fetch(`http://127.0.0.1:${port}${path}`);
}

describe("abuse controls (H-02)", () => {
  jest.setTimeout(30_000);

  test("TRUSTED_PROXIES is opt-in and parsed as explicit addresses or CIDRs", () => {
    expect(loadConfig({}).trustedProxies).toEqual([]);
    expect(loadConfig({ TRUSTED_PROXIES: "10.0.0.1, 192.0.2.0/24, ::1 " }).trustedProxies).toEqual([
      "10.0.0.1",
      "192.0.2.0/24",
      "::1",
    ]);
  });

  test("room:create is rate limited per socket and recovers after the window", async () => {
    const h = await startHarness();
    try {
      const c = await h.connect();
      const codes: string[] = [];
      for (let i = 0; i < 7; i++) {
        const ack = await c.emitAck("room:create", { name: `Host${i}`, gameType: "holdem" });
        codes.push(errCode(ack));
        if (ack.ok) await c.emitAck("room:leave", {});
      }
      // 5 room creations per minute per socket; the 6th and 7th are refused.
      expect(codes.slice(0, 5)).toEqual(["OK", "OK", "OK", "OK", "OK"]);
      expect(codes.slice(5)).toEqual(["RATE_LIMITED", "RATE_LIMITED"]);

      h.advance(61_000);
      expect(errCode(await c.emitAck("room:create", { name: "Again", gameType: "holdem" }))).toBe("OK");
    } finally {
      await h.close();
    }
  });

  test("room:create is rate limited per IP across fresh sockets", async () => {
    const h = await startHarness();
    try {
      let created = 0;
      const refused: string[] = [];
      for (let i = 0; i < 25; i++) {
        const c = await h.connect();
        const ack = await c.emitAck("room:create", { name: `H${i}`, gameType: "holdem" });
        if (ack.ok) {
          created++;
          await c.emitAck("room:leave", {});
        } else {
          refused.push(ack.error.code);
        }
        c.close();
      }
      // 20 room creations per minute per IP, even across 25 different sockets.
      expect(created).toBe(20);
      expect(refused).toEqual(Array(5).fill("RATE_LIMITED"));
    } finally {
      await h.close();
    }
  });

  test("room:join is rate limited per socket and per IP", async () => {
    const h = await startHarness();
    try {
      const c1 = await h.connect();
      const first: string[] = [];
      for (let i = 0; i < 13; i++) {
        first.push(errCode(await c1.emitAck("room:join", { code: `AAAA${String(i).padStart(2, "0")}`, name: `J${i}` })));
      }
      // 10 join attempts per minute per socket; unknown codes are still counted.
      expect(first.slice(0, 10)).toEqual(Array(10).fill("ROOM_NOT_FOUND"));
      expect(first.slice(10)).toEqual(["RATE_LIMITED", "RATE_LIMITED", "RATE_LIMITED"]);

      // IP budget is 30 per minute across sockets; c1 used 10, two more sockets use the rest.
      for (let s = 2; s <= 3; s++) {
        const c = await h.connect();
        for (let i = 0; i < 10; i++) {
          expect(errCode(await c.emitAck("room:join", { code: `BBBB${String(s)}${String(i).padStart(1, "0")}`, name: `K${s}${i}` }))).toBe("ROOM_NOT_FOUND");
        }
      }
      const c4 = await h.connect();
      expect(errCode(await c4.emitAck("room:join", { code: "AAAAAA", name: "Blocked" }))).toBe("RATE_LIMITED");
    } finally {
      await h.close();
    }
  });

  test("room:lookup is rate limited per socket", async () => {
    const h = await startHarness();
    try {
      const c = await h.connect();
      const codes: string[] = [];
      for (let i = 0; i < 23; i++) {
        codes.push(errCode(await c.emitAck("room:lookup", { code: `AAAA${String(i).padStart(2, "0")}` })));
      }
      // 20 lookup attempts per minute per socket (the audit burst sent 60 in 9 ms).
      expect(codes.slice(0, 20)).toEqual(Array(20).fill("ROOM_NOT_FOUND"));
      expect(codes.slice(20)).toEqual(["RATE_LIMITED", "RATE_LIMITED", "RATE_LIMITED"]);
    } finally {
      await h.close();
    }
  });

  test("HTTP /api/lookup is rate limited per IP with 429 and Retry-After", async () => {
    const h = await startHarness();
    try {
      const statuses: number[] = [];
      let last: Response | null = null;
      for (let i = 0; i < 33; i++) {
        const res = await httpGet(h.port, `/api/lookup/AAAA${String(i).padStart(2, "0")}`);
        statuses.push(res.status);
        if (res.status === 429) last = res;
      }
      // 30 lookups per minute per IP across HTTP and socket transports share the bucket.
      expect(statuses.slice(0, 30).every((s) => s === 404)).toBe(true);
      expect(statuses.slice(30)).toEqual([429, 429, 429]);
      expect(last).not.toBeNull();
      const body = (await last!.json()) as { ok: boolean; error: { code: string } };
      expect(body.ok).toBe(false);
      expect(body.error.code).toBe("RATE_LIMITED");
      expect(Number(last!.headers.get("retry-after"))).toBeGreaterThanOrEqual(1);

      h.advance(61_000);
      expect((await httpGet(h.port, "/api/lookup/AAAAAA")).status).toBe(404);
    } finally {
      await h.close();
    }
  });

  test("HTTP /api/ledger is rate limited per IP with 429", async () => {
    const h = await startHarness();
    try {
      const statuses: number[] = [];
      let limitedBody: { ok: boolean; error: { code: string } } | null = null;
      for (let i = 0; i < 33; i++) {
        const res = await httpGet(h.port, `/api/ledger/AAAA${String(i).padStart(2, "0")}`);
        statuses.push(res.status);
        if (res.status === 429) limitedBody = (await res.json()) as { ok: boolean; error: { code: string } };
      }
      expect(statuses.slice(0, 30).every((s) => s !== 429)).toBe(true);
      expect(statuses.slice(30)).toEqual([429, 429, 429]);
      expect(limitedBody).toMatchObject({ ok: false, error: { code: "RATE_LIMITED" } });
    } finally {
      await h.close();
    }
  });

  test("room:chat is rate limited per socket and oversized messages are rejected, not truncated", async () => {
    const h = await startHarness();
    try {
      const host = await h.connect();
      const guest = await h.connect();
      const created = expectOk<CreateRoomResult>(await host.emitAck("room:create", { name: "Host", settings: { maxPlayers: 4 } }));
      const code = created.code;
      expectOk(await guest.emitAck("room:join", { code, name: "Guest" }));

      // Chat size cap: 240 characters accepted, 241+ rejected (not silently truncated).
      // Send the invalid ones from a second socket so the host's burst budget stays clean.
      expectErr(await guest.emitAck("room:chat", { code, text: "x".repeat(241) }), "INVALID_MESSAGE");
      expectErr(await guest.emitAck("room:chat", { code, text: "x".repeat(500) }), "INVALID_MESSAGE");
      expectOk(await host.emitAck("room:chat", { code, text: "y".repeat(240) }));

      // 5 messages per 5 s per socket: four more quick ones pass, the sixth is refused.
      for (let i = 0; i < 4; i++) expectOk(await host.emitAck("room:chat", { code, text: `m${i}` }));
      expectErr(await host.emitAck("room:chat", { code, text: "one too many" }), "RATE_LIMITED");

      // Rejected messages were never stored.
      const view = expectOk<RoomView>(await host.emitAck("room:sync", { code }));
      expect(view.chat.filter((m) => m.kind === "chat").map((m) => m.text)).toEqual(["y".repeat(240), "m0", "m1", "m2", "m3"]);

      h.advance(5_000);
      expectOk(await host.emitAck("room:chat", { code, text: "after the window" }));
    } finally {
      await h.close();
    }
  });

  test("room:chat is rate limited per IP across sockets", async () => {
    const h = await startHarness();
    try {
      const sockets: Client[] = [];
      const host = await h.connect();
      sockets.push(host);
      const created = expectOk<CreateRoomResult>(await host.emitAck("room:create", { name: "P0", settings: { maxPlayers: 5 } }));
      const code = created.code;
      for (let i = 1; i < 5; i++) {
        const c = await h.connect();
        sockets.push(c);
        expectOk(await c.emitAck("room:join", { code, name: `P${i}` }));
      }
      // 5 sockets × 4 messages = 20 (IP capacity); each socket stays within its own 5-message bucket.
      for (let round = 0; round < 4; round++) {
        for (let s = 0; s < 5; s++) {
          expectOk(await sockets[s]!.emitAck("room:chat", { code, text: `r${round}s${s}` }));
        }
      }
      // Host still has one token in its own socket bucket, but the IP bucket is empty.
      expectErr(await host.emitAck("room:chat", { code, text: "ip blocked" }), "RATE_LIMITED");
      h.advance(1_000);
      expectOk(await host.emitAck("room:chat", { code, text: "refilled" }));
    } finally {
      await h.close();
    }
  });

  test("game:action is rate limited per socket and per IP", async () => {
    // Per socket: 20 actions processed, the rest refused before reaching the game.
    const h = await startHarness();
    try {
      const a = await h.connect();
      const b = await h.connect();
      const created = expectOk<CreateRoomResult>(await a.emitAck("room:create", { name: "A", settings: { maxPlayers: 2, turnSeconds: 60 } }));
      const code = created.code;
      expectOk(await b.emitAck("room:join", { code, name: "B" }));
      expectOk(await a.emitAck("game:start", { code }));
      const codes: string[] = [];
      for (let i = 0; i < 23; i++) {
        codes.push(errCode(await a.emitAck("game:action", { code, action: { type: "fold", handId: "stale" } })));
      }
      expect(codes.slice(0, 20).every((c) => c !== "RATE_LIMITED" && c !== "OK")).toBe(true);
      expect(codes.slice(20)).toEqual(["RATE_LIMITED", "RATE_LIMITED", "RATE_LIMITED"]);
      // The other player's socket still has its own bucket and IP budget.
      expect(errCode(await b.emitAck("game:action", { code, action: { type: "fold", handId: "stale" } }))).not.toBe("RATE_LIMITED");
      // Refused actions never reached the service: only the 20 processed ones from A are audited.
      const rejected = h.app.audit
        .recent({ roomCode: code })
        .filter((e) => e.type === "action_rejected" && e.playerId === created.playerId);
      expect(rejected).toHaveLength(20);
    } finally {
      await h.close();
    }
  });

  test("game:action is rate limited per IP across sockets (80 per interval)", async () => {
    const h = await startHarness();
    try {
      const sockets: Client[] = [];
      const first = await h.connect();
      sockets.push(first);
      const created = expectOk<CreateRoomResult>(
        await first.emitAck("room:create", { name: "A", settings: { maxPlayers: 5, turnSeconds: 60 } }),
      );
      const code = created.code;
      for (let i = 1; i < 5; i++) {
        const c = await h.connect();
        sockets.push(c);
        expectOk(await c.emitAck("room:join", { code, name: `P${i}` }));
      }
      expectOk(await first.emitAck("game:start", { code }));
      let processed = 0;
      let limited = 0;
      for (const s of sockets) {
        for (let i = 0; i < 20; i++) {
          const c = errCode(await s.emitAck("game:action", { code, action: {} }));
          if (c === "RATE_LIMITED") limited++;
          else processed++;
        }
      }
      expect(processed).toBe(80);
      expect(limited).toBe(20);
    } finally {
      await h.close();
    }
  });

  test("oversized socket payloads are rejected and huge frames drop the connection", async () => {
    const h = await startHarness();
    try {
      const c = await h.connect();
      const created = expectOk<CreateRoomResult>(await c.emitAck("room:create", { name: "Host", settings: { maxPlayers: 2 } }));

      // Above the application cap (4 KB) but below the transport cap: clean error, not processed.
      const big = await c.emitAck("room:chat", { code: created.code, text: "x".repeat(5_000) });
      expectErr(big, "PAYLOAD_TOO_LARGE");
      const view = expectOk<RoomView>(await c.emitAck("room:sync", { code: created.code }));
      expect(view.chat.filter((m) => m.kind === "chat")).toHaveLength(0);

      // Above the Socket.IO transport cap (16 KB): the server closes the connection.
      const victim = await h.connect();
      let acked: Ack<unknown> | null = null;
      const disconnected = new Promise<string>((resolve) => victim.socket.once("disconnect", (reason: string) => resolve(reason)));
      victim.socket.emit("room:create", { name: "z".repeat(20_000), gameType: "holdem" }, (res: Ack<unknown>) => {
        acked = res;
      });
      const reason = await Promise.race([
        disconnected,
        new Promise<string>((resolve) => setTimeout(() => resolve("timeout"), 3000)),
      ]);
      expect(reason).not.toBe("timeout");
      expect(acked).toBeNull();
      expect(victim.socket.connected).toBe(false);
    } finally {
      await h.close();
    }
  });

  test("normal fast play is not throttled: two players chat and play a full hand at speed", async () => {
    const h = await startHarness();
    try {
      const a = await h.connect();
      const b = await h.connect();
      const created = expectOk<CreateRoomResult>(
        await a.emitAck("room:create", { name: "Alice", settings: { maxPlayers: 2, turnSeconds: 60, smallBlind: 5, bigBlind: 10, buyIn: 500 } }),
      );
      const code = created.code;
      const joined = expectOk<JoinRoomResult>(await b.emitAck("room:join", { code, name: "Bob" }));

      // A normal flurry of table chat.
      expectOk(await a.emitAck("room:chat", { code, text: "Good luck" }));
      expectOk(await b.emitAck("room:chat", { code, text: "You too" }));
      expectOk(await a.emitAck("room:chat", { code, text: "Let's play" }));
      expectOk(await b.emitAck("room:chat", { code, text: "Dealing..." }));

      expectOk(await a.emitAck("game:start", { code }));
      const clients = new Map<string, Client>([
        [created.playerId, a],
        [joined.playerId, b],
      ]);
      let final: RoomView | null = null;
      for (let i = 0; i < 60; i++) {
        const view = expectOk<RoomView>(await a.emitAck("room:sync", { code }));
        const poker = view.poker!;
        if (poker.phase === "HAND_COMPLETE") {
          final = view;
          break;
        }
        const actor = clients.get(poker.actingPlayerId!)!;
        const actorView = expectOk<RoomView>(await actor.emitAck("room:sync", { code }));
        const legal = actorView.poker!.legalActions;
        const pick =
          legal.find((x) => x.type === "check") ?? legal.find((x) => x.type === "call") ?? legal.find((x) => x.type === "fold")!;
        const action: { handId: string; type: string; amount?: number } = { handId: poker.handId!, type: pick.type };
        if ("amount" in pick) action.amount = pick.amount as number;
        expectOk(await actor.emitAck("game:action", { code, action }));
      }
      expect(final).not.toBeNull();
      expect(final!.poker!.phase).toBe("HAND_COMPLETE");
      expect(final!.poker!.actions.length).toBeGreaterThan(4);
    } finally {
      await h.close();
    }
  });

  test("HTTP ignores spoofed forwarding headers unless the direct proxy is trusted", async () => {
    const h = await startHarness();
    try {
      const statuses: number[] = [];
      for (let i = 0; i < 32; i++) {
        statuses.push((await fetch(`http://127.0.0.1:${h.port}/api/lookup/AAAAAA`, {
          headers: { "x-forwarded-for": `198.51.100.${i + 1}` },
        })).status);
      }
      expect(statuses.slice(0, 30).every((status) => status === 404)).toBe(true);
      expect(statuses.slice(30)).toEqual([429, 429]);
    } finally {
      await h.close();
    }
  });

  test("Socket.IO ignores spoofed forwarding headers unless the direct proxy is trusted", async () => {
    const h = await startHarness();
    try {
      const codes: string[] = [];
      for (let i = 0; i < 31; i++) {
        const socket = await h.connect({ "x-forwarded-for": `198.51.100.${i + 1}` });
        codes.push(errCode(await socket.emitAck("room:lookup", { code: "AAAAAA" })));
        socket.close();
      }
      expect(codes.slice(0, 30)).toEqual(Array(30).fill("ROOM_NOT_FOUND"));
      expect(codes[30]).toBe("RATE_LIMITED");
    } finally {
      await h.close();
    }
  });

  test("configured proxy forwarding is shared by HTTP and Socket.IO rate buckets", async () => {
    const h = await startHarness({ config: { ...testConfig(), trustedProxies: ["127.0.0.1"] } });
    try {
      const sameIpA = await h.connect({ "x-forwarded-for": "198.51.100.44" });
      const sameIpB = await h.connect({ "x-forwarded-for": "198.51.100.44" });
      const created = expectOk<CreateRoomResult>(await sameIpA.emitAck("room:create", { name: "Proxy host", settings: { maxPlayers: 2 } }));
      expectOk(await sameIpB.emitAck("room:join", { code: created.code, name: "Proxy guest" }));
      await sameIpA.emitAck("room:leave", {});
      await sameIpB.emitAck("room:leave", {});

      // Distinct forwarded clients behind the configured reverse proxy each
      // retain their own lookup bucket instead of all sharing the proxy IP.
      for (let i = 1; i <= 31; i++) {
        const ip = `198.51.100.${i}`;
        const socket = await h.connect({ "x-forwarded-for": ip });
        expect(errCode(await socket.emitAck("room:lookup", { code: "AAAAAA" }))).toBe("ROOM_NOT_FOUND");
        const status = (await fetch(`http://127.0.0.1:${h.port}/api/lookup/AAAAAA`, {
          headers: { "x-forwarded-for": ip },
        })).status;
        expect(status).toBe(404);
        socket.close();
      }

      const shared = await h.connect({ "x-forwarded-for": "198.51.100.200" });
      for (let i = 0; i < 30; i++) {
        expect((await fetch(`http://127.0.0.1:${h.port}/api/lookup/AAAAAA`, {
          headers: { "x-forwarded-for": "198.51.100.200" },
        })).status).toBe(404);
      }
      expect(errCode(await shared.emitAck("room:lookup", { code: "AAAAAA" }))).toBe("RATE_LIMITED");
      shared.close();
    } finally {
      await h.close();
    }
  });

  test("a trusted multi-hop Render + Cloudflare proxy chain resolves the original client IP", async () => {
    const h = await startHarness({
      config: {
        ...testConfig(),
        trustedProxies: ["127.0.0.1", "10.0.0.0/8", "172.64.0.0/13"],
      },
    });
    try {
      const requestFrom = (clientIp: string) =>
        fetch(`http://127.0.0.1:${h.port}/api/lookup/AAAAAA`, {
          // Original client, then Cloudflare edge, then Render's internal proxy hop.
          headers: { "x-forwarded-for": `${clientIp}, 172.71.195.123, 10.226.90.65` },
        }).then((response) => response.status);
      const statuses: number[] = [];
      for (let i = 0; i < 31; i++) statuses.push(await requestFrom("198.51.100.10"));
      expect(statuses.slice(0, 30).every((status) => status === 404)).toBe(true);
      expect(statuses[30]).toBe(429);
      // A second real client behind the same proxy hops keeps its own bucket.
      expect(await requestFrom("198.51.100.11")).toBe(404);
    } finally {
      await h.close();
    }
  });

  test("room:resume and room:sync are bounded while normal reconnects and polling work", async () => {
    const h = await startHarness();
    try {
      const host = await h.connect();
      const created = expectOk<CreateRoomResult>(await host.emitAck("room:create", { name: "Host", settings: { maxPlayers: 2 } }));
      const code = created.code;
      const guest = await h.connect();
      expectOk(await guest.emitAck("room:join", { code, name: "Guest" }));
      const probe = await h.connect();
      const resumeCodes: string[] = [];
      for (let i = 0; i < 10; i++) {
        const res = await probe.emitAck("room:resume", { code, playerToken: "stj2_invalid" });
        resumeCodes.push(errCode(res));
      }
      expect(resumeCodes.slice(0, 8)).toEqual(Array(8).fill("INVALID_TOKEN"));
      expect(resumeCodes.slice(8)).toEqual(["RATE_LIMITED", "RATE_LIMITED"]);

      h.advance(2_000);
      const reconnected = await h.connect();
      expectOk(await reconnected.emitAck("room:resume", { code, playerToken: created.playerToken }));
      const syncCodes: string[] = [];
      for (let i = 0; i < 70; i++) syncCodes.push(errCode(await reconnected.emitAck("room:sync", { code })));
      expect(syncCodes.slice(0, 60).every((c) => c === "OK")).toBe(true);
      expect(syncCodes.slice(60)).toEqual(Array(10).fill("RATE_LIMITED"));
    } finally {
      await h.close();
    }
  });

  test("idle limiter buckets are evicted after the cleanup interval", () => {
    let now = 0;
    const limiter = new RateLimiter(() => now, 10);
    limiter.allow([{ key: "old-a", rule: { capacity: 1, refillPerSecond: 1 } }]);
    limiter.allow([{ key: "old-b", rule: { capacity: 1, refillPerSecond: 1 } }]);
    expect(limiter.size).toBe(2);
    now = 11 * 60_000;
    limiter.allow([{ key: "fresh", rule: { capacity: 1, refillPerSecond: 1 } }]);
    expect(limiter.size).toBe(1);
  });

  test("multiple players behind one IP can play a normal fast game", async () => {
    const h = await startHarness();
    try {
      const players: Client[] = [];
      const host = await h.connect();
      players.push(host);
      const created = expectOk<CreateRoomResult>(await host.emitAck("room:create", { name: "P0", settings: { maxPlayers: 9, turnSeconds: 60 } }));
      for (let i = 1; i < 9; i++) {
        const player = await h.connect();
        players.push(player);
        expectOk(await player.emitAck("room:join", { code: created.code, name: `P${i}` }));
      }
      // Each person shares the same client IP (the test's home/mobile LAN).
      // A burst of normal chat and resync activity must not throttle anyone.
      for (const [index, player] of players.entries()) {
        expectOk(await player.emitAck("room:chat", { code: created.code, text: `hello-${index}` }));
        for (let poll = 0; poll < 8; poll++) expectOk(await player.emitAck("room:sync", { code: created.code }));
      }

      // Share-IP activity must not block ordinary game actions either.
      expectOk(await host.emitAck("game:start", { code: created.code }));
      const connectedIds = new Map<string, Client>([[created.playerId, host]]);
      for (let index = 1; index < players.length; index++) {
        const current = expectOk<RoomView>(await players[index]!.emitAck("room:sync", { code: created.code }));
        connectedIds.set(current.room.yourId, players[index]!);
      }
      expect(connectedIds.size).toBe(9);
      let completed = false;
      for (let step = 0; step < 90; step++) {
        const view = expectOk<RoomView>(await host.emitAck("room:sync", { code: created.code }));
        const poker = view.poker!;
        if (poker.phase === "HAND_COMPLETE") { completed = true; break; }
        const actor = connectedIds.get(poker.actingPlayerId!);
        if (!actor) throw new Error(`Missing player socket for ${poker.actingPlayerId}`);
        const actorView = expectOk<RoomView>(await actor.emitAck("room:sync", { code: created.code }));
        const legal = actorView.poker!.legalActions;
        const picked = legal.find((action) => action.type === "check") ?? legal.find((action) => action.type === "call") ?? legal.find((action) => action.type === "fold");
        if (!picked) throw new Error("No safe poker action was available");
        const action: { handId: string; type: string; amount?: number } = { handId: poker.handId!, type: picked.type };
        if ("amount" in picked) action.amount = picked.amount as number;
        expectOk(await actor.emitAck("game:action", { code: created.code, action }));
      }
      expect(completed).toBe(true);
    } finally {
      await h.close();
    }
  });
});
