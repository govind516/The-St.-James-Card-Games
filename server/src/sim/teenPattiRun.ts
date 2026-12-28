import {
  TeenPattiEngine,
  assertTeenPattiInventory,
  compareTeenPattiHands,
  evaluateTeenPattiHand,
  type Card,
  type GameRoomContext,
  type Rank,
  type TeenPattiActionType,
  type TeenPattiPublicState,
  type TeenPattiSettings,
  type TeenPattiState,
} from "@stj/shared";
import { createRng, type Rng } from "./bots";

export interface TeenPattiSimulationOptions {
  hands: number;
  seed?: number;
  /** Fixed seat count; otherwise every session picks 2–6 seats. */
  players?: number;
  /** Fixed settings; otherwise the harness varies boot / limits / clocks. */
  settings?: Partial<TeenPattiSettings>;
  maxErrors?: number;
  onProgress?: (done: number, total: number) => void;
}

export interface TeenPattiSimulationReport {
  ok: boolean;
  hands: number;
  sessions: number;
  actions: number;
  sees: number;
  chaals: number;
  raises: number;
  packs: number;
  sideshows: number;
  sideShowAccepts: number;
  sideShowRefusals: number;
  shows: number;
  timeouts: number;
  forceds: number;
  lastPlayerWins: number;
  showdownWins: number;
  sideshowWins: number;
  ties: number;
  maxPlayers: number;
  totalPot: number;
  inventoryViolations: number;
  ruleViolations: number;
  outcomeViolations: number;
  stallViolations: number;
  errors: string[];
  elapsedMs: number;
}

const RANK_VALUE: Record<Rank, number> = {
  "2": 2, "3": 3, "4": 4, "5": 5, "6": 6, "7": 7, "8": 8, "9": 9, T: 10, J: 11, Q: 12, K: 13, A: 14,
};

/**
 * Independent 3-card evaluator used by the simulator to re-derive winners
 * without calling the engine's own comparison. Category numbers:
 * 0 high card, 1 pair, 2 colour, 3 sequence, 4 pure sequence, 5 trail.
 */
function independentValue(cards: readonly Card[]): { cat: number; tb: number[] } {
  const values = cards.map((c) => RANK_VALUE[c.rank]).sort((a, b) => b - a);
  const asc = values.slice().reverse();
  const flush = cards.every((c) => c.suit === cards[0]!.suit);
  const counts = new Map<number, number>();
  for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1);
  let straightHigh = 0;
  if (asc[1] === asc[0]! + 1 && asc[2] === asc[1]! + 1) straightHigh = asc[2]!;
  else if (asc[0] === 2 && asc[1] === 3 && asc[2] === 14) straightHigh = 3;
  if (counts.size === 1) return { cat: 5, tb: [values[0]!] };
  if (straightHigh > 0 && flush) return { cat: 4, tb: [straightHigh] };
  if (straightHigh > 0) return { cat: 3, tb: [straightHigh] };
  if (flush) return { cat: 2, tb: values };
  if (counts.size === 2) {
    let pair = 0;
    let kicker = 0;
    for (const [v, n] of counts) {
      if (n === 2) pair = v;
      else kicker = v;
    }
    return { cat: 1, tb: [pair, kicker] };
  }
  return { cat: 0, tb: values };
}

function independentCompare(a: readonly Card[], b: readonly Card[]): 1 | 0 | -1 {
  const va = independentValue(a);
  const vb = independentValue(b);
  if (va.cat !== vb.cat) return va.cat > vb.cat ? 1 : -1;
  for (let i = 0; i < Math.max(va.tb.length, vb.tb.length); i++) {
    const x = va.tb[i] ?? 0;
    const y = vb.tb[i] ?? 0;
    if (x !== y) return x > y ? 1 : -1;
  }
  return 0;
}

function pick<T>(rng: Rng, arr: readonly T[]): T {
  return arr[Math.floor(rng() * arr.length)]!;
}

function makeSettings(rng: Rng, idx: number, fixed?: Partial<TeenPattiSettings>): TeenPattiSettings {
  const boots = [5, 10, 20, 50];
  const boot = pick(rng, boots);
  const stakes = [boot, boot * 2, boot * 4, boot * 8, boot * 16, boot * 32];
  const base: TeenPattiSettings = {
    boot,
    buyIn: boot * pick(rng, [20, 50, 100, 200]),
    chaalLimit: pick(rng, stakes.slice(2)),
    maxPlayers: 6,
    turnSeconds: 15 + Math.floor(rng() * 4) * 15,
  };
  void idx;
  return { ...base, ...(fixed ?? {}) };
}

type Bucket = "inventory" | "rule" | "outcome" | "stall";

