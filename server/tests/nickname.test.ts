import { normalizeNickname, validateNickname } from "@stj/shared";

describe("shared nickname validation", () => {
  test("normalizes whitespace and control characters consistently", () => {
    expect(normalizeNickname("  Ada\n  Lovelace\t ")).toBe("Ada Lovelace");
  });
  test("accepts one through twenty Unicode characters and rejects blank or longer names", () => {
    expect(validateNickname("  Ada  ")).toMatchObject({ valid: true, value: "Ada" });
    expect(validateNickname("😀".repeat(20)).valid).toBe(true);
    expect(validateNickname("\n \t").valid).toBe(false);
    expect(validateNickname("a".repeat(21))).toMatchObject({ valid: false, reason: "too_long" });
  });
});
