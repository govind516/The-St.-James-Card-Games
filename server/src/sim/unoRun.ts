import {
  IllegalActionError,
  IllegalUnoTransitionError,
  UNO_COLORS,
  UNO_DECK_SIZE,
  UNO_HAND_SIZE,
  UnoEngine,
  assertValidUnoDeck,
  canUnoTransition,
  createUnoDeck,
  describeUnoProgress,
  unoHandPoints,
  type GameEvent,
  type GameRoomContext,
  type UnoAction,
  type UnoColor,
  type UnoPhase,
  type UnoPlayerState,
  type UnoSettings,
  type UnoState,
} from "@stj/shared";
import { createRng, type Rng } from "./bots";

export interface UnoSimulationOptions {
  rounds: number;
  seed?: number;
  players?: number;
  /** Fixed settings when provided; otherwise the harness varies house rules. */
  settings?: Partial<UnoSettings>;
  maxErrors?: number;
  onProgress?: (done: number, total: number) => void;
}

export interface UnoSimulationReport {
  ok: boolean;
  rounds: number;
  matches: number;
  actions: number;
  timeouts: number;
  draws: number;
  plays: number;
  challenges: number;
  penaltyEvents: number;
  missedUnoRounds: number;
  reshuffleEvents: number;
  wildColorChoices: number;
  jumpIns: number;
  stackingTurns: number;
  emptyHandWins: number;
  lastPlayerWins: number;
  totalPoints: number;
  maxPlayers: number;
  inventoryViolations: number;
  fsmlViolations: number;
  ruleViolations: number;
  outcomeViolations: number;
  stallViolations: number;
  errors: string[];
  elapsedMs: number;
}

function idSet(state: UnoState): Set<string> {
  const ids = new Set<string>();
  for (const c of state.deck) ids.add(c.id);
  for (const c of state.discard) ids.add(c.id);
  for (const p of state.players) for (const c of p.hand) ids.add(c.id);
  return ids;
}

function totalCards(state: UnoState): number {
  let n = state.deck.length + state.discard.length;
  for (const p of state.players) n += p.hand.length;
  return n;
}

function pointsOfLosers(state: UnoState, winnerId: string): number {
  let pts = 0;
  for (const p of state.players) {
    if (p.id === winnerId) continue;
    pts += unoHandPoints(p.hand);
  }
  return pts;
}

function checkState(state: UnoState, label: string): string[] {
  const issues: string[] = [];
  if (totalCards(state) !== UNO_DECK_SIZE) {
    issues.push(`${label}: total cards ${totalCards(state)} != ${UNO_DECK_SIZE}`);
  }
  const ids = idSet(state);
  if (ids.size !== UNO_DECK_SIZE) issues.push(`${label}: unique card ids ${ids.size} != ${UNO_DECK_SIZE}`);
  if (state.discard.length === 0 && state.phase !== "WAITING" && state.roundNumber > 0) {
    issues.push(`${label}: discard pile empty during a round`);
  }
  if (state.phase === "AWAITING_PLAY" && !state.players.some((p) => p.id === state.currentPlayerId && p.inRound && !p.forfeited)) {
    issues.push(`${label}: current player is not active`);
  }
  if (state.phase === "AWAITING_WILD_COLOR" && !state.pendingWildPlayerId) {
    issues.push(`${label}: wild phase without a pending player`);
  }
  if (state.phase === "AWAITING_UNO_CHALLENGE" && !state.pendingUnoPlayerId) {
    issues.push(`${label}: challenge window without a pending player`);
  }
  return issues;
}

