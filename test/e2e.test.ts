import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { renderSnapshot, type SNode } from "../src/constraints.ts";
import { serveDemo } from "../src/demo.ts";
import { DOM_SNAPSHOT_SCRIPT } from "../src/driver/page-scripts.ts";
import { launchBrowser, PlaywrightDriver } from "../src/driver/playwright.ts";
import { getPersona } from "../src/persona.ts";
import { buildReport } from "../src/report/build.ts";
import { Session } from "../src/session.ts";
import { createRun, readTrace } from "../src/trace.ts";

let url = "";
const state = mkdtempSync(join(tmpdir(), "labrats-e2e-"));
const driver = new PlaywrightDriver();

beforeAll(async () => {
  url = await serveDemo(0);
});
afterAll(async () => {
  await driver.shutdown();
});

function refOf(text: string, pattern: RegExp): string {
  const line = text.split("\n").find((l) => pattern.test(l));
  const m = line?.match(/\[([ec]\d+)\]/);
  if (!m) throw new Error(`no ref for ${pattern} in:\n${text}`);
  return m[1]!;
}

describe("demo shop, end to end", () => {
  test("a mouse rat can buy, and every step is recorded", async () => {
    const run = createRun({ url, task: "Buy the blue teapot", name: "e2e-power", state });
    const { session, text } = await Session.start(driver, { run, persona: getPersona("power-user"), state });
    let t = text;
    t = await session.act("click", [refOf(t, /no thanks/)], "Dismiss the popup.");
    t = await session.act("click", [refOf(t, /link "Blue Teapot"/)], "The teapot.");
    t = await session.act("click", [refOf(t, /clickable "Add to cart"/)], "Add it.");
    t = await session.act("click", [refOf(t, /button "1"/)], "Basket.");
    t = await session.act("click", [refOf(t, /Proceed to Legacy/)], "Checkout.");
    t = await session.act("type", [refOf(t, /textbox "Full name"/), "Elif", "Kaya"], "Name.");
    t = await session.act("type", [refOf(t, /placeholder "Email"/), "elif@example.com"], "Email.");
    t = await session.act("type", [refOf(t, /placeholder "\+90/), "+90", "532", "123", "4567"], "Phone.");
    t = await session.act("type", [refOf(t, /placeholder "Card number"/), "4111111111111111"], "Card.");
    t = await session.act("click", [refOf(t, /button "Pay/)], "Pay.");
    expect(t).toContain("Thank you!");
    await session.end("success", "Bought it.");
    const trace = readTrace(run.id, session.id, state);
    expect(trace.filter((e) => e.type === "act")).toHaveLength(10);
    expect(trace.at(-1)).toMatchObject({ type: "end", outcome: "success" });
  }, 120_000);

  test("a keyboard rat cannot click and sees invisible focus", async () => {
    const run = createRun({ url, task: "Buy the blue teapot", name: "e2e-kbd", state });
    const { session } = await Session.start(driver, { run, persona: getPersona("keyboard-only"), path: "/#/product/blue-teapot", state });
    expect(await session.act("click", ["c1"], "click")).toContain("Not possible for you");
    for (let i = 0; i < 3; i++) await session.act("press", ["Tab"], "tab");
    await session.end("stuck", "Cannot add to cart.");
    const kinds = readTrace(run.id, session.id, state).filter((e) => e.type === "finding").map((e) => (e as { kind: string }).kind);
    expect(kinds).toContain("focus-invisible");
    const look = await session.observe().catch(() => "");
    expect(look).not.toContain("(focused)");
    expect(kinds).toContain("not-a-control");
  }, 60_000);

  test("a screen-reader rat hears the fake button as text and gets no screenshots", async () => {
    const run = createRun({ url, task: "Buy the blue teapot", name: "e2e-sr", state });
    const { session, text } = await Session.start(driver, { run, persona: getPersona("screen-reader"), path: "/#/product/blue-teapot", state });
    expect(text).toContain('text: "Add to cart"');
    expect(text).not.toContain("screenshot");
    await session.end("gave_up", "No button.");
    expect(existsSync(join(state, "runs", run.id, "sessions", session.id, "shots", "0001.png"))).toBe(false);
  }, 60_000);

  test("the shaky hand misses the 14px close button sometimes, deterministically", async () => {
    const run = createRun({ url, task: "Close the popup", name: "e2e-tremor", state });
    const results: string[] = [];
    for (const seed of ["a", "b", "c", "d", "e", "f"]) {
      const { session, text } = await Session.start(driver, { run, persona: getPersona("shaky-hands"), seed, state });
      const r = await session.act("tap", [refOf(text, /clickable "×"/)], "Close it.");
      results.push(r.split("\n")[0]!);
      await session.end("success", "done");
    }
    expect(results.some((r) => r.includes("missed"))).toBe(true);
  }, 120_000);

  test("--replace fixes a field in one action, and a second concurrent act is refused", async () => {
    const run = createRun({ url, task: "Check out", name: "e2e-replace", state });
    const started = await Session.start(driver, { run, persona: getPersona("power-user"), path: "/#/checkout", state });
    const { session } = started;
    // The promo modal opens over the form; close it without leaving the page.
    const text = await session.act("click", [refOf(started.text, /button "Unlock my discount"/)], "Close the popup.");
    const ref = refOf(text, /textbox "Full name"/);
    await session.act("type", [ref, "Elfi"], "Oops.");
    const fixed = await session.act("type", [ref, "Elif", "Kaya"], "Fixing it.", { replace: true });
    expect(fixed).toContain('value "Elif Kaya"');
    const a = session.act("wait", ["300"], "Waiting.");
    await expect(session.act("wait", ["300"], "Again.")).rejects.toThrow(/still doing your previous action/);
    await a;
    await session.end("gave_up", "test");
  }, 60_000);

  test("the report aggregates issues and writes all formats", async () => {
    const res = await buildReport("e2e-kbd", state, { gif: false });
    const md = readFileSync(res.markdown, "utf8");
    expect(md).toContain("Keyboard focus is invisible");
    expect(md).toContain("is not a real button");
    const json = JSON.parse(readFileSync(res.json, "utf8"));
    expect(json.totals.stuck).toBe(1);
    expect(readFileSync(res.html, "utf8")).toContain("<!doctype html>");
  }, 60_000);
});

describe("DOM snapshot used by the browser-mcp driver", () => {
  test("approximates the accessibility tree closely enough", async () => {
    const browser = await launchBrowser(true);
    try {
      const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
      // Skip the promo modal: this test is about the snapshot, not the overlay trap.
      await page.addInitScript(() => sessionStorage.setItem("promoSeen", "1"));
      await page.goto(`${url}/#/product/blue-teapot`);
      await page.waitForTimeout(600);
      const nodes = (await page.evaluate(DOM_SNAPSHOT_SCRIPT)) as SNode[];
      const screen = renderSnapshot(nodes, { mode: "screen", viewport: { width: 1280, height: 800 } });
      expect(screen.text).toContain('heading "Blue Teapot" (level 1)');
      expect(screen.text).toMatch(/clickable "Add to cart" \[e\d+\]/);
      expect(screen.text).toMatch(/button "0" \[e\d+\]/);
      const sr = renderSnapshot(nodes, { mode: "screen-reader", viewport: { width: 1280, height: 800 } });
      expect(sr.text).toContain('text: "Add to cart"');
      const ref = screen.text.match(/clickable "Add to cart" \[(e\d+)\]/)![1];
      await page.click(`[data-labrats-ref="${ref}"]`);
      expect(await page.textContent("#cart-count")).toBe("1");
    } finally {
      await browser.close();
    }
  }, 60_000);
});
