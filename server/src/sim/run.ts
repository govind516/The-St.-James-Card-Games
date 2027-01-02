import {
  PokerEngine,
  pickWinners,
  type GameAction,
  type LegalAction,
  type RoomSettings,
  type TableState,
} from "@stj/shared";
import { chooseBotAction, createRng, PERSONAS, type Persona, type Rng } from "./bots";
import { checkLiveInvariants, verifyHandOutcome } from "./verify";
import { compareHandStates, replayHand, stepsFromHand } from "../replay";

export interface SimulationOptions {
  hands: number;
  seed?: number;
  /** Fix the table size instead of varying it between sessions. */
  players?: number;
  maxErrors?: number;
  /** Verify every hand by deterministic replay (default true). */
  replay?: boolean;
  onProgress?: (done: number, total: number) => void;
}

export interface SimulationReport {
  ok: boolean;
  hands: number;
  sessions: number;
  actions: number;
  playerActions: number;
  timeouts: number;
  showdowns: number;
  foldWins: number;
  splits: number;
  sidePotHands: number;
  allInHands: number;
  maxPlayers: number;
  rebuys: number;
  sittingOutHands: number;
  conservationViolations: number;
  payoutViolations: number;
  stallViolations: number;
  replayMismatches: number;
  errors: string[];
  elapsedMs: number;
}

const SETTINGS: RoomSettings = { buyIn: 1000, smallBlind: 10, bigBlind: 20, maxPlayers: 9, turnSeconds: 30, autoRebuy: true };

function pickStack(rng: Rng): number {
  const roll = rng();
  if (roll < 0.2) return 20 + Math.floor(rng() * 60); // short stacks create side pots
  if (roll < 0.45) return 100 + Math.floor(rng() * 400);
  if (roll < 0.85) return 500 + Math.floor(rng() * 1000);
  return 1500 + Math.floor(rng() * 2500);
}

/**
 * Bot-vs-bot simulation harness. Runs real PokerEngine hands and asserts after
 * EVERY action that:
 *   - chips are conserved,
 *   - whenever a hand is live the acting player has at least one legal action
 *     (a stalled state is a violation),
 * and after every hand that:
 *   - pots, winners, hand rankings and payouts match an independent
 *     reconstruction from the dealing/commitment data,
 *   - replaying the hand from its shuffle order + action log reproduces the
 *     exact same final state.
 */
