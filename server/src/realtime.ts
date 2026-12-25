import type { Server, Socket } from "socket.io";
import type { IncomingMessage } from "node:http";
import type {
  Ack,
  ApiError,
  ChatMessage,
  ChatPayload,
  CreateRoomPayload,
  CreateRoomResult,
  GameActionPayload,
  JoinRoomPayload,
  JoinRoomResult,
  KickPlayerPayload,
  ResumeRoomPayload,
  RoomActionPayload,
  RoomLookupResult,
  RoomView,
  UpdateSettingsPayload,
} from "@stj/shared";
import { MAX_SOCKET_EVENT_BYTES, checkSocketLimit, type RateLimitAction, type RateLimiter } from "./rateLimit";
import { RoomError, type RoomService } from "./room/RoomService";
import { normalizeRoomCode } from "./room/codes";
import { logger } from "./logger";

function toApiError(err: unknown): ApiError {
  if (err instanceof RoomError) return { code: err.code, message: err.message };
  logger.error("socket handler crashed", {
    error: err instanceof Error ? (err.stack ?? err.message) : String(err),
  });
  return { code: "INTERNAL", message: "Something went wrong on the server." };
}

type Handler<T> = (payload: Record<string, unknown>) => Promise<T> | T;

/**
 * Socket.IO transport for the room service. The server is authoritative:
 * every inbound payload is treated as untrusted and the identity of the
 * caller comes from the socket session established by create/join/resume,
 * never from client-supplied ids.
 */
