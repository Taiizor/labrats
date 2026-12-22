import { afterAll, describe, expect, test } from "bun:test";
import { createHmac, randomBytes } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BridgeClient } from "../src/driver/bridge.ts";
import { getPersona } from "../src/persona.ts";
import type { RunMeta } from "../src/trace.ts";

const hmac = (key: Buffer, msg: string) => createHmac("sha256", key).update(msg).digest("hex");

/** A fake browser-mcp primary implementing the script-client v2 handshake from docs/bridge-protocol.md. */
function fakePrimary(opts: { honest: boolean }) {
  const home = mkdtempSync(join(tmpdir(), "labrats-bridge-"));
  const key = randomBytes(32);
  const received: unknown[] = [];
  type WsData = { nc: string; np: string; authed: boolean };
  const server = Bun.serve<WsData>({
    port: 0,
    hostname: "127.0.0.1",
    fetch(req, srv) {
      if (req.headers.get("origin")) return new Response("no web pages", { status: 403 });
      return srv.upgrade(req, { data: { nc: "", np: "", authed: false } }) ? undefined : new Response("upgrade", { status: 400 });
    },
    websocket: {
      message(ws, raw) {
        const msg = JSON.parse(String(raw));
        const d = ws.data;
        const port = server.port;
        if (msg.type === "auth" && msg.v === 2) {
          d.nc = msg.nonce;
          d.np = randomBytes(32).toString("hex");
          const proofKey = opts.honest ? key : randomBytes(32);
          ws.send(JSON.stringify({ type: "auth_challenge", nonce: d.np, proof: hmac(proofKey, `browser-mcp/client|server|${port}|${d.nc}|${d.np}`) }));
        } else if (msg.type === "auth_proof") {
          if (msg.proof === hmac(key, `browser-mcp/client|client|${port}|${d.np}|${d.nc}`)) {
            d.authed = true;
            ws.send(JSON.stringify({ type: "auth_ok", pid: 1 }));
          } else ws.close(4001, "auth-required");
        } else if (d.authed && typeof msg.id === "string") {
          received.push(msg);
          if (msg.action === "tab_create") ws.send(JSON.stringify({ id: msg.id, ok: true, result: { id: 42 } }));
          else if (msg.action === "perm_list") ws.send(JSON.stringify({ id: msg.id, ok: true, result: { disabled: ["js_evaluate", "cookies_get"] } }));
          else ws.send(JSON.stringify({ id: msg.id, ok: false, error: "Permission disabled in extension: " + msg.action }));
        }
      },
    },
  });
  writeFileSync(join(home, `bridge-${server.port}.token`), key.toString("hex"));
  return { server, home, received, port: server.port };
}

describe("browser-mcp bridge client", () => {
  const servers: { stop: () => void }[] = [];
  afterAll(() => servers.forEach((s) => s.stop()));

  test("authenticates with mutual HMAC and relays commands", async () => {
    const p = fakePrimary({ honest: true });
    servers.push(p.server);
    const c = new BridgeClient({ port: p.port, home: p.home });
    await c.connect();
    const tab = await c.send<{ id: number }>("tab_create", { url: "about:blank" });
    expect(tab.id).toBe(42);
    await expect(c.send("js_evaluate", { expression: "1" }, 42)).rejects.toThrow(/Permission disabled/);
    expect(p.received[0]).toMatchObject({ action: "tab_create", launch: { auto: false } });
    c.close();
  });

  test("refuses a process that cannot prove it holds the token", async () => {
    const p = fakePrimary({ honest: false });
    servers.push(p.server);
    const c = new BridgeClient({ port: p.port, home: p.home });
    await expect(c.connect()).rejects.toThrow(/not the browser-mcp bridge/);
    expect(p.received).toHaveLength(0);
  });

  test("a rat is not sent into a browser that would show it empty pages", async () => {
    const p = fakePrimary({ honest: true });
    servers.push(p.server);
    const { BrowserMcpDriver } = await import("../src/driver/browser-mcp.ts");
    const driver = new BrowserMcpDriver({ port: p.port, home: p.home });
    const run = { url: "http://127.0.0.1:1/", allowHosts: ["127.0.0.1"] } as unknown as RunMeta;
    await expect(driver.newPage(getPersona("power-user"), run, "")).rejects.toThrow(/does not let labrats use js_evaluate\. .*Power/);
    expect(p.received).toHaveLength(1); // only asked: no tab was opened
    await driver.shutdown();
  });

  test("doctor names the actions switched off in the extension", async () => {
    const p = fakePrimary({ honest: true });
    servers.push(p.server);
    process.env.BROWSER_MCP_PORT = String(p.port);
    process.env.BROWSER_MCP_HOME = p.home;
    try {
      const { runDoctor } = await import("../src/doctor.ts");
      const checks = await runDoctor({ browserMcp: true });
      const bmcp = checks.find((c) => c.name === "browser-mcp")!;
      expect(bmcp.ok).toBe(false);
      expect(bmcp.detail).toContain("js_evaluate");
      expect(bmcp.detail).not.toContain("cookies_get");
    } finally {
      delete process.env.BROWSER_MCP_PORT;
      delete process.env.BROWSER_MCP_HOME;
    }
  }, 60_000);

  test("explains a missing bridge", async () => {
    const c = new BridgeClient({ port: 1, home: mkdtempSync(join(tmpdir(), "labrats-none-")) });
    await expect(c.connect()).rejects.toThrow(/No browser-mcp bridge/);
  });
});

describe("browser-mcp keys", () => {
  test("labrats keys become trusted_key payloads", async () => {
    const { trustedKey } = await import("../src/driver/browser-mcp.ts");
    expect(trustedKey("Escape")).toEqual({ key: "Escape" });
    expect(trustedKey("Shift+Tab")).toEqual({ key: "Tab", modifiers: 8 });
    expect(trustedKey("Control+a")).toEqual({ key: "a", modifiers: 2 });
    expect(trustedKey("Space")).toEqual({ key: " " });
    expect(trustedKey("F5")).toBeUndefined(); // not a key trusted_key knows: falls back to keyboard_press
    expect(trustedKey("Hyper+a")).toBeUndefined();
  });
});
