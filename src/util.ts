import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, rmSync, writeFileSync } from "node:fs";
import { userInfo } from "node:os";
import { join } from "node:path";

/** Deterministic PRNG (mulberry32) so a persona's typos and missed clicks replay identically. */
export function seededRng(seed: string): () => number {
  let a = createHash("sha256").update(seed).digest().readUInt32LE(0);
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * The dice for one event of a session: the `nth` time a persona types this text or aims at this target. They
 * hang on the seed and the event, not on what came before, so in a before/after comparison the same rat
 * makes the same slips where it does the same things, even when a fix changed its way there.
 */
export function eventRng(seed: string, kind: string, what: string, nth: number): () => number {
  return seededRng(JSON.stringify([seed, kind, what, nth]));
}

export function shortId(bytes = 2): string {
  return randomBytes(bytes).toString("hex");
}

export function timestampId(date = new Date()): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}${p(date.getMonth() + 1)}${p(date.getDate())}-${p(date.getHours())}${p(date.getMinutes())}`;
}

export function formatDuration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  const m = Math.floor(s / 60);
  return m > 0 ? `${m}m${String(s % 60).padStart(2, "0")}s` : `${s}s`;
}

export interface ParsedArgs {
  positional: string[];
  flags: Record<string, string | boolean>;
}

/** Minimal argv parser: `--key value`, `--key=value`, `--flag`, and `--` to end flags. */
export function parseArgs(argv: string[], booleanFlags: ReadonlySet<string> = new Set()): ParsedArgs {
  const positional: string[] = [];
  const flags: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--") {
      positional.push(...argv.slice(i + 1));
      break;
    }
    if (arg.startsWith("--")) {
      const eq = arg.indexOf("=");
      if (eq !== -1) {
        flags[arg.slice(2, eq)] = arg.slice(eq + 1);
        continue;
      }
      const key = arg.slice(2);
      const next = argv[i + 1];
      if (booleanFlags.has(key) || next === undefined || next.startsWith("--")) {
        flags[key] = true;
      } else {
        flags[key] = next;
        i++;
      }
      continue;
    }
    positional.push(arg);
  }
  return { positional, flags };
}

export function flagString(flags: ParsedArgs["flags"], key: string): string | undefined {
  const v = flags[key];
  return typeof v === "string" ? v : undefined;
}

const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

/** A file name a site suggested, made safe to create on Windows, macOS and Linux: no separators, no reserved names. */
export function safeFileName(name: string): string {
  const s = name
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_")
    .trim()
    .replace(/[. ]+$/, "");
  if (!s) return "download";
  return WINDOWS_RESERVED.test(s) ? `_${s}` : s;
}

/** `name`, or `name (1).ext`, `name (2).ext`… as a browser numbers them, until `taken` says it is free. */
export function uniqueFileName(name: string, taken: (candidate: string) => boolean): string {
  if (!taken(name)) return name;
  const dot = name.lastIndexOf(".");
  const [base, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
  for (let i = 1; ; i++) {
    const candidate = `${base} (${i})${ext}`;
    if (!taken(candidate)) return candidate;
  }
}

export class UserError extends Error {}

/** Windows' own tools by full path, so a program of the same name elsewhere on PATH is never run. */
function windowsTool(name: string): string {
  return process.env.SystemRoot ? join(process.env.SystemRoot, "System32", `${name}.exe`) : name;
}

let userSid: string | null | undefined;
function currentUserSid(): string | undefined {
  if (userSid === undefined) {
    try {
      const out = execFileSync(windowsTool("whoami"), ["/user", "/fo", "csv", "/nh"], { encoding: "utf8", windowsHide: true, timeout: 10_000 });
      userSid = /"(S-1-[0-9-]+)"/.exec(out)?.[1] ?? null;
    } catch {
      userSid = null;
    }
  }
  return userSid ?? undefined;
}

/**
 * Shut other users out of `file`. POSIX: mode 600. Windows ignores the mode, and a new file there takes its
 * folder's access list (outside the user profile it often lets every signed-in user read it), so the
 * inherited entries are dropped and the current user is granted full access. What may remain are SYSTEM and
 * Administrators, which Windows gives a new file when its folder passes nothing down; they can open any file
 * anyway. False when that could not be done (icacls failed, or the file system has no access lists).
 */
export function restrictToOwner(file: string): boolean {
  if (process.platform !== "win32") {
    chmodSync(file, 0o600);
    return true;
  }
  const sid = currentUserSid();
  const user = userInfo().username;
  const who = sid ? `*${sid}` : process.env.USERDOMAIN ? `${process.env.USERDOMAIN}\\${user}` : user;
  try {
    execFileSync(windowsTool("icacls"), [file, "/inheritance:r", "/grant:r", `${who}:F`], { stdio: "ignore", windowsHide: true, timeout: 10_000 });
    return true;
  } catch {
    return false;
  }
}

/**
 * Write a file that holds a secret (the daemon's token, session cookies). It is made anew and closed to other
 * users before the secret goes in; making it anew ("wx") means it is never someone else's file left in its place.
 * Returns whether the file could be closed to other users (see restrictToOwner).
 */
export function writePrivateFile(file: string, content: string): boolean {
  rmSync(file, { force: true });
  writeFileSync(file, "", { mode: 0o600, flag: "wx" });
  const ok = restrictToOwner(file);
  writeFileSync(file, content);
  return ok;
}
