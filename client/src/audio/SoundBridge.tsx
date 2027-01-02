import { useEffect } from "react";
import { summarizeShowdown } from "@stj/shared";
import type {
  CallbreakPublicState,
  PokerPublicState,
  RoomView,
  RummyPublicState,
  TeenPattiPublicState,
  UnoPublicState,
} from "@stj/shared";
import { useRoomStore } from "@/store/roomStore";
import { isAudioUnlocked, playCue, unlockAudio, useAudioStore, type CueName } from "@/audio/sound";

/**
 * Bridges authoritative, server-pushed room snapshots to the sound engine.
 * Cues are never fired optimistically from local clicks — they are derived by
 * diffing the next server snapshot against the previous one.
 */
const timers = new Set<ReturnType<typeof setTimeout>>();

function later(fn: () => void, ms: number): void {
  const t = setTimeout(() => {
    timers.delete(t);
    fn();
  }, ms);
  timers.add(t);
}

function clearTimers(): void {
  for (const t of timers) clearTimeout(t);
  timers.clear();
}

function lastSeq<T extends { seq: number }>(records: readonly T[] | undefined): number {
  if (!records || records.length === 0) return 0;
  return records.reduce((max, r) => (r.seq > max ? r.seq : max), 0);
}

function playDealSequence(count: number, delay = 70, spacing = 95): void {
  for (let i = 0; i < count; i++) {
    later(() => playCue("card-deal", { gain: 0.8 + (i % 2) * 0.12 }), delay + i * spacing);
  }
}

function handlePoker(prev: PokerPublicState | null, next: PokerPublicState | null): void {
  if (!next || next.phase === "WAITING") return;
  const prevHandId = prev?.handId ?? null;

  if (next.handId && next.handId !== prevHandId) {
    // New hand dealt by the server: shuffle → staggered deal flicks.
    playCue("shuffle", { gain: 0.75 });
    playDealSequence(Math.min(6, Math.max(3, next.players.length * 2)), 90, 90);
    return;
  }
  if (!prev || prev.handId !== next.handId) return;

  // Board cards flipped face-up.
  const prevBoard = prev.board.length;
  if (next.board.length > prevBoard) {
    for (let i = prevBoard; i < next.board.length; i++) {
      later(() => playCue("card-play", { gain: 1, rate: 1 + (i - prevBoard) * 0.02 }), (i - prevBoard) * 110);
    }
  }

  // Wager / check / fold actions pushed by the server.
  const prevSeq = lastSeq(prev.actions);
  const fresh = next.actions.filter((a) => a.seq > prevSeq);
  for (const action of fresh) {
    if (!action) continue;
    switch (action.type) {
      case "fold":
        playCue("fold", { gain: 0.8 });
        break;
      case "check":
        playCue("chip", { gain: 0.42, rate: 0.92 });
        break;
      case "call":
        playCue("chip", { gain: 0.72 });
        break;
      case "bet":
      case "raise":
      case "allin":
        playCue("bet", { gain: action.type === "allin" ? 1 : 0.9 });
        break;
      default:
        playCue("chip", { gain: 0.5 });
    }
  }

  // Hand settled.
  if (next.phase === "HAND_COMPLETE" && prev.phase !== "HAND_COMPLETE" && next.winners.length > 0) {
    const summary = summarizeShowdown(
      next.showdown,
      next.winners.map((w) => w.playerId),
    );
    const won = summary.potWinnerIds.includes(next.yourId);
    if (won) playCue("win");
    else playCue("lose");
  }
}

function handleUno(prev: UnoPublicState | null, next: UnoPublicState | null): void {
  if (!next || next.phase === "WAITING") return;
  const prevRoundId = prev?.roundId ?? null;

  if (next.roundId && next.roundId !== prevRoundId) {
    playCue("shuffle", { gain: 0.75 });
    playDealSequence(Math.min(7, Math.max(3, next.players.length * 2)), 90, 85);
    return;
  }
  if (!prev || prev.roundId !== next.roundId) return;

  const prevSeq = lastSeq(prev.actions);
  const fresh = next.actions.filter((a) => a.seq > prevSeq);
  let playedCardInAction = false;
  for (const action of fresh) {
    if (!action) continue;
    switch (action.type) {
      case "play":
        playedCardInAction = true;
        playCue("card-play", { gain: 1 });
        break;
      case "draw":
        playCue("card-draw", { gain: 1 });
        if (action.drawCount > 1) {
          later(() => playCue("card-draw", { gain: 0.7, rate: 1.04 }), 95);
        }
        break;
      case "pass":
        playCue("chip", { gain: 0.4, rate: 0.9 });
        break;
      case "choose_color":
        playCue("tick", { gain: 0.75, rate: 0.88 });
        break;
      case "call_uno":
        playCue("chip", { gain: 0.66, rate: 1.1 });
        break;
      case "challenge_uno":
        playCue("fold", { gain: 0.65 });
        break;
      case "timeout":
      case "auto":
      case "forced":
        playCue("fold", { gain: 0.62 });
        break;
      default:
        playCue("card-play", { gain: 0.7 });
    }
  }

  // A top card can also change from a timeout/forced transition without a
  // matching play record — catch that via the public top-card id.
  if (!playedCardInAction && prev.topCard?.id !== next.topCard?.id && next.topCard) {
    playCue("card-play", { gain: 0.85 });
  }

  if (next.phase === "ROUND_COMPLETE" && prev.phase !== "ROUND_COMPLETE" && next.roundResult) {
    const won =
      next.roundResult.winnerId === next.yourId || next.matchWinnerId === next.yourId;
    if (won) playCue("win");
    else playCue("lose");
  }
}

