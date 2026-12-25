import { runCallbreakSimulation } from "./callbreakRun";

function arg(name: string): string | undefined {
  const idx = process.argv.indexOf(`--${name}`);
  return idx >= 0 ? process.argv[idx + 1] : undefined;
}

async function main(): Promise<void> {
  const deals = Number(arg("deals") ?? arg("rounds") ?? arg("hands") ?? 500);
  const seed = Number(arg("seed") ?? 20261224);
  const report = await runCallbreakSimulation({ deals, seed });
  console.log(JSON.stringify(report, null, 2));
  if (!report.ok) process.exitCode = 1;
}

void main();
