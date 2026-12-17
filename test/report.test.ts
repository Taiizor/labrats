import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sessionDir } from "../src/paths.ts";
import { buildReport } from "../src/report/build.ts";
import { chanceOf, compareRuns, fisherExact } from "../src/report/compare.ts";
import { buildModel, pathOf } from "../src/report/model.ts";
import { createRun, type FindingKind, type Outcome, type TraceEvent, TraceWriter } from "../src/trace.ts";

/** Reports built from hand-written traces: no browser, so every rule of the aggregation can be pinned down. */

const RATS = {
  grandma: { name: "Sofonisba, 72", emoji: "👵" },
  "screen-reader": { name: "Donatello, 38 (blind)", emoji: "🦯" },
  "keyboard-only": { name: "Leonardo, 33 (keyboard only)", emoji: "⌨️" },
} as const;
const SITE = "http://127.0.0.1:4173/";
const CHECKOUT = `${SITE}#/checkout`;
const TASK = "Buy the blue teapot";
const state = mkdtempSync(join(tmpdir(), "labrats-report-"));
afterAll(() => rmSync(state, { recursive: true, force: true }));

type Act = Extract<TraceEvent, { type: "act" }>;
let sessions = 0;

/** Write one finished rat into `runId`: its findings, its actions (all on the checkout page), its end. */
function rat(
  runId: string,
  persona: keyof typeof RATS,
  outcome: Outcome,
  opts: { reason?: string; acts?: Partial<Act>[]; findings?: { kind: FindingKind; message: string; target?: string }[]; seed?: string } = {},
): void {
  const id = `${persona}-${String(++sessions).padStart(4, "0")}`;
  const w = new TraceWriter(sessionDir(runId, id, state));
  const acts = opts.acts ?? [];
  const seed = opts.seed ?? `${persona}:${TASK}`;
  const reason = opts.reason ?? "";
  const viewport = { width: 1280, height: 800 };
  w.writeMeta({
    id,
    runId,
    persona,
    personaName: RATS[persona].name,
    emoji: RATS[persona].emoji,
    task: TASK,
    url: SITE,
    seed,
    startedAt: new Date(Date.UTC(2026, 11, 17, 12, 0, sessions)).toISOString(),
    steps: acts.length,
    personaMs: acts.length * 5000,
    outcome,
    reason,
    viewport,
    vision: "normal",
    input: "mouse",
  });
  w.write({ type: "start", t: 0, persona, task: TASK, url: SITE, seed, viewport });
  for (const f of opts.findings ?? []) {
    w.write({ type: "finding", t: 0, step: 0, kind: f.kind, severity: "high", message: f.message, url: CHECKOUT, target: f.target ? { name: f.target } : undefined });
  }
  acts.forEach((a, i) => {
    w.write({ type: "act", t: (i + 1) * 1000, pt: (i + 1) * 5000, step: i + 1, action: "click", args: [], thought: "", result: "ok", urlBefore: CHECKOUT, urlAfter: CHECKOUT, ...a });
  });
  w.write({ type: "observe", t: acts.length * 1000 + 500, step: acts.length, url: CHECKOUT, title: "Checkout", truncated: false });
  w.write({ type: "end", t: acts.length * 1000 + 1000, step: acts.length, outcome, reason });
}

const run = (name: string) => createRun({ url: SITE, task: TASK, name, state }).id;
const CHECKBOX = { kind: "unlabeled-control" as const, message: "A checkbox has no meaningful label." };
const CONTRAST = { kind: "low-contrast" as const, message: "Text with too little contrast: 2.1:1." };
const SCROLL = { action: "scroll", args: ["down"] };
const MISSED_PAY = { action: "click", args: ["e5"], target: { name: "Pay" }, result: "missed" as const, message: "You missed it." };
const missedBox = (ref: string) => ({ action: "click", args: [ref], target: { role: "checkbox" }, result: "missed" as const, message: "Your click landed next to it." });

describe("pathOf", () => {
  test("a hash route is a page of its own, an in-page anchor is not", () => {
    expect(pathOf("http://x.test/#/cart")).toBe("/#/cart");
    expect(pathOf("http://x.test/shop#!/item/2")).toBe("/shop#!/item/2");
    expect(pathOf("http://x.test/docs#explorer")).toBe("/docs");
    expect(pathOf("http://x.test/#/")).toBe("/");
    expect(pathOf("not a url")).toBe("not a url");
  });
});

