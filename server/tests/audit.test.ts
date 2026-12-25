import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { AuditLogger, readAuditFile } from "../src/audit";

describe("audit log privacy and retention", () => {
  test("chat text is omitted while poker deal order remains for documented replay", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "stj-audit-"));
    const audit = new AuditLogger({ dir, retentionDays: 30 });
    audit.log({ ts: Date.UTC(2026, 11, 25, 12), roomCode: "ABC234", handId: null, playerId: "p1", type: "chat", data: { text: "private chat text" } });
    audit.log({ ts: Date.UTC(2026, 11, 25, 12), roomCode: "ABC234", handId: "ABC234-H1", playerId: null, type: "hand_start", data: { deckOrder: [{ rank: "A", suit: "s" }] } });
    await audit.close();

    const memory = audit.recent({ roomCode: "ABC234" });
    expect(JSON.stringify(memory)).not.toContain("private chat text");
    expect(memory.find((e) => e.type === "hand_start")?.data?.deckOrder).toEqual([{ rank: "A", suit: "s" }]);
    const file = path.join(dir, "audit-2026-12-25.jsonl");
    const raw = fs.readFileSync(file, "utf8");
    expect(raw).not.toContain("private chat text");
    expect(readAuditFile(file).find((e) => e.type === "hand_start")?.data?.deckOrder).toEqual([{ rank: "A", suit: "s" }]);
  });

  test("restricts log file permissions and removes files older than retention", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "stj-audit-retention-"));
    const old = path.join(dir, "audit-2020-01-01.jsonl");
    fs.writeFileSync(old, "old\n", { mode: 0o600 });
    fs.utimesSync(old, new Date("2020-01-01T00:00:00Z"), new Date("2020-01-01T00:00:00Z"));
    const audit = new AuditLogger({ dir, retentionDays: 30 });
    audit.log({ roomCode: "ABC234", handId: null, playerId: null, type: "room_created" });
    await audit.close();

    const files = fs.readdirSync(dir).filter((name) => name.startsWith("audit-"));
    expect(files).not.toContain("audit-2020-01-01.jsonl");
    expect(fs.statSync(dir).mode & 0o777).toBe(0o700);
    for (const file of files) expect(fs.statSync(path.join(dir, file)).mode & 0o777).toBe(0o600);
  });
});
