/**
 * Do cheaper `labrats auto` settings find the same things? Plays the same rats under several settings, each
 * persona --repeat times, and compares every setting with the default one: how many rats made it (and whether
 * a difference could be luck), how many of the default's issues it found too, and what it cost in tokens.
 *
 * Usage: bun scripts/cost-experiment.ts [--url <url>] [--task <task>] [--personas a,b] [--repeat 3]
 *          [--settings default,effort-low,no-images,cheapest] [--model <id>] [--parallel 3] [--out <file>] [--dry-run]
 * Without --url it serves the demo shop. Needs ANTHROPIC_API_KEY (Bun loads it from .env). Behind antivirus web
 * protection or a proxy that inspects HTTPS, run it with NODE_USE_SYSTEM_CA=1.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DEFAULT_MODEL, runAuto, type Usage } from "../src/auto.ts";
import { serveDemo } from "../src/demo.ts";
import { stateDir } from "../src/paths.ts";
import { chanceOf } from "../src/report/compare.ts";
import { buildModel } from "../src/report/model.ts";
import { flagString, parseArgs, timestampId } from "../src/util.ts";

const SETTINGS = {
  default: { effort: "medium", images: true },
  "effort-low": { effort: "low", images: true },
  "no-images": { effort: "medium", images: false },
  cheapest: { effort: "low", images: false },
} as const;
type SettingName = keyof typeof SETTINGS;

interface Outcome {
  name: SettingName;
  runId: string;
  success: number;
  total: number;
  usage: Usage;
  issues: Set<string>;
}

async function main() {
  const { flags } = parseArgs(process.argv.slice(2), new Set(["dry-run"]));
  const personas = (flagString(flags, "personas") ?? "grandma,screen-reader,impatient-teen").split(",").map((s) => s.trim()).filter(Boolean);
  const repeat = Number(flagString(flags, "repeat") ?? 3);
  const names = (flagString(flags, "settings") ?? "default,effort-low,no-images,cheapest").split(",").map((s) => s.trim()) as SettingName[];
  for (const n of names) if (!(n in SETTINGS)) throw new Error(`Unknown setting "${n}". Known: ${Object.keys(SETTINGS).join(", ")}`);
  if (!names.includes("default")) names.unshift("default"); // the yardstick
  const task = flagString(flags, "task") ?? "Buy the blue teapot";
  const model = flagString(flags, "model") ?? DEFAULT_MODEL;
  const parallel = Number(flagString(flags, "parallel") ?? 3);
  const rats = names.length * personas.length * repeat;
  process.stderr.write(`${names.length} settings × ${personas.length} personas × ${repeat} = ${rats} rat runs on ${model}.\n`);
  if (flags["dry-run"] === true) return;
  if (!process.env.ANTHROPIC_API_KEY) throw new Error("ANTHROPIC_API_KEY is not set (put it in .env, or export it).");

  const url = flagString(flags, "url") ?? (await serveDemo(0));
  const state = stateDir();
  const stamp = timestampId();
  const results: Outcome[] = [];
  for (const name of names) {
    const s = SETTINGS[name];
    process.stderr.write(`\n== ${name} (effort ${s.effort}, ${s.images ? "screenshots" : "text only"})\n`);
    const r = await runAuto({
      url,
      task,
      personas,
      model,
      effort: s.effort,
      images: s.images,
      parallel,
      repeat,
      name: `cost-${stamp}-${name}`,
      state,
      log: (line) => process.stderr.write(`${line}\n`),
    });
    const m = buildModel(r.run.id, state);
    results.push({
      name,
      runId: r.run.id,
      success: r.rats.filter((x) => x.outcome === "success").length,
      total: r.rats.length,
      usage: r.usage,
      issues: new Set(m.issues.map((i) => `${i.kind}|${i.title.toLowerCase()}`)),
    });
  }

  const base = results.find((r) => r.name === "default")!;
  const tokens = (u: Usage) => u.input_tokens + u.cache_read_input_tokens + u.cache_creation_input_tokens + u.output_tokens;
  const k = (n: number) => `${Math.round(n / 1000)}k`;
  const lines = [
    `# Cost experiment, ${new Date().toISOString().slice(0, 10)}`,
    "",
    `${model}, task "${task}" on ${flagString(flags, "url") ?? "the demo shop"}, personas ${personas.join(", ")}, each ${repeat} times per setting.`,
    "",
    "| Setting | Made it | vs default | Issues found | Of the default's issues | Tokens per rat (in + cache read + cache write + out) | Output tokens per rat |",
    "|---|---|---|---|---|---|---|",
  ];
  for (const r of results) {
    const c = chanceOf({ success: base.success, total: base.total }, { success: r.success, total: r.total });
    const vs = r === base ? "—" : c.verdict === "likely-real" ? `different (p = ${c.p.toFixed(3)})` : `could be luck (p = ${c.p.toFixed(2)})`;
    const shared = [...base.issues].filter((i) => r.issues.has(i)).length;
    lines.push(
      `| ${r.name} | ${r.success}/${r.total} | ${vs} | ${r.issues.size} | ${shared}/${base.issues.size} | ${k(tokens(r.usage) / r.total)} | ${k(r.usage.output_tokens / r.total)} |`,
    );
  }
  lines.push(
    "",
    "Runs: " + results.map((r) => `\`${r.runId}\``).join(", ") + " (`labrats report <run>`, `labrats compare <a> <b>`).",
    "",
    "A cheaper setting is a safe default only if its success rate is not clearly different from the default's",
    "and it still finds the default's important issues. With a few rats per setting, \"could be luck\" also",
    "means the experiment is too small to tell: raise --repeat before deciding.",
  );
  const md = `${lines.join("\n")}\n`;
  const out = flagString(flags, "out") ?? join(state, `cost-experiment-${stamp}.md`);
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, md);
  process.stdout.write(`${md}\nWritten to ${out}\n`);
  process.exit(0); // the demo server keeps the event loop alive
}

await main();
