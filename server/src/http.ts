import fs from "node:fs";
import path from "node:path";
import { createHash, timingSafeEqual } from "node:crypto";
import cors from "cors";
import express, { type Express } from "express";
import type {
  AdminGameStat,
  AdminLiveRoom,
  AdminStats,
  AdminStatsResponse,
} from "@stj/shared";
import type { ServerConfig } from "./config";
import type { HandRepository } from "./db/repository";
import type { StateStore } from "./infra/stateStore";
import { logger } from "./logger";
import { checkIpLimit, normalizeIp, type RateLimiter } from "./rateLimit";
import { RoomError, type RoomService } from "./room/RoomService";

export interface HttpDeps {
  config: Pick<ServerConfig, "corsOrigin" | "clientDistDir" | "trustedProxies" | "adminToken" | "auditLogRetentionDays" | "roomTtlMs">;
  store: StateStore;
  repo: HandRepository;
  roomService: RoomService;
  rateLimiter: RateLimiter;
  /** Optional fixed start time for deterministic uptime in tests. */
  startedAt?: number;
  /** Optional clock injection so admin cache expiry can be tested deterministically. */
  now?: () => number;
}

/** Coalesce live-room reads across admin tabs/operators for a short window. */
const ADMIN_LIVE_CACHE_MS = 15_000;

function safeTokenEquals(supplied: string, expected: string): boolean {
  const a = createHash("sha256").update(supplied, "utf8").digest();
  const b = createHash("sha256").update(expected, "utf8").digest();
  return timingSafeEqual(a, b);
}

interface LiveRoomsSnapshot {
  liveRooms: AdminLiveRoom[];
  live: AdminStats["live"];
  liveByGame: Map<string, number>;
  complete: boolean;
}

/** Collate live room snapshots without exposing tokens, nicknames, or chat. */
async function collectLiveRooms(store: StateStore): Promise<LiveRoomsSnapshot> {
  let codes: string[] = [];
  let complete = true;
  try {
    codes = await store.listRoomCodes();
  } catch (err) {
    complete = false;
    logger.warn("admin stats: listRoomCodes failed", { error: String(err) });
  }
  const loaded = await Promise.all(
    codes.map(async (code) => {
      try {
        return await store.getRoom(code);
      } catch {
        complete = false;
        return null;
      }
    }),
  );
  const liveRooms: AdminLiveRoom[] = [];
  const liveByGame = new Map<string, number>();
  for (const room of loaded) {
    if (!room || room.closed) continue;
    const players = room.seats.length;
    const spectators = room.spectators.length;
    const connected =
      room.seats.filter((seat) => seat.connected).length +
      room.spectators.filter((spec) => spec.connected).length;
    liveRooms.push({
      code: room.code,
      gameType: room.gameType,
      status: room.status,
      players,
      spectators,
      connected,
      createdAt: room.createdAt,
      lastActivityAt: room.lastActivityAt ?? room.updatedAt,
    });
    liveByGame.set(room.gameType, (liveByGame.get(room.gameType) ?? 0) + 1);
  }
  liveRooms.sort((a, b) => b.lastActivityAt - a.lastActivityAt);
  return {
    liveRooms,
    live: {
      rooms: liveRooms.length,
      players: liveRooms.reduce((sum, room) => sum + room.players, 0),
      spectators: liveRooms.reduce((sum, room) => sum + room.spectators, 0),
      connected: liveRooms.reduce((sum, room) => sum + room.connected, 0),
      inProgress: liveRooms.filter((room) => room.status === "in_progress").length,
    },
    liveByGame,
    complete,
  };
}

export function corsOrigins(value: string): string[] {
  return value.split(",").map((origin) => origin.trim()).filter((origin) => origin.length > 0 && origin !== "*");
}