function handleRummy(prev: RummyPublicState | null, next: RummyPublicState | null): void {
  if (!next || next.phase === "WAITING") return;
  if (next.roundId && next.roundId !== prev?.roundId) {
    playCue("shuffle", { gain: 0.75 });
    playDealSequence(Math.min(8, Math.max(3, next.players.length * 2)), 90, 85);
    return;
  }
  if (!prev || prev.roundId !== next.roundId) return;
  const prevSeq = lastSeq(prev.actions);
  const fresh = next.actions.filter((action) => action.seq > prevSeq);
  for (const action of fresh) {
    if (action.type === "draw") playCue("card-draw");
    else if (action.type === "discard") playCue("card-play");
    else if (action.type === "declare") {
      if (action.playerId === next.yourId) playCue("win");
      else playCue("lose");
    }
    else if (action.type === "timeout" || action.type === "forced") playCue("fold", { gain: 0.65 });
  }
  if (next.phase === "ROUND_COMPLETE" && prev.phase !== "ROUND_COMPLETE" && !fresh.some((a) => a.type === "declare")) {
    if (next.winnerId === next.yourId) playCue("win");
    else playCue("lose");
  }
}

function handleTeenPatti(
  prev: TeenPattiPublicState | null,
  next: TeenPattiPublicState | null,
): void {
  if (!next || next.phase === "WAITING") return;
  const prevHandId = prev?.handId ?? null;

  if (next.handId && next.handId !== prevHandId) {
    // New hand dealt: shuffle → staggered deal flicks for the seats.
    playCue("shuffle", { gain: 0.75 });
    playDealSequence(Math.min(6, Math.max(3, next.players.length * 2)), 90, 92);
    return;
  }
  if (!prev || prev.handId !== next.handId) return;

  const prevSeq = lastSeq(prev.actions);
  const fresh = next.actions.filter((a) => a.seq > prevSeq);
  for (const action of fresh) {
    if (!action) continue;
    switch (action.type) {
      case "see":
        playCue("card-play", { gain: 0.62 });
        break;
      case "chaal":
        playCue("chip", { gain: 0.6 });
        break;
      case "raise":
        playCue("bet", { gain: 0.85 });
        break;
      case "pack":
        playCue("fold", { gain: 0.8 });
        break;
      case "sideshow":
        playCue("card-play", { gain: 0.9 });
        break;
      case "sideshow_accept":
        playCue("card-play", { gain: 0.95 });
        break;
      case "sideshow_refuse":
        playCue("fold", { gain: 0.48 });
        break;
      case "show":
        playCue("card-play", { gain: 1 });
        break;
      case "timeout":
      case "forced":
        playCue("fold", { gain: 0.62 });
        break;
      default:
        playCue("chip", { gain: 0.5 });
    }
  }

  if (next.phase === "HAND_COMPLETE" && prev.phase !== "HAND_COMPLETE" && next.roundResult) {
    const won = next.roundResult.winners.some((w) => w.playerId === next.yourId);
    if (won) playCue("win");
    else playCue("lose");
  }
}

function handleCallbreak(prev: CallbreakPublicState | null, next: CallbreakPublicState | null): void {
  if (!next || next.phase === "WAITING") return;
  const prevDealId = prev?.dealId ?? null;

  if (next.dealId && next.dealId !== prevDealId) {
    playCue("shuffle", { gain: 0.75 });
    playDealSequence(Math.min(8, Math.max(4, next.players.length * 2)), 90, 85);
    return;
  }
  if (!prev || prev.dealId !== next.dealId) return;

  const prevSeq = lastSeq(prev.actions);
  const fresh = next.actions.filter((a) => a.seq > prevSeq);
  for (const action of fresh) {
    if (!action) continue;
    switch (action.type) {
      case "bid":
        playCue("chip", { gain: 0.5 });
        break;
      case "play":
        playCue("card-play", { gain: 0.95 });
        break;
      case "timeout":
      case "auto":
        if (action.bid !== null) playCue("chip", { gain: 0.36, rate: 0.94 });
        else playCue("card-play", { gain: 0.7, rate: 0.96 });
        break;
      case "forced":
        playCue("fold", { gain: 0.62 });
        break;
      default:
        playCue("card-play", { gain: 0.7 });
    }
  }

  if (
    (next.phase === "DEAL_COMPLETE" || next.phase === "MATCH_COMPLETE") &&
    prev.phase !== next.phase &&
    next.roundResult
  ) {
    const winners =
      next.phase === "MATCH_COMPLETE"
        ? next.roundResult.matchWinnerIds ?? []
        : next.roundResult.dealWinnerIds;
    if (winners.includes(next.yourId)) playCue("win");
    else playCue("lose");
  }
}

