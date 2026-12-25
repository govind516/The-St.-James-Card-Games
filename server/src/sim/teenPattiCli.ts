import { runTeenPattiSimulation } from "./teenPattiRun";

function arg(name: string): string | undefined {
  const idx = process.argv.indexOf(`--${name}`);
  return idx >= 0 ? process.argv[idx + 1] : undefined;
}

async function main(): Promise<void> {
  const hands = Number(arg("hands") ?? arg("rounds") ?? 500);
  const seed = Number(arg("seed") ?? 20261224);
  const players = arg("players") !== undefined ? Number(arg("players")) : undefined;
  const report = await runTeenPattiSimulation({ hands, seed, players });
  console.log(JSON.stringify(report, null, 2));
  if (!report.ok) process.exitCode = 1;
}

void main();
