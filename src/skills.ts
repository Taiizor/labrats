import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { AGENTS_DIR, SKILLS_DIR } from "./paths.ts";
import { UserError } from "./util.ts";

/**
 * Where agents look for Agent Skills (folders with a SKILL.md). Project scope is the current directory,
 * global scope the home directory. Claude Code reads `.claude/skills`; Codex, Cursor, Gemini CLI,
 * OpenCode, GitHub Copilot and others read the shared `.agents/skills` in a project. Global folders
 * differ per agent. Paths follow each agent's documentation as listed by the `skills` installer
 * (github.com/vercel-labs/skills, docs/agents.md); Gemini CLI's own docs confirm `.agents/skills`.
 */
const TARGETS: Record<string, { project: string[]; global: string[] }> = {
  claude: { project: [".claude/skills"], global: [".claude/skills"] },
  agents: { project: [".agents/skills"], global: [".agents/skills"] },
  codex: { project: [".agents/skills"], global: [".agents/skills"] },
  cursor: { project: [".agents/skills"], global: [".cursor/skills"] },
  gemini: { project: [".agents/skills"], global: [".gemini/skills"] },
  opencode: { project: [".agents/skills"], global: [".config/opencode/skills"] },
  copilot: { project: [".agents/skills"], global: [".copilot/skills"] },
  all: { project: [".claude/skills", ".agents/skills"], global: [".claude/skills", ".agents/skills"] },
};

export const SKILL_TARGETS = Object.keys(TARGETS);

export function skillsTargets(target: string, global: boolean): string[] {
  const base = global ? homedir() : process.cwd();
  const known = TARGETS[target];
  if (known) return (global ? known.global : known.project).map((p) => join(base, p));
  // Anything else is a folder, but only when it looks like one: "claud" is a typo, not a place to install to.
  if (!/[\\/]/.test(target) && !target.startsWith(".")) {
    throw new UserError(`Unknown target "${target}". Use one of ${SKILL_TARGETS.join(", ")}, or a folder such as ./${target}.`);
  }
  return [isAbsolute(target) ? target : resolve(target)];
}

/**
 * Copy a folder with the plain fs calls. Yarn's Plug'n'Play serves packages from zip archives and patches
 * these calls to read them, but not `cpSync`, which then cannot find the skills.
 */
function copyDir(from: string, to: string): void {
  mkdirSync(to, { recursive: true });
  // The entry's type comes with the listing: no separate stat that could disagree with the read.
  for (const entry of readdirSync(from, { withFileTypes: true })) {
    const src = join(from, entry.name);
    const dest = join(to, entry.name);
    if (entry.isDirectory()) copyDir(src, dest);
    else writeFileSync(dest, readFileSync(src));
  }
}

/**
 * The command that runs labrats the way it runs now: whoever installed the agent with `bunx` may have no
 * `npx`. Package managers name themselves in npm_config_user_agent ("pnpm/12.1.0 npm/? node/v26").
 */
export function runnerCommand(env: NodeJS.ProcessEnv = process.env, entry = process.argv[1] ?? "", versions: Record<string, string | undefined> = process.versions): string[] {
  // From a checkout: this very source, not the published package.
  if (entry.endsWith(".ts")) return ["bun", resolve(entry).split("\\").join("/")];
  if (versions.deno) return ["deno", "run", "-A", "npm:labrats"];
  const manager = env.npm_config_user_agent?.split("/")[0];
  if (manager === "pnpm" || manager === "yarn") return [manager, "dlx", "labrats"];
  if (manager === "bun" || (!manager && versions.bun)) return ["bunx", "labrats"];
  return ["npx", "-y", "labrats"];
}

/** The agent file, set to start its tools with `runner`. */
export function agentFile(source: string, runner: string[]): string {
  const [command, ...args] = [...runner, "mcp"];
  return source
    .replace(/^(\s+command: ).*$/m, (_, key: string) => `${key}${JSON.stringify(command)}`)
    .replace(/^(\s+args: ).*$/m, (_, key: string) => `${key}${JSON.stringify(args)}`);
}

/** Claude Code reads agents from `agents` next to its `skills` folder. */
function installAgents(skills: string): string[] {
  const dest = join(dirname(skills), "agents");
  mkdirSync(dest, { recursive: true });
  return readdirSync(AGENTS_DIR)
    .filter((f) => f.endsWith(".md"))
    .map((f) => {
      const to = join(dest, f);
      writeFileSync(to, agentFile(readFileSync(join(AGENTS_DIR, f), "utf8"), runnerCommand()));
      return to;
    });
}

export function installSkills(target: string, global: boolean): string[] {
  if (!existsSync(SKILLS_DIR)) throw new UserError(`Skills folder not found at ${SKILLS_DIR}.`);
  const dests = skillsTargets(target, global);
  const claude = skillsTargets("claude", global)[0]!;
  const agents: string[] = [];
  for (const dest of dests) {
    try {
      copyDir(SKILLS_DIR, dest);
      if (dest === claude) agents.push(...installAgents(dest));
    } catch (err) {
      throw new UserError(`Could not install the skills into ${dest}: ${(err as Error).message}`);
    }
  }
  return [...dests, ...agents];
}