describe("buildModel", () => {
  test("counts outcomes, merges the same finding across rats, and ranks issues", () => {
    const id = run("model");
    rat(id, "grandma", "gave_up", { reason: "The price changed and nobody said why.", findings: [CHECKBOX], acts: [SCROLL, SCROLL, SCROLL, MISSED_PAY, MISSED_PAY] });
    rat(id, "screen-reader", "success", { reason: "Bought it.", findings: [CHECKBOX] });
    rat(id, "keyboard-only", "stuck", { reason: "Pay cannot be reached." });
    const m = buildModel(id, state);

    expect(m.totals).toEqual({ rats: 3, success: 1, gaveUp: 1, stuck: 1, other: 0 });
    const byKind = (k: string) => m.issues.filter((i) => i.kind === k);

    const [checkbox] = byKind("unlabeled-control");
    expect(checkbox?.rats.map((r) => r.id).sort()).toEqual(["grandma", "screen-reader"]);
    expect(checkbox?.count).toBe(2);

    // Two misses on the same control are an issue; one is not.
    expect(byKind("failed-action").map((i) => i.title)).toEqual(['Repeated failed attempts on "Pay"']);

    const [gaveUp] = byKind("gave-up-here");
    expect(gaveUp?.title).toBe("Rats gave up on /#/checkout");
    expect(gaveUp?.rats.map((r) => r.id).sort()).toEqual(["grandma", "keyboard-only"]);

    // Three scrolls and two failed actions on one page: a struggle, told in numbers.
    expect(m.struggles.map((s) => s.path)).toEqual(["/#/checkout"]);
    expect(m.struggles[0]?.rats[0]?.signs).toEqual(["scrolled 3 times", "2 actions did not work"]);

    expect(m.issues.map((i) => i.id)).toEqual(m.issues.map((_, n) => `L${String(n + 1).padStart(2, "0")}`));
    for (let n = 1; n < m.issues.length; n++) expect(m.issues[n - 1]!.score).toBeGreaterThanOrEqual(m.issues[n]!.score);
    expect(m.consistency).toEqual([]);
  });
});

describe("failed actions", () => {
  test("a control with no name is told by its role, not by a ref that changes with every look", () => {
    const id = run("unnamed");
    rat(id, "grandma", "gave_up", { acts: [missedBox("e131"), missedBox("e140")] });
    const titles = buildModel(id, state).issues.filter((i) => i.kind === "failed-action").map((i) => i.title);
    expect(titles).toEqual(["Repeated failed attempts on a checkbox with no label"]);
  });
});

describe("compareRuns", () => {
  test("sorts issues into resolved, still there and new, and says when the change could be luck", () => {
    const before = run("full-before");
    rat(before, "grandma", "gave_up", { reason: "No idea why the price went up.", findings: [CHECKBOX] });
    rat(before, "screen-reader", "success", { findings: [CONTRAST] });
    const after = run("full-after");
    rat(after, "grandma", "success");
    rat(after, "screen-reader", "success", { findings: [CONTRAST, { kind: "small-target", message: "The × button is 12×12 px.", target: "×" }] });
    const c = compareRuns(before, after, state);

    expect(c.rats.find((r) => r.name.startsWith("Sofonisba"))?.change).toBe("better");
    expect(c.resolved.map((i) => i.kind).sort()).toEqual(["gave-up-here", "unlabeled-control"]);
    expect(c.remaining.map((i) => i.kind)).toEqual(["low-contrast"]);
    expect(c.introduced.map((i) => i.kind)).toEqual(["small-target"]);
    expect(c.chance).toMatchObject({ before: { success: 1, total: 2 }, after: { success: 2, total: 2 }, verdict: "could-be-chance" });
    expect(c.markdown).toContain("Could be luck: with 2 runs before and 2 after");
  });

  test("a rat sent several times is a rate, and a clear change is called unlikely to be luck", () => {
    const before = run("rep-before");
    const after = run("rep-after");
    for (let i = 1; i <= 5; i++) {
      rat(before, "grandma", "gave_up", { seed: `grandma:${TASK}#${i}` });
      rat(after, "grandma", "success", { seed: `grandma:${TASK}#${i}` });
    }
    const c = compareRuns(before, after, state);
    expect(c.markdown).toContain("| 👵 Sofonisba, 72 | 0/5 made it | 5/5 made it | ⬆️ |");
    expect(c.chance.p).toBeCloseTo(2 / 252, 10);
    expect(c.chance.verdict).toBe("likely-real");
    expect(c.markdown).toContain("Unlikely to be luck (p = 0.008, Fisher's exact test).");
  });

  test("after re-running only some rats, the chance is judged on those rats alone", () => {
    const before = run("some-before");
    rat(before, "grandma", "gave_up");
    rat(before, "screen-reader", "success");
    rat(before, "keyboard-only", "stuck");
    const after = run("some-after");
    rat(after, "keyboard-only", "success");
    const c = compareRuns(before, after, state);
    expect(c.chance).toMatchObject({ before: { success: 0, total: 1 }, after: { success: 1, total: 1 }, p: 1 });
    expect(c.markdown).toContain("Re-ran 1 of 3 rats");
    expect(c.markdown).toContain("with 1 run before and 1 after");
  });

  test("no line about luck when nothing changed", () => {
    const before = run("same-before");
    const after = run("same-after");
    rat(before, "grandma", "success");
    rat(after, "grandma", "success");
    const c = compareRuns(before, after, state);
    expect(c.chance.verdict).toBe("no-change");
    expect(c.markdown).not.toContain("luck");
  });
});

