import { create } from "zustand";

/**
 * Persistent (per browser session) audio preferences + a tiny Web Audio
 * playback engine for the club's restrained cue set. Every asset is preloaded
 * as a decoded AudioBuffer and every play creates a fresh source node, so
 * overlapping cues never cut each other off.
 */

export type CueName =
  | "card-deal"
  | "card-draw"
  | "card-play"
  | "shuffle"
  | "chip"
  | "bet"
  | "fold"
  | "win"
  | "lose"
  | "tick"
  | "tick-urgent"
  | "tick-final";

interface CueDef {
  file: string;
  gain: number;
  rate?: number;
}

const CUES: Record<CueName, CueDef> = {
  "card-deal": { file: "/audio/card-deal.wav", gain: 0.85 },
  "card-draw": { file: "/audio/card-draw.wav", gain: 0.8 },
  "card-play": { file: "/audio/card-play.wav", gain: 0.95 },
  shuffle: { file: "/audio/shuffle.wav", gain: 0.5 },
  chip: { file: "/audio/chip.wav", gain: 0.55 },
  bet: { file: "/audio/bet.wav", gain: 0.8 },
  fold: { file: "/audio/fold.wav", gain: 0.75 },
  win: { file: "/audio/win.wav", gain: 0.9 },
  lose: { file: "/audio/lose.wav", gain: 0.85 },
  tick: { file: "/audio/tick.wav", gain: 0.55 },
  "tick-urgent": { file: "/audio/tick-urgent.wav", gain: 0.75 },
  "tick-final": { file: "/audio/tick-final.wav", gain: 0.9 },
};

const STORAGE_KEY = "stj.audio.v1";

function readPrefs(): { muted: boolean; volume: number } {
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as { muted?: unknown; volume?: unknown };
      const muted = parsed.muted === true;
      const volume =
        typeof parsed.volume === "number" && Number.isFinite(parsed.volume)
          ? Math.min(1, Math.max(0, parsed.volume))
          : 0.7;
      return { muted, volume };
    }
  } catch {
    /* storage unavailable */
  }
  return { muted: false, volume: 0.7 };
}

function writePrefs(muted: boolean, volume: number): void {
  try {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify({ muted, volume }));
  } catch {
    /* ignore */
  }
}

interface AudioStoreState {
  muted: boolean;
  volume: number;
  unlocked: boolean;
  setMuted(muted: boolean): void;
  setVolume(volume: number): void;
  toggleMuted(): void;
  setUnlocked(unlocked: boolean): void;
}

const initialPrefs = typeof window !== "undefined" ? readPrefs() : { muted: false, volume: 0.7 };

export const useAudioStore = create<AudioStoreState>()((set, get) => ({
  muted: initialPrefs.muted,
  volume: initialPrefs.volume,
  unlocked: false,
  setMuted(muted) {
    const { volume } = get();
    writePrefs(muted, volume);
    set({ muted });
  },
  setVolume(volume) {
    const clamped = Math.min(1, Math.max(0, volume));
    const { muted } = get();
    writePrefs(muted, clamped);
    set({ volume: clamped });
  },
  toggleMuted() {
    const next = !get().muted;
    get().setMuted(next);
    if (!next) void unlockAudio();
  },
  setUnlocked(unlocked) {
    if (get().unlocked !== unlocked) set({ unlocked });
  },
}));

/* ------------------------------------------------------------------ */
/* Web Audio engine                                                    */
/* ------------------------------------------------------------------ */

let ctx: AudioContext | null = null;
let master: GainNode | null = null;
const encoded = new Map<CueName, ArrayBuffer>();
const decoded = new Map<CueName, AudioBuffer>();
let preloadStarted = false;
let decodePromise: Promise<void> | null = null;

const debug = {
  plays: {} as Record<string, number>,
  dropped: 0,
  overlaps: 0,
  lastCue: null as CueName | null,
  lastPlayedAt: 0,
};

function markPlaying(): void {
  debug.overlaps += 1;
}

function preload(): void {
  if (preloadStarted || typeof window === "undefined" || typeof fetch !== "function") return;
  preloadStarted = true;
  for (const [name, def] of Object.entries(CUES) as Array<[CueName, CueDef]>) {
    void fetch(def.file)
      .then((res) => (res.ok ? res.arrayBuffer() : Promise.reject(new Error(String(res.status)))))
      .then((buf) => {
        encoded.set(name, buf);
        if (ctx) void decodeOne(name);
      })
      .catch(() => {
        /* a missing cue must never break play */
      });
  }
}

preload();

