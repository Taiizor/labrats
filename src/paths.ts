import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Package root. This file lives directly in `src/` during development and is bundled into
 * `dist/cli.js` for release, so the root is one level up in both cases.
 */
export const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export const BUILTIN_PERSONAS_DIR = join(PACKAGE_ROOT, "personas");
export const SKILLS_DIR = join(PACKAGE_ROOT, "skills");
/** Claude Code agents: a rat's mind with the rat's tools and no others. */
export const AGENTS_DIR = join(PACKAGE_ROOT, "agents");
export const DEMO_DIR = join(PACKAGE_ROOT, "examples", "demo-shop");
/** The same shop with every trap fixed, for before/after runs (`labrats demo --fixed`). */
export const DEMO_FIXED_DIR = join(PACKAGE_ROOT, "examples", "demo-shop-fixed");

/** Where runs, daemon state and project personas live. */
export function stateDir(cwd = process.cwd()): string {
  return resolve(process.env.LABRATS_HOME ?? join(cwd, ".labrats"));
}

export function runsDir(state = stateDir()): string {
  return join(state, "runs");
}

export function runDir(runId: string, state = stateDir()): string {
  return join(runsDir(state), runId);
}

export function sessionDir(runId: string, sessionId: string, state = stateDir()): string {
  return join(runDir(runId, state), "sessions", sessionId);
}