export function createHttpApp(deps: HttpDeps): Express {
  const { config, store, repo, roomService, rateLimiter } = deps;
  const adminToken = config.adminToken;
  const now = deps.now ?? (() => Date.now());
  const startedAt = deps.startedAt ?? now();
  let liveCache: { at: number; snapshot: LiveRoomsSnapshot } | null = null;
  let liveInFlight: Promise<LiveRoomsSnapshot> | null = null;
  const getLiveRooms = async (at: number): Promise<LiveRoomsSnapshot> => {
    if (liveCache && at - liveCache.at < ADMIN_LIVE_CACHE_MS) return liveCache.snapshot;
    if (liveInFlight) return liveInFlight;
    const request = collectLiveRooms(store);
    liveInFlight = request;
    try {
      const snapshot = await request;
      if (snapshot.complete) liveCache = { at, snapshot };
      return snapshot;
    } finally {
      if (liveInFlight === request) liveInFlight = null;
    }
  };
  const enforce = (action: "lookup" | "ledger") => (req: express.Request, res: express.Response, next: express.NextFunction): void => {
    const result = checkIpLimit(rateLimiter, normalizeIp(req.ip ?? req.socket.remoteAddress), action);
    if (result.allowed) return next();
    res.setHeader("Retry-After", String(Math.max(1, Math.ceil(result.retryAfterMs / 1000))));
    res.status(429).json({ ok: false, error: { code: "RATE_LIMITED", message: "Too many requests — please slow down." } });
  };
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", config.trustedProxies.length ? config.trustedProxies : false);
  const origins = corsOrigins(config.corsOrigin);
  app.use(cors({ origin: origins }));
  const socketSources = origins.flatMap((origin) => {
    try {
      const url = new URL(origin);
      const ws = url.protocol === "https:" ? "wss:" : "ws:";
      return [url.origin, `${ws}//${url.host}`];
    } catch { return []; }
  });
  const csp = [
    "default-src 'self'",
    "base-uri 'self'",
    "object-src 'none'",
    "frame-ancestors 'none'",
    "form-action 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "font-src 'self' data:",
    "media-src 'self'",
    `connect-src 'self' ${socketSources.join(" ")}`,
  ].join("; ");
  app.use((_req, res, next) => {
    res.setHeader("Content-Security-Policy", csp);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
    res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
    // Private staging must stay out of search indexes even if a crawler finds
    // an origin path directly; client HTML also carries a noindex meta tag.
    res.setHeader("X-Robots-Tag", "noindex, nofollow, noarchive");
    next();
  });
  app.use(express.json({ limit: "16kb" }));
  app.use("/api", (_req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    next();
  });

  // Liveness probe: deliberately does not touch the store so health checks
  // (and uptime monitors) cannot burn Redis commands while the server is idle.
  app.get("/api/health", (_req, res) => {
    res.json({
      ok: true,
      service: "st-james-card-room",
      time: Date.now(),
      store: store.kind,
      repository: repo.kind,
      game: roomService.gameType,
    });
  });

  app.get("/api/lookup/:roomCode", enforce("lookup"), async (req, res) => {
    try {
      const room = await roomService.lookupRoom(req.params.roomCode);
      res.json({ ok: true, room });
    } catch (err) {
      const known = err instanceof RoomError;
      res.status(known ? 404 : 500).json({
        ok: false,
        error: {
          code: known ? (err as RoomError).code : "INTERNAL",
          message: err instanceof Error ? err.message : "Could not look up room",
        },
      });
    }
  });

  app.get("/api/ledger/:roomCode", enforce("ledger"), async (req, res) => {
    try {
      const hands = await roomService.getLedger(req.params.roomCode);
      res.json({ ok: true, hands });
    } catch (err) {
      const known = err instanceof RoomError;
      const status = known ? ((err as RoomError).code === "ROOM_NOT_FOUND" ? 404 : 400) : 500;
      res.status(status).json({
        ok: false,
        error: {
          code: known ? (err as RoomError).code : "INTERNAL",
          message: err instanceof Error ? err.message : "Could not load ledger",
        },
      });
    }
  });

  // Private operator dashboard. Disabled unless ADMIN_TOKEN is set; the token
  // is compared in constant time and never logged. Read-only aggregate data.
  app.get("/api/admin/stats", async (req, res) => {
    if (!adminToken) {
      res.status(404).json({ ok: false, error: { code: "NOT_FOUND", message: "API endpoint not found" } });
      return;
    }
    const limit = checkIpLimit(rateLimiter, normalizeIp(req.ip ?? req.socket.remoteAddress), "admin");
    if (!limit.allowed) {
      res.setHeader("Retry-After", String(Math.max(1, Math.ceil(limit.retryAfterMs / 1000))));
      res.status(429).json({ ok: false, error: { code: "RATE_LIMITED", message: "Too many admin requests — please slow down." } });
      return;
    }
    const header = req.headers.authorization ?? "";
    const supplied = header.startsWith("Bearer ") ? header.slice("Bearer ".length).trim() : "";
    if (!supplied || !safeTokenEquals(supplied, adminToken)) {
      res.status(401).json({ ok: false, error: { code: "UNAUTHORIZED", message: "Admin passphrase required." } });
      return;
    }
    try {
      const generatedAt = now();
      await repo.closeStaleRooms(generatedAt - config.roomTtlMs).catch((err) =>
        logger.warn("admin stats: stale room cleanup failed", { error: String(err) }),
      );
      const [repoStats, live] = await Promise.all([
        repo.getStats({ now: generatedAt, days: 14 }),
        getLiveRooms(generatedAt),
      ]);
      const byGame: AdminGameStat[] = repoStats.byGame.map((stat) => ({
        ...stat,
        liveRooms: live.liveByGame.get(stat.gameType) ?? 0,
      }));
      const data: AdminStats = {
        generatedAt,
        uptimeSeconds: Math.max(0, Math.floor((generatedAt - startedAt) / 1000)),
        service: { store: store.kind, repository: repo.kind, game: roomService.gameType },
        auditRetentionDays: config.auditLogRetentionDays,
        totals: repoStats.totals,
        today: repoStats.today,
        live: live.live,
        byGame,
        daily: repoStats.daily,
        liveRooms: live.liveRooms,
        recentRooms: repoStats.recentRooms,
        recentEvents: repoStats.recentEvents,
      };
      const body: AdminStatsResponse = { ok: true, data };
      res.json(body);
    } catch (err) {
      logger.warn("admin stats failed", { error: err instanceof Error ? err.message : String(err) });
      res.status(500).json({ ok: false, error: { code: "INTERNAL", message: "Could not load house statistics." } });
    }
  });

  app.use("/api", (_req, res) => {
    res.status(404).json({ ok: false, error: { code: "NOT_FOUND", message: "API endpoint not found" } });
  });

  // Serve the built client when it exists (production single-origin mode).
  const dist = config.clientDistDir;
  const indexFile = dist ? path.join(dist, "index.html") : null;
  if (dist && indexFile && fs.existsSync(indexFile)) {
    app.use(express.static(dist, { index: false, maxAge: "1h" }));
    app.use((req, res, next) => {
      if (req.method !== "GET" && req.method !== "HEAD") return next();
      if (req.path.startsWith("/api/") || req.path === "/api" || req.path.startsWith("/socket.io")) return next();
      res.setHeader("Cache-Control", "no-cache");
      const spaPaths = new Set([
        "/", "/poker", "/uno", "/rummy", "/teen-patti", "/callbreak", "/admin",
        "/terms", "/privacy", "/contact", "/responsible-play", "/house-rules",
      ]);
      res.status(spaPaths.has(req.path) ? 200 : 404).sendFile(indexFile);
    });
  }

  return app;
}
