#!/usr/bin/env node
/**
 * Zero-dependency dev runner: starts the API/socket server and the Vite client
 * side by side, prefixes their output and cleans both up on Ctrl+C.
 */
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const npm = process.platform === "win32" ? "npm.cmd" : "npm";

const procs = [
  { name: "server", color: "\x1b[36m", args: ["--workspace", "@stj/server", "run", "dev"] },
  { name: "client", color: "\x1b[35m", args: ["--workspace", "@stj/client", "run", "dev"] },
];

const children = [];
let shuttingDown = false;

function shutdown(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const child of children) {
    if (!child.killed) child.kill("SIGTERM");
  }
  setTimeout(() => process.exit(code), 250);
}

for (const proc of procs) {
  const child = spawn(npm, proc.args, { cwd: root, env: { ...process.env }, stdio: ["ignore", "pipe", "pipe"] });
  children.push(child);
  const prefix = `${proc.color}[${proc.name}]\x1b[0m `;
  const pipe = (stream, target) => {
    let buffer = "";
    stream.on("data", (chunk) => {
      buffer += chunk.toString();
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) target.write(`${prefix}${line}\n`);
    });
    stream.on("end", () => {
      if (buffer) target.write(`${prefix}${buffer}\n`);
    });
  };
  pipe(child.stdout, process.stdout);
  pipe(child.stderr, process.stderr);
  child.on("exit", (code) => {
    if (shuttingDown) return;
    console.error(`${prefix}exited with code ${code ?? "null"}`);
    shutdown(code ?? 1);
  });
}

process.on("SIGINT", () => shutdown(0));
process.on("SIGTERM", () => shutdown(0));

console.log("St. James Card Room dev: server on http://localhost:4000, client on http://localhost:5173");
