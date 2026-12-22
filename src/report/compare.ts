import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { runDir } from "../paths.ts";
import { UserError } from "../util.ts";
import { buildModel, type Issue, type RatSummary, type ReportModel } from "./model.ts";

const ICON: Record<RatSummary["outcome"], string> = {
  success: "✅ made it",
  gave_up: "🏳️ gave up",
  stuck: "🪤 got stuck",
  error: "💥 error",
  abandoned: "⏹ abandoned",
  in_progress: "⏳ running",
};

/** Could the change in how many rats made it be luck? */
export interface Chance {
  before: { success: number; total: number };
  after: { success: number; total: number };
  /** Two-sided Fisher's exact test: how likely a gap at least this big is if nothing changed. */
  p: number;
  verdict: "no-change" | "likely-real" | "could-be-chance";
}

export interface Comparison {
  before: ReportModel["totals"];
  after: ReportModel["totals"];
  /** Over the rats that went through again (all of them, unless only some were re-run). */
  chance: Chance;
  rats: {
    emoji: string;
    name: string;
    task: string;
    before: string[];
    after: string[];
    /** False when the after run did not send this rat again (re-running only the affected rats). */
    rerun: boolean;
    change: "better" | "worse" | "same";
  }[];
  resolved: Issue[];
  remaining: Issue[];
  introduced: Issue[];
  /** Gone from the after run, but some of the rats that hit them were not sent again. */
  unchecked: Issue[];
  /**
   * Why the after run counts as worse, one line each; empty when it does not. Two things count: clearly
   * fewer rats making it (unlikely to be luck), and a new high-severity barrier labrats measured itself.
   */
  regressions: string[];
  markdown: string;
  path: string;
}

/** What compare needs from one run: read from its traces, or from a report's findings.json (a CI artifact). */
interface Side {
  id: string;
  totals: ReportModel["totals"];
  rats: { persona: string; task: string; emoji: string; name: string; outcome: string }[];
  issues: Issue[];
  /** Where the comparison is written when this is the after run. */
  reportDir: string;
}

/** Issues drawn from what the rats did or said, rather than measured by labrats: never a regression alone. */
const JUDGED: ReadonlySet<Issue["kind"]> = new Set(["gave-up-here", "failed-action", "struggle", "false-success"]);

function findingsFile(ref: string): string | undefined {
  const file = ref.endsWith(".json") ? ref : join(ref, "findings.json");
  return existsSync(file) && statSync(file).isFile() ? resolve(file) : undefined;
}

/** A run id, or the path of a findings.json or of the report folder that holds one. */
function loadSide(ref: string, state: string): Side {
  const file = findingsFile(ref);
  if (!file) {
    const m = buildModel(ref, state);
    return {
      id: ref,
      totals: m.totals,
      rats: m.rats.map((r) => ({ persona: r.meta.persona, task: r.meta.task, emoji: r.meta.emoji, name: r.meta.personaName, outcome: r.outcome })),
      issues: m.issues,
      reportDir: join(runDir(ref, state), "report"),
    };
  }
  let f: { run?: { id?: string }; totals?: Side["totals"]; rats?: Partial<Side["rats"][number]>[]; issues?: Issue[] };
  try {
    f = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    throw new UserError(`${file} is not valid JSON.`);
  }
  if (!f.totals || !Array.isArray(f.rats) || !Array.isArray(f.issues)) throw new UserError(`${file} is not a labrats findings.json.`);
  return {
    id: f.run?.id ?? basename(dirname(file)),
    totals: f.totals,
    rats: f.rats.map((r) => ({ persona: r.persona ?? "?", task: r.task ?? "", emoji: r.emoji ?? "🐀", name: r.name ?? r.persona ?? "?", outcome: r.outcome ?? "in_progress" })),
    issues: f.issues,
    reportDir: dirname(file),
  };
}

const issueKey = (i: Issue) => `${i.kind}|${i.title.toLowerCase()}`;

function score(outcomes: string[]): number {
  return outcomes.filter((o) => o === "success").length / Math.max(outcomes.length, 1);
}

