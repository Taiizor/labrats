import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { UserError } from "../util.ts";

/**
 * Client for browser-mcp's local bridge (protocol v3, script client auth v2): a mutual HMAC proof of the
 * per-run token, in which the primary proves itself first. See browser-mcp docs/bridge-protocol.md.
 */

export interface BridgeOptions {
  port?: number;
  home?: string;
  /** For tests: a WebSocket constructor. */
  WebSocketImpl?: typeof WebSocket;
}

/** Actions the browser-mcp driver sends. Anything switched off in the extension popup breaks a rat. */
export const BROWSER_MCP_ACTIONS = [
  "tab_create",
  "tab_navigate",
  "tab_back",
  "tab_close",
  "js_evaluate",
  "dom_click",
  "dom_type",
  "dom_hover",
  "dom_focus",
  "dom_select",
  "dom_scroll",
  "keyboard_press",
  "page_screenshot",
  "cdp_send",
  "console_get",
  "emulation_viewport",
  "emulation_cpu",
  "network_throttle",
];

/** The driver manages without these: another way to take screenshots, or no console findings. */
const OPTIONAL_ACTIONS = new Set(["cdp_send", "console_get"]);

interface Reply {
  id: string;
  ok: boolean;
  result?: unknown;
  error?: string;
}

const hmac = (key: Buffer, msg: string) => createHmac("sha256", key).update(msg).digest("hex");

function safeEqualHex(a: string, b: string): boolean {
  const x = Buffer.from(a, "utf8");
  const y = Buffer.from(b, "utf8");
  return x.length === y.length && timingSafeEqual(x, y);
}

export function bridgeHome(): string {
  return process.env.BROWSER_MCP_HOME ?? join(homedir(), ".browser-mcp");
}

export function bridgePort(): number {
  return Number(process.env.BROWSER_MCP_PORT ?? 8765);
}

export class BridgeClient {
  private ws: WebSocket | undefined;
  private pending = new Map<string, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  private seq = 0;
  readonly port: number;
  private readonly home: string;
  private readonly WS: typeof WebSocket;

  constructor(opts: BridgeOptions = {}) {
    this.port = opts.port ?? bridgePort();
    this.home = opts.home ?? bridgeHome();
    const impl = opts.WebSocketImpl ?? (globalThis as { WebSocket?: typeof WebSocket }).WebSocket;
    if (!impl) throw new UserError("The browser-mcp driver needs a runtime with WebSocket (Node 22+ or Bun).");
    this.WS = impl;
  }

  private token(): Buffer {
    const file = join(this.home, `bridge-${this.port}.token`);
    if (!existsSync(file)) {
      throw new UserError(
        `No browser-mcp bridge on port ${this.port} (missing ${file}). Start your MCP client with browser-mcp, keep the browser open, then try again.`,
      );
    }
    const hex = readFileSync(file, "utf8").trim();
    if (!/^[0-9a-f]{64}$/.test(hex)) throw new UserError(`Unexpected token format in ${file}.`);
    return Buffer.from(hex, "hex");
  }

  async connect(timeoutMs = 5000): Promise<void> {
    const key = this.token(); // read right before connecting: it changes whenever a primary starts
    const nc = randomBytes(32).toString("hex");
    const ws = new this.WS(`ws://127.0.0.1:${this.port}`);
    this.ws = ws;

    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        ws.close();
        reject(new UserError(`browser-mcp bridge on port ${this.port} did not authenticate in time.`));
      }, timeoutMs);
      let stage: "challenge" | "ok" | "ready" = "challenge";
      ws.addEventListener("open", () => ws.send(JSON.stringify({ type: "auth", v: 2, nonce: nc })));
      ws.addEventListener("error", () => {
        clearTimeout(timer);
        reject(new UserError(`Cannot reach the browser-mcp bridge on ws://127.0.0.1:${this.port}.`));
      });
      ws.addEventListener("close", (ev) => {
        clearTimeout(timer);
        for (const p of this.pending.values()) p.reject(new Error("browser-mcp bridge closed"));
        this.pending.clear();
        if (stage !== "ready") reject(new UserError(`browser-mcp bridge refused the connection (${ev.code} ${ev.reason}).`));
      });
      ws.addEventListener("message", (ev) => {
        let msg: Record<string, unknown>;
        try {
          msg = JSON.parse(String(ev.data)) as Record<string, unknown>;
        } catch {
          return;
        }
        if (stage === "challenge" && msg.type === "auth_challenge") {
          const np = String(msg.nonce ?? "");
          const expected = hmac(key, `browser-mcp/client|server|${this.port}|${nc}|${np}`);
          if (!/^[0-9a-f]{64}$/.test(np) || !safeEqualHex(String(msg.proof ?? ""), expected)) {
            // The process on the port does not hold the token: send it nothing.
            stage = "ready";
            ws.close();
            clearTimeout(timer);
            reject(new UserError(`The process on port ${this.port} is not the browser-mcp bridge (bad proof).`));
            return;
          }
          stage = "ok";
          ws.send(JSON.stringify({ type: "auth_proof", proof: hmac(key, `browser-mcp/client|client|${this.port}|${np}|${nc}`) }));
          return;
        }
        if (stage === "ok" && msg.type === "auth_ok") {
          stage = "ready";
          clearTimeout(timer);
          resolve();
          return;
        }
        if (stage === "ready" && typeof msg.id === "string") {
          const reply = msg as unknown as Reply;
          const p = this.pending.get(reply.id);
          if (!p) return;
          this.pending.delete(reply.id);
          if (reply.ok) p.resolve(reply.result);
          else p.reject(new Error(reply.error ?? "browser-mcp command failed"));
        }
      });
    });
  }

  send<T = unknown>(action: string, payload: Record<string, unknown> = {}, tabId?: number, timeoutMs = 30_000): Promise<T> {
    const ws = this.ws;
    if (!ws || ws.readyState !== ws.OPEN) return Promise.reject(new Error("browser-mcp bridge is not connected"));
    const id = `labrats-${++this.seq}`;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        ws.send(JSON.stringify({ type: "cancel", id }));
        reject(new Error(`browser-mcp: ${action} timed out`));
      }, timeoutMs + 2000);
      this.pending.set(id, {
        resolve: (v) => {
          clearTimeout(timer);
          resolve(v as T);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
      ws.send(JSON.stringify({ id, action, payload, tabId, timeoutMs, launch: { auto: false } }));
    });
  }

  /**
   * Refuse to start a rat the extension would blind: with `js_evaluate` off, every page looks empty to it.
   * browser-mcp 0.4.2 and later start that way (its "Standard" profile leaves Power off).
   */
  async checkPermissions(): Promise<void> {
    const perms = await this.send<{ disabled?: string[] }>("perm_list").catch(() => undefined);
    const off = BROWSER_MCP_ACTIONS.filter((a) => perms?.disabled?.includes(a) && !OPTIONAL_ACTIONS.has(a));
    if (!off.length) return;
    throw new UserError(
      `The browser-mcp extension does not let labrats use ${off.join(", ")}. Switch ${off.length === 1 ? "it" : "them"} on in the extension's popup` +
        `${off.includes("js_evaluate") ? " (js_evaluate is under Power, which new installs start without; switch it off again when you are done)" : ""}, ` +
        "or leave out --driver browser-mcp. `labrats doctor --browser-mcp` checks again.",
    );
  }

  close(): void {
    this.ws?.close();
  }
}
