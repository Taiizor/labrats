// End-to-end test of the browser-mcp driver against the real extension and server.
// Usage: bun scripts/browser-mcp-e2e.ts <path to a browser-mcp checkout with mcp-server dependencies installed>
//
// Starts the browser-mcp server (answering its MCP pings like a client would), loads the unpacked extension
// into Chromium, then sends rats through the demo shop with --driver browser-mcp semantics.
import { spawn } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright-core";
import { serveDemo } from "../src/demo.ts";
import { BrowserMcpDriver } from "../src/driver/browser-mcp.ts";
import { getPersona } from "../src/persona.ts";
import { Session } from "../src/session.ts";
import { createRun, readTrace } from "../src/trace.ts";

const repo = resolve(process.argv[2] ?? "");
if (!existsSync(join(repo, "extension", "manifest.json"))) throw new Error(`not a browser-mcp checkout: ${repo}`);
const work = mkdtempSync(join(tmpdir(), "labrats-bmcp-"));
const home = join(work, "home");
// The extension dials 8765. With another port (BROWSER_MCP_E2E_PORT=18765, for a machine whose own browser-mcp
// is on 8765) a copy of the extension is made that dials that one instead.
const port = Number(process.env.BROWSER_MCP_E2E_PORT ?? 8765);
process.env.BROWSER_MCP_HOME = home;
process.env.BROWSER_MCP_PORT = String(port);

const server = spawn("bun", [`--config=${repo}/mcp-server/bunfig.toml`, "--no-env-file", "run", `${repo}/mcp-server/src/index.ts`], {
  env: { ...process.env, BROWSER_AUTO_LAUNCH: "0" },
  stdio: ["pipe", "pipe", "inherit"],
});
const send = (m: unknown) => server.stdin.write(`${JSON.stringify(m)}\n`);
let buf = "";
server.stdout.on("data", (d) => {
  buf += d;
  for (let i = buf.indexOf("\n"); i >= 0; i = buf.indexOf("\n")) {
    const line = buf.slice(0, i).trim();
    buf = buf.slice(i + 1);
    try {
      const msg = line ? JSON.parse(line) : undefined;
      if (msg?.method === "ping" && msg.id !== undefined) send({ jsonrpc: "2.0", id: msg.id, result: {} });
    } catch {
      // not JSON-RPC
    }
  }
});
send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "labrats-e2e", version: "0" } } });
send({ jsonrpc: "2.0", method: "notifications/initialized" });