export function attachRealtime(
  io: Server,
  service: RoomService,
  rateLimiter: RateLimiter,
  resolveClientIp: (request: IncomingMessage) => string,
): { broadcastRoom: (code: string) => Promise<void> } {
  const socketsInRoom = (code: string): Socket[] => {
    const out: Socket[] = [];
    for (const s of io.sockets.sockets.values()) {
      if (s.data?.code === code) out.push(s);
    }
    return out;
  };

  const sendView = async (socket: Socket, code: string): Promise<RoomView | null> => {
    const playerId = socket.data.playerId as string | undefined;
    if (!playerId) return null;
    const view = await service.getRoomView(code, playerId);
    if (view) socket.emit("room:state", view);
    return view;
  };

  const broadcastRoom = async (code: string): Promise<void> => {
    for (const socket of socketsInRoom(code)) {
      if (!socket.data.code) continue;
      const view = await sendView(socket, code);
      if (!view) {
        // Room was closed or the member was removed: tell the socket and detach it.
        service.releaseSocket(socket.id);
        socket.emit("room:closed", { code });
        socket.leave(`room:${code}`);
        socket.data.code = undefined;
        socket.data.playerId = undefined;
        socket.data.token = undefined;
      }
    }
  };

  const detachKicked = (code: string, playerId: string, event: "room:kicked" | "room:replaced" = "room:kicked"): void => {
    for (const socket of socketsInRoom(code)) {
      if (socket.data.playerId !== playerId) continue;
      service.releaseSocket(socket.id);
      socket.emit(event, { code });
      socket.leave(`room:${code}`);
      socket.data.code = undefined;
      socket.data.playerId = undefined;
      socket.data.token = undefined;
      if (event === "room:replaced") socket.disconnect(true);
    }
  };

  service.hooks.onRoomUpdated = (code) => broadcastRoom(code);
  service.hooks.onKicked = (code, playerId) => detachKicked(code, playerId, "room:kicked");

  const bindSession = async (
    socket: Socket,
    code: string,
    playerId: string,
    token: string,
    spectator: boolean,
  ): Promise<RoomView | null> => {
    await socket.join(`room:${code}`);
    socket.data.code = code;
    socket.data.playerId = playerId;
    socket.data.token = token;
    socket.data.spectator = spectator;
    const { replacedSocketId } = await service.attachSocket(code, playerId, socket.id);
    if (replacedSocketId && replacedSocketId !== socket.id) {
      const old = io.sockets.sockets.get(replacedSocketId);
      if (old) {
        service.releaseSocket(old.id);
        old.emit("room:replaced", { code });
        old.leave(`room:${code}`);
        old.data.code = undefined;
        old.data.playerId = undefined;
        old.data.token = undefined;
        old.disconnect(true);
      }
    }
    return service.getRoomView(code, playerId);
  };

  const requireSession = (socket: Socket): { code: string; playerId: string } => {
    const code = socket.data.code as string | undefined;
    const playerId = socket.data.playerId as string | undefined;
    if (!code || !playerId) throw new RoomError("NOT_IN_ROOM", "Join or create a room first.");
    return { code, playerId };
  };

  const payloadTooLarge = (payload: unknown): boolean => {
    if (payload === undefined || payload === null) return false;
    try {
      return Buffer.byteLength(JSON.stringify(payload), "utf8") > MAX_SOCKET_EVENT_BYTES;
    } catch {
      return true;
    }
  };

  const enforceRate = (socket: Socket, action: RateLimitAction): void => {
    const result = checkSocketLimit(rateLimiter, socket.id, resolveClientIp(socket.request), action);
    if (!result.allowed) {
      throw new RoomError("RATE_LIMITED", "Too many requests — please slow down.");
    }
  };

  const on = <T>(socket: Socket, event: string, handler: Handler<T>, rateAction?: RateLimitAction): void => {
    socket.on(event, async (payload: unknown, maybeAck: unknown) => {
      const reply = typeof maybeAck === "function" ? (maybeAck as (res: Ack<T>) => void) : null;
      try {
        if (payloadTooLarge(payload)) {
          throw new RoomError("PAYLOAD_TOO_LARGE", "Request payload is too large.");
        }
        if (rateAction) enforceRate(socket, rateAction);
        const data = await handler((payload && typeof payload === "object" ? payload : {}) as Record<string, unknown>);
        reply?.({ ok: true, data } as Ack<T>);
      } catch (err) {
        reply?.({ ok: false, error: toApiError(err) } as Ack<T>);
      }
    });
  };

  io.on("connection", (socket) => {
    socket.on("disconnect", () => {
      void service.detachSocket(socket.id);
    });

    on<CreateRoomResult>(socket, "room:create", async (payload) => {
      const body = payload as unknown as Partial<CreateRoomPayload>;
      if (socket.data.code) throw new RoomError("ALREADY_IN_ROOM", "You are already in a room — leave it first.");
      const outcome = await service.createRoom({ name: body.name, gameType: body.gameType, settings: body.settings });
      const code = outcome.room.code;
      const view = await bindSession(socket, code, outcome.playerId, outcome.token, false);
      if (!view) throw new RoomError("NOT_IN_ROOM", "Could not enter the room.");
      return { code, playerId: outcome.playerId, playerToken: outcome.token, room: view };
    }, "create");

    on<RoomLookupResult>(socket, "room:lookup", async (payload) => {
      const body = payload as unknown as { code?: unknown };
      return service.lookupRoom(body.code);
    }, "lookup");

    on<JoinRoomResult>(socket, "room:join", async (payload) => {
      const body = payload as unknown as Partial<JoinRoomPayload>;
      if (socket.data.code) throw new RoomError("ALREADY_IN_ROOM", "You are already in a room — leave it first.");
      const outcome = await service.joinRoom({ code: body.code, name: body.name });
      const code = outcome.room.code;
      const view = await bindSession(socket, code, outcome.playerId, outcome.token, outcome.spectator);
      if (!view) throw new RoomError("NOT_IN_ROOM", "Could not enter the room.");
      return {
        code,
        playerId: outcome.playerId,
        playerToken: outcome.token,
        spectator: outcome.spectator,
        room: view,
      };
    }, "join");

    on<RoomView>(socket, "room:resume", async (payload) => {
      const body = payload as unknown as Partial<ResumeRoomPayload>;
      if (socket.data.code) throw new RoomError("ALREADY_IN_ROOM", "You are already in a room.");
      const outcome = await service.resumeRoom({ code: body.code, playerToken: body.playerToken });
      const code = outcome.room.code;
      const view = await bindSession(socket, code, outcome.playerId, String(body.playerToken ?? ""), outcome.spectator);
      if (!view) throw new RoomError("NOT_IN_ROOM", "That seat is no longer available in this room.");
      return view;
    }, "resume");

    on<RoomView>(socket, "room:updateSettings", async (payload) => {
      const { code, playerId } = requireSession(socket);
      const body = payload as unknown as Partial<UpdateSettingsPayload>;
      await service.updateSettings({ code, playerId, settings: body.settings });
      const view = await service.getRoomView(code, playerId);
      if (!view) throw new RoomError("NOT_IN_ROOM", "You are no longer in this room.");
      return view;
    });

    on<{ targetId: string }>(socket, "room:kick", async (payload) => {
      const { code, playerId } = requireSession(socket);
      const body = payload as unknown as Partial<KickPlayerPayload>;
      const result = await service.kick({ code, playerId, targetId: body.playerId });
      return { targetId: result.targetId };
    });

    on<RoomView>(socket, "game:start", async () => {
      const { code, playerId } = requireSession(socket);
      await service.startGame({ code, playerId });
      const view = await service.getRoomView(code, playerId);
      if (!view) throw new RoomError("NOT_IN_ROOM", "You are no longer in this room.");
      return view;
    });

    on<{ accepted: true }>(socket, "game:action", async (payload) => {
      const { code, playerId } = requireSession(socket);
      const body = payload as unknown as Partial<GameActionPayload>;
      await service.submitAction({ code, playerId, action: body.action });
      return { accepted: true as const };
    }, "action");

    on<ChatMessage>(socket, "room:chat", async (payload) => {
      const { code, playerId } = requireSession(socket);
      const body = payload as unknown as Partial<ChatPayload>;
      return service.sendChat({ code, playerId, text: body.text });
    }, "chat");

    on<{ closed: boolean }>(socket, "room:leave", async () => {
      const { code, playerId } = requireSession(socket);
      const result = await service.leave({ code, playerId });
      service.releaseSocket(socket.id);
      socket.leave(`room:${code}`);
      socket.data.code = undefined;
      socket.data.playerId = undefined;
      socket.data.token = undefined;
      return { closed: result.closed };
    });

    // Convenience read for HTTP polling/debugging: current personalized snapshot.
    on<RoomView>(socket, "room:sync", async (payload) => {
      const { code, playerId } = requireSession(socket);
      const body = payload as unknown as Partial<RoomActionPayload>;
      if (body.code && normalizeRoomCode(body.code) !== code) {
        throw new RoomError("WRONG_ROOM", "You are not in that room.");
      }
      const view = await service.getRoomView(code, playerId);
      if (!view) throw new RoomError("NOT_IN_ROOM", "You are no longer in this room.");
      return view;
    }, "sync");
  });

  return { broadcastRoom };
}