function getContext(): AudioContext | null {
  if (typeof window === "undefined") return null;
  if (ctx) return ctx;
  const AC: typeof AudioContext | undefined =
    window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AC) return null;
  try {
    ctx = new AC();
    master = ctx.createGain();
    master.gain.value = 1;
    master.connect(ctx.destination);
    ctx.addEventListener("statechange", () => {
      useAudioStore.getState().setUnlocked(ctx?.state === "running");
      if (ctx?.state === "running") void decodeAll();
    });
  } catch {
    ctx = null;
    master = null;
  }
  return ctx;
}

async function decodeOne(name: CueName): Promise<void> {
  if (!ctx || decoded.has(name)) return;
  const raw = encoded.get(name);
  if (!raw) return;
  try {
    // decodeAudioData detaches the ArrayBuffer in some browsers — copy first.
    const copy = raw.slice(0);
    const audioBuf = await ctx.decodeAudioData(copy);
    decoded.set(name, audioBuf);
  } catch {
    /* ignore invalid cue */
  }
}

async function decodeAll(): Promise<void> {
  if (!ctx) return;
  if (!decodePromise) {
    decodePromise = Promise.all((Object.keys(CUES) as CueName[]).map((n) => decodeOne(n))).then(() => undefined);
  }
  await decodePromise;
}

/**
 * Must be called from inside a user gesture (pointerdown/keydown/touchstart).
 * Creates/resumes the AudioContext, then decodes the preloaded cues. Safe to
 * call repeatedly; returns true when the context is running.
 */
export async function unlockAudio(): Promise<boolean> {
  const c = getContext();
  if (!c) return false;
  try {
    if (c.state !== "running") await c.resume();
  } catch {
    /* still suspended until a real gesture */
  }
  await decodeAll();
  const running = c.state === "running";
  useAudioStore.getState().setUnlocked(running);
  return running;
}

/** Whether a real user gesture has unlocked playback. */
export function isAudioUnlocked(): boolean {
  return !!ctx && ctx.state === "running";
}

export function audioContextState(): string {
  if (typeof window === "undefined") return "unsupported";
  if (!ctx) return "uninitialized";
  return ctx.state;
}

export interface PlayOptions {
  /** Additional gain multiplier (0..2). */
  gain?: number;
  /** Playback-rate multiplier (pitch/tempo shift). */
  rate?: number;
  /** Scheduling delay in ms from now. */
  delayMs?: number;
}

/** Play a cue through a fresh AudioBufferSourceNode (overlap-safe). */
export function playCue(name: CueName, opts: PlayOptions = {}): boolean {
  const state = useAudioStore.getState();
  if (state.muted || state.volume <= 0) return false;
  const c = getContext();
  if (!c || c.state !== "running" || !master) {
    debug.dropped += 1;
    return false;
  }
  const buffer = decoded.get(name);
  if (!buffer) {
    debug.dropped += 1;
    void decodeOne(name);
    return false;
  }
  const def = CUES[name];
  try {
    const src = c.createBufferSource();
    src.buffer = buffer;
    src.playbackRate.value = (def.rate ?? 1) * (opts.rate ?? 1);
    const g = c.createGain();
    const baseGain = def.gain * state.volume * (opts.gain ?? 1);
    g.gain.value = Math.min(1.5, Math.max(0, baseGain));
    src.connect(g);
    g.connect(master);
    const when = c.currentTime + Math.max(0, (opts.delayMs ?? 0) / 1000);
    src.start(when);
    markPlaying();
    debug.plays[name] = (debug.plays[name] ?? 0) + 1;
    debug.lastCue = name;
    debug.lastPlayedAt = Date.now();
    return true;
  } catch {
    debug.dropped += 1;
    return false;
  }
}

export function cueNames(): CueName[] {
  return Object.keys(CUES) as CueName[];
}

/** Test/diagnostic hook: inspect autoplay unlock + playback counters. */
export function audioDebugState() {
  return {
    unlocked: useAudioStore.getState().unlocked,
    contextState: audioContextState(),
    muted: useAudioStore.getState().muted,
    volume: useAudioStore.getState().volume,
    loaded: decoded.size,
    total: Object.keys(CUES).length,
    encoded: encoded.size,
    plays: { ...debug.plays },
    overlaps: debug.overlaps,
    dropped: debug.dropped,
    lastCue: debug.lastCue,
    lastPlayedAt: debug.lastPlayedAt,
  };
}

if (typeof window !== "undefined") {
  (window as unknown as Record<string, unknown>).__stjAudio = {
    state: audioDebugState,
    unlock: unlockAudio,
    play: playCue,
    unlockState: audioContextState,
  };
}