function checkState(state: TeenPattiState, label: string, issues: Array<{ bucket: Bucket; message: string }>): void {
  try {
    assertTeenPattiInventory(state);
  } catch (err) {
    issues.push({ bucket: "inventory", message: `${label}: ${err instanceof Error ? err.message : String(err)}` });
  }
  const cards = [...state.deck, ...state.players.flatMap((p) => p.cards)];
  if (new Set(cards.map((c) => `${c.rank}${c.suit}`)).size !== 52) {
    issues.push({ bucket: "inventory", message: `${label}: duplicate or missing cards` });
  }
  let committed = 0;
  for (const p of state.players) {
    if (!Number.isInteger(p.chips) || p.chips < 0) {
      issues.push({ bucket: "rule", message: `${label}: ${p.id} has invalid chips ${p.chips}` });
    }
    if (!Number.isInteger(p.committed) || p.committed < 0) {
      issues.push({ bucket: "rule", message: `${label}: ${p.id} has invalid committed ${p.committed}` });
    }
    if (p.inHand) committed += p.committed;
    if (p.inHand && p.cards.length !== 3) {
      issues.push({ bucket: "rule", message: `${label}: ${p.id} in hand with ${p.cards.length} cards` });
    }
    if (!p.inHand && p.cards.length !== 0) {
      issues.push({ bucket: "rule", message: `${label}: ${p.id} not in hand but holds cards` });
    }
  }
  if (committed !== state.pot) {
    issues.push({ bucket: "rule", message: `${label}: committed ${committed} != pot ${state.pot}` });
  }
  const active = state.players.filter((p) => p.inHand && !p.packed);
  if (state.phase === "BETTING") {
    if (active.length < 2) issues.push({ bucket: "rule", message: `${label}: BETTING with ${active.length} active players` });
    if (!state.actingPlayerId) issues.push({ bucket: "rule", message: `${label}: BETTING without an acting player` });
    else {
      const actor = state.players.find((p) => p.id === state.actingPlayerId);
      if (!actor || !actor.inHand || actor.packed) {
        issues.push({ bucket: "rule", message: `${label}: acting player ${state.actingPlayerId} is not active` });
      }
    }
    if (state.actionDeadline === null) issues.push({ bucket: "rule", message: `${label}: BETTING without a deadline` });
    const req = state.sideShowRequest;
    if (req) {
      const challenger = state.players.find((p) => p.id === req.challengerId);
      const defender = state.players.find((p) => p.id === req.defenderId);
      if (!challenger || !challenger.inHand || challenger.packed) {
        issues.push({ bucket: "rule", message: `${label}: side-show challenger ${req.challengerId} is not active` });
      }
      if (!defender || !defender.inHand || defender.packed) {
        issues.push({ bucket: "rule", message: `${label}: side-show defender ${req.defenderId} is not active` });
      }
      if (state.actingPlayerId !== req.defenderId) {
        issues.push({ bucket: "rule", message: `${label}: side-show defender ${req.defenderId} is not the actor (${state.actingPlayerId})` });
      }
      if (!defender?.seen) issues.push({ bucket: "rule", message: `${label}: side-show defender has not seen their cards` });
      if (req.amount !== state.stake * 2) {
        issues.push({ bucket: "rule", message: `${label}: side-show request amount ${req.amount} != 2 × stake ${state.stake * 2}` });
      }
      if (state.sideShow !== null) issues.push({ bucket: "rule", message: `${label}: pending side-show with resolved sideShow record` });
    }
    if (state.stake < state.settings.boot) issues.push({ bucket: "rule", message: `${label}: stake ${state.stake} below boot` });
    if (state.stake > state.settings.chaalLimit) {
      issues.push({ bucket: "rule", message: `${label}: stake ${state.stake} above chaal limit` });
    }
    const expectedMin = Math.min(state.settings.boot * 2 ** state.raisesUsed, state.settings.chaalLimit);
    if (state.stake !== expectedMin) {
      issues.push({ bucket: "rule", message: `${label}: stake ${state.stake} != boot×2^raises ${expectedMin}` });
    }
    if (state.raisesUsed > 3) issues.push({ bucket: "rule", message: `${label}: raisesUsed ${state.raisesUsed} > 3` });
    if (state.deckOrder.length !== 52) issues.push({ bucket: "inventory", message: `${label}: deckOrder length != 52` });
  } else if (state.phase === "HAND_COMPLETE") {
    if (!state.roundResult) issues.push({ bucket: "outcome", message: `${label}: HAND_COMPLETE without roundResult` });
    if (state.sideShowRequest !== null) issues.push({ bucket: "rule", message: `${label}: HAND_COMPLETE with a pending side-show request` });
    if (state.actingPlayerId !== null) issues.push({ bucket: "rule", message: `${label}: HAND_COMPLETE with acting player` });
    if (state.actionDeadline !== null) issues.push({ bucket: "rule", message: `${label}: HAND_COMPLETE with a deadline` });
    // A showdown leaves both remaining players in the hand; every other ending leaves at most one.
    const showdownHand = state.roundResult?.reason === "showdown" || state.roundResult?.reason === "showdown_tie";
    const maxActive = showdownHand ? 2 : 1;
    if (active.length > maxActive) {
      issues.push({ bucket: "rule", message: `${label}: HAND_COMPLETE with ${active.length} active players (max ${maxActive})` });
    }
  } else {
    issues.push({ bucket: "rule", message: `${label}: unexpected phase ${state.phase}` });
  }
}

