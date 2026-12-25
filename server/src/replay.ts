import {
  PokerEngine,
  type ActionKind,
  type Card,
  type GameAction,
  type RoomSettings,
  type TableState,
} from "@stj/shared";
import type { AuditEvent } from "./audit";

/** A single replayed step, derived either from audit events or from a finished hand's action log. */
export type ReplayStep =
  | { kind: "action"; playerId: string; type: GameAction["type"]; amount?: number; timestamp: number; expectedStreetTotal?: number }
  | { kind: "timeout"; timestamp: number; expectedPlayerId?: string }
  | { kind: "forced_fold"; playerId: string; timestamp: number };

export interface ReplayHandStart {
  handId: string;
  handNumber: number;
  settings: RoomSettings;
  deckOrder: Card[];
  stacks: Record<string, number>;
  players: Array<{ id: string; name: string; seat: number; folded: boolean }>;
  /** Button position at hand start; pinned during replay for deterministic order. */
  dealerId?: string | null;
}

export interface ReplayResult {
  ok: boolean;
  errors: string[];
  state: TableState;
}

/** Re-run a hand from its recorded shuffle order and action log using a fresh engine. */
export function replayHand(start: ReplayHandStart, steps: readonly ReplayStep[], startedAt: number): ReplayResult {
  const errors: string[] = [];
  // Recreate every physical seat, not just the dealt players: the odd-chip rule
  // orders tied winners clockwise from the button, which depends on the full
  // seat layout. Non-dealt players are marked sitting out so they are ineligible.
  const engine = new PokerEngine({
    roomCode: start.handId.split("-H")[0] ?? "REPLAY",
    settings: start.settings,
    players: start.players.map((p) => ({
      id: p.id,
      name: p.name,
      seat: p.seat,
      chips: start.stacks[p.id] ?? 0,
      sittingOut: p.folded,
      connected: true,
    })),
  });
  const started = engine.startHand(startedAt, {
    forcedDeck: start.deckOrder,
    forcedDealerId: start.dealerId ?? undefined,
    forcedHandNumber: start.handNumber || undefined,
  });
  if (!started) errors.push("replay: hand could not be started (fewer than two eligible players)");
  for (const step of steps) {
    if (!engine.isHandActive()) {
      errors.push(`replay: ${step.kind} step after hand was already complete`);
      break;
    }
    try {
      if (step.kind === "action") {
        const action: GameAction = { handId: engine.handId!, type: step.type };
        if (step.type === "bet" || step.type === "raise") action.amount = step.amount;
        engine.applyAction(step.playerId, action, step.timestamp);
      } else if (step.kind === "timeout") {
        const expected = engine.getState().actingPlayerId;
        if (step.expectedPlayerId && expected !== step.expectedPlayerId) {
          errors.push(`replay: timeout expected actor ${step.expectedPlayerId} but engine awaited ${expected}`);
        }
        engine.applyTimeout(step.timestamp);
      } else {
        engine.forceFold(step.playerId, step.timestamp);
      }
    } catch (err) {
      errors.push(`replay: ${step.kind} failed: ${err instanceof Error ? err.message : String(err)}`);
      break;
    }
  }
  if (engine.phase !== "HAND_COMPLETE") errors.push(`replay: hand ended in phase ${engine.phase}`);
  return { state: engine.getState(), ok: errors.length === 0, errors };
}

/** Convert the in-memory action log of a completed hand into replay steps. */
export function stepsFromHand(state: TableState): { start: ReplayHandStart; steps: ReplayStep[]; startedAt: number } {
  const dealt = state.players.filter((p) => p.holeCards.length === 2);
  const dealtIds = new Set(dealt.map((p) => p.id));
  const stacks: Record<string, number> = {};
  for (const p of state.players) stacks[p.id] = p.chips + p.totalCommitted - p.winnings;
  const start: ReplayHandStart = {
    handId: state.handId ?? "",
    handNumber: state.handNumber,
    settings: { ...state.settings },
    deckOrder: state.deckOrder.map((c) => ({ ...c })),
    stacks,
    players: state.players.map((p) => ({
      id: p.id,
      name: p.name,
      seat: p.seat,
      folded: !dealtIds.has(p.id),
    })),
    dealerId: state.dealerId,
  };
  return { start, steps: stepsFromActions(state.actions), startedAt: state.startedAt };
}

/** Convert ActionRecords into replay steps. `auto` records are emergent and skipped. */
export function stepsFromActions(actions: TableState["actions"]): ReplayStep[] {
  const steps: ReplayStep[] = [];
  for (const a of actions) {
    const kind: ActionKind = a.type;
    if (kind === "auto") continue; // produced automatically by the engine when a sitting-out player is reached
    if (kind === "timeout") {
      steps.push({ kind: "timeout", timestamp: a.timestamp, expectedPlayerId: a.playerId });
    } else if (kind === "forced") {
      steps.push({ kind: "forced_fold", playerId: a.playerId, timestamp: a.timestamp });
    } else {
      steps.push({
        kind: "action",
        playerId: a.playerId,
        type: kind,
        amount: kind === "bet" || kind === "raise" ? a.streetTotal : undefined,
        timestamp: a.timestamp,
        expectedStreetTotal: a.streetTotal,
      });
    }
  }
  return steps;
}

