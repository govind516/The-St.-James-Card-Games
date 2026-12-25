import type { RoomEvent, RoomRuntime } from "../room/types";

/**
 * Live room storage + coordination. Redis is the production adapter; the
 * memory adapter keeps local dev and tests dependency-free with identical
 * semantics (JSON snapshots, TTL'd rooms, NX locks, pub/sub).
 */
export interface StateStore {
  readonly kind: "memory" | "redis";
  init(): Promise<void>;
  getRoom(code: string): Promise<RoomRuntime | null>;
  saveRoom(room: RoomRuntime, ttlMs: number): Promise<void>;
  deleteRoom(code: string): Promise<void>;
  listRoomCodes(): Promise<string[]>;
  /** Returns true when the lock was acquired. */
  acquireLock(key: string, ttlMs: number, token: string): Promise<boolean>;
  releaseLock(key: string, token: string): Promise<void>;
  publish(event: RoomEvent): Promise<void>;
  subscribe(handler: (event: RoomEvent) => void): Promise<void>;
  close(): Promise<void>;
}