export async function runSimulation(options: SimulationOptions): Promise<SimulationReport> {
  const startedAt = Date.now();
  const rng = createRng(options.seed ?? 0x51a7e5);
  const replayEnabled = options.replay !== false;
  const maxErrors = options.maxErrors ?? 25;
  const report: SimulationReport = {
    ok: true,
    hands: 0,
    sessions: 0,
    actions: 0,
    playerActions: 0,
    timeouts: 0,
    showdowns: 0,
    foldWins: 0,
    splits: 0,
    sidePotHands: 0,
    allInHands: 0,
    maxPlayers: 0,
    rebuys: 0,
    sittingOutHands: 0,
    conservationViolations: 0,
    payoutViolations: 0,
    stallViolations: 0,
    replayMismatches: 0,
    errors: [],
    elapsedMs: 0,
  };
  const recordError = (msg: string) => {
    report.ok = false;
    if (report.errors.length < maxErrors) report.errors.push(msg);
  };

  let handsDone = 0;
  let sessionIndex = 0;
  while (handsDone < options.hands) {
    sessionIndex += 1;
    report.sessions += 1;
    const playerCount = options.players ?? 2 + Math.floor(rng() * 8);
    report.maxPlayers = Math.max(report.maxPlayers, playerCount);
    const personas = new Map<string, Persona>();
    const seats = Array.from({ length: playerCount }, (_, seat) => {
      const id = `s${sessionIndex}p${seat + 1}`;
      personas.set(id, PERSONAS[Math.floor(rng() * PERSONAS.length)]!);
      return { id, name: `Bot ${seat + 1}`, seat, chips: pickStack(rng) };
    });
    const engine = new PokerEngine({
      roomCode: `SIM${String(sessionIndex).padStart(3, "0")}`,
      settings: SETTINGS,
      players: seats,
      // Seeded Fisher–Yates stream so a simulation seed reproduces the exact run.
      rng: (n) => Math.floor(rng() * n),
    });
    const sessionHands = Math.min(6 + Math.floor(rng() * 8), options.hands - handsDone);
    let now = 1_000_000 + sessionIndex * 10_000_000;

    for (let h = 0; h < sessionHands; h++) {
      // Between hands: auto re-buy busted players (play money) and sometimes rest a player.
      for (const p of engine.getPlayers()) {
        if (p.chips === 0) {
          engine.topUpChips(p.id, pickStack(rng));
          report.rebuys += 1;
        }
        engine.setSittingOut(p.id, false);
      }
      const funded = engine.getPlayers().filter((p) => p.chips > 0);
      let resting: string | null = null;
      if (funded.length >= 3 && rng() < 0.05) {
        resting = funded[Math.floor(rng() * funded.length)]!.id;
        engine.setSittingOut(resting, true);
      }

      const startingStacks: Record<string, number> = {};
      for (const p of engine.getPlayers()) startingStacks[p.id] = p.chips;
      const eligibleBefore = engine.getPlayers().filter((p) => p.chips > 0 && !p.sittingOut && p.connected);
      if (eligibleBefore.length < 2) {
        if (resting) engine.setSittingOut(resting, false);
        continue;
      }
      const expectedDealtTotal = eligibleBefore.reduce((sum, p) => sum + p.chips, 0);
      // Account for all chips at the table (resting players keep theirs untouched).
      const expectedTableTotal = engine.getPlayers().reduce((sum, p) => sum + p.chips, 0);
      if (!engine.startHand(now)) {
        if (resting) engine.setSittingOut(resting, false);
        continue;
      }
      if (resting) report.sittingOutHands += 1;

      const handId = engine.handId!;
      const stackSnapshot = () => {
        let sum = 0;
        for (const p of engine.getPlayers()) {
          if (p.holeCards.length === 2) sum += p.chips + (engine.phase === "HAND_COMPLETE" ? 0 : p.totalCommitted);
        }
        return sum;
      };
      const assertLive = (label: string, before?: TableState) => {
        const state = engine.getState();
        const legalFn = (id: string) => engine.getLegalActions(id);
        let issues = checkLiveInvariants(state, legalFn, expectedDealtTotal, stackSnapshot());
        if (issues.length === 0 && before && before.phase !== state.phase) {
          const valid: Record<string, string[]> = {
            PREFLOP: ["FLOP", "SHOWDOWN", "HAND_COMPLETE"],
            FLOP: ["TURN", "SHOWDOWN", "HAND_COMPLETE"],
            TURN: ["RIVER", "SHOWDOWN", "HAND_COMPLETE"],
            RIVER: ["SHOWDOWN", "HAND_COMPLETE"],
            SHOWDOWN: ["HAND_COMPLETE"],
          };
          if (!(valid[before.phase] ?? []).includes(state.phase)) {
            issues = [`illegal phase transition ${before.phase} -> ${state.phase}`];
          }
        }
        for (const issue of issues) {
          if (/chips|pot |stack/i.test(issue)) report.conservationViolations += 1;
          else report.stallViolations += 1;
          recordError(`[${handId}] ${label}: ${issue}`);
        }
      };

      assertLive("after deal");
      let guard = 0;
      while (engine.isHandActive()) {
        if (guard++ > 1000) {
          report.stallViolations += 1;
          recordError(`[${handId}] exceeded 1000 actions — stalled hand`);
          break;
        }
        const before = engine.getState();
        const actorId = before.actingPlayerId!;
        const legal = engine.getLegalActions(actorId) as LegalAction[];
        if (legal.length === 0) {
          report.stallViolations += 1;
          recordError(`[${handId}] actor ${actorId} has no legal actions in ${before.phase}`);
          break;
        }
        const persona = personas.get(actorId)!;
        const facingBet = before.players.find((p) => p.id === actorId)!.currentBet < before.currentBet;

        // Occasionally let the clock run out to exercise server-side timeouts.
        if (rng() < 0.03) {
          now = Math.max(now, before.actionDeadline ?? now) + 25 + Math.floor(rng() * 500);
          const rec = engine.applyTimeout(now);
          report.actions += 1;
          report.timeouts += 1;
          if (!rec || rec.type !== "timeout" || rec.playerId !== actorId) {
            report.stallViolations += 1;
            recordError(`[${handId}] timeout produced unexpected record ${JSON.stringify(rec)}`);
          }
          assertLive("after timeout", before);
          continue;
        }

        const decision = chooseBotAction(legal, persona, rng, facingBet, before.pot);
        // Keep the simulated clock inside the turn window for normal actions.
        const latest = (before.actionDeadline ?? now + 30_000) - 50;
        now = Math.min(now + 300 + Math.floor(rng() * 4000), Math.max(now + 1, latest));
        const action: GameAction = { handId: before.handId!, type: decision.type };
        if (decision.amount !== undefined) action.amount = decision.amount;
        engine.applyAction(actorId, action, now);
        report.actions += 1;
        report.playerActions += 1;
        assertLive(`after ${actorId} ${decision.type}${decision.amount !== undefined ? " " + decision.amount : ""}`, before);
      }

      // Hand is complete: independent payout verification.
      const final = engine.getState();
      if (final.handId !== handId || final.phase !== "HAND_COMPLETE") {
        recordError(`[${handId}] hand did not finish normally (phase ${final.phase})`);
      }
      const dealtStacks: Record<string, number> = {};
      const dealtIds = new Set(final.players.filter((p) => p.holeCards.length === 2).map((p) => p.id));
      for (const id of dealtIds) dealtStacks[id] = startingStacks[id]!;
      const issues = verifyHandOutcome(dealtStacks, final);
      for (const issue of issues) {
        if (/payout|winner|winnings|stack|pot|showdown|handName/i.test(issue)) report.payoutViolations += 1;
        else report.conservationViolations += 1;
        recordError(`[${handId}] outcome: ${issue}`);
      }
      const tableTotal = final.players.reduce((sum, p) => sum + p.chips, 0);
      if (tableTotal !== expectedTableTotal) {
        report.conservationViolations += 1;
        recordError(`[${handId}] table total ${tableTotal} != ${expectedTableTotal}`);
      }

      // Deterministic replay from shuffle order + action log.
      if (replayEnabled) {
        const { start, steps, startedAt } = stepsFromHand(final);
        const replayed = replayHand(start, steps, startedAt);
        const diffs = [...replayed.errors, ...compareHandStates(final, replayed.state)];
        if (diffs.length > 0) {
          report.replayMismatches += 1;
          recordError(`[${handId}] replay mismatch: ${diffs.slice(0, 3).join("; ")}`);
        }
      }

      // Bookkeeping.
      report.hands += 1;
      handsDone += 1;
      if (final.showdown) {
        report.showdowns += 1;
        const tied = pickWinners(
          final.showdown.players.map((p) => ({ id: p.playerId, cards: [...p.holeCards, ...final.board] })),
        );
        if (tied.length > 1) report.splits += 1;
      } else {
        report.foldWins += 1;
      }
      if (final.pots.length > 1) report.sidePotHands += 1;
      if (final.players.some((p) => p.allIn)) report.allInHands += 1;
      if (resting) engine.setSittingOut(resting, false);
      now += 5000;
      options.onProgress?.(handsDone, options.hands);
      if (handsDone % 50 === 0) await new Promise<void>((resolve) => setImmediate(resolve));
    }
  }

  report.elapsedMs = Date.now() - startedAt;
  return report;
}