/**
 * Two-sided Fisher's exact test on the table [[a, b], [c, d]] (made it / did not, before and after): the
 * probability of a split at least as uneven as this one if both came from the same success rate. Exact,
 * which matters for the handful of rats a run has.
 */
export function fisherExact(a: number, b: number, c: number, d: number): number {
  const n = a + b + c + d;
  const row = a + b;
  const col = a + c;
  if (row === 0 || row === n || col === 0 || col === n) return 1;
  const lf = [0];
  for (let k = 1; k <= n; k++) lf.push(lf[k - 1]! + Math.log(k));
  const logP = (x: number) =>
    lf[row]! + lf[n - row]! + lf[col]! + lf[n - col]! - lf[n]! - lf[x]! - lf[row - x]! - lf[col - x]! - lf[n - row - col + x]!;
  const observed = logP(a);
  let p = 0;
  for (let x = Math.max(0, row + col - n); x <= Math.min(row, col); x++) {
    const lp = logP(x);
    if (lp <= observed + 1e-7) p += Math.exp(lp);
  }
  return Math.min(1, p);
}

export function chanceOf(before: Chance["before"], after: Chance["after"]): Chance {
  const p = fisherExact(before.success, before.total - before.success, after.success, after.total - after.success);
  const rate = (x: Chance["before"]) => (x.total ? x.success / x.total : 0);
  const verdict = rate(before) === rate(after) ? "no-change" : p < 0.05 ? "likely-real" : "could-be-chance";
  return { before, after, p, verdict };
}

function chanceLine(c: Chance): string | undefined {
  const p = c.p < 0.001 ? "p < 0.001" : `p = ${c.p.toFixed(c.p < 0.01 ? 3 : 2)}`;
  const runs = (n: number) => `${n} run${n === 1 ? "" : "s"}`;
  if (c.verdict === "likely-real") return `Unlikely to be luck (${p}, Fisher's exact test).`;
  if (c.verdict === "could-be-chance") {
    return (
      `Could be luck: with ${runs(c.before.total)} before and ${c.after.total} after, a gap this size can happen by chance ` +
      `alone (${p}, Fisher's exact test). Send each rat more than once for a firmer answer: \`labrats auto --repeat 3\`, ` +
      `or more sessions with other \`--seed\`s.`
    );
  }
  return undefined;
}

/**
 * Before/after: which rats now make it, which issues went away, which are new. Each side is a run id, or a
 * findings.json (or the report folder holding it), such as the report artifact of an earlier CI run.
 */