/** Personalized views must never expose opponents' hidden cards or the deck. */
function checkPrivacy(
  engine: TeenPattiEngine,
  state: TeenPattiState,
  viewerId: string,
  label: string,
  issues: Array<{ bucket: Bucket; message: string }>,
): TeenPattiPublicState {
  const view = engine.getView(viewerId);
  const raw = JSON.stringify(view);
  if (raw.includes("deckOrder")) issues.push({ bucket: "inventory", message: `${label}: view leaks deckOrder` });
  const viewer = state.players.find((p) => p.id === viewerId);
  const showdownHands = new Map((state.showdown?.hands ?? []).map((h) => [h.playerId, h]));
  const ss = state.sideShow;
  for (const pub of view.players) {
    const full = state.players.find((p) => p.id === pub.id)!;
    let expectedRevealed = false;
    if (state.phase === "BETTING") {
      if (pub.id === viewerId && full.inHand && full.seen) expectedRevealed = true;
      else if (pub.id !== viewerId) expectedRevealed = false;
      if (ss && (viewerId === ss.challengerId || viewerId === ss.defenderId)) {
        if (pub.id === ss.challengerId || pub.id === ss.defenderId) expectedRevealed = true;
      }
    } else {
      if (pub.id === viewerId && full.inHand && full.seen) expectedRevealed = true;
      if (showdownHands.has(pub.id)) expectedRevealed = true;
      if (ss && (viewerId === ss.challengerId || viewerId === ss.defenderId)) {
        if (pub.id === ss.challengerId || pub.id === ss.defenderId) expectedRevealed = true;
      }
    }
    if (expectedRevealed) {
      if (!pub.cards || pub.cards.length !== 3) {
        issues.push({ bucket: "inventory", message: `${label}: view for ${viewerId} should reveal ${pub.id}'s 3 cards` });
      } else {
        const same =
          pub.cards.length === full.cards.length &&
          pub.cards.every((c, i) => c.rank === full.cards[i]!.rank && c.suit === full.cards[i]!.suit);
        if (!same) issues.push({ bucket: "inventory", message: `${label}: revealed cards for ${pub.id} do not match state` });
        if (pub.handName !== evaluateTeenPattiHand(full.cards).name) {
          issues.push({ bucket: "rule", message: `${label}: handName for ${pub.id} disagrees with evaluator` });
        }
      }
    } else if (pub.cards !== null) {
      issues.push({ bucket: "inventory", message: `${label}: view for ${viewerId} leaks ${pub.id}'s cards` });
    }
  }
  if (viewer) {
    if (!viewer.inHand || !viewer.seen) {
      if (view.yourCards.length !== 0 && !showdownHands.has(viewerId)) {
        issues.push({ bucket: "inventory", message: `${label}: viewer ${viewerId} sees own cards while blind` });
      }
    } else if (view.yourCards.length !== 3) {
      issues.push({ bucket: "inventory", message: `${label}: viewer ${viewerId} should see 3 own cards` });
    }
  }
  if (view.pot !== state.pot) issues.push({ bucket: "rule", message: `${label}: view pot ${view.pot} != ${state.pot}` });
  if (view.stake !== state.stake) issues.push({ bucket: "rule", message: `${label}: view stake ${view.stake} != ${state.stake}` });
  if (view.actingPlayerId !== (state.phase === "BETTING" ? state.actingPlayerId : null)) {
    issues.push({ bucket: "rule", message: `${label}: view actingPlayerId disagrees with state` });
  }
  if (JSON.stringify(view.sideShowRequest) !== JSON.stringify(state.sideShowRequest)) {
    issues.push({ bucket: "rule", message: `${label}: view sideShowRequest disagrees with state` });
  }
  if (view.sideShowRequest && JSON.stringify(view.sideShowRequest).includes('"rank"')) {
    issues.push({ bucket: "inventory", message: `${label}: view sideShowRequest leaks cards` });
  }
  const isDefender =
    !!state.sideShowRequest && !!viewer && state.sideShowRequest.defenderId === viewerId &&
    state.phase === "BETTING" && state.actingPlayerId === viewerId;
  if (view.canAcceptSideshow !== isDefender || view.canRefuseSideshow !== isDefender) {
    issues.push({ bucket: "rule", message: `${label}: side-show answer flags disagree for ${viewerId}` });
  }
  if (isDefender) {
    if (view.canSee || view.canChaal || view.canRaise || view.canPack || view.canShow || view.canSideshow) {
      issues.push({ bucket: "rule", message: `${label}: defender ${viewerId} offered normal actions during a pending side-show` });
    }
    if (view.chaalCost !== null || view.seeCost !== null || view.raiseTo !== null || view.sideShowTargetId !== null) {
      issues.push({ bucket: "rule", message: `${label}: defender ${viewerId} offered costs during a pending side-show` });
    }
  } else if (view.canAcceptSideshow || view.canRefuseSideshow) {
    issues.push({ bucket: "rule", message: `${label}: non-defender ${viewerId} can answer a side-show` });
  }
  return view;
}

/**
 * Bot-vs-bot Teen Patti simulation harness. After every mutation it checks
 * the 52-card inventory, pot/committed accounting, stake ladder, turn
 * invariants and personalized-view privacy; after every hand it independently
 * re-derives the winner from the physical cards and checks chips/pot payouts.
 */
