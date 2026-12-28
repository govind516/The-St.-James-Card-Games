import type { Server, Socket } from "socket.io";
import type { IncomingMessage } from "node:http";
import { validateNickname } from "@stj/shared";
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
import { isSupportedGameType } from "./game";

function toApiError(err: unknown): ApiError {
  if (err instanceof RoomError) return { code: err.code, message: err.message };
  logger.error("socket handler crashed", {
    error: err instanceof Error ? (err.stack ?? err.message) : String(err),
  });
  return { code: "INTERNAL", message: "Something went wrong on the server." };
}

type Handler<T> = (payload: Record<string, unknown>) => Promise<T> | T;

function invalidPayload(message = "Request payload is invalid."): never {
  throw new RoomError("INVALID_PAYLOAD", message);
}

function record(value: unknown, field = "Request"): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) invalidPayload(`${field} must be an object.`);
  return value as Record<string, unknown>;
}

function stringField(body: Record<string, unknown>, key: string, max = 256, optional = false): string | undefined {
  const value = body[key];
  if (optional && value === undefined) return undefined;
  if (typeof value !== "string" || value.length > max) invalidPayload(`${key} must be a string of at most ${max} characters.`);
  return value;
}

function roomCodeField(body: Record<string, unknown>, key = "code", optional = false): string | undefined {
  const value = stringField(body, key, 6, optional);
  if (value !== undefined && !/^[A-Za-z0-9]{6}$/.test(value)) invalidPayload(`${key} must be a six-character room code.`);
  return value;
}

function objectField(body: Record<string, unknown>, key: string, optional = false): Record<string, unknown> | undefined {
  const value = body[key];
  if (optional && value === undefined) return undefined;
  return record(value, key);
}

