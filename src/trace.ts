import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Box } from "./constraints.ts";
import { runDir, runsDir, sessionDir, stateDir } from "./paths.ts";
import { shortId, timestampId, UserError } from "./util.ts";

export type Outcome = "success" | "gave_up" | "stuck" | "error" | "abandoned";
export const OUTCOMES: readonly Outcome[] = ["success", "gave_up", "stuck", "error", "abandoned"];

export type FindingKind =
  | "unlabeled-control"
  | "not-a-control"
  | "not-focusable"
  | "focus-invisible"
  | "keyboard-trap"
  | "label-not-in-name"
  | "focus-lost"
  | "small-target"
  | "blocked-by-overlay"
  | "slow-load"
  | "console-error"
  | "page-error"
  | "low-contrast"
  | "dead-end";

export type Severity = "high" | "medium" | "low";

export interface TargetInfo {
  ref?: string;
  role?: string;
  name?: string;
  box?: Box;
}

export type TraceEvent =
  | {
      type: "start";
      t: number;
      persona: string;
      task: string;
      url: string;
      seed: string;
      viewport: { width: number; height: number };
    }
  | {
      type: "observe";
      t: number;
      /** Persona clock in ms: how long this would have taken the persona. */
      pt?: number;
      step: number;
      url: string;
      title: string;
      shot?: string;
      truncated: boolean;
    }
  | {
      type: "act";
      t: number;
      pt?: number;
      step: number;
      action: string;
      args: string[];
      thought: string;
      target?: TargetInfo;
      result: "ok" | "error" | "missed" | "blocked" | "denied";
      message?: string;
      /** Screenshot the persona was looking at when deciding. */
      shot?: string;
      urlBefore: string;
      urlAfter: string;
      typed?: string;
    }
  | {
      type: "finding";
      t: number;
      step: number;
      kind: FindingKind;
      severity: Severity;
      message: string;
      url: string;
      target?: TargetInfo;
      shot?: string;
    }
  | { type: "note"; t: number; step: number; thought: string }
  | { type: "end"; t: number; pt?: number; step: number; outcome: Outcome; reason: string };

export interface RunMeta {
  id: string;
  url: string;
  task?: string;
  createdAt: string;
  allowHosts: string[];
  allowSubmit: boolean;
  headed: boolean;
  video: boolean;
  driver?: "playwright" | "browser-mcp";
  /** Playwright storage state (cookies + localStorage) every rat starts with, e.g. a logged-in test user. */
  storageState?: string;
}

export interface SessionMeta {
  id: string;
  runId: string;
  persona: string;
  personaName: string;
  emoji: string;
  task: string;
  url: string;
  seed: string;
  startedAt: string;
  endedAt?: string;
  steps: number;
  /** Persona clock in ms (reading, acting and waiting at the persona's pace). */
  personaMs?: number;
  outcome?: Outcome;
  reason?: string;
  viewport: { width: number; height: number };
  vision: string;
  input: string;
}

export function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    throw new UserError(`Not a valid URL: ${url}`);
  }
}

