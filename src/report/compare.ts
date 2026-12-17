import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runDir } from "../paths.ts";
import { buildModel, type Issue, type RatSummary, type ReportModel } from "./model.ts";

const ICON: Record<RatSummary["outcome"], string> = {
  success: "✅ made it",
  gave_up: "🏳️ gave up",
  stuck: "🪤 got stuck",
  error: "💥 error",
  abandoned: "⏹ abandoned",
  in_progress: "⏳ running",
};

export interface Comparison {
  before: ReportModel["totals"];
  after: ReportModel["totals"];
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
  markdown: string;
  path: string;
}

const issueKey = (i: Issue) => `${i.kind}|${i.title.toLowerCase()}`;

function score(outcomes: string[]): number {
  return outcomes.filter((o) => o === "success").length / Math.max(outcomes.length, 1);
}

/** Before/after: which rats now make it, which issues went away, which are new. */
export function compareRuns(beforeId: string, afterId: string, state: string): Comparison {
  const before = buildModel(beforeId, state);
  const after = buildModel(afterId, state);

  const group = (m: ReportModel) => {
    const g = new Map<string, { emoji: string; name: string; task: string; outcomes: string[] }>();
    for (const r of m.rats) {
      const key = `${r.meta.persona}|${r.meta.task}`;
      const e = g.get(key) ?? { emoji: r.meta.emoji, name: r.meta.personaName, task: r.meta.task, outcomes: [] };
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
  const rerunPersonas = new Set(after.rats.map((r) => r.meta.persona));
  const partial = rats.some((r) => !r.rerun);
  const beforeKeys = new Set(before.issues.map(issueKey));
  const afterKeys = new Set(after.issues.map(issueKey));
  const gone = before.issues.filter((i) => !afterKeys.has(issueKey(i)));
  const resolved = gone.filter((i) => i.rats.every((r) => rerunPersonas.has(r.id)));
  const unchecked = gone.filter((i) => !i.rats.every((r) => rerunPersonas.has(r.id)));
  const remaining = after.issues.filter((i) => beforeKeys.has(issueKey(i)));
  const introduced = after.issues.filter((i) => !beforeKeys.has(issueKey(i)));

  const fmt = (o: string[]) => (o.length ? o.map((x) => ICON[x as RatSummary["outcome"]] ?? x).join(", ") : "—");
  let headline = `**Before:** ${before.totals.success}/${before.totals.rats} made it · **After:** ${after.totals.success}/${after.totals.rats} made it`;
  if (partial) {
    const again = rats.filter((r) => r.rerun && r.before.length);
    const ok = (o: string[]) => o.filter((x) => x === "success").length;
    const sum = (f: (r: Comparison["rats"][number]) => number) => again.reduce((n, r) => n + f(r), 0);
    headline =
      `Re-ran ${again.length} of ${b.size} rats; the rest were not sent again. ` +
      `**Before:** ${sum((r) => ok(r.before))}/${sum((r) => r.before.length)} made it · ` +
      `**After:** ${sum((r) => ok(r.after))}/${sum((r) => r.after.length)} made it`;
  }
  const lines = [
    `# 🐀 labrats: ${beforeId} → ${afterId}`,
    "",
    headline,
    "",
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
  const dir = join(runDir(afterId, state), "report");
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `compare-${beforeId}.md`);
  writeFileSync(path, markdown);
  return { before: before.totals, after: after.totals, rats, resolved, remaining, introduced, unchecked, markdown, path };
}
