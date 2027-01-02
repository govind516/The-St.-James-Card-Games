import http from "node:http";
import type { Express } from "express";
import type { GameType } from "@stj/shared";
import { Server as SocketIOServer } from "socket.io";
import { AuditLogger, type AuditEvent } from "./audit";
import { createClientIpResolver } from "./clientIp";
import { loadConfig, type ServerConfig } from "./config";
import { MemoryRepository } from "./db/memoryRepository";
import { PgRepository } from "./db/pgRepository";
import type { HandRepository } from "./db/repository";
import { createAllGameAdapters, type GameAdapter } from "./game";
import { corsOrigins, createHttpApp } from "./http";
import { MemoryStateStore } from "./infra/memoryStateStore";
import { RedisStateStore } from "./infra/redisStateStore";
import type { StateStore } from "./infra/stateStore";
import { logger } from "./logger";
import { MAX_SOCKET_FRAME_BYTES, RateLimiter } from "./rateLimit";
import { attachRealtime } from "./realtime";
import { RoomService } from "./room/RoomService";
import { rummyTestDealEnabled } from "./testHooks";

export interface AppOptions {
  config?: ServerConfig;
  env?: NodeJS.ProcessEnv;
  store?: StateStore;
  repo?: HandRepository;
  audit?: AuditLogger;
  clock?: () => number;
  instanceId?: string;
  /** Start the deadline sweeper interval automatically (default true via start()). */
  silent?: boolean;
  /** Override individual game adapters (deterministic simulations and tests). */
  adapters?: Partial<Record<GameType, GameAdapter>>;
}

export interface AppInstance {
  config: ServerConfig;
  app: Express;
  httpServer: http.Server;
  io: SocketIOServer;
  roomService: RoomService;
  store: StateStore;
  repo: HandRepository;
  audit: AuditLogger;
  rateLimiter: RateLimiter;
  start(): Promise<void>;
  close(): Promise<void>;
}

/**
 * Compose infrastructure + game + room service + transports. Real Redis and
 * PostgreSQL are used when configured and reachable; otherwise the server
 * falls back to the in-memory adapters so local dev never needs Docker.
 * Tests can inject their own store/repo/audit/clock.
 */
export async function createApp(options: AppOptions = {}): Promise<AppInstance> {
  const config = options.config ?? loadConfig(options.env ?? process.env);

  let store = options.store;
  if (!store) {
    if (config.redisUrl) {
      const redis = new RedisStateStore(config.redisUrl);
      try {
        await redis.init();
        store = redis;
        logger.info("state store: redis");
      } catch (err) {
        logger.warn("Redis unavailable — falling back to in-memory room store", { error: String(err) });
        await redis.close().catch(() => undefined);
        if (config.nodeEnv === "production" && config.redisUrl) {
          logger.error("Fatal: Redis unreachable in production — set REDIS_URL to a reachable instance or run without it");
          process.exit(1);
        }
      }
    }
    if (!store) {
      const memory = new MemoryStateStore();
      await memory.init();
      store = memory;
    }
  }

  let repo = options.repo;
  if (!repo) {
    if (config.databaseUrl) {
      const pg = new PgRepository(config.databaseUrl, config.auditLogRetentionDays);
      try {
        await pg.init();
        repo = pg;
        logger.info("repository: postgres");
      } catch (err) {
        logger.warn("PostgreSQL unavailable — falling back to in-memory repository", { error: String(err) });
        await pg.close().catch(() => undefined);
        if (config.nodeEnv === "production" && config.databaseUrl) {
          logger.error("Fatal: PostgreSQL unreachable in production — set DATABASE_URL to a reachable instance or run without it");
          process.exit(1);
        }
      }
    }
    if (!repo) {
      const memory = new MemoryRepository();
      await memory.init();
      repo = memory;
    }
  }

  await repo.closeStaleRooms(Date.now() - config.roomTtlMs).catch((err) =>
    logger.warn("stale room cleanup failed", { error: String(err) }),
  );

  const audit = options.audit ?? new AuditLogger({ dir: config.auditLogDir, retentionDays: config.auditLogRetentionDays });
  const stateStore = store;
  const handRepo = repo;
  audit.addSink((event: AuditEvent) => {
    void handRepo.recordAudit(event).catch((err) =>
      logger.warn("audit persist failed", { error: String(err), type: event.type }),
    );
  });

  const adapters = { ...createAllGameAdapters(), ...(options.adapters ?? {}) };
  const appEnv = options.env ?? process.env;
  const allowRummyTestDeal = rummyTestDealEnabled(config.nodeEnv, appEnv);
  const roomService = new RoomService({
    store: stateStore,
    repo: handRepo,
    audit,
    adapters,
    config,
    clock: options.clock,
    instanceId: options.instanceId,
    testRummyDealEnabled: allowRummyTestDeal,
  });

  const clock = options.clock ?? (() => Date.now());
  const rateLimiter = new RateLimiter(clock);
  const app = createHttpApp({ config, store: stateStore, repo: handRepo, roomService, rateLimiter, now: clock });
  const httpServer = http.createServer(app);
  const io = new SocketIOServer(httpServer, {
    cors: { origin: corsOrigins(config.corsOrigin) },
    serveClient: false,
    pingInterval: 10_000,
    pingTimeout: 8_000,
    maxHttpBufferSize: MAX_SOCKET_FRAME_BYTES,
  });
  attachRealtime(io, roomService, rateLimiter, createClientIpResolver(config.trustedProxies), allowRummyTestDeal);

  let started = false;
  let closed = false;
  return {
    config,
    app,
    httpServer,
    io,
    roomService,
    store: stateStore,
    repo: handRepo,
    audit,
    rateLimiter,
    async start() {
      if (started) return;
      started = true;
      await roomService.start();
    },
    async close() {
      if (closed) return;
      closed = true;
      await roomService.stop();
      await new Promise<void>((resolve) => {
        io.close(() => resolve());
      });
      if (httpServer.listening) {
        await new Promise<void>((resolve) => {
          httpServer.close(() => resolve());
        });
      }
      await Promise.allSettled([stateStore.close(), handRepo.close(), audit.close()]);
    },
  };
}