describe("regressions", () => {
  test("clearly fewer rats making it, or a new measured high barrier, is a regression; a new place to give up is not", () => {
    const before = run("reg-before");
    const after = run("reg-after");
    for (let i = 1; i <= 6; i++) {
      rat(before, "grandma", "success", { seed: `grandma:${TASK}#${i}` });
      rat(after, "grandma", "gave_up", {
        seed: `grandma:${TASK}#${i}`,
        reason: "Where is the button?",
        findings: [{ kind: "label-not-in-name", message: '"Pay" is named "Submit form" in the code.', target: "Pay" }],
      });
    }
    const c = compareRuns(before, after, state);
    expect(c.regressions).toEqual(["Fewer rats made it: 6/6 before, 0/6 after.", 'New barrier: "Pay" does not answer to its own label (👵).']);
    expect(c.introduced.some((i) => i.kind === "gave-up-here")).toBe(true); // new, but judged from the rats: not a regression by itself
    expect(c.markdown).toContain("## ⚠️ Regressions (2)");
  });

  test("a small dip that could be luck is not a regression", () => {
    const before = run("dip-before");
    const after = run("dip-after");
    rat(before, "grandma", "success");
    rat(before, "screen-reader", "success");
    rat(after, "grandma", "gave_up");
    rat(after, "screen-reader", "success");
    const c = compareRuns(before, after, state);
    expect(c.chance.verdict).toBe("could-be-chance");
    expect(c.regressions).toEqual([]);
    expect(c.markdown).not.toContain("Regressions");
  });

  test("the baseline can be a report folder from another machine (a CI artifact), with the same result", async () => {
    const before = run("art-before");
    const after = run("art-after");
    rat(before, "grandma", "gave_up", { findings: [CHECKBOX] });
    rat(before, "screen-reader", "success", { findings: [CONTRAST] });
    rat(after, "grandma", "success");
    rat(after, "screen-reader", "success", { findings: [CONTRAST] });
    const report = await buildReport(before, state, { gif: false });
    const reportDir = join(state, "runs", before, "report");
    const byId = compareRuns(before, after, state);
    for (const ref of [reportDir, report.json]) {
      const byFile = compareRuns(ref, after, state);
      expect(byFile.chance).toEqual(byId.chance);
      expect(byFile.resolved.map((i) => i.title)).toEqual(byId.resolved.map((i) => i.title));
      expect(byFile.remaining.map((i) => i.title)).toEqual(byId.remaining.map((i) => i.title));
      expect(byFile.markdown).toBe(byId.markdown); // emoji and names included
    }
    expect(() => compareRuns(join(state, "nope"), after, state)).toThrow('No run "');
  });

  test("labrats compare --fail-on-regression exits 1 and says why", () => {
    const cli = join(import.meta.dir, "..", "src", "cli.ts");
    const env = { ...process.env, LABRATS_HOME: state };
    const bad = spawnSync(process.execPath, [cli, "compare", "reg-before", "reg-after", "--fail-on-regression"], { env, encoding: "utf8" });
    expect(bad.status).toBe(1);
    expect(bad.stderr).toContain("2 regressions");
    const fine = spawnSync(process.execPath, [cli, "compare", "dip-before", "dip-after", "--fail-on-regression"], { env, encoding: "utf8" });
    expect(fine.status).toBe(0);
  });
});

describe("fisherExact", () => {
  test("matches hand-computed values", () => {
    expect(fisherExact(0, 5, 5, 0)).toBeCloseTo(2 / 252, 12);
    expect(fisherExact(2, 3, 4, 1)).toBeCloseTo(132 / 252, 12); // the README's 2/5 → 4/5
    expect(fisherExact(3, 1, 1, 3)).toBeCloseTo(34 / 70, 12); // Fisher's tea-tasting lady
    expect(fisherExact(2, 3, 4, 1)).toBeCloseTo(fisherExact(4, 1, 2, 3), 12);
    expect(fisherExact(1, 0, 1, 0)).toBe(1); // nobody failed: nothing to tell apart
    expect(fisherExact(0, 0, 0, 0)).toBe(1);
  });

  test("chanceOf turns it into a verdict", () => {
    expect(chanceOf({ success: 2, total: 5 }, { success: 2, total: 5 }).verdict).toBe("no-change");
    expect(chanceOf({ success: 2, total: 5 }, { success: 4, total: 5 }).verdict).toBe("could-be-chance");
    expect(chanceOf({ success: 1, total: 10 }, { success: 9, total: 10 }).verdict).toBe("likely-real");
  });
});
