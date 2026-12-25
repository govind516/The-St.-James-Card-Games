import fs from "node:fs";
import path from "node:path";
import { readAuditFile, type AuditEvent } from "./audit";
import { handFromAudit, replayHand } from "./replay";

function arg(name: string): string | undefined {
  const prefix = `--${name}=`;
  const hit = process.argv.find((a) => a.startsWith(prefix));
  if (hit) return hit.slice(prefix.length);
  const idx = process.argv.indexOf(`--${name}`);
  return idx >= 0 ? process.argv[idx + 1] : undefined;
}

function findAuditFiles(explicit?: string): string[] {
  if (explicit) {
    const p = path.resolve(explicit);
    if (fs.statSync(p).isDirectory()) {
      return fs
        .readdirSync(p)
        .filter((f) => /^audit-.*\.jsonl$/.test(f))
        .sort()
        .map((f) => path.join(p, f));
    }
    return [p];
  }
  const candidates = [process.cwd(), path.resolve(process.cwd(), ".."), path.resolve(process.cwd(), "../..")];
  for (const base of candidates) {
    const dir = path.join(base, "logs");
    if (!fs.existsSync(dir)) continue;
    const files = fs
      .readdirSync(dir)
      .filter((f) => /^audit-.*\.jsonl$/.test(f))
      .sort()
      .map((f) => path.join(dir, f));
    if (files.length > 0) return files;
  }
  return [];
}

function main(): void {
  const roomArg = arg("room")?.toUpperCase();
  let handArg = arg("hand");
  const files = findAuditFiles(arg("file"));
  if (files.length === 0) {
    throw new Error("No audit-*.jsonl files found. Pass --file <audit file or directory>.");
  }
  let events: AuditEvent[] = [];
  for (const file of files) events = events.concat(readAuditFile(file));
  events.sort((a, b) => a.ts - b.ts);
  if (roomArg) events = events.filter((e) => e.roomCode === roomArg);

  if (!handArg) {
    const completes = events.filter((e) => e.type === "hand_complete" && e.handId);
    const latest = completes[completes.length - 1];
    if (!latest?.handId) throw new Error("No completed hands found in the audit log.");
    handArg = latest.handId;
    if (!roomArg && latest.roomCode) {
      events = events.filter((e) => e.roomCode === latest.roomCode);
    }
  }
  const handId = handArg;
  const handEvents = events.filter((e) => e.handId === handId);
  const rebuilt = handFromAudit(handEvents, handId);
  if (!rebuilt) {
    throw new Error(`Hand ${handId} not found (a hand_start event with a shuffle order is required).`);
  }
  const replayed = replayHand(rebuilt.start, rebuilt.steps, rebuilt.startedAt);
  const errors = [...replayed.errors];
  const completeData = rebuilt.completed?.data as
    | {
        board?: unknown;
        pots?: unknown;
        winners?: unknown;
        showdown?: unknown;
        actions?: unknown;
        totalPot?: unknown;
      }
    | undefined;
  if (!completeData) {
    errors.push("hand_complete audit event missing");
  } else {
    const state = replayed.state;
    if (JSON.stringify(completeData.board) !== JSON.stringify(state.board)) errors.push("board differs from hand_complete audit");
    if (JSON.stringify(completeData.pots) !== JSON.stringify(state.pots)) errors.push("pots differ from hand_complete audit");
    if (JSON.stringify(completeData.winners) !== JSON.stringify(state.winners)) {
      errors.push("winners differ from hand_complete audit");
    }
    if (Number(completeData.totalPot) !== state.pot + state.winners.reduce((s, w) => s + w.amount, 0) && Number(completeData.totalPot) !== state.pot) {
      errors.push(`totalPot differs: ${String(completeData.totalPot)} vs ${state.pot}`);
    }
    if (Array.isArray(completeData.actions) && completeData.actions.length !== state.actions.length) {
      errors.push(`action count differs: ${completeData.actions.length} vs ${state.actions.length}`);
    }
  }

  const ok = errors.length === 0;
  console.log(
    JSON.stringify(
      {
        ok,
        roomCode: rebuilt.start.handId.split("-")[0],
        handId,
        handNumber: rebuilt.start.handNumber,
        deckSize: rebuilt.start.deckOrder.length,
        steps: rebuilt.steps.length,
        board: replayed.state.board,
        pot: replayed.state.pot,
        pots: replayed.state.pots,
        winners: replayed.state.winners,
        errors,
      },
      null,
      2,
    ),
  );
  if (!ok) process.exitCode = 1;
}

main();
