import { runUnoSimulation } from "./unoRun";

function arg(name: string): string | undefined {
  const idx = process.argv.indexOf(`--${name}`);
  return idx >= 0 ? process.argv[idx + 1] : undefined;
}

async function main(): Promise<void> {
  const rounds = Number(arg("rounds") ?? arg("hands") ?? 500);
  const seed = Number(arg("seed") ?? 20261223);
  const players = arg("players") !== undefined ? Number(arg("players")) : undefined;
  const report = await runUnoSimulation({ rounds, seed, players });
  console.log(JSON.stringify(report, null, 2));
  if (!report.ok) process.exitCode = 1;
}

void main();
