import { randomBytes, randomInt, randomUUID } from "node:crypto";

/** Unambiguous uppercase alphabet: 32 symbols, 6 chars ≈ 1.07 billion codes. */
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export const ROOM_CODE_LENGTH = 6;

export function generateRoomCode(): string {
  let out = "";
  for (let i = 0; i < ROOM_CODE_LENGTH; i++) {
    out += CODE_ALPHABET[randomInt(0, CODE_ALPHABET.length)];
  }
  return out;
}

export function normalizeRoomCode(input: unknown): string {
  if (typeof input !== "string") return "";
  return input.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, ROOM_CODE_LENGTH);
}

export function isValidRoomCode(code: string): boolean {
  return /^[A-Z0-9]{6}$/.test(code);
}

/** Versioned seat-token format: tokens from older builds are rejected even in persisted rooms. */
const TOKEN_PREFIX = "stj2_";
const TOKEN_PATTERN = /^stj2_[0-9a-f]{48}$/;

export function generateToken(): string {
  return `${TOKEN_PREFIX}${randomBytes(24).toString("hex")}`;
}

/** Only current-format tokens may resume a seat; legacy (unprefixed) tokens are invalid. */
export function isCurrentToken(token: unknown): token is string {
  return typeof token === "string" && TOKEN_PATTERN.test(token);
}

export function generateId(prefix = "p"): string {
  return `${prefix}_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
}

export function normalizeName(input: unknown): string {
  if (typeof input !== "string") return "";
  return input.replace(/\s+/g, " ").trim().slice(0, 20);
}
