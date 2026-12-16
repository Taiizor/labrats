import { cpSync, existsSync, mkdirSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { SKILLS_DIR } from "./paths.ts";
import { UserError } from "./util.ts";

/**
 * Where agents look for Agent Skills (SKILL.md folders).
 * `claude`: Claude Code. `agents`: the cross-agent `.agents/skills` folder.
 * Anything else is treated as a directory path.
 */
export function skillsTarget(target: string, global: boolean): string {
  const base = global ? homedir() : process.cwd();
  if (target === "claude") return join(base, ".claude", "skills");
  if (target === "agents") return join(base, ".agents", "skills");
  return isAbsolute(target) ? target : resolve(target);
}

export function installSkills(target: string, global: boolean): string {
  if (!existsSync(SKILLS_DIR)) throw new UserError(`Skills folder not found at ${SKILLS_DIR}.`);
  const dest = skillsTarget(target, global);
  mkdirSync(dest, { recursive: true });
  for (const name of readdirSync(SKILLS_DIR)) {
    cpSync(join(SKILLS_DIR, name), join(dest, name), { recursive: true });
  }
  return dest;
}
