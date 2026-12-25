import { create } from "zustand";
import type {
  Ack,
  Card,
  CreateRoomPayload,
  CreateRoomResult,
  GameAction,
  JoinRoomPayload,
  JoinRoomResult,
  RoomLookupResult,
  RoomSettings,
  RoomView,
  ShowdownResult,
  UnoAction,
  UnoSettings,
  RummySettings,
  RummyAction,
  TeenPattiAction,
  TeenPattiSettings,
  CallbreakAction,
  CallbreakSettings,
} from "@stj/shared";
import { connectSocket, emitAck, getSocket } from "@/lib/socket";
import { getLeaveConfirmation } from "@/lib/leavePrompt";

export interface StoredSession {
  code: string;
  playerToken: string;
  playerId: string;
  gameType?: RoomView["room"]["gameType"];
}

export interface LastResult {
  roomCode: string;
  handId: string;
  handNumber: number;
  totalPot: number;
  board: Card[];
  winners: Array<{ playerId: string; name: string; amount: number }>;
  showdown: ShowdownResult | null;
}

export interface Toast {
  id: number;
  kind: "error" | "info";
  message: string;
  code?: string;
}

interface RoomStoreState {
  view: RoomView | null;
  session: StoredSession | null;
  connected: boolean;
  resuming: boolean;
  pendingAction: boolean;
  toast: Toast | null;
  lastResult: LastResult | null;
  serverOffset: number;
  chatCollapsed: boolean;
  /** Collapsible parlor/chat side drawer — closed by default during play. */
  drawerOpen: boolean;
  setToast(toast: Omit<Toast, "id"> | null): void;
  setChatCollapsed(collapsed: boolean): void;
  setDrawerOpen(open: boolean): void;
  createRoom(input: CreateRoomPayload): Promise<boolean>;
  joinRoom(input: JoinRoomPayload): Promise<boolean>;
  lookupRoom(code: string): Promise<RoomLookupResult | null>;
  updateSettings(
    settings:
      | Partial<RoomSettings>
      | Partial<UnoSettings>
      | Partial<RummySettings>
      | Partial<TeenPattiSettings>
      | Partial<CallbreakSettings>,
  ): Promise<boolean>;
  startGame(): Promise<boolean>;
  kickPlayer(targetId: string): Promise<boolean>;
  submitAction(action: GameAction | UnoAction | RummyAction | TeenPattiAction | CallbreakAction): Promise<boolean>;
  sendChat(text: string): Promise<boolean>;
  leaveRoom(): Promise<void>;
  resume(): Promise<void>;
  sync(): Promise<void>;
}

const STORAGE_KEY = "stj.session.v1";
let toastTimer: ReturnType<typeof setTimeout> | null = null;
let toastSeq = 0;

function readStoredSession(): StoredSession | null {
  try {
    const raw = typeof localStorage !== "undefined" ? localStorage.getItem(STORAGE_KEY) : null;
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredSession>;
    if (
      typeof parsed.code === "string" &&
      typeof parsed.playerToken === "string" &&
      typeof parsed.playerId === "string"
    ) {
      return {
        code: parsed.code,
        playerToken: parsed.playerToken,
        playerId: parsed.playerId,
        ...(parsed.gameType === "holdem" ||
        parsed.gameType === "uno" ||
        parsed.gameType === "rummy" ||
        parsed.gameType === "teen-patti" ||
        parsed.gameType === "callbreak"
          ? { gameType: parsed.gameType }
          : {}),
      };
    }
  } catch {
    /* storage unavailable or corrupt — start fresh */
  }
  return null;
}

function writeStoredSession(session: StoredSession | null): void {
  try {
    if (typeof localStorage === "undefined") return;
    if (session) localStorage.setItem(STORAGE_KEY, JSON.stringify(session));
    else localStorage.removeItem(STORAGE_KEY);
  } catch {
    /* ignore quota / privacy mode */
  }
}

function buildLastResult(view: RoomView): LastResult | null {
  const p = view.poker;
  if (!p || p.phase !== "HAND_COMPLETE" || p.handNumber <= 0 || p.winners.length === 0) return null;
  const names = new Map(p.players.map((pl) => [pl.id, pl.name]));
  return {
    roomCode: view.room.code,
    handId: p.handId ?? `${view.room.code}-H${p.handNumber}`,
    handNumber: p.handNumber,
    totalPot: p.pots.reduce((sum, pot) => sum + pot.amount, 0) || p.pot,
    board: p.board,
    winners: p.winners.map((w) => ({
      playerId: w.playerId,
      name: names.get(w.playerId) ?? "Player",
      amount: w.amount,
    })),
    showdown: p.showdown,
  };
}

/** Read persisted seat once, before the store's initial state is created. */
const initialSession: StoredSession | null =
  typeof window !== "undefined" ? readStoredSession() : null;