interface TickTracker {
  key: string;
  lastSec: number;
}

function activeDeadline(view: RoomView | null): { deadline: number | null; active: boolean } {
  if (!view) return { deadline: null, active: false };
  if (view.poker) {
    const p = view.poker;
    const active = p.phase !== "WAITING" && p.phase !== "HAND_COMPLETE";
    return { deadline: active ? p.actionDeadline : null, active };
  }
  if (view.uno) {
    const u = view.uno;
    const active =
      u.phase === "AWAITING_PLAY" ||
      u.phase === "AWAITING_WILD_COLOR" ||
      u.phase === "AWAITING_UNO_CHALLENGE";
    return { deadline: active ? u.actionDeadline : null, active };
  }
  if (view.rummy) {
    const r = view.rummy;
    const active = r.phase === "DRAW" || r.phase === "DISCARD";
    return { deadline: active ? r.actionDeadline : null, active };
  }
  if (view.teenPatti) {
    const t = view.teenPatti;
    const active = t.phase === "BETTING";
    return { deadline: active ? t.actionDeadline : null, active };
  }
  if (view.callbreak) {
    const c = view.callbreak;
    const active = c.phase === "BIDDING" || c.phase === "PLAYING";
    return { deadline: active ? c.actionDeadline : null, active };
  }
  return { deadline: null, active: false };
}

/** Mount once at the app root. Handles audio unlock gestures + event cues. */
export default function SoundBridge() {
  useEffect(() => {
    const gesture = () => {
      void unlockAudio();
    };
    const events: Array<keyof WindowEventMap> = ["pointerdown", "touchstart", "keydown", "click"];
    for (const ev of events) window.addEventListener(ev, gesture, { capture: true, passive: true });

    // Some browsers suspend the context again after backgrounding — resume on
    // the next gesture via the same listeners, and keep store state in sync.
    const syncUnlocked = () => {
      const state = useAudioStore.getState();
      const running = isAudioUnlocked();
      if (running !== state.unlocked) state.setUnlocked(running);
    };

    let prevView: RoomView | null = useRoomStore.getState().view;
    const unsubscribe = useRoomStore.subscribe((state, prevState) => {
      if (state.view === prevState.view) return;
      const next = state.view;
      const prev = prevView;
      prevView = next;
      if (!next) return;
      if (!prev || prev.room.code !== next.room.code) {
        // Joining/resuming an existing room: only cue a turn timer, not stale
        // state transitions. If it is a live hand we can softly cue a deal.
        return;
      }
      handlePoker(prev.poker, next.poker);
      handleUno(prev.uno, next.uno);
      handleRummy(prev.rummy, next.rummy);
      handleTeenPatti(prev.teenPatti, next.teenPatti);
      handleCallbreak(prev.callbreak, next.callbreak);
    });

    // Turn-timer cue: a soft brass tick in the final five seconds, slightly
    // more urgent in the last two. Driven by the server's absolute deadline.
    const ticker: TickTracker = { key: "", lastSec: -1 };
    const interval = setInterval(() => {
      syncUnlocked();
      const state = useRoomStore.getState();
      const view = state.view;
      const { deadline, active } = activeDeadline(view);
      if (!view || !active || deadline === null) {
        ticker.key = "";
        ticker.lastSec = -1;
        return;
      }
      const remaining = deadline - (Date.now() + state.serverOffset);
      const sec = Math.ceil(remaining / 1000);
      const key = `${view.room.code}:${deadline}`;
      if (key !== ticker.key) {
        ticker.key = key;
        ticker.lastSec = -1;
      }
      if (remaining <= 0 || sec > 5 || sec < 1) return;
      if (sec === ticker.lastSec) return;
      ticker.lastSec = sec;
      if (sec <= 1) playCue("tick-final");
      else if (sec <= 3) playCue("tick-urgent");
      else playCue("tick");
    }, 120);

    return () => {
      for (const ev of events) window.removeEventListener(ev, gesture, { capture: true });
      unsubscribe();
      clearInterval(interval);
      clearTimers();
    };
  }, []);

  return null;
}

/** Convenience for UI: count of remaining timer seconds from server deadline. */
export function timerCueName(sec: number): CueName {
  if (sec <= 1) return "tick-final";
  if (sec <= 3) return "tick-urgent";
  return "tick";
}