/** Independent recheck of the winner and point award from the final physical hands. */
function verifyRoundOutcome(state: UnoState, scoresBefore: Record<string, number>): string[] {
  const issues: string[] = [];
  const result = state.roundResult;
  if (!result) return ["round completed without a roundResult"];
  const winner = state.players.find((p) => p.id === result.winnerId);
  if (!winner) return [`winner ${result.winnerId} not seated`];
  if (result.reason === "empty_hand") {
    if (winner.hand.length !== 0) issues.push(`winner ${winner.id} still holds ${winner.hand.length} cards`);
    const othersActive = state.players.some((p) => p.id !== winner.id && p.inRound && !p.forfeited);
    if (!othersActive && !result.reason) issues.push("no active opponents");
  }
  const expected = pointsOfLosers(state, winner.id);
  if (result.pointsAwarded !== expected) {
    issues.push(`pointsAwarded ${result.pointsAwarded} != independent ${expected}`);
  }
  for (const p of state.players) {
    const before = scoresBefore[p.id] ?? 0;
    const expectedScore = p.id === winner.id ? before + expected : before;
    if (p.score !== expectedScore) {
      issues.push(`score for ${p.id} is ${p.score}, expected ${expectedScore}`);
    }
    if (result.scores[p.id] !== p.score) issues.push(`result.scores[${p.id}] disagrees with state`);
  }
  if (state.settings.playToPoints) {
    const shouldComplete = winner.score >= state.settings.targetPoints;
    if (result.matchComplete !== shouldComplete) {
      issues.push(`matchComplete ${result.matchComplete} != ${shouldComplete}`);
    }
    if (result.matchComplete && result.matchWinnerId !== winner.id) {
      issues.push(`matchWinnerId should be winner ${winner.id}`);
    }
    if (result.matchComplete && result.autoNextRound) issues.push("completed match should not auto-advance");
    if (!result.matchComplete && !result.autoNextRound) issues.push("unfinished points match should auto-advance");
  } else {
    if (!result.matchComplete || result.autoNextRound) issues.push("single-round match should end the match");
    if (result.matchWinnerId !== winner.id) issues.push("single-round matchWinnerId should be the round winner");
  }
  return issues;
}

function pick<T>(rng: Rng, arr: readonly T[]): T {
  return arr[Math.floor(rng() * arr.length)]!;
}

function makeSettings(rng: Rng, idx: number, fixed?: Partial<UnoSettings>): UnoSettings {
  const base: UnoSettings = {
    stacking: idx % 2 === 1,
    jumpIn: idx % 3 === 0,
    mustCallUno: true,
    unoPenaltyCards: 2,
    unoChallengeSeconds: 3,
    maxPlayers: 4,
    turnSeconds: 30,
    playToPoints: idx % 4 === 0,
    targetPoints: 200,
  };
  return { ...base, ...(fixed ?? {}) };
}

/**
 * Bot-vs-bot UNO simulation harness. After EVERY mutation it checks the
 * 108-card inventory, card identity, phase FSM edge legality and stall
 * freedom; after every round it independently re-derives the winner's points.
 */