function assertSessionCode(body: Record<string, unknown>, actualCode: string): void {
  const suppliedCode = roomCodeField(body, "code", true);
  if (suppliedCode && normalizeRoomCode(suppliedCode) !== actualCode) {
    throw new RoomError("WRONG_ROOM", "You are not in that room.");
  }
}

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
  allowRummyTestDeal = false,
): { broadcastRoom: (code: string) => Promise<void> } {
  const socketsInRoom = (code: string): Socket[] => {
    const out: Socket[] = [];
    for (const s of io.sockets.sockets.values()) {
      if (s.data?.code === code) out.push(s);
    }
    return out;
  };

  const broadcastRoom = async (code: string): Promise<void> => {
    const sockets = socketsInRoom(code).filter((socket) => Boolean(socket.data.code));
    if (sockets.length === 0) return;
    // One room read per broadcast; each viewer's snapshot is still built
    // individually so hidden-card privacy is preserved.
    const viewerIds = sockets
      .map((socket) => socket.data.playerId as string | undefined)
      .filter((id): id is string => Boolean(id));
    const views = viewerIds.length > 0 ? await service.getRoomViews(code, viewerIds) : new Map();
    for (const socket of sockets) {
      const playerId = socket.data.playerId as string | undefined;
      const view = playerId ? views.get(playerId) ?? null : null;
      if (view) {
        socket.emit("room:state", view);
        continue;
      }
      // Room was closed or the member was removed: tell the socket and detach it.
      service.releaseSocket(socket.id);
      socket.emit("room:closed", { code });
      socket.leave(`room:${code}`);
      socket.data.code = undefined;
      socket.data.playerId = undefined;
      socket.data.token = undefined;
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

  // Safe transport diagnostics: never include request payloads, player tokens,
  // hole cards or chat text. Only lifecycle stages, durations and error codes.
  const engine = io.engine as unknown as {
    on(
      event: "connection_error",
      listener: (err: { code?: number | string; message?: string; context?: { name?: string; protocol?: number } }) => void,
    ): void;
  };
  engine.on("connection_error", (err) => {
    logger.warn("socket connection error", {
      code: err?.code ?? null,
      message: err?.message ?? "unknown",
      reason: err?.context?.name ?? null,
      protocol: err?.context?.protocol ?? null,
    });
  });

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
        const data = await handler(payload === undefined ? {} : record(payload));
        reply?.({ ok: true, data } as Ack<T>);
      } catch (err) {
        reply?.({ ok: false, error: toApiError(err) } as Ack<T>);
      }
    });
  };

  io.on("connection", (socket) => {
    const connectedAt = Date.now();
    logger.info("socket connected", {
      socketId: socket.id,
      transport: socket.conn.transport.name,
    });
    socket.on("disconnect", (reason) => {
      logger.info("socket disconnected", {
        socketId: socket.id,
        reason,
        connectedMs: Math.max(0, Date.now() - connectedAt),
        inRoom: Boolean(socket.data.code),
      });
      void service.detachSocket(socket.id);
    });

    if (allowRummyTestDeal) {
      socket.on("test:rummy:arrange-known-win", async (payload: unknown, ack?: (result: { ok: boolean; error?: string; drawCard?: { suit: string; rank: string }; winnerId?: string }) => void) => {
        try {
          const body = record(payload, "Test deal request");
          const code = roomCodeField(body)!;
          const arranged = await service.arrangeKnownRummyWinnerForTest(code);
          ack?.({ ok: true, drawCard: { suit: arranged.drawCard.suit, rank: arranged.drawCard.rank }, winnerId: arranged.winnerId });
        } catch (error) {
          ack?.({ ok: false, error: error instanceof Error ? error.message : "Test deal failed." });
        }
      });
    }

    on<CreateRoomResult>(socket, "room:create", async (payload) => {
      const body = payload as unknown as Partial<CreateRoomPayload> & Record<string, unknown>;
      const requestedGameType = body.gameType as unknown;
      const name = stringField(body, "name", 80)!;
      if (!validateNickname(name).valid) invalidPayload("name must be 1–20 characters.");
      if (requestedGameType !== undefined && requestedGameType !== "" && !isSupportedGameType(requestedGameType)) {
        throw new RoomError("UNSUPPORTED_GAME", "Choose an available game.");
      }
      objectField(body, "settings", true);
      if (socket.data.code) throw new RoomError("ALREADY_IN_ROOM", "You are already in a room — leave it first.");
      const outcome = await service.createRoom({ name, gameType: body.gameType, settings: body.settings });
      const code = outcome.room.code;
      const view = await bindSession(socket, code, outcome.playerId, outcome.token, false);
      if (!view) throw new RoomError("NOT_IN_ROOM", "Could not enter the room.");
      return { code, playerId: outcome.playerId, playerToken: outcome.token, room: view };
    }, "create");

    on<RoomLookupResult>(socket, "room:lookup", async (payload) => {
      const body = payload;
      const code = roomCodeField(body)!;
      return service.lookupRoom(code);
    }, "lookup");

    on<JoinRoomResult>(socket, "room:join", async (payload) => {
      const startedAt = Date.now();
      let stage = "validate";
      logger.info("socket join started", { socketId: socket.id });
      try {
        const body = payload as unknown as Partial<JoinRoomPayload> & Record<string, unknown>;
        const code = roomCodeField(body)!;
        const name = stringField(body, "name", 80)!;
        if (!validateNickname(name).valid) invalidPayload("name must be 1–20 characters.");
        if (socket.data.code) throw new RoomError("ALREADY_IN_ROOM", "You are already in a room — leave it first.");
        stage = "join_room";
        const outcome = await service.joinRoom({ code, name });
        const joinedAt = Date.now();
        const roomCode = outcome.room.code;
        stage = "bind_session";
        const view = await bindSession(socket, roomCode, outcome.playerId, outcome.token, outcome.spectator);
        if (!view) throw new RoomError("NOT_IN_ROOM", "Could not enter the room.");
        logger.info("socket join completed", {
          socketId: socket.id,
          durationMs: Math.max(0, Date.now() - startedAt),
          serviceMs: Math.max(0, joinedAt - startedAt),
          bindMs: Math.max(0, Date.now() - joinedAt),
          spectator: outcome.spectator,
        });
        return {
          code: roomCode,
          playerId: outcome.playerId,
          playerToken: outcome.token,
          spectator: outcome.spectator,
          room: view,
        };
      } catch (err) {
        logger.warn("socket join failed", {
          socketId: socket.id,
          stage,
          errorCode: err instanceof RoomError ? err.code : "INTERNAL",
          durationMs: Math.max(0, Date.now() - startedAt),
        });
        throw err;
      }
    }, "join");

    on<RoomView>(socket, "room:resume", async (payload) => {
      const body = payload as unknown as Partial<ResumeRoomPayload> & Record<string, unknown>;
      const code = roomCodeField(body)!;
      const playerToken = stringField(body, "playerToken", 128)!;
      if (socket.data.code) throw new RoomError("ALREADY_IN_ROOM", "You are already in a room.");
      const outcome = await service.resumeRoom({ code, playerToken });
      const roomCode = outcome.room.code;
      const view = await bindSession(socket, roomCode, outcome.playerId, playerToken, outcome.spectator);
      if (!view) throw new RoomError("NOT_IN_ROOM", "That seat is no longer available in this room.");
      return view;
    }, "resume");

    on<RoomView>(socket, "room:updateSettings", async (payload) => {
      const body = payload as unknown as Partial<UpdateSettingsPayload> & Record<string, unknown>;
      objectField(body, "settings");
      const { code, playerId } = requireSession(socket);
      assertSessionCode(body, code);
      await service.updateSettings({ code, playerId, settings: body.settings });
      const view = await service.getRoomView(code, playerId);
      if (!view) throw new RoomError("NOT_IN_ROOM", "You are no longer in this room.");
      return view;
    });

    on<{ targetId: string }>(socket, "room:kick", async (payload) => {
      const body = payload as unknown as Partial<KickPlayerPayload> & Record<string, unknown>;
      const targetId = stringField(body, "playerId", 64)!;
      if (!targetId.trim()) invalidPayload("playerId is required.");
      const { code, playerId } = requireSession(socket);
      assertSessionCode(body, code);
      const result = await service.kick({ code, playerId, targetId });
      return { targetId: result.targetId };
    });

    on<RoomView>(socket, "game:start", async (payload) => {
      const body = payload;
      const { code, playerId } = requireSession(socket);
      assertSessionCode(body, code);
      await service.startGame({ code, playerId });
      const view = await service.getRoomView(code, playerId);
      if (!view) throw new RoomError("NOT_IN_ROOM", "You are no longer in this room.");
      return view;
    });

    on<{ accepted: true }>(socket, "game:action", async (payload) => {
      const body = payload as unknown as Partial<GameActionPayload> & Record<string, unknown>;
      const action = record(body.action, "action");
      const type = stringField(action, "type", 40);
      if (!type?.trim()) invalidPayload("action.type is required.");
      const { code, playerId } = requireSession(socket);
      assertSessionCode(body, code);
      await service.submitAction({ code, playerId, action });
      return { accepted: true as const };
    }, "action");

    on<ChatMessage>(socket, "room:chat", async (payload) => {
      const body = payload as unknown as Partial<ChatPayload> & Record<string, unknown>;
      const text = stringField(body, "text", 500)!;
      if (!text.trim()) invalidPayload("text is required.");
      const { code, playerId } = requireSession(socket);
      assertSessionCode(body, code);
      return service.sendChat({ code, playerId, text });
    }, "chat");

    on<{ closed: boolean }>(socket, "room:leave", async (payload) => {
      const body = payload;
      const { code, playerId } = requireSession(socket);
      assertSessionCode(body, code);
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
      const body = payload;
      const { code, playerId } = requireSession(socket);
      assertSessionCode(body, code);
      const view = await service.getRoomView(code, playerId);
      if (!view) throw new RoomError("NOT_IN_ROOM", "You are no longer in this room.");
      return view;
    }, "sync");
  });

  return { broadcastRoom };
}
