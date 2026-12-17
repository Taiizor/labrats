/**
 * One labrats session end to end through a package runner, the way a user starts labrats: version, a run, a
 * session (which starts the daemon), an action, the end, the report, `skills install`, `init`, and
 * stopping the daemon. The demo shop is served from this checkout. Needs bash (Git Bash on Windows).
 *
 * Usage: bun scripts/runners.ts "<command that starts labrats>"
 *   bun scripts/runners.ts "npx --yes --package=$PWD/labrats-x.y.z.tgz labrats"
 *   bun scripts/runners.ts "pnpm --package=$PWD/labrats-x.y.z.tgz dlx labrats"
 *   bun scripts/runners.ts "yarn dlx -p labrats@file:$PWD/labrats-x.y.z.tgz labrats"   # Yarn 2+
 *   bun scripts/runners.ts "deno run -A npm:labrats"
 * Exits 1 when a step fails.
 */
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serveDemo } from "../src/demo.ts";

const prefix = process.argv[2];
if (!prefix) {
  console.error('Usage: bun scripts/runners.ts "<command that starts labrats>"');
  process.exit(2);
}
const cwd = mkdtempSync(join(tmpdir(), "labrats-runner-"));
const env = { ...process.env, LABRATS_HOME: join(cwd, ".labrats") };
// Served from this process: the commands below must not block it (spawn, not spawnSync).
const url = await serveDemo(0);
const quote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
let failed = false;

// biome-ignore lint/suspicious/noExplicitAny: the CLI's JSON output
async function run(label: string, ...args: string[]): Promise<any> {
  const started = Date.now();
  const r = await new Promise<{ code: number | null; out: string }>((resolve) => {
    const child = spawn("bash", ["-c", `${prefix} ${[...args, "--json"].map(quote).join(" ")}`], { cwd, env });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    const timer = setTimeout(() => child.kill(), 600_000);
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, out });
    });
  });
  const json = r.out.trim().split("\n").filter((l) => l.startsWith("{")).pop();
  const secs = ((Date.now() - started) / 1000).toFixed(1);
  if (r.code !== 0 || !json) {
    console.log(`✗ ${label} (${secs}s, exit ${r.code})\n${r.out.trim().split("\n").slice(-6).join("\n")}`);
    failed = true;
    throw new Error(label);
  }
  console.log(`✓ ${label} (${secs}s)`);
  return JSON.parse(json);
}

const check = (ok: boolean, what: string) => {
  console.log(`${ok ? "✓" : "✗"} ${what}`);
  if (!ok) failed = true;
};

const refOf = (text: string, pattern: RegExp) => (text.split("\n").find((l) => pattern.test(l)) ?? "").match(/\[((?:f\d+)?[ec]\d+)\]/)?.[1] ?? "";

console.log(`${prefix}\nstate: ${cwd}`);
try {
  console.log(`  labrats ${(await run("--version", "--version")).version}`);
  await run("run start", "run", "start", "--url", url, "--task", "Buy the blue teapot", "--name", "runner");
  const s = await run("session start (starts the daemon)", "session", "start", "--persona", "power-user");
  await run("act", "act", s.sessionId, "click", refOf(s.text, /no thanks/), "--thought", "Dismiss the popup.");
  await run("end", "end", s.sessionId, "--outcome", "gave_up", "--reason", "Runner test.");
  check(existsSync((await run("report", "report", "--no-gif")).json), "findings.json written");
  // An absolute folder: a command may change directory first (`cd "$PROJ" && bunx labrats`).
  await run("skills install", "skills", "install", "--target", join(cwd, "agent-skills"));
  check(existsSync(join(cwd, "agent-skills", "user-test", "SKILL.md")), "skills copied");
  await run("init", "init");
  check(existsSync(join(cwd, ".labrats", "personas", "my-customer.yaml")), "example persona copied");
} catch {
  // reported above
} finally {
  await run("daemon stop", "daemon", "stop").catch(() => undefined);
}
process.exit(failed ? 1 : 0);
