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
  rats: { emoji: string; name: string; task: string; before: string[]; after: string[]; change: "better" | "worse" | "same" }[];
  resolved: Issue[];
  remaining: Issue[];
  introduced: Issue[];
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
      change: sa > sb ? "better" : sa < sb ? "worse" : "same",
    });
  }

  const beforeKeys = new Set(before.issues.map(issueKey));
  const afterKeys = new Set(after.issues.map(issueKey));
  const resolved = before.issues.filter((i) => !afterKeys.has(issueKey(i)));
  const remaining = after.issues.filter((i) => beforeKeys.has(issueKey(i)));
  const introduced = after.issues.filter((i) => !beforeKeys.has(issueKey(i)));

  const fmt = (o: string[]) => (o.length ? o.map((x) => ICON[x as RatSummary["outcome"]] ?? x).join(", ") : "—");
  const lines = [
    `# 🐀 labrats: ${beforeId} → ${afterId}`,
    "",
    `**Before:** ${before.totals.success}/${before.totals.rats} made it · **After:** ${after.totals.success}/${after.totals.rats} made it`,
    "",
    "| Rat | Before | After | |",
    "|---|---|---|---|",
    ...rats.map((r) => `| ${r.emoji} ${r.name} | ${fmt(r.before)} | ${fmt(r.after)} | ${r.change === "better" ? "⬆️" : r.change === "worse" ? "⬇️" : ""} |`),
    "",
  ];
  const list = (title: string, issues: Issue[]) => {
    if (!issues.length) return;
    lines.push(`## ${title}`, "", ...issues.map((i) => `- ${i.title} (${i.rats.map((r) => r.emoji).join("")})`), "");
  };
  list(`Resolved (${resolved.length})`, resolved);
  list(`Still there (${remaining.length})`, remaining);
  list(`New (${introduced.length})`, introduced);
  if (!resolved.length && !remaining.length && !introduced.length) lines.push("No issues before or after.", "");

  const markdown = `${lines.join("\n")}\n`;
  const dir = join(runDir(afterId, state), "report");
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `compare-${beforeId}.md`);
  writeFileSync(path, markdown);
  return { before: before.totals, after: after.totals, rats, resolved, remaining, introduced, markdown, path };
}
