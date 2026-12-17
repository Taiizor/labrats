// End-to-end smoke test of the built CLI on plain Node (no Bun): the path real users take with npx.
// Usage: node scripts/smoke.mjs [path/to/cli.js]
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const cli = resolve(process.argv[2] ?? "dist/cli.js");
const home = mkdtempSync(join(tmpdir(), "labrats-smoke-"));
const env = { ...process.env, LABRATS_HOME: home };

function run(...args) {
  const r = spawnSync(process.execPath, [cli, ...args, "--json"], { env, encoding: "utf8", timeout: 120_000 });
  if (r.status !== 0) throw new Error(`labrats ${args.join(" ")} failed (${r.status}):\n${r.stderr}${r.stdout}`);
  return JSON.parse(r.stdout);
}

function refOf(text, pattern) {
  const line = text.split("\n").find((l) => pattern.test(l));
  const m = line && line.match(/\[((?:f\d+)?[ec]\d+)\]/);
  if (!m) throw new Error(`no ref for ${pattern} in:\n${text}`);
  return m[1];
}

const demo = spawn(process.execPath, [cli, "demo", "--port", "0", "--json"], { env, stdio: ["ignore", "pipe", "inherit"] });
let ok = false;
try {
  const url = await new Promise((done, fail) => {
    let buf = "";
    demo.stdout.on("data", (d) => {
      buf += d;
      const m = buf.match(/"url":"([^"]+)"/);
      if (m) done(m[1]);
    });
    demo.on("exit", (code) => fail(new Error(`demo exited with ${code}`)));
    setTimeout(() => fail(new Error("demo did not start")), 20_000);
  });
  console.log(`node ${process.version} · ${process.platform} · demo at ${url}`);

  console.log(`version ${run("--version").version}`);
  run("run", "start", "--url", url, "--task", "Buy the blue teapot", "--name", "smoke");
  const start = run("session", "start", "--persona", "power-user");
  let text = start.text;
  text = run("act", start.sessionId, "click", refOf(text, /no thanks/), "--thought", "Dismiss the popup.").text;
  text = run("act", start.sessionId, "click", refOf(text, /link "Blue Teapot"/), "--thought", "The teapot.").text;
  text = run("act", start.sessionId, "click", refOf(text, /clickable "Add to cart"/), "--thought", "Add it.").text;
  if (!/button "1"/.test(text)) throw new Error(`cart did not update:\n${text}`);
  run("end", start.sessionId, "--outcome", "gave_up", "--reason", "Smoke test.");

  const kb = run("session", "start", "--persona", "keyboard-only", "--path", "/#/product/blue-teapot");
  run("act", kb.sessionId, "press", "Tab", "--thought", "Tab.");
  run("end", kb.sessionId, "--outcome", "stuck", "--reason", "Smoke test.");

  const report = run("report", "--no-gif", "--single-file");
  for (const f of [report.html, report.single, report.markdown, report.json]) {
    if (!existsSync(f)) throw new Error(`missing ${f}`);
  }
  const findings = JSON.parse(readFileSync(report.json, "utf8"));
  if (findings.totals.rats !== 2) throw new Error(`expected 2 rats, got ${findings.totals.rats}`);
  if (!findings.issues.some((i) => i.kind === "not-a-control")) throw new Error("fake button not found");
  run("compare", "smoke", "smoke");
  console.log(`report ok: ${findings.issues.length} issues`);

  // The skills ship inside the package: the built CLI must find them from dist/.
  const skillsDir = join(home, "agent-skills");
  run("skills", "install", "--target", skillsDir);
  for (const s of ["user-test", "persona-session", "fix-friction"]) {
    if (!existsSync(join(skillsDir, s, "SKILL.md"))) throw new Error(`skills install did not copy ${s}`);
  }
  console.log("skills install ok");
  run("daemon", "stop");
  ok = true;
} finally {
  demo.kill();
  // Best effort: on Windows a just-exited process can hold files for a moment.
  if (ok) {
    try {
      rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    } catch (err) {
      console.warn(`could not remove ${home}: ${err.message}`);
    }
  }
  else console.error(`state kept for debugging: ${home}`);
}
console.log("smoke ok");
