import Redis from "ioredis";
import type { RoomEvent, RoomRuntime } from "../room/types";
import type { StateStore } from "./stateStore";
import { logger } from "../logger";

const KEY_PREFIX = "stj:room:";
const ROOMS_SET = "stj:rooms";
const LOCK_PREFIX = "stj:lock:";
const CHANNEL = "stj:room-events";

const RELEASE_LUA =
  "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end";

function roomKey(code: string): string {
  return `${KEY_PREFIX}${code}`;
}

/**
 * Redis-backed live room store: TTL'd JSON room documents, a set of active
 * room codes (for collision checks / sweeps), SET NX locks for cross-instance
 * serialization, and pub/sub so every server instance re-broadcasts updates.
 */
export class RedisStateStore implements StateStore {
  readonly kind = "redis" as const;
  private client: Redis | null = null;
  private subscriber: Redis | null = null;
  private readonly url: string;

  constructor(url: string) {
    this.url = url;
  }

  async init(): Promise<void> {
    const options = {
      maxRetriesPerRequest: 1,
      connectTimeout: 1500,
      lazyConnect: true,
      enableOfflineQueue: false,
      retryStrategy: (times: number) => (times > 3 ? null : Math.min(times * 200, 1000)),
    };
    const client = new Redis(this.url, options);
    client.on("error", (err) => logger.warn("redis error", { error: String(err) }));
    await client.connect();
    await client.ping();
    this.client = client;
  }

  private requireClient(): Redis {
    if (!this.client) throw new Error("RedisStateStore.init() was not called");
    return this.client;
  }

  async getRoom(code: string): Promise<RoomRuntime | null> {
    const raw = await this.requireClient().get(roomKey(code));
    if (!raw) return null;
    try {
      return JSON.parse(raw) as RoomRuntime;
    } catch {
      return null;
    }
  }

  async saveRoom(room: RoomRuntime, ttlMs: number): Promise<void> {
    const client = this.requireClient();
    const pipeline = client.multi();
    pipeline.set(roomKey(room.code), JSON.stringify(room), "PX", ttlMs);
    pipeline.sadd(ROOMS_SET, room.code);
    await pipeline.exec();
  }

  async deleteRoom(code: string): Promise<void> {
    const client = this.requireClient();
    const pipeline = client.multi();
    pipeline.del(roomKey(code));
    pipeline.srem(ROOMS_SET, code);
    await pipeline.exec();
  }

  async listRoomCodes(): Promise<string[]> {
    const client = this.requireClient();
    const codes = await client.smembers(ROOMS_SET);
    if (codes.length === 0) return [];
    const pipeline = client.pipeline();
    for (const code of codes) pipeline.exists(roomKey(code));
    const results = await pipeline.exec();
    const live: string[] = [];
    const stale: string[] = [];
    codes.forEach((code, i) => {
      const exists = Number(results?.[i]?.[1] ?? 0);
      if (exists) live.push(code);
      else stale.push(code);
    });
    if (stale.length > 0) await client.srem(ROOMS_SET, ...stale);
    return live;
  }

  async acquireLock(key: string, ttlMs: number, token: string): Promise<boolean> {
    const result = await this.requireClient().set(`${LOCK_PREFIX}${key}`, token, "PX", ttlMs, "NX");
    return result === "OK";
  }

  async releaseLock(key: string, token: string): Promise<void> {
    await this.requireClient().eval(RELEASE_LUA, 1, `${LOCK_PREFIX}${key}`, token);
  }

  async publish(event: RoomEvent): Promise<void> {
    await this.requireClient().publish(CHANNEL, JSON.stringify(event));
  }

  async subscribe(handler: (event: RoomEvent) => void): Promise<void> {
    if (!this.subscriber) {
      this.subscriber = this.requireClient().duplicate();
      this.subscriber.on("error", (err) => logger.warn("redis subscriber error", { error: String(err) }));
      await this.subscriber.connect();
    }
    const sub = this.subscriber;
    await sub.subscribe(CHANNEL);
    sub.on("message", (channel, message) => {
      if (channel !== CHANNEL) return;
      try {
        handler(JSON.parse(message) as RoomEvent);
      } catch (err) {
        logger.warn("bad room event", { error: String(err) });
      }
    });
  }

  async close(): Promise<void> {
    try {
      this.subscriber?.disconnect();
    } catch {
      /* ignore */
    }
    try {
      this.client?.disconnect();
    } catch {
      /* ignore */
    }
    this.subscriber = null;
    this.client = null;
  }
}
