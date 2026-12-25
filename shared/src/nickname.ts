export const MAX_NICKNAME_LENGTH = 20;

export type NicknameValidation =
  | { valid: true; value: string }
  | { valid: false; value: string; reason: "required" | "too_long" };

/** Canonical nickname normalization shared by browser and server. */
export function normalizeNickname(input: unknown): string {
  if (typeof input !== "string") return "";
  return input.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
}

export function validateNickname(input: unknown): NicknameValidation {
  const value = normalizeNickname(input);
  if (!value) return { valid: false, value, reason: "required" };
  if ([...value].length > MAX_NICKNAME_LENGTH) return { valid: false, value, reason: "too_long" };
  return { valid: true, value };
}
