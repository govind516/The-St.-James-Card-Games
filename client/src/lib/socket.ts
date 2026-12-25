import { io, type Socket } from "socket.io-client";
import type { Ack, ApiError } from "@stj/shared";

let socket: Socket | null = null;

export function getSocket(): Socket {
  if (!socket) {
    socket = io({
      path: "/socket.io",
      autoConnect: false,
      reconnection: true,
      reconnectionAttempts: Infinity,
      reconnectionDelay: 500,
      reconnectionDelayMax: 3000,
      timeout: 8000,
    });
  }
  return socket;
}

export function connectSocket(): Promise<void> {
  const s = getSocket();
  if (s.connected) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      s.off("connect", onConnect);
      s.off("connect_error", onError);
      reject(new Error("Could not reach the card room server."));
    }, 8000);
    const onConnect = () => {
      clearTimeout(timer);
      s.off("connect_error", onError);
      resolve();
    };
    const onError = (err: Error) => {
      clearTimeout(timer);
      s.off("connect", onConnect);
      reject(err);
    };
    s.once("connect", onConnect);
    s.once("connect_error", onError);
    s.connect();
  });
}

/**
 * Typed request/ack helper. Never rejects for server-side rejections — they
 * come back as `{ ok: false, error }` — but turns transport failures into an
 * `ApiError`-shaped Ack so callers only need one branch.
 */
export function emitAck<T = undefined>(event: string, payload: unknown = {}, timeoutMs = 8000): Promise<Ack<T>> {
  const s = getSocket();
  return new Promise<Ack<T>>((resolve) => {
    if (!s.connected) {
      resolve({ ok: false, error: { code: "OFFLINE", message: "Not connected to the card room server." } } as Ack<T>);
      return;
    }
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve({ ok: false, error: { code: "TIMEOUT", message: "The server did not respond. Please try again." } } as Ack<T>);
    }, timeoutMs);
    s.emit(event, payload, (res: Ack<T> | undefined) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (!res || typeof res !== "object") {
        resolve({ ok: false, error: { code: "BAD_RESPONSE", message: "Unexpected server response." } } as Ack<T>);
        return;
      }
      resolve(res);
    });
  });
}

export function errorMessage(error: ApiError): string {
  return error.message || "Something went wrong.";
}