export function createRun(opts: {
  url: string;
  task?: string;
  allowHosts?: string[];
  allowSubmit?: boolean;
  headed?: boolean;
  video?: boolean;
  driver?: RunMeta["driver"];
  storageState?: string;
  name?: string;
  state?: string;
}): RunMeta {
  const state = opts.state ?? stateDir();
  hostOf(opts.url);
  const id = opts.name ?? `r-${timestampId()}-${shortId()}`;
  if (!/^[A-Za-z0-9._-]+$/.test(id)) throw new UserError("Run name may only contain letters, digits, '.', '_' and '-'.");
  const dir = runDir(id, state);
  if (existsSync(join(dir, "run.json"))) throw new UserError(`Run "${id}" already exists.`);
  let storageState: string | undefined;
  if (opts.storageState) {
    storageState = resolve(opts.storageState);
    if (!existsSync(storageState)) throw new UserError(`Storage state file not found: ${storageState}`);
    try {
      const parsed = JSON.parse(readFileSync(storageState, "utf8")) as { cookies?: unknown; origins?: unknown };
      if (!Array.isArray(parsed.cookies) || !Array.isArray(parsed.origins)) throw new Error("shape");
    } catch {
      throw new UserError(`${storageState} is not a Playwright storage state (JSON with "cookies" and "origins").`);
    }
    if (opts.driver === "browser-mcp") throw new UserError("--storage-state is for the Playwright driver; browser-mcp already uses your own browser's logins.");
  }
  ensureStateGitignore(state);
  mkdirSync(join(dir, "sessions"), { recursive: true });
  const meta: RunMeta = {
    id,
    url: opts.url,
    task: opts.task,
    createdAt: new Date().toISOString(),
    allowHosts: [...new Set([hostOf(opts.url), ...(opts.allowHosts ?? [])])],
    allowSubmit: opts.allowSubmit ?? false,
    headed: opts.headed ?? false,
    video: opts.video ?? false,
    driver: opts.driver ?? "playwright",
    storageState,
  };
  writeFileSync(join(dir, "run.json"), `${JSON.stringify(meta, null, 2)}\n`);
  writeFileSync(join(state, "current-run"), id);
  return meta;
}

/** Keep runs, logins and daemon files out of git; personas in .labrats/personas are meant to be committed. */
export function ensureStateGitignore(state: string): void {
  mkdirSync(state, { recursive: true });
  const file = join(state, ".gitignore");
  const want = ["runs/", "auth/", "daemon.json", "daemon.lock", "daemon.log", "current-run"];
  let have: string[] = [];
  try {
    have = readFileSync(file, "utf8").split(/\r?\n/);
  } catch {
    // No .gitignore yet.
  }
  const missing = want.filter((w) => !have.includes(w));
  if (missing.length) writeFileSync(file, `${[...have.filter(Boolean), ...missing].join("\n")}\n`);
}

export function readRun(runId: string, state = stateDir()): RunMeta {
  const file = join(runDir(runId, state), "run.json");
  if (!existsSync(file)) throw new UserError(`No run "${runId}". Start one with \`labrats run start --url <url>\`.`);
  return JSON.parse(readFileSync(file, "utf8")) as RunMeta;
}

export function currentRunId(state = stateDir()): string {
  const file = join(state, "current-run");
  if (!existsSync(file)) throw new UserError("No run yet. Start one with `labrats run start --url <url>`.");
  return readFileSync(file, "utf8").trim();
}

export function listRuns(state = stateDir()): RunMeta[] {
  const dir = runsDir(state);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((d) => existsSync(join(dir, d, "run.json")))
    .map((d) => readRun(d, state))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

export function listSessions(runId: string, state = stateDir()): SessionMeta[] {
  const dir = join(runDir(runId, state), "sessions");
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((d) => existsSync(join(dir, d, "session.json")))
    .map((d) => JSON.parse(readFileSync(join(dir, d, "session.json"), "utf8")) as SessionMeta)
    .sort((a, b) => a.startedAt.localeCompare(b.startedAt));
}

export function readTrace(runId: string, sessionId: string, state = stateDir()): TraceEvent[] {
  const file = join(sessionDir(runId, sessionId, state), "trace.jsonl");
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as TraceEvent);
}

export class TraceWriter {
  readonly dir: string;
  private readonly file: string;

  constructor(dir: string) {
    this.dir = dir;
    mkdirSync(join(dir, "shots"), { recursive: true });
    this.file = join(dir, "trace.jsonl");
  }

  write(event: TraceEvent): void {
    appendFileSync(this.file, `${JSON.stringify(event)}\n`);
  }

  writeMeta(meta: SessionMeta): void {
    writeFileSync(join(this.dir, "session.json"), `${JSON.stringify(meta, null, 2)}\n`);
  }
}
