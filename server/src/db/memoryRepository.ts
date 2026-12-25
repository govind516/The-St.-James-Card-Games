import type { LedgerHand } from "@stj/shared";
import type { RoomRuntime } from "../room/types";
import type { AuditEvent } from "../audit";
import {
  chipStackFor,
  ledgerFromAnyState,
  roundIdOf,
  roundNumberFor,
  type HandRepository,
} from "./repository";

export class MemoryRepository implements HandRepository {
  readonly kind = "memory" as const;
  private readonly rooms = new Map<string, Record<string, unknown>>();
  private readonly players = new Map<string, Array<Record<string, unknown>>>();
  private readonly hands = new Map<string, Map<string, LedgerHand>>();
  private readonly audits: AuditEvent[] = [];

  async init(): Promise<void> {
    /* nothing to initialise */
  }

  async saveRoomSummary(room: RoomRuntime): Promise<void> {
    this.rooms.set(room.code, {
      code: room.code,
      gameType: room.gameType,
      game_type: room.gameType,
      hostId: room.hostId,
      status: room.status,
      settings: room.settings,
      createdAt: room.createdAt,
      updatedAt: room.updatedAt,
    });
  }

  async syncRoomPlayers(room: RoomRuntime): Promise<void> {
    const players: Array<Record<string, unknown>> = [];
    for (const seat of room.seats) {
      players.push({
        id: seat.id,
        roomCode: room.code,
        gameType: room.gameType,
        name: seat.name,
        seat: seat.seat,
        isHost: seat.isHost,
        chipStack: chipStackFor(room.poker, seat.id),
        isSpectator: false,
        joinedAt: seat.joinedAt,
      });
    }
    for (const spec of room.spectators) {
      players.push({
        id: spec.id,
        roomCode: room.code,
        gameType: room.gameType,
        name: spec.name,
        seat: null,
        isHost: false,
        chipStack: 0,
        isSpectator: true,
        joinedAt: spec.joinedAt,
      });
    }
    this.players.set(room.code, players);
  }

  async recordHandStart(room: RoomRuntime, state: unknown): Promise<void> {
    let byRoom = this.hands.get(room.code);
    if (!byRoom) {
      byRoom = new Map();
      this.hands.set(room.code, byRoom);
    }
    const handId = roundIdOf(room.code, state);
    byRoom.set(handId, {
      handId,
      roomCode: room.code,
      gameType: room.gameType,
      handNumber: roundNumberFor(room.code, state),
      board: [],
      potTotal: 0,
      winners: [],
      game: null,
      completedAt: null,
      actions: [],
    });
  }

  async recordHandComplete(room: RoomRuntime, state: unknown): Promise<void> {
    let byRoom = this.hands.get(room.code);
    if (!byRoom) {
      byRoom = new Map();
      this.hands.set(room.code, byRoom);
    }
    const ledger = ledgerFromAnyState(room.code, state);
    byRoom.set(ledger.handId, ledger);
  }

  async recordAudit(event: AuditEvent): Promise<void> {
    this.audits.push(event);
    if (this.audits.length > 10_000) this.audits.shift();
  }

  async getLedger(roomCode: string): Promise<LedgerHand[]> {
    const byRoom = this.hands.get(roomCode);
    if (!byRoom) return [];
    return Array.from(byRoom.values())
      .filter((h) => h.completedAt !== null)
      .sort((a, b) => a.handNumber - b.handNumber)
      .map((h) => structuredClone(h));
  }

  /** Test helper: inspect persisted summaries. */
  peekRoom(code: string): Record<string, unknown> | undefined {
    return this.rooms.get(code);
  }

  getAudits(): AuditEvent[] {
    return this.audits.slice();
  }

  async close(): Promise<void> {
    /* no connections */
  }
}
