import type { GameType, LedgerHand, PublicAction, TableState, WinnerShare } from "@stj/shared";
import type { RoomRuntime } from "../room/types";
import type { AuditEvent } from "../audit";

export interface HandRepository {
  readonly kind: "memory" | "postgres";
  init(): Promise<void>;
  saveRoomSummary(room: RoomRuntime): Promise<void>;
  syncRoomPlayers(room: RoomRuntime): Promise<void>;
  /** `state` is the opaque authoritative game snapshot (poker table, UNO round, …). */
  recordHandStart(room: RoomRuntime, state: unknown): Promise<void>;
  recordHandComplete(room: RoomRuntime, state: unknown): Promise<void>;
  recordAudit(event: AuditEvent): Promise<void>;
  getLedger(roomCode: string): Promise<LedgerHand[]>;
  close(): Promise<void>;
}

export function toPublicActions(state: TableState): PublicAction[] {
  return state.actions.map((a) => ({
    seq: a.seq,
    playerId: a.playerId,
    type: a.type,
    amount: a.amount,
    streetTotal: a.streetTotal,
    street: a.street,
    timestamp: a.timestamp,
  }));
}

export function ledgerFromState(roomCode: string, state: TableState): LedgerHand {
  const winners: WinnerShare[] = state.winners.map((w) => ({ ...w }));
  const game = {
    gameType: "holdem",
    handId: state.handId ?? `${roomCode}-H${state.handNumber}`,
    handNumber: state.handNumber,
    board: state.board.map((c) => ({ ...c })),
    pots: structuredClone(state.pots),
    showdown: state.showdown ? structuredClone(state.showdown) : null,
    actions: structuredClone(state.actions),
  };
  return {
    handId: state.handId ?? `${roomCode}-H${state.handNumber}`,
    roomCode,
    gameType: "holdem",
    handNumber: state.handNumber,
    board: state.board.map((c) => ({ ...c })),
    potTotal: state.pot,
    winners,
    game,
    completedAt: state.completedAt,
    actions: toPublicActions(state),
  };
}

/** Extract the round id from any game's persisted snapshot. */
export function roundIdOf(roomCode: string, state: unknown): string {
  const s = (state ?? {}) as Record<string, unknown>;
  if (typeof s.handId === "string" && s.handId) return s.handId;
  if (typeof s.roundId === "string" && s.roundId) return s.roundId;
  if (typeof s.dealId === "string" && s.dealId) return s.dealId;
  const n = typeof s.handNumber === "number" ? s.handNumber : typeof s.roundNumber === "number" ? s.roundNumber : 0;
  return `${roomCode}-R${String(n).padStart(4, "0")}`;
}

export function roundNumberFor(roomCode: string, state: unknown): number {
  const s = (state ?? {}) as Record<string, unknown>;
  if (typeof s.handNumber === "number") return s.handNumber;
  if (typeof s.roundNumber === "number") return s.roundNumber;
  if (typeof s.dealNumber === "number") return s.dealNumber;
  const match = roundIdOf(roomCode, state).match(/^.*-H(\d+)$/);
  return match ? Number(match[1]) : 0;
}

function isPokerState(state: unknown): state is TableState {
  const s = state as TableState | null;
  return Boolean(s && typeof s === "object" && s.gameType === "holdem" && Array.isArray(s.board) && Array.isArray(s.pots));
}

/** Chip stack for the room_players summary (0 for games without chips). */
export function chipStackFor(state: unknown, playerId: string): number {
  const s = state as { players?: Array<{ id: string; chips?: number; score?: number }> } | null;
  const p = s?.players?.find((x) => x.id === playerId);
  return typeof p?.chips === "number" ? p.chips : 0;
}

export function ledgerFromAnyState(roomCode: string, state: unknown): LedgerHand {
  if (isPokerState(state)) return ledgerFromState(roomCode, state);
  const s = (state ?? {}) as Record<string, any>;
  const gameType = s.gameType as GameType;
  const result = s.roundResult ?? null;
  let winners: WinnerShare[] = Array.isArray(result?.winners)
    ? result.winners.map((w: WinnerShare) => ({ playerId: w.playerId, amount: w.amount ?? 0 }))
    : result?.winnerId
      ? [{ playerId: result.winnerId, amount: result.pointsAwarded ?? 0 }]
      : Array.isArray(result?.dealWinnerIds)
        ? result.dealWinnerIds.map((playerId: string) => ({ playerId, amount: 0 }))
        : Array.isArray(s.winners)
          ? s.winners.map((w: WinnerShare) => ({ ...w }))
          : [];
  if (gameType === "rummy" && typeof s.winnerId === "string") {
    winners = [{ playerId: s.winnerId, amount: 0 }];
  }
  if (gameType === "callbreak" && result) {
    const scoreByPlayer: Record<string, number> = result.dealScores ?? {};
    winners = (Array.isArray(result.dealWinnerIds) ? result.dealWinnerIds : []).map((playerId: string) => ({
      playerId,
      amount: Number(scoreByPlayer[playerId] ?? ((result.dealScoresTenths?.[playerId] ?? 0) / 10)),
    }));
  }
  const actions: PublicAction[] = Array.isArray(s.actions)
    ? s.actions.map((a: Record<string, any>) => ({
        seq: Number(a.seq ?? 0),
        playerId: String(a.playerId ?? ""),
        type: String(a.type ?? "action") as PublicAction["type"],
        amount: Number(a.amount ?? 0),
        streetTotal: Number(a.streetTotal ?? 0),
        street: (a.street ?? a.color ?? null) as PublicAction["street"],
        timestamp: Number(a.timestamp ?? 0),
      }))
    : [];
  return {
    handId: roundIdOf(roomCode, state),
    roomCode,
    gameType,
    handNumber: roundNumberFor(roomCode, state),
    board: [],
    potTotal: typeof result?.totalPot === "number" ? result.totalPot : (result?.pointsAwarded ?? 0),
    winners,
    game: gameType === "rummy"
      ? {
          gameType,
          roundId: s.roundId ?? null,
          roundNumber: s.roundNumber ?? 0,
          variant: s.variant,
          phase: s.phase,
          winnerId: s.winnerId ?? null,
          actionTypes: (Array.isArray(s.actions) ? s.actions : []).map((a: Record<string, unknown>) => ({ seq: a.seq, playerId: a.playerId, type: a.type, timestamp: a.timestamp })),
        }
      : gameType === "callbreak"
        ? {
            gameType,
            ...(result ?? {}),
            actions: structuredClone(s.actions ?? []),
          }
        : gameType === "teen-patti"
          ? {
              gameType,
              ...(result ?? {}),
              showdown: s.showdown ? structuredClone(s.showdown) : null,
              actions: structuredClone(s.actions ?? []),
            }
          : gameType === "uno"
            ? { gameType, ...(result ?? {}), actions: structuredClone(s.actions ?? []) }
            : { gameType, ...(result ?? {}), actions: structuredClone(s.actions ?? []) },
    completedAt: typeof result?.completedAt === "number" ? result.completedAt : typeof s.completedAt === "number" ? s.completedAt : null,
    actions,
  };
}
