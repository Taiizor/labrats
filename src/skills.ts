import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { SKILLS_DIR } from "./paths.ts";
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

export function installSkills(target: string, global: boolean): string[] {
  if (!existsSync(SKILLS_DIR)) throw new UserError(`Skills folder not found at ${SKILLS_DIR}.`);
  const dests = skillsTargets(target, global);
  for (const dest of dests) {
    try {
      copyDir(SKILLS_DIR, dest);
    } catch (err) {
      throw new UserError(`Could not install the skills into ${dest}: ${(err as Error).message}`);
    }
  }
  return dests;
}
