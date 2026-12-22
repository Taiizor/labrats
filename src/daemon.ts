import pkg from "../package.json" with { type: "json" };
import { randomBytes, timingSafeEqual } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { join } from "node:path";
import { PlaywrightDriver } from "./driver/playwright.ts";
import type { Driver } from "./driver/types.ts";
import { getPersona } from "./persona.ts";
import { Session } from "./session.ts";
import { OUTCOMES, type Outcome, readRun, type SuccessCheck, successCheck } from "./trace.ts";
import { UserError, writePrivateFile } from "./util.ts";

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

export function daemonLockFile(state: string): string {
  return join(state, "daemon.lock");
}

/** A lock older than this whose pid does not match daemon.json belongs to a process that reused the pid. */
const LOCK_STALE_MS = 20_000;

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

function lockPid(state: string): number | undefined {
  try {
    return Number(readFileSync(daemonLockFile(state), "utf8").trim()) || undefined;
  } catch {
    return undefined;
  }
}

/** Whether daemon.lock belongs to another daemon that is still running. */
function lockHeld(state: string): boolean {
  const lock = daemonLockFile(state);
  let age: number;
  try {
    age = Date.now() - statSync(lock).mtimeMs;
  } catch {
    return false; // gone meanwhile
  }
  const pid = lockPid(state);
  if (pid === undefined) return age < LOCK_STALE_MS; // created, its pid not written yet
  if (pid === process.pid || !pidAlive(pid)) return false;
  if (age < LOCK_STALE_MS) return true;
  try {
    return (JSON.parse(readFileSync(daemonFile(state), "utf8")) as DaemonInfo).pid === pid;
  } catch {
    return false;
  }
}

/**
 * One daemon per state folder. Clients that find none each start one, so several can start at once
 * (rats sent in parallel): the first to create daemon.lock serves, the others exit. A lock left by a
 * daemon that died is taken over.
 */
function claimLock(state: string): boolean {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      writeFileSync(daemonLockFile(state), String(process.pid), { flag: "wx" });
      return true;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
    }
    if (lockHeld(state)) return false;
    rmSync(daemonLockFile(state), { force: true });
  }
  return false;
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
  if (!claimLock(state)) {
    console.log(`labrats daemon ${process.pid}: daemon ${lockPid(state) ?? "?"} already serves ${state}; exiting.`);
    return;
  }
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
        success: p.success ? successCheck((p.success as SuccessCheck).url, (p.success as SuccessCheck).text) : undefined,
        state,
      });
      sessions.set(s.id, s);
      return { sessionId: s.id, text, shot: s.lastScreenshot };
    },
    "session.observe": async (p) => {
      const s = session(p.sessionId);
      return { text: await s.observe(), shot: s.lastScreenshot };
    },
    "session.act": async (p) => {
      const s = session(p.sessionId);
      const args = Array.isArray(p.args) ? p.args.map(String) : [];
      const text = await s.act(str(p.action, "action"), args, typeof p.thought === "string" ? p.thought : "", {
        replace: p.replace === true,
      });
      if (s.isEnded) sessions.delete(s.id);
      return { text, shot: s.isEnded ? undefined : s.lastScreenshot, ended: s.isEnded };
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
    if (lockPid(state) === process.pid) rmSync(daemonLockFile(state), { force: true });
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
  // Two daemons that both took over a dead daemon's lock at once: the one whose pid the lock ended up with serves.
  if (lockPid(state) !== process.pid) {
    server.close();
    for (const d of drivers.values()) await (await d).shutdown().catch(() => undefined);
    return;
  }
  const info: DaemonInfo = { pid: process.pid, port: address.port, token, version: VERSION, startedAt: new Date().toISOString() };
  // The token lets whoever reads it drive the rats' browsers.
  if (!writePrivateFile(daemonFile(state), JSON.stringify(info))) {
    console.log(`labrats daemon ${process.pid}: could not limit ${daemonFile(state)} to your account; other accounts on this computer may read its token.`);
  }

  setInterval(() => {
    const idle = Date.now() - lastActivity;
    if (sessions.size === 0 && idle > IDLE_EMPTY_MS) void stop("idle");
    else if (idle > IDLE_ACTIVE_MS) void stop("no activity for 30 minutes");
  }, 30_000).unref();

  process.on("SIGTERM", () => void stop("SIGTERM"));
  process.on("SIGINT", () => void stop("SIGINT"));
}