/** Compare two finished-hand states; returns a list of human-readable differences. */
export function compareHandStates(original: TableState, replayed: TableState): string[] {
  const diffs: string[] = [];
  const push = (msg: string) => {
    if (diffs.length < 25) diffs.push(msg);
  };
  if (original.phase !== replayed.phase) push(`phase ${original.phase} != ${replayed.phase}`);
  if (original.handId !== replayed.handId) push(`handId ${original.handId} != ${replayed.handId}`);
  if (JSON.stringify(original.board) !== JSON.stringify(replayed.board)) push("board differs");
  if (JSON.stringify(original.winners) !== JSON.stringify(replayed.winners)) {
    push(`winners ${JSON.stringify(original.winners)} != ${JSON.stringify(replayed.winners)}`);
  }
  if (JSON.stringify(original.pots) !== JSON.stringify(replayed.pots)) push("pots differ");
  const origPlayers = new Map(original.players.map((p) => [p.id, p]));
  for (const p of replayed.players) {
    const o = origPlayers.get(p.id);
    if (!o) {
      push(`unexpected player ${p.id}`);
      continue;
    }
    if (o.chips !== p.chips) push(`${p.id} chips ${o.chips} != ${p.chips}`);
    if (o.folded !== p.folded) push(`${p.id} folded ${o.folded} != ${p.folded}`);
    if (o.allIn !== p.allIn) push(`${p.id} allIn ${o.allIn} != ${p.allIn}`);
    if (o.winnings !== p.winnings) push(`${p.id} winnings ${o.winnings} != ${p.winnings}`);
  }
  const origShowdown = original.showdown
    ? original.showdown.players.map((p) => ({ id: p.playerId, name: p.handName, cards: p.holeCards }))
    : null;
  const replayShowdown = replayed.showdown
    ? replayed.showdown.players.map((p) => ({ id: p.playerId, name: p.handName, cards: p.holeCards }))
    : null;
  if (JSON.stringify(origShowdown) !== JSON.stringify(replayShowdown)) push("showdown differs");
  if (original.actions.length !== replayed.actions.length) {
    push(`action count ${original.actions.length} != ${replayed.actions.length}`);
  } else {
    for (let i = 0; i < original.actions.length; i++) {
      const a = original.actions[i]!;
      const b = replayed.actions[i]!;
      if (a.type !== b.type || a.playerId !== b.playerId || a.amount !== b.amount || a.streetTotal !== b.streetTotal) {
        push(`action #${i + 1} differs: ${JSON.stringify(a)} != ${JSON.stringify(b)}`);
        break;
      }
    }
  }
  return diffs;
}

/** Reconstruct a hand from its audit trail (hand_start + accepted action/timeout/forced_fold events). */
export function handFromAudit(events: readonly AuditEvent[], handId: string): { start: ReplayHandStart; steps: ReplayStep[]; startedAt: number; completed?: AuditEvent } | null {
  const handEvents = events.filter((e) => e.handId === handId);
  const startEvent = handEvents.find((e) => e.type === "hand_start");
  if (!startEvent?.data) return null;
  const data = startEvent.data as Record<string, unknown>;
  const start: ReplayHandStart = {
    handId: String(data.handId ?? handId),
    handNumber: Number(data.handNumber ?? 0),
    settings: data.settings as RoomSettings,
    deckOrder: data.deckOrder as Card[],
    stacks: data.stacks as Record<string, number>,
    players: data.players as ReplayHandStart["players"],
    dealerId: (data.dealerId as string | null | undefined) ?? null,
  };
  const steps: ReplayStep[] = [];
  for (const event of handEvents) {
    if (event.ts < startEvent.ts || event.type === "hand_start" || event.type === "hand_complete") continue;
    if (event.type === "action") {
      const rec = (event.data as Record<string, unknown> | undefined)?.record as
        | { type: ActionKind; amount: number; streetTotal: number; timestamp: number; playerId: string; seq: number }
        | undefined;
      if (!rec) continue;
      if (rec.type === "auto") continue;
      if (rec.type === "timeout") {
        steps.push({ kind: "timeout", timestamp: rec.timestamp, expectedPlayerId: event.playerId ?? rec.playerId });
      } else if (rec.type === "forced") {
        steps.push({ kind: "forced_fold", playerId: rec.playerId, timestamp: rec.timestamp });
      } else {
        steps.push({
          kind: "action",
          playerId: rec.playerId,
          type: rec.type as GameAction["type"],
          amount: rec.type === "bet" || rec.type === "raise" ? rec.streetTotal : undefined,
          timestamp: rec.timestamp,
        });
      }
    } else if (event.type === "timeout") {
      steps.push({ kind: "timeout", timestamp: event.ts, expectedPlayerId: event.playerId ?? undefined });
    } else if (event.type === "forced_fold") {
      if (event.playerId) steps.push({ kind: "forced_fold", playerId: event.playerId, timestamp: event.ts });
    }
  }
  // Events may be logged out of timestamp order within the same millisecond; action seq is authoritative.
  const completed = handEvents.find((e) => e.type === "hand_complete");
  return { start, steps, startedAt: startEvent.ts, completed };
}
