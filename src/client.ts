import { spawn } from "node:child_process";
import { existsSync, mkdirSync, openSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { type DaemonInfo, daemonFile } from "./daemon.ts";
import { UserError } from "./util.ts";

function readInfo(state: string): DaemonInfo | undefined {
  const file = daemonFile(state);
  if (!existsSync(file)) return undefined;
  try {
    return JSON.parse(readFileSync(file, "utf8")) as DaemonInfo;
  } catch {
    return undefined;
  }
}

async function post(info: DaemonInfo, method: string, params: unknown, timeoutMs: number): Promise<unknown> {
  const res = await fetch(`http://127.0.0.1:${info.port}/rpc`, {
    method: "POST",
    headers: { authorization: `Bearer ${info.token}`, "content-type": "application/json" },
    body: JSON.stringify({ method, params }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const body = (await res.json()) as { result?: unknown; error?: string; user?: boolean };
  if (body.error !== undefined) {
    if (body.user) throw new UserError(body.error);
    throw new Error(body.error);
  }
  return body.result;
}

async function alive(info: DaemonInfo): Promise<boolean> {
  try {
    await post(info, "ping", {}, 1500);
    return true;
  } catch {
    return false;
  }
}

/** Find the running daemon for this state dir, or start one in the background. */
export async function ensureDaemon(state: string): Promise<DaemonInfo> {
  const existing = readInfo(state);
  if (existing && (await alive(existing))) return existing;

  mkdirSync(state, { recursive: true });
  const log = openSync(join(state, "daemon.log"), "a");
  const entry = process.argv[1];
  if (!entry) throw new Error("cannot locate the labrats entry script");
  const child = spawn(process.execPath, [entry, "__daemon"], {
    detached: true,
    windowsHide: true,
    stdio: ["ignore", log, log],
    env: { ...process.env, LABRATS_HOME: state },
  });
  child.unref();

  // Accept whichever daemon answers: when several clients start one at the same moment, only one serves
  // the folder (see daemon.lock) and the others exit.
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 150));
    const info = readInfo(state);
    if (info && (await alive(info))) {
      // Ours lost: stop it, or it would take the folder over as soon as the winner stops.
      if (child.pid && info.pid !== child.pid) {
        try {
          process.kill(child.pid);
        } catch {
          // Already gone.
        }
      }
      return info;
    }
  }
  throw new Error(`The labrats daemon did not start. See ${join(state, "daemon.log")}.`);
}

export async function call<T>(state: string, method: string, params: unknown = {}, timeoutMs = 120_000): Promise<T> {
  const info = await ensureDaemon(state);
  return (await post(info, method, params, timeoutMs)) as T;
}

/** Ask a running daemon to stop and wait until its process is gone. Resolves to whether one was running. */
export async function stopDaemon(state: string, timeoutMs = 15_000): Promise<boolean> {
  const info = readInfo(state);
  if (!info || !(await alive(info))) return false;
  await post(info, "shutdown", {}, 5000).catch(() => undefined);
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      process.kill(info.pid, 0);
    } catch {
      return true; // the process has exited
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  return true;
}

/** Talk to a daemon only if one is already running. */
export async function callIfRunning<T>(state: string, method: string, params: unknown = {}): Promise<T | undefined> {
  const info = readInfo(state);
  if (!info || !(await alive(info))) return undefined;
  return (await post(info, method, params, 30_000)) as T;
}
