import { DEFAULT_SETTINGS, SettingsError, validateSettings } from "@stj/shared";

describe("poker room settings — auto re-buy", () => {
  test("defaults on, accepts an explicit off toggle, and rejects non-booleans", () => {
    expect(DEFAULT_SETTINGS.autoRebuy).toBe(true);
    expect(validateSettings(undefined).autoRebuy).toBe(true);
    expect(validateSettings({ autoRebuy: false }).autoRebuy).toBe(false);
    expect(validateSettings({ buyIn: 1000 }, { ...DEFAULT_SETTINGS, autoRebuy: false }).autoRebuy).toBe(false);
    expect(() => validateSettings({ autoRebuy: "yes" as unknown as boolean })).toThrow(SettingsError);
    expect(() => validateSettings({ autoRebuy: 1 as unknown as boolean })).toThrow(SettingsError);
  });
});
