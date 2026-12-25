import type { RoomEvent, RoomRuntime } from "../room/types";
import type { StateStore } from "./stateStore";

interface RoomEntry {
  data: string;
  expiresAt: number;
}

/**
 * In-memory StateStore. Snapshots are serialized to JSON on save and parsed
 * on read so callers can never mutate shared state by reference — matching
 * the Redis adapter's semantics.
 */
export class MemoryStateStore implements StateStore {
  readonly kind = "memory" as const;
  private readonly rooms = new Map<string, RoomEntry>();
  private readonly locks = new Map<string, { token: string; expiresAt: number }>();
  private readonly handlers: Array<(event: RoomEvent) => void> = [];

  private prune(now = Date.now()): void {
    for (const [key, entry] of this.rooms) {
      if (entry.expiresAt <= now) this.rooms.delete(key);
    }
    for (const [key, lock] of this.locks) {
      if (lock.expiresAt <= now) this.locks.delete(key);
    }
  }

  async init(): Promise<void> {
    /* nothing to initialise */
  }

  async getRoom(code: string): Promise<RoomRuntime | null> {
    this.prune();
    const entry = this.rooms.get(code);
    if (!entry) return null;
    return JSON.parse(entry.data) as RoomRuntime;
  }

  async saveRoom(room: RoomRuntime, ttlMs: number): Promise<void> {
    this.prune();
    this.rooms.set(room.code, { data: JSON.stringify(room), expiresAt: Date.now() + ttlMs });
  }

  async deleteRoom(code: string): Promise<void> {
    this.rooms.delete(code);
  }

  async listRoomCodes(): Promise<string[]> {
    this.prune();
    return Array.from(this.rooms.keys());
  }

  async acquireLock(key: string, ttlMs: number, token: string): Promise<boolean> {
    this.prune();
    const existing = this.locks.get(key);
    if (existing) return false;
    this.locks.set(key, { token, expiresAt: Date.now() + ttlMs });
    return true;
  }

  async releaseLock(key: string, token: string): Promise<void> {
    const existing = this.locks.get(key);
    if (existing && existing.token === token) this.locks.delete(key);
  }

  async publish(event: RoomEvent): Promise<void> {
    setImmediate(() => {
      for (const handler of this.handlers) {
        try {
          handler(event);
        } catch {
          /* handler errors must not break the publisher */
        }
      }
    });
  }

  async subscribe(handler: (event: RoomEvent) => void): Promise<void> {
    this.handlers.push(handler);
  }

  async close(): Promise<void> {
    this.rooms.clear();
    this.locks.clear();
    this.handlers.length = 0;
  }
}