export async function runTeenPattiSimulation(options: TeenPattiSimulationOptions): Promise<TeenPattiSimulationReport> {
  const startedAt = Date.now();
  const rng = createRng(options.seed ?? 0x7ee5);
  const maxErrors = options.maxErrors ?? 30;
  const report: TeenPattiSimulationReport = {
    ok: true,
    hands: 0,
    sessions: 0,
    actions: 0,
    sees: 0,
    chaals: 0,
    raises: 0,
    packs: 0,
    sideshows: 0,
    sideShowAccepts: 0,
    sideShowRefusals: 0,
    shows: 0,
    timeouts: 0,
    forceds: 0,
    lastPlayerWins: 0,
    showdownWins: 0,
    sideshowWins: 0,
    ties: 0,
    maxPlayers: 0,
    totalPot: 0,
    inventoryViolations: 0,
    ruleViolations: 0,
    outcomeViolations: 0,
    stallViolations: 0,
    errors: [],
    elapsedMs: 0,
  };
  const record = (bucket: Bucket, message: string) => {
    report.ok = false;
    if (bucket === "inventory") report.inventoryViolations += 1;
    else if (bucket === "rule") report.ruleViolations += 1;
    else if (bucket === "outcome") report.outcomeViolations += 1;
    else report.stallViolations += 1;
    if (report.errors.length < maxErrors) report.errors.push(message);
  };
  const flush = (issues: Array<{ bucket: Bucket; message: string }>, prefix: string) => {
    for (const issue of issues) record(issue.bucket, `[${prefix}] ${issue.message}`);
  };

  let sessionIndex = 0;
  let handsDone = 0;
  const targetHands = options.hands;

  while (handsDone < targetHands) {
    sessionIndex += 1;
    report.sessions += 1;
    const playerCount = options.players ?? 2 + Math.floor(rng() * 5);
    report.maxPlayers = Math.max(report.maxPlayers, playerCount);
    const settings = makeSettings(rng, sessionIndex, options.settings);
    const roomCode = `TPS${String(sessionIndex).padStart(3, "0")}`;
    const seats = Array.from({ length: playerCount }, (_, seat) => ({
      id: `t${sessionIndex}p${seat + 1}`,
      name: `Bot ${seat + 1}`,
      seat,
    }));
    const room: GameRoomContext<TeenPattiSettings> = {
      code: roomCode,
      gameType: "teen-patti",
      hostId: seats[0]!.id,
      settings,
      seats: seats.map((p) => ({ ...p, isHost: p.seat === 0, connected: true, sittingOut: false })),
    };
    const engine = new TeenPattiEngine({
      roomCode,
      settings,
      players: seats,
      rng: (n) => Math.floor(rng() * n),
    });
    let now = 1_000_000 + sessionIndex * 200_000;
    const handsThisSession = 4 + Math.floor(rng() * 10);
    let sessionHands = 0;

    while (sessionHands < handsThisSession && handsDone < targetHands) {
      const beforeHand = engine.getState();
      const eligible = room.seats.filter((p) => p.connected && !p.sittingOut);
      if (eligible.length < 2) break;
      now += 500;
      const started = engine.startRound(room, now);
      if (!started.started) {
        record("rule", `[${roomCode}] legal-seat hand failed to start: ${started.reason}`);
        break;
      }
      const dealt = engine.getState();
      const prefix = `${roomCode} hand ${dealt.handNumber}`;
      const issues: Array<{ bucket: Bucket; message: string }> = [];
      checkState(dealt, "after deal", issues);
      flush(issues, prefix);
      // Chips in stacks + chips already in the pot right after the deal; top-ups
      // happened inside startRound, so this total must hold until the pot is paid.
      const chipsAtDeal = dealt.players.reduce((sum, p) => sum + p.chips, 0) + dealt.pot;
      if (dealt.players.filter((p) => p.inHand).length !== eligible.length) {
        record("rule", `[${prefix}] dealt ${dealt.players.filter((p) => p.inHand).length} players, expected ${eligible.length}`);
      }
      if (dealt.dealerId !== eligible[0]!.id && beforeHand.dealerId === null) {
        record("rule", `[${prefix}] first dealer should be the lowest eligible seat`);
      }
      const orderedSeats = dealt.players.slice().sort((a, b) => a.seat - b.seat);
      const expectedFirst = orderedSeats[(orderedSeats.findIndex((p) => p.id === dealt.dealerId) + 1) % orderedSeats.length]!;
      if (dealt.actingPlayerId !== expectedFirst.id) {
        record("rule", `[${prefix}] first actor ${dealt.actingPlayerId} should be left of dealer (${expectedFirst.id})`);
      }

      let guard = 0;
      while (engine.phase === "BETTING") {
        if (guard++ > 400) {
          record("stall", `[${prefix}] hand exceeded 400 actions`);
          break;
        }
        const before = engine.getState();
        const actorId = before.actingPlayerId!;
        const actor = before.players.find((p) => p.id === actorId)!;
        const view = checkPrivacy(engine, before, actorId, `before ${actorId} acts`, issues);
        flush(issues.splice(0), prefix);
        // Every seated viewer's projection must be safe.
        for (const p of before.players) {
          checkPrivacy(engine, before, p.id, `audit view ${p.id}`, issues);
        }
        flush(issues.splice(0), prefix);
        const pendingSideShow = before.sideShowRequest !== null;
        if (pendingSideShow) {
          if (view.chaalCost !== null || view.seeCost !== null || view.raiseTo !== null) {
            record("rule", `[${prefix}] pending side-show exposed normal costs to ${actorId}`);
          }
          if (!view.canAcceptSideshow || !view.canRefuseSideshow) {
            record("rule", `[${prefix}] pending side-show did not offer accept/refuse to defender ${actorId}`);
          }
        } else {
          if (view.chaalCost !== (actor.seen ? before.stake * 2 : before.stake)) {
            record("rule", `[${prefix}] chaalCost ${view.chaalCost} wrong for ${actor.seen ? "seen" : "blind"} ${actorId}`);
          }
          if (view.canSee !== (!actor.seen && actor.chips >= before.stake)) {
            record("rule", `[${prefix}] canSee flag disagrees for ${actorId}`);
          }
        }

        // Random voluntary exit (leave / grace expiry) of a non-actor now and then.
        if (rng() < 0.015) {
          const candidates = before.players.filter((p) => p.inHand && !p.packed && p.id !== actorId);
          if (candidates.length > 0) {
            const target = pick(rng, candidates);
            const activeBeforeCount = before.players.filter((p) => p.inHand && !p.packed).length;
            const outcome = engine.forceFold(target.id, now);
            const after = engine.getState();
            report.forceds += 1;
            checkState(after, `after forceFold(${target.id})`, issues);
            flush(issues.splice(0), prefix);
            if (!after.players.find((p) => p.id === target.id)!.packed) {
              record("rule", `[${prefix}] forceFold did not pack ${target.id}`);
            }
            if (!after.players.find((p) => p.id === target.id)!.sittingOut) {
              record("rule", `[${prefix}] forceFold did not mark ${target.id} sitting out`);
            }
            if (activeBeforeCount > 2) {
              if (after.phase !== "BETTING" || after.actingPlayerId !== actorId) {
                record("rule", `[${prefix}] non-actor exit changed the actor from ${actorId} to ${after.actingPlayerId}`);
              }
            } else if (after.phase === "BETTING" && activeBeforeCount === 2) {
              record("rule", `[${prefix}] exit with 2 active should finish the hand`);
            }
            void outcome;
            continue;
          }
        }

        // Timeout / clock expiry.
        if (rng() < 0.045) {
          const paidBefore = before.players.find((p) => p.id === actorId)!.committed;
          const outcome = engine.applyTimeout(now + 5);
          const after = engine.getState();
          report.timeouts += 1;
          if (outcome.playerId !== actorId) record("rule", `[${prefix}] timeout playerId ${outcome.playerId} != ${actorId}`);
          const last = after.lastAction;
          if (pendingSideShow) {
            if (outcome.autoAction !== "sideshow_refuse") {
              record("rule", `[${prefix}] side-show timeout autoAction ${outcome.autoAction} != sideshow_refuse`);
            }
            if (!last || last.type !== "sideshow_refuse" || last.playerId !== actorId || last.reason !== "timeout") {
              record("rule", `[${prefix}] side-show timeout did not record a timed-out refusal for ${actorId}`);
            }
            if (after.sideShowRequest !== null || after.sideShow !== null) {
              record("rule", `[${prefix}] side-show timeout left a request or result behind`);
            }
            if (after.players.find((p) => p.id === actorId)!.packed) {
              record("rule", `[${prefix}] side-show timeout packed the defender ${actorId}`);
            }
            if (after.phase !== "BETTING") {
              record("rule", `[${prefix}] side-show timeout ended the hand (${after.phase})`);
            }
            report.sideShowRefusals += 1;
          } else {
            if (!last || last.type !== "timeout" || last.playerId !== actorId) {
              record("rule", `[${prefix}] timeout did not record a timeout for ${actorId}`);
            }
            if (!after.players.find((p) => p.id === actorId)!.packed) {
              record("rule", `[${prefix}] timeout did not pack ${actorId}`);
            }
          }
          if (after.players.find((p) => p.id === actorId)!.committed !== paidBefore) {
            record("rule", `[${prefix}] timeout changed committed chips`);
          }
          now += 100;
          checkState(after, `after timeout(${actorId})`, issues);
          for (const p of after.players) checkPrivacy(engine, after, p.id, `after timeout view ${p.id}`, issues);
          flush(issues.splice(0), prefix);
          continue;
        }

        // Normal action choice; a pending side-show only permits accept or refuse.
        let chosen: TeenPattiActionType;
        if (pendingSideShow) {
          chosen = rng() < 0.62 ? "sideshow_accept" : "sideshow_refuse";
          if (chosen === "sideshow_accept" && !view.canAcceptSideshow) {
            record("rule", `[${prefix}] view refused accept for defender ${actorId}`);
          }
          if (chosen === "sideshow_refuse" && !view.canRefuseSideshow) {
            record("rule", `[${prefix}] view refused refuse for defender ${actorId}`);
          }
        } else {
          const candidates: Array<{ type: TeenPattiActionType; weight: number }> = [{ type: "pack", weight: actor.seen ? 0.1 : 0.16 }];
          if (view.canSee) candidates.push({ type: "see", weight: 0.85 });
          if (view.canChaal) candidates.push({ type: "chaal", weight: actor.seen ? 0.95 : 1.15 });
          if (view.canRaise) candidates.push({ type: "raise", weight: 0.42 });
          if (view.canSideshow) candidates.push({ type: "sideshow", weight: 0.55 });
          if (view.canShow) candidates.push({ type: "show", weight: 0.65 });
          const totalWeight = candidates.reduce((sum, c) => sum + c.weight, 0);
          let roll = rng() * totalWeight;
          chosen = candidates[0]!.type;
          for (const c of candidates) {
            roll -= c.weight;
            if (roll <= 0) {
              chosen = c.type;
              break;
            }
          }
        }
        if (chosen === "chaal" && actor.chips < (actor.seen ? before.stake * 2 : before.stake)) {
          record("rule", `[${prefix}] view offered chaal without chips for ${actorId}`);
        }
        if (chosen === "sideshow" && actor.chips < before.stake * 2) {
          record("rule", `[${prefix}] view offered side-show without chips for ${actorId}`);
        }
        const paidBefore = actor.committed;
        try {
          now += 50 + Math.floor(rng() * 100);
          engine.applyAction(actorId, { handId: before.handId, type: chosen }, now);
          report.actions += 1;
          if (chosen === "see") report.sees += 1;
          else if (chosen === "chaal") report.chaals += 1;
          else if (chosen === "raise") report.raises += 1;
          else if (chosen === "pack") report.packs += 1;
          else if (chosen === "sideshow") report.sideshows += 1;
          else if (chosen === "sideshow_accept") report.sideShowAccepts += 1;
          else if (chosen === "sideshow_refuse") report.sideShowRefusals += 1;
          else if (chosen === "show") report.shows += 1;
        } catch (err) {
          record("rule", `[${prefix}] action ${chosen} by ${actorId} rejected: ${err instanceof Error ? err.message : String(err)}`);
          break;
        }
        const after = engine.getState();
        if (after.actionSeq !== before.actionSeq + 1) {
          record("stall", `[${prefix}] action ${chosen} did not advance actionSeq`);
        }
        if (after.players.find((p) => p.id === actorId)!.committed < paidBefore) {
          record("rule", `[${prefix}] committed chips decreased for ${actorId}`);
        }
        if (chosen === "sideshow") {
          const req = after.sideShowRequest;
          if (!req || req.challengerId !== actorId || req.amount !== before.stake * 2) {
            record("rule", `[${prefix}] side-show request record is wrong for ${actorId}`);
          }
          if (after.players.find((p) => p.id === actorId)!.committed !== paidBefore + before.stake * 2) {
            record("rule", `[${prefix}] side-show request did not escrow 2× stake for ${actorId}`);
          }
          if (after.sideShow !== null) record("rule", `[${prefix}] side-show request resolved before defender answered`);
          if (!req || after.actingPlayerId !== req.defenderId) {
            record("rule", `[${prefix}] side-show request did not hand the clock to the defender`);
          }
        } else if (chosen === "sideshow_accept") {
          if (after.sideShowRequest !== null || !after.sideShow) {
            record("rule", `[${prefix}] accepted side-show missing resolved state`);
          }
        } else if (chosen === "sideshow_refuse") {
          if (after.sideShowRequest !== null || after.sideShow !== null) {
            record("rule", `[${prefix}] refused side-show left request or result behind`);
          }
        }
        checkState(after, `after ${chosen}(${actorId})`, issues);
        for (const p of after.players) checkPrivacy(engine, after, p.id, `after ${chosen} view ${p.id}`, issues);
        flush(issues.splice(0), prefix);
      }

      // ----- Hand over: independently verify outcome -----
      const final = engine.getState();
      const result = engine.getRoundResult();
      const summary = engine.getRoundSummary();
      if (final.phase !== "HAND_COMPLETE" || !result || !summary) {
        record("outcome", `[${prefix}] hand ended in phase ${final.phase} without a round result`);
        break;
      }
      if (result.handId !== final.handId || result.handNumber !== final.handNumber) {
        record("outcome", `[${prefix}] roundResult ids disagree with state`);
      }
      if (result.totalPot !== final.pot || summary.totalPot !== final.pot) {
        record("outcome", `[${prefix}] result totalPot ${result.totalPot} != state pot ${final.pot}`);
      }
      const awarded = result.winners.reduce((sum, w) => sum + w.amount, 0);
      if (awarded !== final.pot) record("outcome", `[${prefix}] winners awarded ${awarded} != pot ${final.pot}`);
      if (summary.winners.reduce((sum, w) => sum + w.amount, 0) !== final.pot) {
        record("outcome", `[${prefix}] summary winners do not sum to pot`);
      }
      const chipsAtEnd = final.players.reduce((sum, p) => sum + p.chips, 0);
      if (chipsAtEnd !== chipsAtDeal) {
        record("outcome", `[${prefix}] chip conservation violated: ${chipsAtDeal} -> ${chipsAtEnd}`);
      }
      for (const w of result.winners) {
        if (final.players.find((p) => p.id === w.playerId)!.chips <= 0 && w.amount <= 0) {
          record("outcome", `[${prefix}] winner ${w.playerId} received nothing`);
        }
        if (w.name !== final.players.find((p) => p.id === w.playerId)!.name) {
          record("outcome", `[${prefix}] winner name mismatch for ${w.playerId}`);
        }
      }
      const activeAtEnd = final.players.filter((p) => p.inHand && !p.packed);
      if (result.reason === "last_player") {
        report.lastPlayerWins += 1;
        if (activeAtEnd.length !== 1) {
          record("outcome", `[${prefix}] last_player result with ${activeAtEnd.length} active players`);
        } else if (result.winners.length !== 1 || result.winners[0]!.playerId !== activeAtEnd[0]!.id) {
          record("outcome", `[${prefix}] last_player winner is not the sole survivor ${activeAtEnd[0]!.id}`);
        }
        if (result.showdown) record("outcome", `[${prefix}] last_player result marked as showdown`);
        if (final.showdown !== null) record("outcome", `[${prefix}] last_player result has a showdown object`);
      } else if (result.reason === "showdown" || result.reason === "showdown_tie") {
        if (result.reason === "showdown") report.showdownWins += 1;
        else report.ties += 1;
        const sd = final.showdown;
        if (!sd || sd.hands.length !== 2) {
          record("outcome", `[${prefix}] showdown result without two revealed hands`);
        } else {
          if (activeAtEnd.length !== 2) record("outcome", `[${prefix}] showdown with ${activeAtEnd.length} active players`);
          const [h1, h2] = sd.hands as [typeof sd.hands[0], typeof sd.hands[0]];
          const cmp = independentCompare(h1.cards, h2.cards);
          const expectedTie = cmp === 0;
          if (sd.tie !== expectedTie || result.tie !== expectedTie) {
            record("outcome", `[${prefix}] showdown tie flag wrong (independent cmp ${cmp})`);
          }
          if (expectedTie) {
            if (result.reason !== "showdown_tie") record("outcome", `[${prefix}] tied hands but reason ${result.reason}`);
            const ids = new Set(result.winners.map((w) => w.playerId));
            if (ids.size !== 2 || !ids.has(h1.playerId) || !ids.has(h2.playerId)) {
              record("outcome", `[${prefix}] tied pot not split between both players`);
            }
            if (new Set(result.winners.map((w) => w.amount)).size > 1 ||
                Math.abs(result.winners[0]!.amount - result.winners[1]!.amount) > 1) {
              record("outcome", `[${prefix}] tied pot split unevenly beyond the odd chip`);
            }
            const last = final.lastAction;
            if (!last || last.playerId !== h1.playerId || last.type !== "show") {
              // h1 is the actor who asked for the show.
              record("outcome", `[${prefix}] showdown actor is not the first revealed hand`);
            }
          } else {
            const expectedWinner = cmp > 0 ? h1.playerId : h2.playerId;
            if (result.reason !== "showdown") record("outcome", `[${prefix}] decisive showdown reason ${result.reason}`);
            if (result.winners.length !== 1 || result.winners[0]!.playerId !== expectedWinner) {
              record(
                "outcome",
                `[${prefix}] showdown winner ${result.winners.map((w) => w.playerId).join(",")} != independent ${expectedWinner}`,
              );
            }
            if (sd.winners.length !== 1 || sd.winners[0]!.playerId !== expectedWinner || sd.winners[0]!.amount !== final.pot) {
              record("outcome", `[${prefix}] showdown.winners disagrees with the independent winner`);
            }
            if (result.winners[0]?.handName !== evaluateTeenPattiHand(final.players.find((p) => p.id === expectedWinner)!.cards).name) {
              record("outcome", `[${prefix}] winner handName mismatch`);
            }
          }
          // Both hands are revealed to everyone and match the evaluator.
          for (const viewerId of final.players.map((p) => p.id)) {
            checkPrivacy(engine, final, viewerId, `showdown view ${viewerId}`, issues);
          }
          flush(issues.splice(0), prefix);
        }
      } else if (result.reason === "sideshow") {
        report.sideshowWins += 1;
        const ss = final.sideShow;
        if (!ss) {
          record("outcome", `[${prefix}] sideshow result without sideShow record`);
        } else {
          const cmp = independentCompare(ss.challengerCards, ss.defenderCards);
          // The challenger loses ties.
          const expectedWinner = cmp > 0 ? ss.challengerId : ss.defenderId;
          if (ss.winnerId !== expectedWinner) {
            record("outcome", `[${prefix}] side-show winner ${ss.winnerId} != independent ${expectedWinner}`);
          }
          if (ss.tie !== (cmp === 0)) record("outcome", `[${prefix}] side-show tie flag wrong`);
          if (final.players.find((p) => p.id === ss.loserId)!.packed !== true) {
            record("outcome", `[${prefix}] side-show loser was not packed`);
          }
          if (result.winners.length !== 1 || result.winners[0]!.playerId !== expectedWinner) {
            record("outcome", `[${prefix}] side-show round winner disagrees with independent winner`);
          }
          if (activeAtEnd.length === 0) {
            // fine: the loser packed leaving the winner as sole survivor
          } else if (activeAtEnd.length === 1 && activeAtEnd[0]!.id !== expectedWinner) {
            record("outcome", `[${prefix}] sole survivor is not the side-show winner`);
          }
          for (const viewerId of final.players.map((p) => p.id)) {
            checkPrivacy(engine, final, viewerId, `sideshow view ${viewerId}`, issues);
          }
          flush(issues.splice(0), prefix);
        }
      } else {
        record("outcome", `[${prefix}] unknown reason ${String(result.reason)}`);
      }
      // Physical hand comparison must agree with the engine's exported helpers.
      const [anyA, anyB] = final.players.filter((p) => p.cards.length === 3);
      if (anyA && anyB) {
        const ours = independentCompare(anyA.cards, anyB.cards);
        const theirs = compareTeenPattiHands(anyA.cards, anyB.cards);
        if (ours !== theirs) record("outcome", `[${prefix}] exported compare disagrees with independent evaluator`);
      }
      report.totalPot += final.pot;
      report.hands += 1;
      handsDone += 1;
      sessionHands += 1;
      options.onProgress?.(handsDone, targetHands);
      if (handsDone % 25 === 0) await new Promise<void>((resolve) => setImmediate(resolve));
    }
  }
  report.elapsedMs = Date.now() - startedAt;
  return report;
}

