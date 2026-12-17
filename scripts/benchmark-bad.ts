/**
 * How many of the barriers W3C documents in its Before and After Demonstration (BAD) do labrats' own checks
 * find, with no AI involved? Scripted rats walk every page of the inaccessible ("before") and the repaired
 * ("after") site: the screen-reader rat listens to the whole page, the keyboard rat tabs through it, the
 * low-vision rat scrolls through it at 200% zoom. Their findings are mapped to WCAG 2.0 success criteria
 * and scored against the evaluation reports W3C publishes with the demo.
 *
 * This measures the body (labrats' checks), not the mind: an AI-played rat also notices what no check
 * measures (a confusing page, a missing step), and that is not counted here.
 *
 * Usage: bun scripts/benchmark-bad.ts [--out docs/benchmark.md]
 * Needs Chromium and network access to www.w3.org.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pkg from "../package.json" with { type: "json" };
import { PlaywrightDriver } from "../src/driver/playwright.ts";
import { getPersona } from "../src/persona.ts";
import { Session } from "../src/session.ts";
import { createRun, type FindingKind, listSessions, readTrace, type TraceEvent } from "../src/trace.ts";
import { flagString, parseArgs } from "../src/util.ts";

const BASE = "https://www.w3.org/WAI/demos/bad/";
const PAGES = ["home", "news", "tickets", "survey"] as const;
const VERSIONS = ["before", "after"] as const;
type Version = (typeof VERSIONS)[number];
type Page = (typeof PAGES)[number];
type Finding = Extract<TraceEvent, { type: "finding" }> & { persona: string };

/** The WCAG success criteria a finding is evidence of failing. Conservative: one criterion where it is ambiguous. */
function criteriaOf(f: Finding): string[] {
  switch (f.kind as FindingKind) {
    case "unlabeled-control":
      return [f.target?.role === "link" ? "2.4.4" : "4.1.2"];
    case "not-a-control":
      return ["2.1.1", "4.1.2"];
    case "not-focusable":
      return ["2.1.1"];
    case "keyboard-trap":
      return ["2.1.2"];
    case "focus-invisible":
      return ["2.4.7"];
    case "focus-lost":
      return ["2.1.1", "2.4.7", "3.2.1"]; // WCAG failure F55
    case "low-contrast":
      return ["1.4.3"];
    case "label-not-in-name":
      return ["2.5.3"];
    case "small-target":
      return ["2.5.8"];
    default:
      return [];
  }
}

/** Criteria labrats has a check for at all (in a walk that does not click: 2.5.3 and 2.5.8 need clicks). */
const CHECKED = new Set(["4.1.2", "2.4.4", "2.1.1", "2.1.2", "2.4.7", "3.2.1", "1.4.3"]);

interface Criterion {
  sc: string;
  title: string;
  level: string;
  failed: boolean;
}

/** W3C's evaluation report for one page: every WCAG 2.0 success criterion, failed or not. */
async function report(version: Version, page: Page): Promise<Criterion[]> {
  const res = await fetch(`${BASE}${version}/reports/${page}.html`);
  if (!res.ok) throw new Error(`${res.url}: HTTP ${res.status}`);
  const html = await res.text();
  const rows = [
    ...html.matchAll(
      /<tr class="criterion (fail|pass)">\s*<td><\/td>\s*<td>(\d\.\d\.\d{1,2})<\/td>\s*<th><a[^>]*>([^<]+)<\/a><\/th>\s*<td>[\s\S]*?\(Level (A{1,3})\)/g,
    ),
  ].map((m) => ({ sc: m[2]!, title: m[3]!.trim(), level: m[4]!, failed: m[1] === "fail" }));
  if (rows.length < 30) throw new Error(`${res.url}: could not read the report (${rows.length} criteria found); has its layout changed?`);
  return rows;
}

/** Walk one page with the three scripted rats and return what labrats' checks found. */
async function walk(driver: PlaywrightDriver, state: string, version: Version, page: Page): Promise<Finding[]> {
  const run = createRun({ url: `${BASE}${version}/${page}.html`, task: "Look around this page", name: `${version}-${page}`, state });
  const start = async (persona: string) => (await Session.start(driver, { run, persona: getPersona(persona), state })).session;

  const sr = await start("screen-reader"); // the start already listened to the whole page
  await sr.end("abandoned", "scripted walk");

  const kbd = await start("keyboard-only");
  for (let i = 0; i < kbd.persona.budget.max_steps - 2; i++) {
    const t = await kbd.act("press", ["Tab"], "Next.");
    if (t.includes("focus went past the end of the page")) break;
  }
  await kbd.end("abandoned", "scripted walk");

  const eyes = await start("low-vision");
  for (let i = 0; i < Math.min(15, eyes.persona.budget.max_steps - 2); i++) {
    const t = await eyes.act("scroll", ["down"], "Further down.");
    if (!t.includes("more item(s) below")) break;
  }
  await eyes.end("abandoned", "scripted walk");

  return listSessions(run.id, state).flatMap((s) =>
    readTrace(run.id, s.id, state)
      .filter((e): e is Extract<TraceEvent, { type: "finding" }> => e.type === "finding")
      .map((e) => ({ ...e, persona: s.persona })),
  );
}

