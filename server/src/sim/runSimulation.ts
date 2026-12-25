import { runSimulation } from "./run";

function argValue(name: string): string | undefined {
  const prefix = `--${name}=`;
  const hit = process.argv.find((a) => a.startsWith(prefix));
  if (hit) return hit.slice(prefix.length);
  const idx = process.argv.indexOf(`--${name}`);
  return idx >= 0 ? process.argv[idx + 1] : undefined;
}

async function main(): Promise<void> {
  const hands = Number(argValue("hands") ?? 2000);
  const seed = argValue("seed") !== undefined ? Number(argValue("seed")) : undefined;
  const players = argValue("players") !== undefined ? Number(argValue("players")) : undefined;
  if (!Number.isFinite(hands) || hands <= 0) throw new Error("--hands must be a positive number");
  const report = await runSimulation({
    hands: Math.floor(hands),
    seed,
    players: players && Number.isFinite(players) ? Math.floor(players) : undefined,
  });
  console.log(JSON.stringify(report, null, 2));
  if (!report.ok) process.exitCode = 1;
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