/** Evaluator self-check exported for tests: every category and the wheel ordering. */
export function teenPattiEvaluatorFacts(): {
  categories: string[];
  wheelBelowFourHigh: boolean;
  aceKingQueenTop: boolean;
  compareSamples: Array<{ a: Card[]; b: Card[]; expected: 1 | 0 | -1 }>;
} {
  const categories = ["high_card", "pair", "colour", "sequence", "pure_sequence", "trail"].map((cat) => {
    const sample: Record<string, Card[]> = {
      high_card: [{ rank: "A", suit: "s" }, { rank: "K", suit: "d" }, { rank: "9", suit: "c" }],
      pair: [{ rank: "K", suit: "s" }, { rank: "K", suit: "d" }, { rank: "9", suit: "c" }],
      colour: [{ rank: "A", suit: "s" }, { rank: "K", suit: "s" }, { rank: "9", suit: "s" }],
      sequence: [{ rank: "Q", suit: "s" }, { rank: "K", suit: "d" }, { rank: "A", suit: "c" }],
      pure_sequence: [{ rank: "Q", suit: "s" }, { rank: "K", suit: "s" }, { rank: "A", suit: "s" }],
      trail: [{ rank: "A", suit: "s" }, { rank: "A", suit: "d" }, { rank: "A", suit: "c" }],
    };
    return evaluateTeenPattiHand(sample[cat]!).name;
  });
  const wheel = evaluateTeenPattiHand([{ rank: "A", suit: "s" }, { rank: "2", suit: "d" }, { rank: "3", suit: "c" }]);
  const fourHigh = evaluateTeenPattiHand([{ rank: "2", suit: "s" }, { rank: "3", suit: "d" }, { rank: "4", suit: "c" }]);
  const compareSamples: Array<{ a: Card[]; b: Card[]; expected: 1 | 0 | -1 }> = [
    {
      a: [{ rank: "2", suit: "s" }, { rank: "3", suit: "d" }, { rank: "4", suit: "c" }],
      b: [{ rank: "A", suit: "s" }, { rank: "2", suit: "d" }, { rank: "3", suit: "c" }],
      expected: 1,
    },
    {
      a: [{ rank: "Q", suit: "s" }, { rank: "K", suit: "s" }, { rank: "A", suit: "s" }],
      b: [{ rank: "A", suit: "c" }, { rank: "A", suit: "d" }, { rank: "A", suit: "h" }],
      expected: -1,
    },
    {
      a: [{ rank: "A", suit: "s" }, { rank: "K", suit: "d" }, { rank: "9", suit: "c" }],
      b: [{ rank: "A", suit: "h" }, { rank: "K", suit: "c" }, { rank: "9", suit: "d" }],
      expected: 0,
    },
    {
      a: [{ rank: "2", suit: "s" }, { rank: "2", suit: "d" }, { rank: "K", suit: "c" }],
      b: [{ rank: "2", suit: "h" }, { rank: "2", suit: "c" }, { rank: "Q", suit: "s" }],
      expected: 1,
    },
    {
      a: [{ rank: "A", suit: "s" }, { rank: "K", suit: "s" }, { rank: "9", suit: "s" }],
      b: [{ rank: "Q", suit: "s" }, { rank: "J", suit: "d" }, { rank: "T", suit: "c" }],
      expected: -1,
    },
  ];
  return {
    categories,
    wheelBelowFourHigh: wheel.tiebreak[0]! < fourHigh.tiebreak[0]!,
    aceKingQueenTop: evaluateTeenPattiHand([{ rank: "Q", suit: "d" }, { rank: "K", suit: "d" }, { rank: "A", suit: "d" }]).tiebreak[0] === 14,
    compareSamples,
  };
}
