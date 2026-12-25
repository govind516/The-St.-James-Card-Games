import type { TeenPattiRoundResult } from "@stj/shared";
import { formatChips } from "./format";

export function resultHeadline(result: TeenPattiRoundResult, yourId: string): string {
  const names = result.winners.map((w) => (w.playerId === yourId ? "You" : w.name));
  if (result.tie) return `Split pot — ${names.join(" & ")}`;
  const subject = names.join(" & ");
  const verb = names.length > 1 || names[0] === "You" ? "win" : "wins";
  return `${subject} ${verb} ${formatChips(result.totalPot)}`;
}