export function compareRuns(beforeRef: string, afterRef: string, state: string): Comparison {
  const before = loadSide(beforeRef, state);
  const after = loadSide(afterRef, state);
  const beforeId = before.id;
  const afterId = after.id;

  const group = (m: Side) => {
    const g = new Map<string, { emoji: string; name: string; task: string; outcomes: string[] }>();
    for (const r of m.rats) {
      const key = `${r.persona}|${r.task}`;
      const e = g.get(key) ?? { emoji: r.emoji, name: r.name, task: r.task, outcomes: [] };
      e.outcomes.push(r.outcome);
      g.set(key, e);
    }
    return g;
  };
  const b = group(before);
  const a = group(after);
  const rats: Comparison["rats"] = [];
  for (const key of new Set([...b.keys(), ...a.keys()])) {
    const x = b.get(key);
    const y = a.get(key);
    const base = (y ?? x)!;
    const sb = x ? score(x.outcomes) : 0;
    const sa = y ? score(y.outcomes) : 0;
    rats.push({
      emoji: base.emoji,
      name: base.name,
      task: base.task,
      before: x?.outcomes ?? [],
      after: y?.outcomes ?? [],
      rerun: Boolean(y),
      // A rat that was not sent again did not get worse.
      change: !y ? "same" : sa > sb ? "better" : sa < sb ? "worse" : "same",
    });
  }

  // Re-running only the affected rats is the normal way to check a fix: an issue counts as resolved only
  // if every rat that hit it went through again.
  const rerunPersonas = new Set(after.rats.map((r) => r.persona));
  const partial = rats.some((r) => !r.rerun);
  const beforeKeys = new Set(before.issues.map(issueKey));
  const afterKeys = new Set(after.issues.map(issueKey));
  const gone = before.issues.filter((i) => !afterKeys.has(issueKey(i)));
  const resolved = gone.filter((i) => i.rats.every((r) => rerunPersonas.has(r.id)));
  const unchecked = gone.filter((i) => !i.rats.every((r) => rerunPersonas.has(r.id)));
  const remaining = after.issues.filter((i) => beforeKeys.has(issueKey(i)));
  const introduced = after.issues.filter((i) => !beforeKeys.has(issueKey(i)));

  const ok = (o: string[]) => o.filter((x) => x === "success").length;
  // A rat sent more than once is a rate ("3/5 made it"), not a row of icons.
  const fmt = (o: string[]) =>
    o.length > 1 ? `${ok(o)}/${o.length} made it` : o.length ? (ICON[o[0] as RatSummary["outcome"]] ?? o[0]!) : "—";
  let chance = chanceOf({ success: before.totals.success, total: before.totals.rats }, { success: after.totals.success, total: after.totals.rats });
  let headline = `**Before:** ${before.totals.success}/${before.totals.rats} made it · **After:** ${after.totals.success}/${after.totals.rats} made it`;
  if (partial) {
    const again = rats.filter((r) => r.rerun && r.before.length);
    const sum = (f: (r: Comparison["rats"][number]) => number) => again.reduce((n, r) => n + f(r), 0);
    chance = chanceOf(
      { success: sum((r) => ok(r.before)), total: sum((r) => r.before.length) },
      { success: sum((r) => ok(r.after)), total: sum((r) => r.after.length) },
    );
    headline =
      `Re-ran ${again.length} of ${b.size} rats; the rest were not sent again. ` +
      `**Before:** ${chance.before.success}/${chance.before.total} made it · ` +
      `**After:** ${chance.after.success}/${chance.after.total} made it`;
  }
  const luck = chanceLine(chance);
  const regressions: string[] = [];
  const rate = (x: Chance["before"]) => (x.total ? x.success / x.total : 0);
  if (chance.verdict === "likely-real" && rate(chance.after) < rate(chance.before)) {
    regressions.push(`Fewer rats made it: ${chance.before.success}/${chance.before.total} before, ${chance.after.success}/${chance.after.total} after.`);
  }
  for (const i of introduced) {
    if (i.severity === "high" && !JUDGED.has(i.kind)) regressions.push(`New barrier: ${i.title} (${i.rats.map((r) => r.emoji).join("")}).`);
  }
  const lines = [
    `# 🐀 labrats: ${beforeId} → ${afterId}`,
    "",
    headline,
    "",
    ...(luck ? [luck, ""] : []),
    ...(regressions.length ? [`## ⚠️ Regressions (${regressions.length})`, "", ...regressions.map((r) => `- ${r}`), ""] : []),
    "| Rat | Before | After | |",
    "|---|---|---|---|",
    ...rats.map(
      (r) =>
        `| ${r.emoji} ${r.name} | ${fmt(r.before)} | ${r.rerun ? fmt(r.after) : "— not re-run"} | ${r.change === "better" ? "⬆️" : r.change === "worse" ? "⬇️" : ""} |`,
    ),
    "",
  ];
  const list = (title: string, issues: Issue[]) => {
    if (!issues.length) return;
    lines.push(`## ${title}`, "", ...issues.map((i) => `- ${i.title} (${i.rats.map((r) => r.emoji).join("")})`), "");
  };
  list(`Resolved (${resolved.length})`, resolved);
  list(`Still there (${remaining.length})`, remaining);
  list(`New (${introduced.length})`, introduced);
  list(`Not re-checked (${unchecked.length}): some of these rats were not sent again`, unchecked);
  if (!resolved.length && !remaining.length && !introduced.length && !unchecked.length) lines.push("No issues before or after.", "");

  const markdown = `${lines.join("\n")}\n`;
  mkdirSync(after.reportDir, { recursive: true });
  const path = join(after.reportDir, `compare-${beforeId.replace(/[^A-Za-z0-9._-]/g, "_")}.md`);
  writeFileSync(path, markdown);
  return { before: before.totals, after: after.totals, chance, rats, resolved, remaining, introduced, unchecked, regressions, markdown, path };
}
