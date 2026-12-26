import { io, type Socket } from "socket.io-client";
import path from "node:path";
import request from "supertest";
import type {
  Ack,
  JoinRoomResult,
  RoomView,
  CreateRoomResult,
} from "@stj/shared";
import { createApp, type AppInstance, type AppOptions } from "../src/testing";
import type { ServerConfig } from "../src/config";
import { AuditLogger } from "../src/audit";
import { logger } from "../src/logger";

interface Harness {
  app: AppInstance;
  port: number;
  now(): number;
  advance(ms: number): void;
  connect(): Promise<Client>;
  states: RoomView[];
  close(): Promise<void>;
}

interface Client {
  socket: Socket;
  close(): void;
  emitAck<T = unknown>(event: string, payload?: unknown): Promise<Ack<T>>;
}

function testConfig(overrides: Partial<ServerConfig> = {}): ServerConfig {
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
    corsOrigin: "http://localhost:5173,http://127.0.0.1:5173",
    trustedProxies: [],
    nodeEnv: "test",
    ...overrides,
  };
}

async function startHarness(overrides: Partial<AppOptions> = {}): Promise<Harness> {
  let current = 1_700_000_000_000;
  const config = testConfig(overrides.config as Partial<ServerConfig> | undefined);
  const audit = new AuditLogger({ dir: null });
  const app = await createApp({
    config,
    audit,
    clock: () => current,
    ...overrides,
  });
  await app.start();
  await new Promise<void>((resolve) => app.httpServer.listen(0, "127.0.0.1", () => resolve()));
  const address = app.httpServer.address();
  if (!address || typeof address === "string") throw new Error("no address");
  const port = address.port;
  const clients: Socket[] = [];
  const states: RoomView[] = [];
  const harness: Harness = {
    app,
    port,
    now: () => current,
    advance: (ms) => {
      current += ms;
    },
    states,
    async connect() {
      const socket = io(`http://127.0.0.1:${port}`, {
        transports: ["websocket"],
        forceNew: true,
        reconnection: false,
      });
      clients.push(socket);
      socket.on("room:state", (view: RoomView) => {
        states.push(view);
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
      return {
        socket,
        close: () => {
          socket.close();
        },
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
      for (const s of clients) s.close();
      await app.close();
    },
  };
  return harness;
}

function expectOk<T>(res: Ack<T>): T {
  if (!res.ok) throw new Error(`Expected ok ack but got ${res.error.code}: ${res.error.message}`);
  return (res as { ok: true; data: T }).data;
}

function expectErr(res: Ack<unknown>, code: string): void {
  expect(res.ok).toBe(false);
  if (!res.ok) expect(res.error.code).toBe(code);
}

async function sync(client: Client): Promise<RoomView> {
  return expectOk<RoomView>(await client.emitAck("room:sync", {}));
}

function assertNoLeaksOrForeignCards(view: RoomView, viewerId: string): void {
  const serialized = JSON.stringify(view);
  expect(serialized).not.toContain("deckOrder");
  expect(serialized).not.toContain('"deck"');
  expect(serialized).not.toContain("totalCommittedBet");
  if (!view.poker) return;
  for (const p of view.poker.players) {
    if (p.id === viewerId) {
      // Own hand is visible while live or revealed at showdown, unless not dealt (sitting out / spectator).
      if (p.holeCards !== null) expect(p.holeCards).toHaveLength(2);
    } else if (view.poker.phase === "HAND_COMPLETE") {
      // At showdown every non-folded player's cards are public (folded players remain hidden).
      if (p.revealed) expect(p.holeCards).toHaveLength(2);
      else expect(p.holeCards).toBeNull();
    } else {
      expect(p.holeCards).toBeNull();
    }
  }
}

/** Play the hand out over sockets, checking the wire privacy on every snapshot. */
async function playHandOverSockets(
  clients: Map<string, Client>,
  code: string,
  stopAfter?: (view: RoomView) => boolean,
): Promise<RoomView> {
  for (let i = 0; i < 120; i++) {
    const first = clients.values().next().value as Client;
    const anyView = await sync(first);
    if (anyView.poker && anyView.poker.phase === "HAND_COMPLETE") return anyView;
    if (stopAfter?.(anyView)) return anyView;
    const actorId = anyView.poker?.actingPlayerId;
    if (!actorId) throw new Error(`No actor in phase ${anyView.poker?.phase}`);
    const actorClient = clients.get(actorId);
    if (!actorClient) throw new Error(`No socket for actor ${actorId}`);
    const actorView = await sync(actorClient);
    const poker = actorView.poker!;
    const legal = poker.legalActions;
    const pick =
      legal.find((a) => a.type === "check") ??
      legal.find((a) => a.type === "call") ??
      legal.find((a) => a.type === "fold");
    if (!pick) throw new Error(`No legal action for ${actorId}`);
    const action: { handId: string; type: string; amount?: number } = {
      handId: poker.handId!,
      type: pick.type,
    };
    if ("amount" in pick) action.amount = pick.amount;
    const ack = await actorClient.emitAck("game:action", { code, action });
    if (!ack.ok) throw new Error(`action failed: ${ack.error.code} ${ack.error.message}`);
  }
  throw new Error("hand did not finish");
}

describe("socket.io realtime", () => {
  test("production never registers the Rummy known-winner test event, even when its flag is set", async () => {
    const h = await startHarness({
      config: testConfig({ nodeEnv: "production" }),
      env: { NODE_ENV: "production", STJ_ENABLE_TEST_RUMMY_DEAL: "1" },
    });
    try {
      const client = await h.connect();
      const serverSocket = h.app.io.sockets.sockets.get(client.socket.id ?? "");
      expect(serverSocket?.listeners("test:rummy:arrange-known-win")).toHaveLength(0);
      client.close();
    } finally { await h.close(); }
  });

  test("HTTP responses use an explicit CORS allowlist and security headers", async () => {
    const harness = await startHarness({ config: testConfig({ corsOrigin: "https://play.example,https://ops.example" }) });
    try {
      const allowed = await request(harness.app.app).get("/api/health").set("Origin", "https://play.example");
      expect(allowed.headers["access-control-allow-origin"]).toBe("https://play.example");
      expect(allowed.headers["content-security-policy"]).toContain("frame-ancestors 'none'");
      expect(allowed.headers["x-content-type-options"]).toBe("nosniff");
      expect(allowed.headers["referrer-policy"]).toBe("strict-origin-when-cross-origin");
      expect(allowed.headers["x-robots-tag"]).toBe("noindex, nofollow, noarchive");
      const denied = await request(harness.app.app).get("/api/health").set("Origin", "https://other.example");
      expect(denied.headers["access-control-allow-origin"]).toBeUndefined();
      const socket = await request(harness.app.httpServer).options("/socket.io/?EIO=4&transport=polling").set("Origin", "https://play.example").set("Access-Control-Request-Method", "GET");
      expect(socket.headers["access-control-allow-origin"]).toBe("https://play.example");
      const deniedSocket = await request(harness.app.httpServer).options("/socket.io/?EIO=4&transport=polling").set("Origin", "https://other.example").set("Access-Control-Request-Method", "GET");
      expect(deniedSocket.headers["access-control-allow-origin"]).toBeUndefined();
    } finally { await harness.close(); }
  });

  test("join diagnostics record lifecycle stages and durations without tokens, names or chat text", async () => {
    const info = jest.spyOn(logger, "info").mockImplementation(() => undefined);
    const warn = jest.spyOn(logger, "warn").mockImplementation(() => undefined);
    const h = await startHarness();
    try {
      const host = await h.connect();
      const guest = await h.connect();
      const created = expectOk<CreateRoomResult>(await host.emitAck("room:create", { name: "DiagHost" }));
      const guestName = "PrivateGuestName";
      const joined = expectOk<JoinRoomResult>(await guest.emitAck("room:join", { code: created.code, name: guestName }));
      expect(joined.room.room.code).toBe(created.code);
      expectOk(await guest.emitAck("room:chat", { code: created.code, text: "private chat secret" }));
      expectOk(await host.emitAck("game:start", { code: created.code }));
      const stranger = await h.connect();
      expectErr(await stranger.emitAck("room:join", { code: "ZZZZZZ", name: "AnotherGuest" }), "ROOM_NOT_FOUND");
      stranger.close();
      guest.close();
      await new Promise((resolve) => setTimeout(resolve, 50));

      const calls = [...info.mock.calls, ...warn.mock.calls].map(([message, meta]) => ({ message, meta }));
      const messages = calls.map((call) => call.message);
      expect(messages).toEqual(expect.arrayContaining([
        "socket connected",
        "socket join started",
        "socket join completed",
        "socket join failed",
        "socket disconnected",
      ]));
      const completed = calls.find((call) => call.message === "socket join completed")?.meta as Record<string, unknown>;
      expect(completed).toMatchObject({ spectator: false });
      expect(typeof completed.durationMs).toBe("number");
      expect(typeof completed.serviceMs).toBe("number");
      expect(typeof completed.bindMs).toBe("number");
      const failed = calls.find((call) => call.message === "socket join failed")?.meta as Record<string, unknown>;
      expect(failed).toMatchObject({ stage: "join_room", errorCode: "ROOM_NOT_FOUND" });
      expect(typeof failed.durationMs).toBe("number");
      const disconnected = calls.find((call) => call.message === "socket disconnected")?.meta as Record<string, unknown>;
      expect(typeof disconnected.reason).toBe("string");
      expect(typeof disconnected.connectedMs).toBe("number");
      expect(typeof disconnected.inRoom).toBe("boolean");

      const serialized = JSON.stringify(calls);
      for (const secret of [created.playerToken, joined.playerToken, guestName, "AnotherGuest", "private chat secret", "That room does not exist"]) {
        expect(serialized).not.toContain(secret);
      }
      expect(serialized).not.toContain("playerToken");
      expect(serialized).not.toContain("deckOrder");
      expect(serialized).not.toContain("holeCards");
    } finally {
      info.mockRestore();
      warn.mockRestore();
      await h.close();
    }
  });

  test("unknown API paths return a JSON 404 response", async () => {
    const harness = await startHarness();
    try {
      const response = await request(harness.app.app).get("/api/does-not-exist");
      expect(response.status).toBe(404);
      expect(response.body).toEqual({ ok: false, error: { code: "NOT_FOUND", message: "API endpoint not found" } });
    } finally { await harness.close(); }
  });

  test("known client routes serve the app and unknown client paths keep HTTP 404", async () => {
    const harness = await startHarness({ config: testConfig({ clientDistDir: path.resolve("client/dist") }) });
    try {
      expect((await request(harness.app.app).get("/rummy")).status).toBe(200);
      const missing = await request(harness.app.app).get("/some-missing-page");
      expect(missing.status).toBe(404);
      expect(missing.headers["content-type"]).toContain("text/html");
      expect(missing.text).toContain("/assets/");
    } finally { await harness.close(); }
  });

  test("socket payload schemas reject malformed fields and prototype game types", async () => {
    const harness = await startHarness();
    try {
      const client = await harness.connect();
      const invalidName = await client.emitAck<CreateRoomResult>("room:create", { name: ["Ada"], settings: [] });
      expect(invalidName).toMatchObject({ ok: false, error: { code: "INVALID_PAYLOAD" } });
      const invalidGame = await client.emitAck<CreateRoomResult>("room:create", { name: "Ada", gameType: "constructor" });
      expect(invalidGame).toMatchObject({ ok: false, error: { code: "UNSUPPORTED_GAME" } });
      const invalidLookup = await client.emitAck("room:lookup", { code: 123456 });
      expect(invalidLookup).toMatchObject({ ok: false, error: { code: "INVALID_PAYLOAD" } });
      expect(await client.emitAck("room:join", { code: 123456, name: "Bea" })).toMatchObject({ ok: false, error: { code: "INVALID_PAYLOAD" } });
      expect(await client.emitAck("room:resume", { code: "ABC234", playerToken: [] })).toMatchObject({ ok: false, error: { code: "INVALID_PAYLOAD" } });
      const created = await client.emitAck<CreateRoomResult>("room:create", { name: "Ada", gameType: "uno" });
      if (!created.ok) throw new Error("expected valid room setup for payload checks");
      const code = created.data.code;
      expect(await client.emitAck("room:updateSettings", { code, settings: [] })).toMatchObject({ ok: false, error: { code: "INVALID_PAYLOAD" } });
      expect(await client.emitAck("room:kick", { code, playerId: [] })).toMatchObject({ ok: false, error: { code: "INVALID_PAYLOAD" } });
      expect(await client.emitAck("game:start", { code: 123456 })).toMatchObject({ ok: false, error: { code: "INVALID_PAYLOAD" } });
      expect(await client.emitAck("game:action", { code, action: [] })).toMatchObject({ ok: false, error: { code: "INVALID_PAYLOAD" } });
      expect(await client.emitAck("room:chat", { code, text: {} })).toMatchObject({ ok: false, error: { code: "INVALID_PAYLOAD" } });
      expect(await client.emitAck("room:sync", { code: 123456 })).toMatchObject({ ok: false, error: { code: "INVALID_PAYLOAD" } });
      expect(await client.emitAck("room:leave", { code: 123456 })).toMatchObject({ ok: false, error: { code: "INVALID_PAYLOAD" } });
      client.close();
    } finally { await harness.close(); }
  });

  jest.setTimeout(20_000);

  test("create, join, start, personalized broadcasts, full hand, HTTP health + ledger", async () => {
    const h = await startHarness();
    try {
      const alice = await h.connect();
      const bob = await h.connect();
      const cara = await h.connect();

      const created = expectOk<CreateRoomResult>(
        await alice.emitAck("room:create", { name: "Alice", settings: { maxPlayers: 2, buyIn: 500, turnSeconds: 20 } }),
      );
      const code = created.code;
      expect(code).toMatch(/^[A-Z0-9]{6}$/);
      expect(created.room.room.youAreHost).toBe(true);
      expect(created.playerToken.length).toBeGreaterThan(20);

      const joined = expectOk<JoinRoomResult>(
        await bob.emitAck("room:join", { code, name: "Bob" }),
      );
      expect(joined.spectator).toBe(false);
      expect(joined.room.poker!.players).toHaveLength(2);
      // Bob must not learn Alice's token or Alice's hole cards (none dealt yet anyway).
      expect(JSON.stringify(joined.room)).not.toContain(created.playerToken);

      const spectator = expectOk<JoinRoomResult>(
        await cara.emitAck("room:join", { code, name: "Cara" }),
      );
      expect(spectator.spectator).toBe(true);
      expect(spectator.room.room.spectators.map((s) => s.name)).toEqual(["Cara"]);
      expect(spectator.room.poker!.players.map((p) => p.name)).toEqual(["Alice", "Bob"]);

      // Host-only controls from a non-host socket.
      expectErr(await bob.emitAck("room:updateSettings", { code, settings: { maxPlayers: 4 } }), "NOT_HOST");
      expectErr(await bob.emitAck("game:start", { code }), "NOT_HOST");

      // Host raises capacity → Cara is promoted and broadcast to her socket.
      const updated = expectOk<RoomView>(
        await alice.emitAck("room:updateSettings", { code, settings: { maxPlayers: 4 } }),
      );
      expect(updated.room.spectators).toHaveLength(0);
      expect(updated.room.players.map((p) => p.name).sort()).toEqual(["Alice", "Bob", "Cara"]);
      // Give Cara's socket the chance to receive the broadcast, then refresh her session view.
      await new Promise((r) => setTimeout(r, 50));
      const caraView = await sync(cara);
      expect(caraView.room.players.map((p) => p.name).sort()).toEqual(["Alice", "Bob", "Cara"]);
      expect(caraView.room.spectators).toHaveLength(0);
      h.states.length = 0;

      // Extra seated players make a third; start the hand.
      const clients = new Map<string, Client>([
        [created.playerId, alice],
        [joined.playerId, bob],
        [spectator.playerId, cara],
      ]);
      expectOk(await alice.emitAck("game:start", { code }));
      await new Promise((r) => setTimeout(r, 60));

      // Every broadcast snapshot must respect per-viewer hole card privacy.
      expect(h.states.length).toBeGreaterThanOrEqual(3);
      for (const view of h.states) {
        for (const [id, client] of clients) {
          void client;
          assertNoLeaksOrForeignCards(view, view.room.yourId);
          void id;
        }
      }

      const aliceView = await sync(alice);
      const bobView = await sync(bob);
      const caraView2 = await sync(cara);
      expect(aliceView.poker!.phase).toBe("PREFLOP");
      expect(aliceView.poker!.yourCards).toHaveLength(2);
      expect(bobView.poker!.yourCards).toHaveLength(2);
      expect(caraView2.poker!.yourCards).toHaveLength(2);
      // Your own cards differ from everyone else's.
      const allKeys = [aliceView, bobView, caraView2].flatMap((v) =>
        v.poker!.yourCards.map((c) => `${c.rank}${c.suit}`),
      );
      expect(new Set(allKeys).size).toBe(6);

      // Out-of-turn and bogus actions are rejected with structured errors over the wire.
      const actorId = aliceView.poker!.actingPlayerId!;
      const otherClient = actorId === created.playerId ? bob : alice;
      const otherView = actorId === created.playerId ? bobView : aliceView;
      expectErr(
        await otherClient.emitAck("game:action", {
          code,
          action: { handId: actorId ? aliceView.poker!.handId : "x", type: "call" },
        }),
        "NOT_YOUR_TURN",
      );
      const errPayload = await otherClient.emitAck("game:action", { code, action: { handId: "bogus", type: "call" } });
      expect(errPayload.ok).toBe(false);
      expect(otherView.poker!.handId).toBeTruthy();

      // Play to completion.
      const final = await playHandOverSockets(clients, code, undefined);
      expect(final.poker!.phase).toBe("HAND_COMPLETE");
      expect(final.poker!.showdown).not.toBeNull();
      expect(final.poker!.winners.reduce((s, w) => s + w.amount, 0)).toBe(60);
      // At showdown all three players' hands are revealed to everyone.
      for (const client of clients.values()) {
        const v = await sync(client);
        assertNoLeaksOrForeignCards(v, v.room.yourId);
        for (const p of v.poker!.players) {
          expect(p.revealed).toBe(true);
          expect(p.holeCards).toHaveLength(2);
          expect(p.handName).toBeTruthy();
        }
      }

      // On-wire state broadcasts after the last action were also clean.
      for (const view of h.states) assertNoLeaksOrForeignCards(view, view.room.yourId);

      // HTTP: health + ledger.
      const health = await request(h.app.app).get("/api/health");
      expect(health.status).toBe(200);
      expect(health.body).toMatchObject({ ok: true, store: "memory", repository: "memory", game: "holdem" });
      expect(health.body.rooms).toBeGreaterThanOrEqual(1);
      const ledger = await request(h.app.app).get(`/api/ledger/${code.toLowerCase()}`);
      expect(ledger.status).toBe(200);
      expect(ledger.body.ok).toBe(true);
      expect(ledger.body.hands).toHaveLength(1);
      expect(ledger.body.hands[0]).toMatchObject({
        roomCode: code,
        handNumber: 1,
        potTotal: 60,
      });
      expect(ledger.body.hands[0].winners).toEqual(final.poker!.winners);
      expect(ledger.body.hands[0].actions.map((a: { type: string }) => a.type)).toEqual(
        final.poker!.actions.map((a) => a.type),
      );
      // Bad room code for ledger → 400 structured error.
      const badLedger = await request(h.app.app).get("/api/ledger/nope");
      expect(badLedger.status).toBe(404);
      expect(badLedger.body.error.code).toBe("ROOM_NOT_FOUND");
      const unknownRoomLedger = await request(h.app.app).get("/api/ledger/ZZZZZZ");
      expect(unknownRoomLedger.status).toBe(404);
      expect(unknownRoomLedger.body.error.code).toBe("ROOM_NOT_FOUND");

      // Audit trail on the server contains accepted + rejected entries.
      const auditEvents = h.app.audit.recent({ roomCode: code });
      expect(auditEvents.some((e) => e.type === "hand_start")).toBe(true);
      expect(auditEvents.some((e) => e.type === "hand_complete")).toBe(true);
      expect(auditEvents.some((e) => e.type === "action_rejected")).toBe(true);
      expect(auditEvents.some((e) => e.type === "room_created" && e.playerId === created.playerId)).toBe(true);
      expect(auditEvents.filter((e) => e.type === "action" && e.handId === final.poker!.handId).length).toBeGreaterThan(0);

      // Chips conserved across the broadcast state.
      const totalChips = final.poker!.players.reduce((s, p) => s + p.chips, 0);
      expect(totalChips).toBe(1500);
    } finally {
      await h.close();
    }
  });

  test("reconnect with seat token resumes the seat, replaces the old session and handles bad tokens", async () => {
    const h = await startHarness();
    try {
      const host = await h.connect();
      const guest = await h.connect();
      const created = expectOk<CreateRoomResult>(await host.emitAck("room:create", { name: "Alice" }));
      const code = created.code;
      const joined = expectOk<JoinRoomResult>(await guest.emitAck("room:join", { code, name: "Bob" }));
      expectOk(await host.emitAck("game:start", { code }));
      const started = await sync(guest);
      const ownCards = started.poker!.yourCards.map((c) => `${c.rank}${c.suit}`).sort();

      // Old socket drops; seat grace begins.
      const replacedPromise = new Promise<string>((resolve) => guest.socket.once("room:replaced", (p: { code: string }) => resolve(p.code)));
      guest.close();
      await new Promise((r) => setTimeout(r, 80));
      const hostAfterDrop = await sync(host);
      expect(hostAfterDrop.room.players.find((p) => p.id === joined.playerId)).toMatchObject({
        connected: false,
        sittingOut: false,
      });
      expect(hostAfterDrop.room.players.find((p) => p.id === joined.playerId)!.graceUntil).toBe(h.now() + 60_000);

      // Bad token is refused.
      const stranger = await h.connect();
      expectErr(
        await stranger.emitAck("room:resume", { code, playerToken: "totally-wrong" }),
        "INVALID_TOKEN",
      );
      expectErr(await stranger.emitAck("room:resume", { code: "XXXXXX", playerToken: joined.playerToken }), "ROOM_NOT_FOUND");
      // Acting before joining a room is refused.
      expectErr(await stranger.emitAck("room:sync", {}), "NOT_IN_ROOM");

      // Resume with the token restores the same seat and the same hole cards.
      const resumed = expectOk<RoomView>(
        await stranger.emitAck("room:resume", { code, playerToken: joined.playerToken }),
      );
      expect(resumed.room.yourId).toBe(joined.playerId);
      expect(resumed.room.players.find((p) => p.id === joined.playerId)?.connected).toBe(true);
      expect(resumed.poker!.yourCards.map((c) => `${c.rank}${c.suit}`).sort()).toEqual(ownCards);
      expect(resumed.room.spectators).toHaveLength(0);

      // A second live socket with the same token replaces (kicks) the first.
      const dupe = await h.connect();
      const replacedEvent = new Promise<string>((resolve) => stranger.socket.once("room:replaced", (p: { code: string }) => resolve(p.code)));
      const dupeResumed = expectOk<RoomView>(
        await dupe.emitAck("room:resume", { code, playerToken: joined.playerToken }),
      );
      expect(dupeResumed.room.yourId).toBe(joined.playerId);
      expect(await replacedEvent).toBe(code);
      await new Promise((r) => setTimeout(r, 60));
      // The original host's previous socket was never replaced; host remains connected.
      const stillHost = await sync(host);
      expect(stillHost.room.players.find((p) => p.id === created.playerId)?.connected).toBe(true);
      expect(host.socket.connected).toBe(true);
      void replacedPromise;

      // New socket can act as Bob when it is his turn.
      const view = await sync(dupe);
      const actorId = view.poker!.actingPlayerId!;
      const actorClient = actorId === created.playerId ? host : dupe;
      const legal = (await sync(actorClient)).poker!.legalActions;
      const pick = legal[0]!;
      const action: { handId: string; type: string; amount?: number } = {
        handId: view.poker!.handId!,
        type: pick.type,
      };
      if ("amount" in pick) action.amount = pick.amount;
      expectOk(await actorClient.emitAck("game:action", { code, action }));
      const next = await sync(dupe);
      expect(next.poker!.actions.length).toBe(view.poker!.actions.length + 1);
    } finally {
      await h.close();
    }
  });

  test("host kick, leave and room close notifications over sockets", async () => {
    const h = await startHarness();
    try {
      const alice = await h.connect();
      const bob = await h.connect();
      const cara = await h.connect();
      const created = expectOk<CreateRoomResult>(await alice.emitAck("room:create", { name: "Alice" }));
      const code = created.code;
      const joinedBob = expectOk<JoinRoomResult>(await bob.emitAck("room:join", { code, name: "Bob" }));
      const joinedCara = expectOk<JoinRoomResult>(await cara.emitAck("room:join", { code, name: "Cara" }));

      // Duplicate nickname is rejected over the wire.
      const dupe = await h.connect();
      expectErr(await dupe.emitAck("room:join", { code, name: "alice" }), "NAME_TAKEN");
      // Joining while already in a room is rejected.
      expectErr(await bob.emitAck("room:join", { code, name: "Bob2" }), "ALREADY_IN_ROOM");

      // Kick Cara: her socket gets room:kicked and loses room access.
      const kicked = new Promise<string>((resolve) => cara.socket.once("room:kicked", (p: { code: string }) => resolve(p.code)));
      expectOk(await alice.emitAck("room:kick", { code, playerId: joinedCara.playerId }));
      expect(await kicked).toBe(code);
      expectErr(await cara.emitAck("room:sync", {}), "NOT_IN_ROOM");
      await expect(h.app.roomService.getRoomView(code, joinedCara.playerId)).resolves.toBeNull();

      // Bob leaves voluntarily.
      expectOk(await bob.emitAck("room:leave", {}));
      expectErr(await bob.emitAck("room:sync", {}), "NOT_IN_ROOM");

      // Host leaves as the last player: room closes, socket is told.
      const closed = new Promise<string>((resolve) => alice.socket.once("room:closed", (p: { code: string }) => resolve(p.code)));
      const leaveRes = expectOk<{ closed: boolean }>(await alice.emitAck("room:leave", {}));
      expect(leaveRes.closed).toBe(true);
      expect(await closed).toBe(code);
      await expect(h.app.store.getRoom(code)).resolves.toBeNull();
      void joinedBob;
    } finally {
      await h.close();
    }
  });

  test("simultaneous conflicting and duplicate actions: serialized, exactly one wins, rejection audited", async () => {
    const h = await startHarness();
    try {
      const sockets: Client[] = [];
      const created = expectOk<CreateRoomResult>(await (async () => {
        const c = await h.connect();
        sockets.push(c);
        return c.emitAck<CreateRoomResult>("room:create", { name: "P1", settings: { turnSeconds: 30 } });
      })());
      const code = created.code;
      const ids = [created.playerId];
      for (const name of ["P2", "P3"]) {
        const c = await h.connect();
        sockets.push(c);
        const joined = expectOk<JoinRoomResult>(await c.emitAck("room:join", { code, name }));
        ids.push(joined.playerId);
      }
      const [c1, c2, c3] = sockets as [Client, Client, Client];
      const clients = new Map<string, Client>([
        [ids[0]!, c1],
        [ids[1]!, c2],
        [ids[2]!, c3],
      ]);
      expectOk(await c1.emitAck("game:start", { code }));
      const view = await sync(c1);
      const handId = view.poker!.handId!;
      const actorId = view.poker!.actingPlayerId!;
      expect(actorId).toBe(ids[0]);
      expect(view.poker!.legalActions.map((a) => a.type)).toContain("call");

      // Actor submits call twice concurrently; a third player submits out of turn at the same moment.
      const [r1, r2, r3] = await Promise.all([
        c1.emitAck("game:action", { code, action: { handId, type: "call" } }),
        c1.emitAck("game:action", { code, action: { handId, type: "call" } }),
        c3.emitAck("game:action", { code, action: { handId, type: "fold" } }),
      ]);
      const oks = [r1, r2, r3].filter((r) => r.ok);
      expect(oks).toHaveLength(1);
      // Exactly one call went through; the other two are rejected and did not mutate state.
      const after = await sync(c1);
      expect(after.poker!.actions).toHaveLength(1);
      expect(after.poker!.actions[0]).toMatchObject({ playerId: actorId, type: "call" });
      expect(after.poker!.pot).toBe(50);
      expect(after.poker!.actingPlayerId).toBe(ids[1]);
      const rejected = h.app.audit
        .recent({ roomCode: code, handId })
        .filter((e) => e.type === "action_rejected");
      expect(rejected).toHaveLength(2);
      expect(rejected.map((e) => (e.data as { code: string }).code).sort()).toEqual(["NOT_YOUR_TURN", "NOT_YOUR_TURN"]);

      // A stale handId from the now-acting player is rejected and changes nothing.
      expectErr(await c2.emitAck("game:action", { code, action: { handId: "OLD-HAND", type: "call" } }), "STALE_HAND");
      expect((await sync(c1)).poker!.actions).toHaveLength(1);

      // Play the rest of the hand concurrently-safe to finish.
      const final = await playHandOverSockets(clients, code);
      expect(final.poker!.phase).toBe("HAND_COMPLETE");
      const acceptedActions = h.app.audit
        .recent({ roomCode: code, handId })
        .filter((e) => e.type === "action");
      expect(acceptedActions).toHaveLength(final.poker!.actions.length);
    } finally {
      await h.close();
    }
  });
});
