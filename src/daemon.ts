import pkg from "../package.json" with { type: "json" };
import { randomBytes, timingSafeEqual } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { join } from "node:path";
import { PlaywrightDriver } from "./driver/playwright.ts";
import type { Driver } from "./driver/types.ts";
import { getPersona } from "./persona.ts";
import { Session } from "./session.ts";
import { OUTCOMES, type Outcome, readRun } from "./trace.ts";
import { UserError } from "./util.ts";

export const VERSION: string = pkg.version;

export interface DaemonInfo {
  pid: number;
  port: number;
  token: string;
  version: string;
  startedAt: string;
}

export function daemonFile(state: string): string {
  return join(state, "daemon.json");
}

const IDLE_EMPTY_MS = 5 * 60_000;
const IDLE_ACTIVE_MS = 30 * 60_000;

async function loadDriver(name: string | undefined): Promise<Driver> {
  if (!name || name === "playwright") return new PlaywrightDriver();
  if (name === "browser-mcp") {
    const { BrowserMcpDriver } = await import("./driver/browser-mcp.ts");
    return new BrowserMcpDriver();
  }
  throw new UserError(`Unknown driver "${name}".`);
}

/** Holds the browser and the live sessions between CLI calls. Loopback only, token-authenticated. */
export async function runDaemon(state: string): Promise<void> {
  mkdirSync(state, { recursive: true });
  const token = randomBytes(32).toString("hex");
  const sessions = new Map<string, Session>();
  const drivers = new Map<string, Promise<Driver>>();
  let lastActivity = Date.now();

  const driverFor = (name: string | undefined): Promise<Driver> => {
    const key = name ?? "playwright";
    let d = drivers.get(key);
    if (!d) {
      d = loadDriver(key);
      drivers.set(key, d);
    }
    return d;
  };

  const session = (id: unknown): Session => {
    const s = typeof id === "string" ? sessions.get(id) : undefined;
    if (!s) throw new UserError(`No live session "${String(id)}". Start one with \`labrats session start --persona <id>\`.`);
    return s;
  };

  const str = (v: unknown, name: string): string => {
    if (typeof v !== "string" || !v) throw new UserError(`Missing ${name}.`);
    return v;
  };

  const methods: Record<string, (p: Record<string, unknown>) => Promise<unknown>> = {
    ping: async () => ({ pid: process.pid, version: VERSION, sessions: sessions.size }),
    "session.start": async (p) => {
      const run = readRun(str(p.runId, "runId"), state);
      const persona = getPersona(str(p.persona, "persona"), state);
      const driver = await driverFor(run.driver);
      const { session: s, text } = await Session.start(driver, {
        run,
        persona,
        task: typeof p.task === "string" ? p.task : undefined,
        path: typeof p.path === "string" ? p.path : undefined,
        seed: typeof p.seed === "string" ? p.seed : undefined,
        state,
      });
      sessions.set(s.id, s);
      return { sessionId: s.id, text };
    },
    "session.observe": async (p) => ({ text: await session(p.sessionId).observe() }),
    "session.act": async (p) => {
      const s = session(p.sessionId);
      const args = Array.isArray(p.args) ? p.args.map(String) : [];
      const text = await s.act(str(p.action, "action"), args, typeof p.thought === "string" ? p.thought : "", {
        replace: p.replace === true,
      });
      if (s.isEnded) sessions.delete(s.id);
      return { text };
    },
    "session.note": async (p) => ({ text: await session(p.sessionId).note(str(p.thought, "thought")) }),
    "session.end": async (p) => {
      const s = session(p.sessionId);
      const outcome = str(p.outcome, "outcome") as Outcome;
      if (!OUTCOMES.includes(outcome)) throw new UserError(`--outcome must be one of: ${OUTCOMES.join(", ")}`);
      const text = await s.end(outcome, typeof p.reason === "string" ? p.reason : "");
      sessions.delete(s.id);
      return { text };
    },
    status: async () => ({
      sessions: [...sessions.values()].map((s) => ({
        id: s.id,
        runId: s.run.id,
        persona: s.persona.id,
        steps: s.meta.steps,
        task: s.meta.task,
      })),
    }),
    shutdown: async () => {
      setTimeout(() => void stop("shutdown requested"), 10);
      return { ok: true };
    },
  };

  const stop = async (why: string): Promise<void> => {
    for (const s of sessions.values()) await s.end("abandoned", `daemon stopped: ${why}`).catch(() => undefined);
    sessions.clear();
    for (const d of drivers.values()) await (await d).shutdown().catch(() => undefined);
    rmSync(daemonFile(state), { force: true });
    server.close();
    process.exit(0);
  };

  const expected = Buffer.from(`Bearer ${token}`);
  const authorized = (req: IncomingMessage): boolean => {
    const got = Buffer.from(req.headers.authorization ?? "");
    return got.length === expected.length && timingSafeEqual(got, expected);
  };

  const send = (res: ServerResponse, status: number, body: unknown) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  };

  const server = createServer((req, res) => {
    // Browsers send an Origin header; the CLI does not. Refuse anything a web page could send.
    if (req.headers.origin || req.method !== "POST" || req.url !== "/rpc" || !authorized(req)) {
      send(res, 403, { error: "forbidden" });
      return;
    }
    let raw = "";
    req.setEncoding("utf8");
    req.on("data", (c: string) => {
      raw += c;
      if (raw.length > 1_000_000) req.destroy();
    });
    req.on("end", async () => {
      lastActivity = Date.now();
      try {
        const { method, params } = JSON.parse(raw) as { method: string; params?: Record<string, unknown> };
        const fn = methods[method];
        if (!fn) throw new UserError(`Unknown method ${method}`);
        send(res, 200, { result: await fn(params ?? {}) });
      } catch (err) {
        const user = err instanceof UserError;
        send(res, 200, { error: (err as Error).message, user });
      } finally {
        lastActivity = Date.now();
      }
    });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("could not bind");
  const info: DaemonInfo = { pid: process.pid, port: address.port, token, version: VERSION, startedAt: new Date().toISOString() };
  writeFileSync(daemonFile(state), JSON.stringify(info), { mode: 0o600 });

  setInterval(() => {
    const idle = Date.now() - lastActivity;
    if (sessions.size === 0 && idle > IDLE_EMPTY_MS) void stop("idle");
    else if (idle > IDLE_ACTIVE_MS) void stop("no activity for 30 minutes");
  }, 30_000).unref();

  process.on("SIGTERM", () => void stop("SIGTERM"));
  process.on("SIGINT", () => void stop("SIGINT"));
}