async function main() {
  const { flags } = parseArgs(process.argv.slice(2));
  const out = flagString(flags, "out") ?? "docs/benchmark.md";
  const state = mkdtempSync(join(tmpdir(), "labrats-bad-"));
  const driver = new PlaywrightDriver();
  const jobs = VERSIONS.flatMap((v) => PAGES.map((p) => ({ v, p })));
  const found = new Map<string, Finding[]>();
  const reports = new Map<string, Criterion[]>();
  try {
    await Promise.all(jobs.map(async ({ v, p }) => reports.set(`${v}/${p}`, await report(v, p))));
    const queue = [...jobs];
    await Promise.all(
      Array.from({ length: 4 }, async () => {
        for (let j = queue.shift(); j; j = queue.shift()) {
          found.set(`${j.v}/${j.p}`, await walk(driver, state, j.v, j.p));
          process.stderr.write(`walked ${j.v}/${j.p}\n`);
        }
      }),
    );
  } finally {
    await driver.shutdown();
  }

  const aa = (c: Criterion) => c.level !== "AAA";
  const label = (sc: string, list: Criterion[]) => `${sc} ${list.find((c) => c.sc === sc)?.title ?? ""}`.trim();
  const lines: string[] = [
    "# labrats on W3C's Before and After Demonstration",
    "",
    `Generated by \`bun scripts/benchmark-bad.ts\` on ${new Date().toISOString().slice(0, 10)} with labrats ${pkg.version}.`,
    "",
    "[BAD](https://www.w3.org/WAI/demos/bad/) is W3C's inaccessible demo site with a repaired twin, and an",
    "evaluation report per page listing which WCAG 2.0 success criteria each version fails. Scripted rats, with",
    "no AI, walked every page: the screen-reader rat listened to the whole page, the keyboard rat tabbed through",
    "it, the low-vision rat scrolled through it at 200% zoom. Each finding of labrats' own checks is mapped to",
    "the success criterion it is evidence of. Only levels A and AA are counted.",
    "",
    "This measures labrats' checks, not its rats' judgement: an AI-played rat also reports what no check",
    "measures (a confusing page, a missing step), and none of that is counted here.",
    "",
    "## Inaccessible pages: documented failures caught",
    "",
    "| Page | Failures documented | labrats checks for | Caught |",
    "|---|---|---|---|",
  ];
  let documented = 0;
  let checkable = 0;
  let caught = 0;
  const notChecked = new Map<string, string>();
  const beyond: string[] = [];
  for (const p of PAGES) {
    const rep = reports.get(`before/${p}`)!;
    const failed = rep.filter((c) => c.failed && aa(c)).map((c) => c.sc);
    const hits = new Set((found.get(`before/${p}`) ?? []).flatMap(criteriaOf));
    const can = failed.filter((sc) => CHECKED.has(sc));
    const got = failed.filter((sc) => hits.has(sc));
    documented += failed.length;
    checkable += can.length;
    caught += got.length;
    for (const sc of failed) if (!CHECKED.has(sc)) notChecked.set(sc, label(sc, rep));
    for (const sc of hits) if (!failed.includes(sc)) beyond.push(`${p}: ${label(sc, rep)}`);
    lines.push(`| ${p} | ${failed.length} | ${can.length} | ${got.length}${got.length ? ` (${got.join(", ")})` : ""} |`);
  }
  lines.push(
    "",
    `**Caught ${caught} of the ${documented} documented failures, ${caught} of the ${checkable} that labrats has a check for.**`,
    "",
  );
  const missed = PAGES.flatMap((p) => {
    const rep = reports.get(`before/${p}`)!;
    const hits = new Set((found.get(`before/${p}`) ?? []).flatMap(criteriaOf));
    return rep.filter((c) => c.failed && aa(c) && CHECKED.has(c.sc) && !hits.has(c.sc)).map((c) => `${p}: ${c.sc} ${c.title}`);
  });
  if (missed.length) lines.push("Checked for, but not caught:", "", ...missed.map((m) => `- ${m}`), "");
  if (beyond.length) {
    lines.push("Found, although the report does not list the criterion as failed (worth a look, not counted):", "", ...[...new Set(beyond)].map((b) => `- ${b}`), "");
  }
  lines.push(
    "Documented failures labrats has no check for:",
    "",
    ...[...notChecked.values()].sort().map((s) => `- ${s}`),
    "",
    "## Repaired pages: false alarms",
    "",
    "W3C's reports list no level A or AA failure on the repaired pages, so every finding there is a false alarm",
    "or something the report missed.",
    "",
  );
  const after = PAGES.flatMap((p) => (found.get(`after/${p}`) ?? []).filter((f) => criteriaOf(f).length).map((f) => ({ p, f })));
  if (!after.length) lines.push("None.", "");
  else {
    const seen = new Set<string>();
    for (const { p, f } of after) {
      const line = `- ${p} (${f.persona}, ${criteriaOf(f).join(", ")}): ${f.message}`;
      if (!seen.has(line)) lines.push(line);
      seen.add(line);
    }
    lines.push("");
  }
  lines.push("## Every finding on the inaccessible pages", "");
  for (const p of PAGES) {
    const fs = found.get(`before/${p}`) ?? [];
    lines.push(`### ${p}`, "", ...(fs.length ? [...new Set(fs.map((f) => `- ${f.kind} (${f.persona}): ${f.message}`))] : ["None."]), "");
  }
  writeFileSync(out, `${lines.join("\n")}\n`);
  rmSync(state, { recursive: true, force: true });
  process.stdout.write(`Caught ${caught}/${documented} documented failures (${caught}/${checkable} checkable); ${after.length} findings on the repaired pages. Written to ${out}\n`);
}

await main();