let ext = join(repo, "extension");
if (port !== 8765) {
  cpSync(ext, join(work, "extension"), { recursive: true });
  ext = join(work, "extension");
  const bg = join(ext, "background.js");
  const source = readFileSync(bg, "utf8");
  const line = "let currentPort = 8765;";
  if (source.split(line).length !== 2) throw new Error(`background.js no longer has "${line}" once`);
  writeFileSync(bg, source.replace(line, `let currentPort = ${port};`));
}
const browser = await chromium.launchPersistentContext(join(work, "profile"), {
  channel: "chromium",
  headless: true,
  args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`],
});
const fail = (msg: string): never => {
  throw new Error(msg);
};

try {
  for (let i = 0; i < 100 && !existsSync(join(home, "trusted-extensions.json")); i++) await new Promise((r) => setTimeout(r, 200));
  if (!existsSync(join(home, "trusted-extensions.json"))) fail("the extension never paired with the bridge");
  await new Promise((r) => setTimeout(r, 1000));

  const url = await serveDemo(0);
  const state = join(work, "state");
  const driver = new BrowserMcpDriver();
  const run = createRun({ url, task: "Buy the blue teapot", name: "bmcp", driver: "browser-mcp", state });
  const refOf = (text: string, re: RegExp) =>
    text.split("\n").find((l) => re.test(l))?.match(/\[((?:f\d+)?[ec]\d+)\]/)?.[1] ?? fail(`no ref for ${re} in:\n${text}`);

  // A new install starts without Power: labrats says so, rather than show the rat an empty page.
  const worker = browser.serviceWorkers()[0] ?? fail("no extension service worker");
  // What the popup's switches do in the extension. Playwright cannot reach the popup itself, and the extension
  // takes the change from nowhere else.
  const setPower = (on: boolean) =>
    worker.evaluate(
      `permsReady.then(() => {
        const next = new Set(disabledActions);
        for (const a of ["js_evaluate", "cdp_send"]) ${on ? "next.delete(a)" : "next.add(a)"};
        setDisabled(next, true);
      })`,
    );
  await setPower(false); // versions before 0.4.2 start with everything on
  const refused = await Session.start(driver, { run, persona: getPersona("power-user"), state }).then(
    () => "started",
    (err: Error) => err.message,
  );
  if (!/does not let labrats use js_evaluate.*Power/.test(refused)) fail(`expected a refusal without Power, got: ${refused}`);
  await setPower(true); // what the user does

  // A sighted mouse user buys the teapot.
  const buyer = await Session.start(driver, { run, persona: getPersona("power-user"), state });
  let t = buyer.text;
  for (const [re, extra] of [
    [/no thanks/, []],
    [/link "Blue Teapot"/, []],
    [/clickable "Add to cart"/, []],
    [/button "1"/, []],
    [/Proceed to Legacy/, []],
    [/placeholder "Full name"/, ["Elif Kaya"]],
    [/placeholder "Email"/, ["elif@example.com"]],
    [/placeholder "\+90/, ["+90 532 123 4567"]],
    [/placeholder "Card number"/, ["4111111111111111"]],
    [/button "Pay/, []],
  ] as [RegExp, string[]][]) {
    const action = extra.length ? "type" : "click";
    t = await buyer.session.act(action, [refOf(t, re), ...extra], "e2e");
    if (!t.startsWith("result: ok")) fail(`${action} ${re} did not work:\n${t}`);
  }
  if (!t.includes("Thank you!")) fail(`the order was not confirmed:\n${t}`);
  const shot = buyer.session.lastScreenshot;
  await buyer.session.end("success", "e2e");
  // The screenshot must be the emulated viewport (1280x800 at DSF 1), not the whole window.
  const png = readFileSync(shot ?? fail("no screenshot"));
  if (png.readUInt32BE(16) !== 1280 || png.readUInt32BE(20) !== 800) fail(`screenshot is ${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`);

  // A screen-reader user hears "clickable" and activates it.
  const sr = await Session.start(driver, { run, persona: getPersona("screen-reader"), path: "/#/product/blue-teapot", state });
  if (!/clickable "Add to cart" \(no role/.test(sr.text)) fail(`screen reader did not announce clickable:\n${sr.text}`);
  const after = await sr.session.act("activate", [refOf(sr.text, /clickable "Add to cart"/)], "e2e");
  if (!after.includes('button "1"')) fail(`activate did not add to cart:\n${after}`);
  await sr.session.end("success", "e2e");

  // A keyboard user cannot click and cannot see focus.
  const kb = await Session.start(driver, { run, persona: getPersona("keyboard-only"), path: "/#/product/blue-teapot", state });
  if (!(await kb.session.act("click", ["e1"], "e2e")).includes("Not possible for you")) fail("keyboard user could click");
  const tab = await kb.session.act("press", ["Tab"], "e2e");
  if (!tab.includes("you can't see where")) fail(`focus was visible:\n${tab}`);
  await kb.session.end("stuck", "e2e");
  const kinds = readTrace(run.id, kb.session.id, state).filter((e) => e.type === "finding").map((e) => (e as { kind: string }).kind);
  for (const k of ["focus-invisible", "not-a-control"]) if (!kinds.includes(k)) fail(`missing finding ${k}`);

  // A keyboard user closes the fixed shop's native <dialog> with Escape: that needs real key events
  // (trusted_key); keyboard_press only emulates Enter, Tab, Space and typing.
  const fixedUrl = await serveDemo(0, "127.0.0.1", { fixed: true });
  const fixedRun = createRun({ url: fixedUrl, task: "Buy the blue teapot", name: "bmcp-fixed", driver: "browser-mcp", state });
  const kb2 = await Session.start(driver, { run: fixedRun, persona: getPersona("keyboard-only"), state });
  let k = kb2.text.includes("- dialog") ? kb2.text : await kb2.session.act("wait", ["1000"], "e2e");
  if (!k.includes("- dialog")) fail(`the fixed shop's promo never opened:\n${k}`);
  k = await kb2.session.act("press", ["Escape"], "e2e");
  if (k.includes("- dialog")) fail(`Escape did not close the native dialog:\n${k}`);
  await kb2.session.end("stuck", "e2e");

  await driver.shutdown();
  console.log("browser-mcp e2e ok");
} finally {
  await browser.close().catch(() => undefined);
  server.kill();
}
process.exit(0);