export const useRoomStore = create<RoomStoreState>()((set, get) => {
  const applyView = (view: RoomView): void => {
    set((state) => {
      const offset = view.serverTime - Date.now();
      const sameRoom = state.view?.room.code === view.room.code || state.lastResult?.roomCode === view.room.code;
      if (state.view && state.view.room.code === view.room.code && view.room.version < state.view.room.version) {
        return { serverOffset: offset };
      }
      const fresh = buildLastResult(view);
      const baseResult = sameRoom ? state.lastResult : null;
      const lastResult = fresh ?? baseResult;
      return { view, serverOffset: offset, lastResult };
    });
  };

  const failFrom = (error: { code: string; message: string }): void => {
    get().setToast({ kind: "error", message: error.message, code: error.code });
  };

  const clearSession = (): void => {
    writeStoredSession(null);
    set({ session: null, view: null, lastResult: null, resuming: false, pendingAction: false, drawerOpen: false });
  };

  const request = async <T>(event: string, payload: unknown): Promise<T | null> => {
    const res = await emitAck<T>(event, payload);
    if (res.ok) return (res as { ok: true; data: T }).data;
    failFrom(res.error);
    return null;
  };

  const leavePreviousRoomForReplacement = async (): Promise<boolean> => {
    if (!get().session) return true;
    if (!get().view) await get().resume();
    const leaveMessage = getLeaveConfirmation(get().view);
    if (leaveMessage && !window.confirm(leaveMessage)) return false;
    await get().leaveRoom();
    return true;
  };

  let initialized = false;
  const init = (): void => {
    if (initialized) return;
    initialized = true;
    const socket = getSocket();
    socket.on("connect", () => {
      set({ connected: true });
    });
    socket.on("disconnect", () => {
      set({ connected: false });
    });
    socket.on("connect_error", () => {
      set({ connected: false });
    });
    socket.on("room:state", (view: RoomView) => {
      const session = get().session;
      if (!session) return;
      if (view.room.code !== session.code) return;
      applyView(view);
    });
    socket.on("room:kicked", (payload: { code?: string }) => {
      const session = get().session;
      if (!session || (payload?.code && payload.code !== session.code)) return;
      clearSession();
      get().setToast({ kind: "info", message: "The host removed you from the room." });
    });
    socket.on("room:closed", (payload: { code?: string }) => {
      const session = get().session;
      if (!session || (payload?.code && payload.code !== session.code)) return;
      clearSession();
      get().setToast({ kind: "info", message: "The room has closed." });
    });
    socket.on("room:replaced", () => {
      clearSession();
      get().setToast({ kind: "info", message: "This seat was opened in another window." });
    });

    if (initialSession) {
      connectSocket().catch(() => {
        /* offline — the connection banner handles it; socket reconnects on its own */
      });
    }
  };
  init();

  return {
    view: null,
    session: initialSession,
    connected: false,
    resuming: false,
    pendingAction: false,
    toast: null,
    lastResult: null,
    serverOffset: 0,
    chatCollapsed: false,
    drawerOpen: false,

    setToast(toast) {
      if (toastTimer) clearTimeout(toastTimer);
      toastTimer = null;
      if (!toast) {
        set({ toast: null });
        return;
      }
      const entry: Toast = { ...toast, id: ++toastSeq };
      set({ toast: entry });
      toastTimer = setTimeout(() => {
        if (get().toast?.id === entry.id) set({ toast: null });
      }, 4500);
    },

    setChatCollapsed(collapsed) {
      set({ chatCollapsed: collapsed });
    },

    setDrawerOpen(open) {
      set({ drawerOpen: open });
    },

    async createRoom(input) {
      if (!(await leavePreviousRoomForReplacement())) return false;
      try {
        await connectSocket();
      } catch (err) {
        get().setToast({
          kind: "error",
          code: "OFFLINE",
          message: err instanceof Error ? err.message : "Could not reach the card room server.",
        });
        return false;
      }
      set({ connected: true });
      const res = await emitAck<CreateRoomResult>("room:create", input);
      if (!res.ok) {
        failFrom(res.error);
        return false;
      }
      const data = (res as { ok: true; data: CreateRoomResult }).data;
      const session: StoredSession = {
        code: data.code,
        playerToken: data.playerToken,
        playerId: data.playerId,
        gameType: data.room.room.gameType,
      };
      writeStoredSession(session);
      set({ session, connected: true, resuming: false });
      applyView(data.room);
      return true;
    },

    async joinRoom(input) {
      const targetCode = input.code.trim().toUpperCase();
      if (get().session?.code === targetCode) {
        await get().resume();
        return !!get().view;
      }
      if (!(await leavePreviousRoomForReplacement())) return false;
      try {
        await connectSocket();
      } catch (err) {
        get().setToast({
          kind: "error",
          code: "OFFLINE",
          message: err instanceof Error ? err.message : "Could not reach the card room server.",
        });
        return false;
      }
      set({ connected: true });
      const res = await emitAck<JoinRoomResult>("room:join", input);
      if (!res.ok) {
        failFrom(res.error);
        return false;
      }
      const data = (res as { ok: true; data: JoinRoomResult }).data;
      const session: StoredSession = {
        code: data.code,
        playerToken: data.playerToken,
        playerId: data.playerId,
        gameType: data.room.room.gameType,
      };
      writeStoredSession(session);
      set({ session, connected: true, resuming: false });
      applyView(data.room);
      return true;
    },

    async lookupRoom(code) {
      try {
        await connectSocket();
      } catch (err) {
        get().setToast({
          kind: "error",
          code: "OFFLINE",
          message: err instanceof Error ? err.message : "Could not reach the card room server.",
        });
        return null;
      }
      set({ connected: true });
      const res = await emitAck<RoomLookupResult>("room:lookup", { code });
      if (!res.ok) {
        failFrom(res.error);
        return null;
      }
      return (res as { ok: true; data: RoomLookupResult }).data;
    },

    async updateSettings(settings) {
      const session = get().session;
      if (!session) return false;
      const data = await request<RoomView>("room:updateSettings", { code: session.code, settings });
      if (!data) return false;
      applyView(data);
      return true;
    },

    async startGame() {
      const session = get().session;
      if (!session) return false;
      set({ pendingAction: true });
      const data = await request<RoomView>("game:start", { code: session.code });
      set({ pendingAction: false });
      if (!data) return false;
      applyView(data);
      return true;
    },

    async kickPlayer(targetId) {
      const session = get().session;
      if (!session) return false;
      const res = await emitAck<{ targetId: string }>("room:kick", { code: session.code, playerId: targetId });
      if (!res.ok) {
        failFrom(res.error);
        return false;
      }
      return true;
    },

    async submitAction(action) {
      const { session, pendingAction } = get();
      if (!session || pendingAction) return false;
      set({ pendingAction: true });
      const res = await emitAck<{ accepted: true }>("game:action", { code: session.code, action });
      set({ pendingAction: false });
      if (!res.ok) {
        failFrom(res.error);
        return false;
      }
      return true;
    },

    async sendChat(text) {
      const session = get().session;
      if (!session) return false;
      const res = await emitAck("room:chat", { code: session.code, text });
      if (!res.ok) {
        failFrom(res.error);
        return false;
      }
      return true;
    },

    async leaveRoom() {
      const session = get().session;
      if (!session) return;
      const code = session.code;
      const socket = getSocket();
      clearSession();
      if (socket.connected) {
        const res: Ack<{ closed: boolean }> = await emitAck<{ closed: boolean }>("room:leave", { code });
        if (!res.ok && res.error.code !== "NOT_IN_ROOM" && res.error.code !== "OFFLINE") {
          failFrom(res.error);
        }
      }
    },

    async resume() {
      let session = get().session;
      if (!session) return;
      try {
        await connectSocket();
        set({ connected: true });
      } catch (err) {
        get().setToast({ kind: "error", code: "OFFLINE", message: err instanceof Error ? err.message : "Could not reach the card room server." });
        return;
      }
      session = get().session;
      if (!session) return;
      set({ resuming: true });
      const res = await emitAck<RoomView>("room:resume", {
        code: session.code,
        playerToken: session.playerToken,
      });
      if (res.ok) {
        const data = (res as { ok: true; data: RoomView }).data;
        set({ resuming: false });
        applyView(data);
        return;
      }
      const code = res.error.code;
      if (
        code === "INVALID_TOKEN" ||
        code === "ROOM_NOT_FOUND" ||
        code === "ROOM_CLOSED" ||
        code === "INVALID_NAME"
      ) {
        const hadSession = get().session !== null;
        clearSession();
        if (hadSession) {
          get().setToast({ kind: "info", message: "Your previous seat is no longer available." });
        }
        return;
      }
      set({ resuming: false });
      if (code !== "OFFLINE" && code !== "TIMEOUT") failFrom(res.error);
    },

    async sync() {
      const session = get().session;
      if (!session) return;
      const res = await emitAck<RoomView>("room:sync", { code: session.code });
      if (res.ok) {
        applyView((res as { ok: true; data: RoomView }).data);
        return;
      }
      const code = res.error.code;
      if (code === "NOT_IN_ROOM" || code === "ROOM_NOT_FOUND" || code === "ROOM_CLOSED") {
        clearSession();
      }
    },
  };
});

/** Convenience selector — the current room snapshot (null when not in a room). */
export function useRoomView(): RoomView | null {
  return useRoomStore((s) => s.view);
}