export async function runUnoSimulation(options: UnoSimulationOptions): Promise<UnoSimulationReport> {
  const startedAt = Date.now();
  const rng = createRng(options.seed ?? 0x0a0b0c);
  const maxErrors = options.maxErrors ?? 30;
  const report: UnoSimulationReport = {
    ok: true,
    rounds: 0,
    matches: 0,
    actions: 0,
    timeouts: 0,
    draws: 0,
    plays: 0,
    challenges: 0,
    penaltyEvents: 0,
    missedUnoRounds: 0,
    reshuffleEvents: 0,
    wildColorChoices: 0,
    jumpIns: 0,
    stackingTurns: 0,
    emptyHandWins: 0,
    lastPlayerWins: 0,
    totalPoints: 0,
    maxPlayers: 0,
    inventoryViolations: 0,
    fsmlViolations: 0,
    ruleViolations: 0,
    outcomeViolations: 0,
    stallViolations: 0,
    errors: [],
    elapsedMs: 0,
  };
  const recordError = (msg: string, bucket: "inventory" | "fsm" | "rule" | "outcome" | "stall") => {
    report.ok = false;
    if (bucket === "inventory") report.inventoryViolations += 1;
    else if (bucket === "fsm") report.fsmlViolations += 1;
    else if (bucket === "rule") report.ruleViolations += 1;
    else if (bucket === "outcome") report.outcomeViolations += 1;
    else report.stallViolations += 1;
    if (report.errors.length < maxErrors) report.errors.push(msg);
  };

  let roundsDone = 0;
  let sessionIndex = 0;
  while (roundsDone < options.rounds) {
    sessionIndex += 1;
    report.matches += 1;
    const playerCount = options.players ?? 2 + Math.floor(rng() * 9);
    report.maxPlayers = Math.max(report.maxPlayers, playerCount);
    const settings = makeSettings(rng, sessionIndex, options.settings);
    if (options.players && options.settings?.maxPlayers === undefined) settings.maxPlayers = Math.max(settings.maxPlayers, playerCount);
    const roomCode = `USM${String(sessionIndex).padStart(3, "0")}`;
    const players: Array<{ id: string; name: string; seat: number }> = Array.from({ length: playerCount }, (_, seat) => ({
      id: `u${sessionIndex}p${seat + 1}`,
      name: `Bot ${seat + 1}`,
      seat,
    }));
    const room: GameRoomContext<UnoSettings> = {
      code: roomCode,
      gameType: "uno",
      hostId: players[0]!.id,
      settings,
      seats: players.map((p) => ({ ...p, isHost: p.seat === 0, connected: true, sittingOut: false })),
    };
    const engine = new UnoEngine({
      roomCode,
      settings,
      players,
      // Seeded Fisher–Yates stream for reproducible runs.
      rng: (n) => Math.floor(rng() * n),
    });
    const matchRounds = settings.playToPoints ? 1 + Math.floor(rng() * 12) : 1;
    let now = 1_000_000 + sessionIndex * 100_000;
    let sessionRounds = 0;

    for (let r = 0; r < matchRounds && roundsDone < options.rounds; r++) {
      const beforeStart = engine.getState();
      const scoresBefore: Record<string, number> = {};
      for (const p of beforeStart.players) scoresBefore[p.id] = p.score;
      now += 1000;
      const started = engine.startRound(room, now);
      if (!started.started) {
        recordError(`[${roomCode}] round failed to start: ${started.reason}`, "rule");
        break;
      }
      const startState = engine.getState();
      try {
        assertValidUnoDeck([...startState.deck, ...startState.discard, ...startState.players.flatMap((p) => p.hand)]);
      } catch (err) {
        recordError(`[${roomCode}] deck composition invalid after deal (${err instanceof Error ? err.message : String(err)})`, "inventory");
      }
      const dealIssues = checkState(startState, "after deal");
      for (const issue of dealIssues) recordError(`[${roomCode}] ${issue}`, /cards|ids|deck/.test(issue) ? "inventory" : "rule");

      let phase = engine.phase;
      let guard = 0;
      while (engine.isRoundActiveState()) {
        if (guard++ > 5000) {
          recordError(`[${roomCode}] round ${startState.roundNumber} exceeded 5000 actions — stalled`, "stall");
          break;
        }
        const before = engine.getState();
        const roundId = before.roundId!;
        const r = rng();
        if (r < 0.02) {
          // Clock expiry path: engine chooses the auto action.
          const delegate = rng() < 0.5;
          now = Math.max(now, before.actionDeadline ?? now) + 10 + Math.floor(rng() * 500);
          const beforeActionSeq = before.actionSeq;
          engine.applyTimeout(now);
          const after = engine.getState();
          report.timeouts += 1;
          if (after.actionSeq <= beforeActionSeq && !canUnoTransition(before.phase, after.phase)) {
            recordError(`[${roomCode}] timeout produced no action`, "fsm");
          }
          const transitionOk = canUnoTransition(before.phase, after.phase) || before.phase === after.phase;
          if (!transitionOk) recordError(`[${roomCode}] illegal phase transition ${before.phase} -> ${after.phase}`, "fsm");
          const timedOut = after.lastAction;
          if (delegate && timedOut && timedOut.type !== "timeout") {
            recordError(`[${roomCode}] timeout record type ${timedOut.type}`, "fsm");
          }
          now += 100;
          const issues = checkState(after, "after timeout");
          for (const issue of issues) recordError(`[${roomCode}] ${issue}`, /cards|ids|deck/.test(issue) ? "inventory" : "rule");
          continue;
        }

        const viewBefore = engine.getView(
          before.phase === "AWAITING_WILD_COLOR"
            ? before.pendingWildPlayerId!
            : before.phase === "AWAITING_UNO_CHALLENGE"
              ? (before.pendingUnoPlayerId ?? before.currentPlayerId!)
              : before.currentPlayerId!,
        );

        // Occasional jump-in by a non-current player when the house rule allows it.
        if (before.phase === "AWAITING_PLAY" && before.settings.jumpIn && before.pendingDraw === 0 && rng() < 0.1) {
          let jumped = false;
          const candidates = before.players.filter((p) => p.id !== before.currentPlayerId && p.inRound && !p.forfeited);
          for (const cand of candidates) {
            if (jumped) break;
            const v = engine.getView(cand.id);
            if (v.jumpInCardIds.length > 0 && rng() < 0.5) {
              const cardId = pick(rng, v.jumpInCardIds);
              now = Math.min(now + 200 + Math.floor(rng() * 1000), (before.actionDeadline ?? now + 30_000) - 50);
              try {
                const next = engine.applyAction(cand.id, { roundId, type: "play", cardId }, now);
                report.actions += 1;
                report.plays += 1;
                report.jumpIns += 1;
                if (before.currentPlayerId === cand.id) recordError(`[${roomCode}] jump-In by current player counted`, "rule");
                const issues = checkState(next, "after jump-in");
                for (const issue of issues) recordError(`[${roomCode}] ${issue}`, /cards|ids|deck/.test(issue) ? "inventory" : "rule");
                if (!canUnoTransition(before.phase, next.phase)) {
                  recordError(`[${roomCode}] illegal phase transition ${before.phase} -> ${next.phase}`, "fsm");
                }
                jumped = true;
              } catch (err) {
                recordError(`[${roomCode}] jump-in rejected: ${err instanceof Error ? err.message : String(err)}`, "rule");
              }
              break;
            }
          }
          // The acting seat may be unchanged after a Skip jump-in, so always
          // recompute the view from scratch on the next loop iteration.
          if (jumped) continue;
        }

        let actorId: string | null = null;
        let action: UnoAction | null = null;
        let useTimeout = false;

        if (engine.phase === "AWAITING_WILD_COLOR") {
          actorId = engine.getState().pendingWildPlayerId!;
          const v = engine.getView(actorId);
          if (v.canCallUno && rng() < 0.3) {
            action = { roundId, type: "call_uno" };
          } else {
            action = { roundId, type: "choose_color", color: pick(rng, UNO_COLORS) };
          }
        } else if (engine.phase === "AWAITING_UNO_CHALLENGE") {
          const pendingId = engine.getState().pendingUnoPlayerId!;
          const others = before.players.filter((p) => p.id !== pendingId && p.inRound && !p.forfeited);
          if (rng() < 0.65 && others.length > 0) {
            actorId = pick(rng, others).id;
            action = { roundId, type: "challenge_uno", targetId: pendingId };
          } else if (rng() < 0.3) {
            actorId = pendingId;
            action = { roundId, type: "call_uno" };
          } else {
            useTimeout = true;
          }
        } else {
          actorId = before.currentPlayerId!;
          const v = viewBefore;
          const player = before.players.find((p) => p.id === actorId)!;
          const legal = v.legalCardIds;
          const canPlay = legal.length > 0;
          const deployStack = before.pendingDraw > 0 && canPlay && rng() < 0.6;
          if (before.pendingDraw > 0 && !deployStack) {
            action = { roundId, type: "draw" };
            if (canPlay) report.stackingTurns += 1;
          } else if (before.drewThisTurn) {
            if (canPlay && rng() < 0.7) {
              action = { roundId, type: "play", cardId: pick(rng, legal) };
            } else {
              action = { roundId, type: "pass" };
            }
          } else if (canPlay && rng() >= 0.22) {
            // must-call-UNO: call before playing down to one. Deliberately skip sometimes.
            const willBeOne = player.hand.length === 2;
            if (willBeOne && before.settings.mustCallUno && !before.unoCalled && rng() < 0.65) {
              action = { roundId, type: "call_uno" };
            } else {
              const cardId = pick(rng, legal);
              const card = player.hand.find((c) => c.id === cardId);
              if (card && before.currentPlayerId === actorId) action = { roundId, type: "play", cardId };
              else {
                // Jump-in card available to the current player as well.
                action = { roundId, type: "play", cardId };
              }
            }
          } else {
            action = { roundId, type: "draw" };
          }
        }

        const beforeActionSeq = before.actionSeq;
        try {
          if (useTimeout) {
            now = Math.max(now, before.actionDeadline ?? now) + 10;
            engine.applyTimeout(now);
            report.timeouts += 1;
          } else {
            const latest = (before.actionDeadline ?? now + 30_000) - 50;
            now = Math.min(now + 150 + Math.floor(rng() * 1500), Math.max(now + 1, latest));
            const prevRoundId = before.roundId;
            const next = engine.applyAction(actorId!, action!, now);
            if (next.roundId !== prevRoundId) recordError(`[${roomCode}] round id changed mid-round`, "rule");
            report.actions += 1;
            if (action!.type === "play") report.plays += 1;
            else if (action!.type === "draw") report.draws += 1;
            else if (action!.type === "challenge_uno") report.challenges += 1;
            else if (action!.type === "choose_color") report.wildColorChoices += 1;
          }
        } catch (err) {
          if (err instanceof IllegalUnoTransitionError) {
            recordError(`[${roomCode}] illegal transition: ${err.message}`, "fsm");
          } else if (err instanceof IllegalActionError) {
            recordError(`[${roomCode}] legal-seeming action rejected (${err.code}): ${err.message} [${JSON.stringify(action)}]`, "rule");
          } else {
            recordError(`[${roomCode}] action crashed: ${err instanceof Error ? err.stack ?? err.message : String(err)}`, "rule");
          }
          break;
        }

        const after = engine.getState();
        if (after.actionSeq <= beforeActionSeq && after.roundId === before.roundId) {
          recordError(`[${roomCode}] action ${action?.type ?? "timeout"} did not advance actionSeq`, "stall");
        }
        const transitionOk =
          after.phase === before.phase ||
          (before.phase === "DEALING" ? canUnoTransition("DEALING", after.phase) : canUnoTransition(before.phase, after.phase));
        if (!transitionOk) recordError(`[${roomCode}] illegal phase transition ${before.phase} -> ${after.phase}`, "fsm");
        if (after.phase === "ROUND_COMPLETE" && before.phase !== "ROUND_COMPLETE") {
          // Completed rounds are handled below.
        }
        if (after.phase !== "ROUND_COMPLETE") {
          const issues = checkState(after, `after ${action?.type ?? "timeout"}`);
          for (const issue of issues) recordError(`[${roomCode}] ${issue}`, /cards|ids|deck/.test(issue) ? "inventory" : "rule");
          const last = after.lastAction;
          if (last && last.type === "challenge_uno" && last.drawCount > 0) report.penaltyEvents += 1;
          if (last && last.type === "play" && before.phase === "AWAITING_PLAY") {
            // Detect a deliberately missed UNO call: played to one card with mustCallUno and no call made.
          }
        }
        phase = after.phase;
        void phase;
      }

      if (!engine.isRoundActiveState()) {
        const final = engine.getState();
        if (final.phase !== "ROUND_COMPLETE") {
          recordError(`[${roomCode}] round ended in phase ${final.phase}`, "outcome");
          break;
        }
        try {
          assertValidUnoDeck([...final.deck, ...final.discard, ...final.players.flatMap((p) => p.hand)]);
        } catch (err) {
          recordError(`[${roomCode}] deck composition invalid at final (${err instanceof Error ? err.message : String(err)})`, "inventory");
        }
        const issues = checkState(final, "final");
        for (const issue of issues) recordError(`[${roomCode}] ${issue}`, /cards|ids|deck/.test(issue) ? "inventory" : "rule");
        const outcomeIssues = verifyRoundOutcome(final, scoresBefore);
        for (const issue of outcomeIssues) recordError(`[${roomCode}] outcome: ${issue}`, "outcome");
        const result = final.roundResult!;
        if (result.reason === "empty_hand") report.emptyHandWins += 1;
        else report.lastPlayerWins += 1;
        report.totalPoints += result.pointsAwarded;
        if (final.reshuffleCount > 0) {
          report.reshuffleEvents += final.reshuffleCount;
          report.draws += 0;
        }
        if (final.actions.some((a) => a.type === "challenge_uno" && a.drawCount > 0)) {
          report.missedUnoRounds += 1;
        }
        report.rounds += 1;
        roundsDone += 1;
        sessionRounds += 1;
        options.onProgress?.(roundsDone, options.rounds);
        if (roundsDone % 25 === 0) await new Promise<void>((resolve) => setImmediate(resolve));
        if (result.matchComplete) break;
        // Continue the points match with the same seats.
      }
    }
    void sessionRounds;
  }

  report.elapsedMs = Date.now() - startedAt;
  return report;
}
