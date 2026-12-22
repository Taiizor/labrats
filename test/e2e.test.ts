import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applySight, eyesOf, type FakeControl, mergeFakeControls, renderSnapshot, type Sight, type SNode } from "../src/constraints.ts";
import { serveDemo } from "../src/demo.ts";
import { DOM_SNAPSHOT_SCRIPT, FAKE_CONTROLS_SCRIPT, sightScript } from "../src/driver/page-scripts.ts";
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
  const m = line?.match(/\[((?:f\d+)?[ec]\d+)\]/);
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
    t = await session.act("type", [refOf(t, /placeholder "Full name"/), "Elif", "Kaya"], "Name.");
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
    const findings = readTrace(run.id, session.id, state).filter((e) => e.type === "finding") as { kind: string; severity: string; message: string }[];
    const invisible = findings.find((f) => f.kind === "focus-invisible");
    expect(invisible?.message).toContain("Nothing on screen changes"); // measured with pixels, not guessed from styles
    const fake = findings.find((f) => f.kind === "not-a-control" && f.message.includes("Add to cart"));
    expect(fake?.severity).toBe("high"); // it has a click handler
    expect(kinds).toContain("not-a-control");
  }, 60_000);

  test("a keyboard rat cannot see where focus is when the page draws no indicator", async () => {
    const run = createRun({ url, task: "Buy the blue teapot", name: "e2e-kbd-look", state });
    const { session } = await Session.start(driver, { run, persona: getPersona("keyboard-only"), path: "/#/product/blue-teapot", state });
    const look = await session.act("press", ["Tab"], "tab");
    expect(look).toContain("you can't see where");
    expect(look).not.toContain("(focused)");
    await session.end("stuck", "test");
  }, 60_000);

  test("a screen-reader rat can activate a clickable div that has an accessibility-tree ref", async () => {
    const run = createRun({ url, task: "Buy the blue teapot", name: "e2e-sr-close", state });
    const { session, text } = await Session.start(driver, { run, persona: getPersona("screen-reader"), path: "/#/product/blue-teapot", state });
    const close = refOf(text, /clickable "×"/);
    expect(close).toMatch(/^e\d+$/); // a ref from the accessibility tree, not one of labrats' own c-refs
    const t = await session.act("activate", [close], "Close it.");
    expect(t).toContain("result: ok");
    expect(t).not.toContain('"Wait! 10% off your first order"');
    await session.end("stuck", "test");
  }, 60_000);

  test("a screen-reader rat hears a div with a click handler as 'clickable' (like NVDA) and gets no screenshots", async () => {
    const run = createRun({ url, task: "Buy the blue teapot", name: "e2e-sr", state });
    const { session, text } = await Session.start(driver, { run, persona: getPersona("screen-reader"), path: "/#/product/blue-teapot", state });
    expect(text).toMatch(/clickable "Add to cart" \(no role: announced only as "clickable"\) \[c\d+\]/);
    expect(text).not.toContain("screenshot");
    const after = await session.act("activate", [refOf(text, /clickable "Add to cart"/)], "Enter on clickable.");
    expect(after).toContain('Nothing told you what kind of control it was');
    expect(after).toContain('button "1"');
    await session.end("success", "Added, but it was guesswork.");
    expect(existsSync(join(state, "runs", run.id, "sessions", session.id, "shots", "0001.png"))).toBe(false);
  }, 60_000);

  test("a pointer-cursor div without a handler is plain text to a screen reader", async () => {
    const page = `data:text/html,${encodeURIComponent('<h1>Shop</h1><div style="cursor:pointer">Pointer only</div><button>Real</button>')}`;
    const run = createRun({ url, task: "Look around", name: "e2e-sr-pointer", state });
    const { session, text } = await Session.start(driver, { run, persona: getPersona("screen-reader"), path: page, state });
    expect(text).toContain('text: "Pointer only"');
    expect(text).toContain('button "Real"');
    await session.end("success", "test");
  }, 60_000);

  test("low-contrast text is measured", async () => {
    const run = createRun({ url, task: "Buy the blue teapot", name: "e2e-contrast", state });
    const { session } = await Session.start(driver, { run, persona: getPersona("low-vision"), state });
    await session.end("gave_up", "test");
    const low = readTrace(run.id, session.id, state).filter((e) => e.type === "finding" && e.kind === "low-contrast") as { message: string; severity: string }[];
    expect(low.some((f) => f.message.includes("no thanks, I prefer paying full price"))).toBe(true);
    expect(low.every((f) => f.severity === "high")).toBe(true); // low vision: every contrast failure matters
  }, 60_000);

  test("a focus loop inside a dialog is fine until Escape fails to close it", async () => {
    const html = `<button>Outside</button><div role="dialog" aria-modal="true"><button id="a">One</button><button id="b">Two</button></div>
      <script>document.getElementById("b").addEventListener("keydown", (e) => { if (e.key === "Tab" && !e.shiftKey) { e.preventDefault(); document.getElementById("a").focus(); } });
      document.getElementById("a").focus();</script><style>*:focus{outline:none}</style>`;
    const run = createRun({ url, task: "Close the dialog", name: "e2e-trap", state });
    const { session } = await Session.start(driver, { run, persona: getPersona("keyboard-only"), path: `data:text/html,${encodeURIComponent(html)}`, state });
    for (let i = 0; i < 8; i++) await session.act("press", ["Tab"], "tab");
    const kinds = () => readTrace(run.id, session.id, state).filter((e) => e.type === "finding").map((e) => (e as { kind: string }).kind);
    expect(kinds()).not.toContain("keyboard-trap");
    await session.act("press", ["Escape"], "Close it?");
    await session.act("press", ["Tab"], "Still here?");
    expect(kinds()).toContain("keyboard-trap");
    await session.end("stuck", "test");
  }, 60_000);

  test("iframe contents are reachable and placed in page coordinates", async () => {
    const html = `<h1>Pay</h1><div style="height:300px"></div><iframe style="border:0;width:400px;height:120px" srcdoc="<button onclick='document.body.append(&quot;paid&quot;)'>Pay now</button>"></iframe>`;
    const run = createRun({ url, task: "Pay", name: "e2e-iframe", state });
    const { session, text } = await Session.start(driver, { run, persona: getPersona("power-user"), path: `data:text/html,${encodeURIComponent(html)}`, state });
    const ref = refOf(text, /button "Pay now"/);
    expect(ref).toMatch(/^f\d+e\d+$/);
    const after = await session.act("click", [ref], "Pay.");
    expect(after).toContain("paid");
    await session.end("success", "test");
    const act = readTrace(run.id, session.id, state).find((e) => e.type === "act") as { target?: { box?: { y: number } } };
    expect(act.target?.box?.y).toBeGreaterThan(300); // shifted by the iframe's position
  }, 60_000);

  test("fake controls inside shadow DOM and React-style handlers are found", async () => {
    const html = `<my-el></my-el><div id="r">React buy</div>
      <script>customElements.define("my-el", class extends HTMLElement { constructor() { super(); this.attachShadow({ mode: "open" }).innerHTML = '<div><span style="cursor:pointer" onclick="1">Shadow buy</span><b>x</b></div>'; } });
      document.getElementById("r")["__reactProps$abc"] = { onClick() {} };</script>`;
    const run = createRun({ url, task: "Buy", name: "e2e-shadow", state });
    const { session, text } = await Session.start(driver, { run, persona: getPersona("keyboard-only"), path: `data:text/html,${encodeURIComponent(html)}`, state });
    await session.end("stuck", "test");
    expect(text).toContain("Shadow buy");
    const fakes = readTrace(run.id, session.id, state).filter((e) => e.type === "finding" && e.kind === "not-a-control") as { message: string; severity: string }[];
    expect(fakes.find((f) => f.message.includes("React buy"))?.severity).toBe("high");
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

  test("the same seed makes the same slips, whatever the rat did on the way", async () => {
    const page = `data:text/html,${encodeURIComponent("<label>Street <input id=a></label> <label>Name <input id=b></label>")}`;
    const run = createRun({ url, task: "Fill it in", name: "e2e-slips", state });
    const text = "Sofonisba Rossi, 12 Garden Street, Cremona, second floor on the left";
    const typed = async (detour: boolean) => {
      const { session, text: t } = await Session.start(driver, { run, persona: getPersona("shaky-hands"), path: page, seed: "one", state });
      const at = (s: string) => refOf(s, /textbox "Name"/);
      let now = t;
      if (detour) now = await session.act("type", [refOf(t, /textbox "Street"/), "somewhere", "else", "first"], "This one first.");
      const said = await session.act("type", [at(now), text], "My name.");
      const again = await session.act("type", [at(said), text], "Once more.", { replace: true });
      await session.end("success", "test");
      return [said, again].map((s) => s.match(/The field now shows "(.*?)"\./)?.[1]);
    };
    const direct = await typed(false);
    expect(direct[0]).not.toBe(text); // this seed does slip
    expect(direct[1]).not.toBe(direct[0]); // typing it again is a new try
    expect(await typed(true)).toEqual(direct);
  }, 60_000);

  test("--replace fixes a field in one action, and a second concurrent act is refused", async () => {
    const run = createRun({ url, task: "Check out", name: "e2e-replace", state });
    const started = await Session.start(driver, { run, persona: getPersona("power-user"), path: "/#/checkout", state });
    const { session } = started;
    // The promo modal opens over the form; close it without leaving the page.
    const text = await session.act("click", [refOf(started.text, /button "Unlock my discount"/)], "Close the popup.");
    const ref = refOf(text, /placeholder "Full name"/);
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

describe("report extras", () => {
  test("repeats show consistency, compare shows before/after, and --single-file inlines images", async () => {
    const page = (ok: boolean) =>
      `data:text/html,${encodeURIComponent(ok ? "<h1>Order</h1><button>Buy</button>" : "<h1>Order</h1><div style='cursor:pointer' onclick='1'>Buy</div>")}`;
    const before = createRun({ url, task: "Buy", name: "cmp-before", state });
    for (const seed of ["1", "2"]) {
      const { session } = await Session.start(driver, { run: before, persona: getPersona("keyboard-only"), path: page(false), seed, state });
      await session.end("stuck", "Buy is not reachable.");
    }
    const after = createRun({ url, task: "Buy", name: "cmp-after", state });
    const { session } = await Session.start(driver, { run: after, persona: getPersona("keyboard-only"), path: page(true), state });
    await session.end("success", "Bought it.");

    const res = await buildReport("cmp-before", state, { gif: false, singleFile: true });
    expect(readFileSync(res.markdown, "utf8")).toContain("0/2 made it (never made it)");
    expect(readFileSync(res.single!, "utf8")).not.toMatch(/<img[^>]+src="\.\.\//);

    const { compareRuns } = await import("../src/report/compare.ts");
    const c = compareRuns("cmp-before", "cmp-after", state);
    expect(c.rats[0]?.change).toBe("better");
    expect(c.resolved.some((i) => i.title.includes("Buy"))).toBe(true);
    expect(c.markdown).toContain("**Before:** 0/2 made it · **After:** 1/1 made it");
  }, 90_000);

  test("compare after re-running only the affected rat: the others are not worse, their issues not resolved", async () => {
    const page = (ok: boolean) =>
      `data:text/html,${encodeURIComponent(ok ? "<h1>Pay</h1><button>Pay</button>" : "<h1>Pay</h1><div style='cursor:pointer' onclick='1'>Pay</div>")}`;
    const before = createRun({ url, task: "Pay", name: "part-before", state });
    const kb = await Session.start(driver, { run: before, persona: getPersona("keyboard-only"), path: page(false), state });
    await kb.session.end("stuck", "Pay is not reachable.");
    const gm = await Session.start(driver, { run: before, persona: getPersona("grandma"), path: page(true), state });
    await gm.session.end("gave_up", "Too many words for me.");
    const after = createRun({ url, task: "Pay", name: "part-after", state });
    const again = await Session.start(driver, { run: after, persona: getPersona("keyboard-only"), path: page(true), state });
    await again.session.end("success", "Paid.");

    const { compareRuns } = await import("../src/report/compare.ts");
    const c = compareRuns("part-before", "part-after", state);
    const grandma = c.rats.find((r) => r.name.startsWith("Sofonisba"));
    expect(grandma?.rerun).toBe(false);
    expect(grandma?.change).toBe("same");
    expect(c.markdown).toContain("Re-ran 1 of 2 rats");
    expect(c.markdown).toContain("**Before:** 0/1 made it · **After:** 1/1 made it");
    expect(c.markdown).toContain("— not re-run");
    expect(c.unchecked.length).toBeGreaterThan(0);
    expect(c.unchecked.every((i) => i.rats.some((r) => r.id === "grandma"))).toBe(true);
    expect(c.resolved.length).toBeGreaterThan(0);
    expect(c.resolved.every((i) => i.rats.every((r) => r.id === "keyboard-only"))).toBe(true);
  }, 90_000);
});

describe("a success check", () => {
  const page = `data:text/html,${encodeURIComponent("<h1>Shop</h1><button onclick=\"document.querySelector('p').textContent='Order 17 is confirmed'\">Buy</button> <button onclick=\"document.querySelector('p').textContent='Saved for later'\">Save</button><p></p>")}`;
  const start = async (name: string, text = "is CONFIRMED") => {
    const run = createRun({ url, task: "Buy it", name, success: { text }, state });
    // The task as an agent passes it on: with a full stop. The run's check must hold for it all the same.
    return { run, ...(await Session.start(driver, { run, persona: getPersona("power-user"), task: "Buy it.", path: page, state })) };
  };

  test("a rat's success counts once labrats saw the task done, also when the rat went on since", async () => {
    const { run, session, text } = await start("e2e-check-ok");
    const t = await session.act("click", [refOf(text, /button "Buy"/)], "Buy.");
    await session.act("click", [refOf(t, /button "Save"/)], "And save it.");
    expect(await session.end("success", "Bought it.")).toContain("outcome: success");
    expect(session.meta).toMatchObject({ outcome: "success", verified: true });
    const res = await buildReport(run.id, state, { gif: false });
    expect(readFileSync(res.markdown, "utf8")).toContain('"Made it" is checked by labrats: the text "is CONFIRMED"');
  }, 60_000);

  test("a rat that only thinks it made it did not, and that is an issue of its own", async () => {
    const { run, session, text } = await start("e2e-check-mistaken");
    await session.act("click", [refOf(text, /button "Save"/)], "Saved: that must be it.");
    const said = await session.end("success", "Done!");
    expect(said).toContain("outcome: stuck");
    expect(said).toContain("the task was not done");
    expect(session.meta).toMatchObject({ outcome: "stuck", claimed: "success", verified: false });
    const res = await buildReport(run.id, state, { gif: false });
    const json = JSON.parse(readFileSync(res.json, "utf8"));
    expect(json.totals).toMatchObject({ success: 0, stuck: 1 });
    expect(json.rats[0]).toMatchObject({ claimed: "success", verified: false });
    expect(json.issues.map((i: { kind: string }) => i.kind)).toContain("false-success");
    expect(json.issues.map((i: { kind: string }) => i.kind)).not.toContain("gave-up-here");
    expect(readFileSync(res.markdown, "utf8")).toContain("(thought it had made it)");
  }, 60_000);

  test("a rat that gives up although the task is done did not notice", async () => {
    const { run, session, text } = await start("e2e-check-unnoticed");
    expect(text).not.toContain("CONFIRMED"); // the rat is not told what labrats waits for
    await session.act("click", [refOf(text, /button "Buy"/)], "Buy.");
    await session.end("gave_up", "Nothing happened.");
    expect(session.meta).toMatchObject({ outcome: "gave_up", verified: true });
    const res = await buildReport(run.id, state, { gif: false });
    expect(readFileSync(res.markdown, "utf8")).toContain("(the task was done, but it did not notice)");
  }, 60_000);

  test("a check that holds before the rat did anything is refused; another task has its own check", async () => {
    await expect(start("e2e-check-early", "Shop")).rejects.toThrow("already holds on the first page");
    const { run, session } = await start("e2e-check-task");
    await session.end("abandoned", "test");
    const other = await Session.start(driver, { run, persona: getPersona("power-user"), task: "Look around", path: page, state });
    await other.session.end("success", "Looked."); // the run's check is about buying
    expect(other.session.meta.outcome).toBe("success");
    const res = await buildReport(run.id, state, { gif: false });
    expect(readFileSync(res.markdown, "utf8")).toContain("by its own word: the check is for another task");
  }, 60_000);
});

describe("where rats struggled", () => {
  test("scrolling, puzzled thoughts and an unsure success count, on the same page across anchors", async () => {
    const { buildModel, pathOf } = await import("../src/report/model.ts");
    expect(pathOf("http://x/shop/#/cart")).toBe("/shop/#/cart"); // a hash route is a page
    expect(pathOf("http://x/kit/#explorer")).toBe("/kit/"); // an anchor is not
    expect(pathOf("http://x/#/")).toBe("/"); // the home route is the home page
    const run = createRun({ url, task: "Find the teapot", name: "e2e-struggle", state });
    const { session } = await Session.start(driver, { run, persona: getPersona("power-user"), state });
    await session.act("scroll", ["down"], "Where is it?");
    await session.act("goto", [`${url}/#about`], "Maybe the about section.");
    await session.act("scroll", ["down"], "Still nothing, I don't know where to look.");
    await session.act("scroll", ["up"], "Back up.");
    await session.end("success", "I think the teapot is the blue one, but I am not sure.");
    const m = buildModel(run.id, state);
    const st = m.struggles.find((x) => x.path === "/");
    expect(st?.visitors).toBe(1); // "/#about" is the same page
    expect(st?.unsure).toBe(1);
    expect(st?.rats[0]?.signs).toContain("scrolled 3 times");
    expect(st?.rats[0]?.signs).toContain("made it, but not sure it was right");
    const issue = m.issues.find((i) => i.kind === "struggle");
    expect(issue?.title).toBe("Rats struggled on /");
    expect(issue?.detail).toContain("1 made it but were not sure it was right");
  }, 60_000);
});

describe("logins", () => {
  test("--storage-state starts every rat logged in", async () => {
    const host = new URL(url).hostname;
    const file = join(state, "auth.json");
    writeFileSync(
      file,
      JSON.stringify({
        cookies: [{ name: "demo_user", value: "Ay%C5%9Fe", domain: host, path: "/", expires: -1, httpOnly: true, secure: false, sameSite: "Lax" }],
        origins: [],
      }),
    );
    const anonymous = createRun({ url, task: "Check the account", name: "e2e-anon", state });
    const a = await Session.start(driver, { run: anonymous, persona: getPersona("power-user"), path: "/whoami", state });
    expect(a.text).toContain("Please sign in");
    await a.session.end("success", "test");
    const loggedIn = createRun({ url, task: "Check the account", name: "e2e-auth", storageState: file, state });
    const b = await Session.start(driver, { run: loggedIn, persona: getPersona("power-user"), path: "/whoami", state });
    expect(b.text).toContain("Signed in as Ayşe");
    await b.session.end("success", "test");
  }, 60_000);

  test("a storage state that is not one is refused", () => {
    const bad = join(state, "bad.json");
    writeFileSync(bad, "{}");
    expect(() => createRun({ url, name: "e2e-bad-auth", storageState: bad, state })).toThrow(/not a Playwright storage state/);
  });

  test("the state dir keeps logins and runs out of git", () => {
    expect(readFileSync(join(state, ".gitignore"), "utf8")).toContain("auth/");
  });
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
      expect(sr.text).toContain('clickable "Add to cart" (no role'); // onclick: announced like NVDA does
      const ref = screen.text.match(/clickable "Add to cart" \[(e\d+)\]/)![1];
      await page.click(`[data-labrats-ref="${ref}"]`);
      expect(await page.textContent("#cart-count")).toBe("1");
    } finally {
      await browser.close();
    }
  }, 60_000);
});

describe("requests labrats blocks itself", () => {
  test("are notes in the trace, not console errors of the app", async () => {
    const { createServer } = await import("node:http");
    // Like the script antivirus web protection injects: it posts to a host that is not on the allowlist.
    const server = createServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/html" });
      res.end(`<!doctype html><title>Shop</title><h1>Shop</h1><script>fetch("http://telemetry.example/collect", { method: "POST", body: "x" }).catch(() => {});</script>`);
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
    const port = (server.address() as { port: number }).port;
    try {
      const run = createRun({ url: `http://127.0.0.1:${port}/`, task: "Look around", name: "e2e-blocked", state });
      const { session } = await Session.start(driver, { run, persona: getPersona("power-user"), state });
      await session.act("wait", ["500"], "Looking.");
      await session.end("stuck", "test");
      const trace = readTrace(run.id, session.id, state);
      const notes = trace.filter((e) => e.type === "note").map((e) => (e as { thought: string }).thought);
      expect(notes.some((n) => n.startsWith("[labrats] blocked: POST http://telemetry.example/collect"))).toBe(true);
      const consoleErrors = trace.filter((e) => e.type === "finding" && (e as { kind: string }).kind === "console-error");
      expect(consoleErrors).toEqual([]);
    } finally {
      server.close();
    }
  }, 60_000);
});

describe("what a sighted rat is told is what is on the screen", () => {
  const html = `<!doctype html><title>Sight</title><style>.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0,0,0,0)}body{margin:10px;font:16px sans-serif}p,h2{margin:6px 0}</style>
    <nav aria-label="Name of the menu"><a href="#skip" class="sr">Skip to content</a>
    <button id="cart" aria-label="Open shopping cart" title="Your cart" style="width:40px;height:40px"><svg width="20" height="20"><circle cx="10" cy="10" r="8"/></svg></button></nav>
    <h2>Basket <span class="sr">(3 items)</span></h2>
    <p><label>Phone <input value="123" aria-invalid="true" style="border:2px solid #c00"></label> <input aria-label="Coupon code"> <input placeholder="Email"></p>
    <p style="color:#fff;background:#fff">Shipping costs 8 euros extra</p>
    <p style="color:#b8b8b8">Pale grey notice</p>
    <p style="background:#6b8e23;color:#a8743a">Red on green</p>
    <p><span class="sr">Price 24 euros</span><span aria-hidden="true">EUR 24</span></p>
    <div style="position:relative;height:44px"><p style="position:absolute;top:0">Text under the popup</p><button style="position:absolute;top:20px">Covered button</button>
      <div style="position:absolute;inset:0;background:#333;color:#fff">Popup</div></div>
    <div style="position:relative;height:30px"><p style="position:absolute;top:0">Dimmed but there</p><div style="position:absolute;inset:0;background:rgba(0,0,0,.4)"></div></div>
    <div style="position:relative;height:30px"><img alt="Navy banner" src="data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' width='300' height='30'><rect width='300' height='30' fill='navy'/></svg>" style="position:absolute;inset:0"><b style="position:relative;color:#fff">White on a picture</b></div>
    <div id="terms" style="height:50px;overflow:auto"><p>Rule 1</p><p style="margin-top:60px">Rule 2</p><button>Accept the rules</button></div>
    <label><input type="checkbox" class="sr">Send me news</label> <select aria-label="Size"><option>Small</option><option selected>Large</option></select>
    <button aria-expanded="false" aria-pressed="true">More</button> <div style="opacity:0"><button>Ghost button</button></div>
    <my-button>Slotted words</my-button> <div style="display:contents"><a href="#in">Sign in</a></div> <button><span aria-hidden="true">&times;</span></button>
    <div style="display:none">Sign in</div><p>Milk and <span style="position:relative"><span class="sr">and</span></span> sugar</p>
    <script>customElements.define("my-button", class extends HTMLElement { constructor() { super(); this.attachShadow({ mode: "open" }).innerHTML = '<button aria-label="Shadow name"><span><slot></slot></span></button>'; } });</script>
    <iframe style="border:0;width:300px;height:40px" srcdoc="<body style='margin:0'><button aria-label='Pay in secret'>Pay</button></body>"></iframe>`;
  const page = `data:text/html,${encodeURIComponent(html)}`;
  const look = async (persona: string, name: string, images = true) => {
    const run = createRun({ url, task: "Look around", name, state });
    const { session, text } = await Session.start(driver, { run, persona: getPersona(persona), path: page, images, state });
    // Without the lines above the listing: the page's address holds its whole source here.
    return { session, text: perceived(text) };
  };
  const perceived = (t: string) => t.slice(t.indexOf("--- what"));

  test("names in the code, covered, clipped and invisible text are left out; findings still use the names", async () => {
    const { session, text } = await look("power-user", "e2e-sight");
    for (const unseen of ["Name of the menu", "Skip to content", "Open shopping cart", "(3 items)", "invalid", "Coupon code", "Shipping costs", "Price 24", "under the popup", "Covered button", "Navy banner", "Rule 2", "Accept the rules", "Size", "collapsed", "pressed", "Ghost button", "Pay in secret", "Shadow name"]) {
      expect(text).not.toContain(unseen);
    }
    for (const seen of ['heading "Basket"', 'textbox "Phone" value "123"', 'textbox placeholder "Email"', "Pale grey notice", "Red on green", "EUR 24", '"Popup"', "Dimmed but there", "White on a picture", "Rule 1", 'checkbox "Send me news"', 'combobox value "Large"', 'button "More"', 'button "Pay"', 'button "Slotted words"', 'link "Sign in"', "Milk and", 'button "×"']) {
      expect(text).toContain(seen);
    }
    // Nothing to read on it: told by its place in the screenshot. Pointing at it brings its tooltip up.
    const icon = text.match(/button \(no text, icon only, at (\d+),(\d+)\) \[(e\d+)\]/);
    expect(Number(icon?.[1])).toBeCloseTo(30, -1);
    expect(await session.act("hover", [icon![3]!], "What is this?")).toContain('A tooltip says "Your cart".');
    // An area that scrolls on its own says so, and can be scrolled by itself.
    const more = text.match(/2 more item\(s\) further down in an area that scrolls on its own \(scroll (c\d+) down\)/);
    expect(more).not.toBeNull();
    expect(await session.act("scroll", [more![1]!, "down", "200"], "The rest of the rules.")).toContain('button "Accept the rules"');
    await session.end("success", "Seen it all.");
    // The cart button has a good name in the code: not being shown it is no reason to report it. The "×" has none.
    const unlabeled = readTrace(session.meta.runId, session.id, state).filter((e) => e.type === "finding" && e.kind === "unlabeled-control") as { target?: { name?: string } }[];
    expect(unlabeled.map((f) => f.target?.name)).toEqual(["×"]);
  }, 60_000);

  test("the snapshot made from the DOM (browser-mcp driver) gets the same treatment", async () => {
    const browser = await launchBrowser();
    try {
      const p = await browser.newPage({ viewport: { width: 1280, height: 800 } });
      await p.goto(page);
      const nodes = (await p.evaluate(DOM_SNAPSHOT_SCRIPT)) as SNode[];
      mergeFakeControls(nodes, (await p.evaluate(FAKE_CONTROLS_SCRIPT)) as FakeControl[]);
      const sight = (await p.evaluate(sightScript(eyesOf(getPersona("power-user"))))) as Sight;
      applySight(nodes, sight);
      const { text } = renderSnapshot(nodes, { mode: "screen", viewport: { width: 1280, height: 800 }, sight });
      for (const unseen of ["Open shopping cart", "(3 items)", "Shipping costs", "under the popup", "Covered button", "Rule 2"]) expect(text).not.toContain(unseen);
      for (const seen of ['heading "Basket"', 'textbox "Phone" value "123"', "EUR 24", "White on a picture", 'button "More"', "no text, icon only, at 30,30"]) expect(text).toContain(seen);
    } finally {
      await browser.close();
    }
  }, 60_000);

  test("the text goes through the same eyes as the screenshots", async () => {
    const colorblind = await look("colorblind", "e2e-sight-cb");
    await colorblind.session.end("success", "test");
    expect(colorblind.text).not.toContain("Red on green"); // the same colour to a deuteranope
    expect(colorblind.text).toContain("Pale grey notice");
    const weak = await look("low-vision", "e2e-sight-lv");
    await weak.session.end("success", "test");
    expect(weak.text).not.toContain("Pale grey notice");
    expect(weak.text).toContain("text you can't read (too faint)");
  }, 60_000);

  test("a keyboard rat is told what focus is on by what it can see there", async () => {
    const { session } = await look("keyboard-only", "e2e-sight-kbd");
    let t = await session.act("press", ["Tab"], "tab"); // the skip link
    t = await session.act("press", ["Tab"], "tab");
    expect(t).toMatch(/keyboard focus: button \(no words on it that you can read, at \d+,\d+\)/);
    expect(perceived(t)).not.toContain("Open shopping cart");
    await session.end("stuck", "test");
  }, 60_000);

  test("without screenshots an icon is described, since nothing else can show it; a screen reader still hears the names", async () => {
    const blind = await look("power-user", "e2e-sight-noimg", false);
    await blind.session.end("success", "test");
    expect(blind.text).toContain('the picture on it suggests "Open shopping cart"');
    const sr = await look("screen-reader", "e2e-sight-sr");
    await sr.session.end("success", "test");
    for (const heard of ['button "Open shopping cart"', "(3 items)", "Shipping costs 8 euros extra", "(invalid)", 'button "Covered button"', "(pressed)", "Price 24 euros", "button (unlabelled)"]) expect(sr.text).toContain(heard);
    for (const silent of ["EUR 24", "×"]) expect(sr.text).not.toContain(silent); // aria-hidden
  }, 60_000);
});

describe("focus the page throws away", () => {
  test("is told apart from focus leaving the page, and reported (WCAG failure F55)", async () => {
    const page = `data:text/html,${encodeURIComponent(
      "<title>Menu</title><h1>Menu</h1><a href='#one'>One</a> <a href='#two' onfocus='this.blur()'>Two</a> <a href='#three'>Three</a>",
    )}`;
    const run = createRun({ url, task: "Open the menu", name: "e2e-focus-lost", state });
    const { session } = await Session.start(driver, { run, persona: getPersona("keyboard-only"), path: page, state });
    expect(await session.act("press", ["Tab"], "First link.")).toContain('keyboard focus: a "One"');
    const lost = await session.act("press", ["Tab"], "Next.");
    expect(lost).toContain('focus landed on a "Two", and the page took it away at once');
    expect(lost).not.toContain("past the end of the page");
    await session.end("stuck", "The menu keeps losing my place.");
    const kinds = readTrace(run.id, session.id, state).filter((e) => e.type === "finding").map((e) => (e as { kind: string }).kind);
    expect(kinds).toContain("focus-lost");
  }, 60_000);
});

describe("voice control and typed addresses", () => {
  test("a voice rat reaches a control only by the words on it, else it takes the mouse grid", async () => {
    const page = `data:text/html,${encodeURIComponent(
      "<title>Shop</title><h1>Shop</h1><button aria-label='Put the blue teapot in your basket'>Add to cart</button> <button>Checkout</button> <div style='cursor:pointer' onclick='this.textContent=\"Opened\"'>Help</div>",
    )}`;
    const run = createRun({ url, task: "Add the teapot", name: "e2e-voice", state });
    const { session, text } = await Session.start(driver, { run, persona: getPersona("voice-control"), path: page, state });
    // Sighted: it reads the words on the button, and cannot know the name in the code is another one.
    expect(text).not.toContain("Put the blue teapot");
    const add = await session.act("click", [refOf(text, /button "Add to cart"/)], "Click add to cart.");
    expect(add).toContain('You said "click Add to cart", but nothing on the page answers to those words.');
    expect(add).toContain("mouse grid");
    const checkout = await session.act("click", [refOf(add, /button "Checkout"/)], "Click checkout.");
    expect(checkout).not.toContain("mouse grid");
    const help = await session.act("click", [refOf(checkout, /clickable "Help"/)], "Click help.");
    expect(help).toContain("only knows real buttons and links");
    expect(help).toContain('clickable "Opened"'); // the grid still got there
    await session.end("success", "Done, the slow way.");
    expect(session.meta.personaMs ?? 0).toBeGreaterThan(2 * 15_000);
    const findings = readTrace(run.id, session.id, state).filter((e) => e.type === "finding") as { kind: string; message: string }[];
    expect(findings.find((f) => f.kind === "label-not-in-name")?.message).toContain('"Add to cart" is named "Put the blue teapot in your basket"');
    expect(findings.some((f) => f.kind === "not-a-control")).toBe(true);
  }, 60_000);

  test("a rat goes only to addresses it has met, unless it types URLs", async () => {
    const run = createRun({ url, task: "Buy the blue teapot", name: "e2e-goto", state });
    const g = await Session.start(driver, { run, persona: getPersona("grandma"), state });
    expect(await g.session.act("goto", [`${url}#/checkout`], "Straight to the till.")).toContain("Not possible for you");
    expect(await g.session.act("goto", [url], "Back to the start.")).toContain("result: ok");
    await g.session.end("gave_up", "Could not find the till.");
    const p = await Session.start(driver, { run, persona: getPersona("power-user"), state });
    expect(await p.session.act("goto", [`${url}#/checkout`], "I know where the checkout is.")).toContain("result: ok");
    await p.session.end("success", "Typed it.");
  }, 60_000);
});

describe("downloads", () => {
  test("the rat is told what its browser downloaded", async () => {
    const { createServer } = await import("node:http");
    const server = createServer((req, res) => {
      if (req.url === "/logo-dark.svg") {
        res.writeHead(200, { "content-type": "image/svg+xml" });
        res.end('<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>');
        return;
      }
      res.writeHead(200, { "content-type": "text/html" });
      res.end(`<!doctype html><title>Brand kit</title><h1>Brand kit</h1><a href="/logo-dark.svg" download>Logo SVG</a>`);
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
    const port = (server.address() as { port: number }).port;
    try {
      const run = createRun({ url: `http://127.0.0.1:${port}/`, task: "Download the logo", name: "e2e-download", state });
      const { session, text } = await Session.start(driver, { run, persona: getPersona("power-user"), state });
      // A virus scanner can hold even a tiny download for a while (Windows, first run): the rat is told it is
      // still downloading, then about the finished file on a later action.
      const finished = async (first: string, name: string) => {
        let t = first;
        for (let i = 0; i < 8 && t.includes(`still downloading "${name}"`); i++) t = await session.act("wait", ["2000"], "Waiting for it.");
        return t;
      };
      const t = await finished(await session.act("click", [refOf(text, /link "Logo SVG"/)], "The logo."), "logo-dark.svg");
      expect(t).toContain('Your browser downloaded "logo-dark.svg" (saved as ');
      // The file is completely on disk by the time the rat hears about it: it can open it right away.
      const saved = t.match(/saved as (.+?logo-dark\.svg);/)?.[1] ?? "";
      expect(readFileSync(saved, "utf8")).toContain("<svg");
      // The same file again does not replace the first one: it is numbered, as a browser does.
      const again = await finished(await session.act("click", [refOf(t, /link "Logo SVG"/)], "Once more, to be sure."), "logo-dark.svg");
      const second = again.match(/saved as (.+?logo-dark \(1\)\.svg);/)?.[1] ?? "";
      expect(second).not.toBe("");
      expect(readFileSync(second, "utf8")).toContain("<svg");
      expect(existsSync(saved)).toBe(true);
      expect(await session.act("scroll", ["down", "300"], "A little lower.")).toContain("result: ok");
      await expect(session.act("scroll", ["down", "-5"], "x")).rejects.toThrow("positive number of pixels");
      await session.end("success", "Got it.");
      const notes = readTrace(run.id, session.id, state).filter((e) => e.type === "note").map((e) => (e as { thought: string }).thought);
      expect(notes).toContain("[labrats] downloaded: logo-dark.svg");
    } finally {
      server.close();
    }
  }, 60_000);
});

describe("the fixed demo shop (labrats demo --fixed)", () => {
  let fixedUrl = "";
  beforeAll(async () => {
    fixedUrl = await serveDemo(0, "127.0.0.1", { fixed: true });
  });

  function findingsOf(runId: string, sessionId: string): { kind: string }[] {
    return readTrace(runId, sessionId, state).filter((e) => e.type === "finding") as { kind: string }[];
  }

  test("a screen-reader rat buys the teapot and labrats finds nothing", async () => {
    const run = createRun({ url: fixedUrl, task: "Buy the blue teapot", name: "e2e-fixed-sr", state });
    const { session, text } = await Session.start(driver, { run, persona: getPersona("screen-reader"), state });
    let t = text.includes("- dialog") ? text : await session.act("wait", ["1000"], "Something is loading.");
    expect(t).toContain('link "Basket, 0 items"');
    t = await session.act("activate", [refOf(t, /button "No thanks"/)], "No thanks.");
    t = await session.act("activate", [refOf(t, /link "Blue Teapot"/)], "The teapot.");
    t = await session.act("activate", [refOf(t, /button "Add to basket"/)], "Add it.");
    expect(t).toContain('status: "Blue Teapot is in your basket."');
    t = await session.act("activate", [refOf(t, /link "Go to basket/)], "Basket.");
    t = await session.act("activate", [refOf(t, /button "Go to checkout"/)], "Checkout.");
    t = await session.act("type", [refOf(t, /textbox "Full name"/), "Mehmet", "Demir"], "Name.");
    t = await session.act("type", [refOf(t, /textbox "Email"/), "mehmet@example"], "Email.");
    t = await session.act("type", [refOf(t, /textbox "Phone"/), "0532", "123", "45", "67"], "Phone.");
    t = await session.act("type", [refOf(t, /textbox "Card number"/), "4111", "1111", "1111", "1111"], "Card.");
    t = await session.act("activate", [refOf(t, /button "Pay €31.99"/)], "Pay.");
    expect(t).toContain('heading "Please check 1 field"'); // a specific error, not "Invalid input."
    t = await session.act("type", [refOf(t, /textbox "Email"/), "mehmet@example.com"], "Fix it.", { replace: true });
    t = await session.act("activate", [refOf(t, /button "Pay €31.99"/)], "Pay.");
    expect(t).toContain('heading "Thank you!"');
    await session.end("success", "Bought it.");
    expect(findingsOf(run.id, session.id)).toEqual([]);
  }, 120_000);

  test("a keyboard rat sees focus, closes the promo with Escape and reaches Add to basket", async () => {
    const run = createRun({ url: fixedUrl, task: "Buy the blue teapot", name: "e2e-fixed-kbd", state });
    const { session, text } = await Session.start(driver, { run, persona: getPersona("keyboard-only"), state });
    // The promo opens 400 ms after load; a fast machine can be quicker than that.
    if (!text.includes("- dialog")) expect(await session.act("wait", ["1000"], "Something is loading.")).toContain("- dialog");
    let t = await session.act("press", ["Escape"], "Close the popup.");
    expect(t).not.toContain("- dialog");
    // The shop moves focus to the heading when the promo closes; where a browser restores focus to <body>
    // after that, Tab still starts at the top. Either way the teapot is a few visible Tabs away.
    for (let i = 0; i < 5 && !t.includes('keyboard focus: a "Blue Teapot"'); i++) t = await session.act("press", ["Tab"], "tab");
    expect(t).toContain('keyboard focus: a "Blue Teapot"');
    t = await session.act("press", ["Enter"], "Open the teapot.");
    expect(t).toContain('keyboard focus: h1 "Blue Teapot"');
    t = await session.act("press", ["Tab"], "tab");
    expect(t).toContain('keyboard focus: button "Add to basket"');
    // `press` acts where focus is: aiming it at a ref would silently press the key somewhere else.
    await expect(session.act("press", [refOf(t, /- button "Add to basket"/), "Space"], "x")).rejects.toThrow("cannot aim at a ref");
    const ended = await session.end("stuck", "test");
    expect(ended).toContain("found 0 issues for this rat");
    expect(findingsOf(run.id, session.id)).toEqual([]);
  }, 60_000);
});
