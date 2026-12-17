import { describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { SKILLS_DIR } from "../src/paths.ts";
import { installSkills, skillsTargets } from "../src/skills.ts";

const names = readdirSync(SKILLS_DIR).sort();

describe("skills", () => {
  test("every skill has the frontmatter agents look for", () => {
    expect(names).toEqual(["fix-friction", "persona-session", "user-test"]);
    for (const n of names) {
      const front = readFileSync(join(SKILLS_DIR, n, "SKILL.md"), "utf8").match(/^---\r?\n([\s\S]*?)\r?\n---/)?.[1] ?? "";
      // Agent Skills: the name is the folder's, lowercase words joined by dashes; the description says when to use it.
      expect(front.match(/^name:\s*(.+)$/m)?.[1]?.trim()).toBe(n);
      const description = front.match(/^description:\s*(.+)$/m)?.[1]?.trim() ?? "";
      expect(description.length).toBeGreaterThan(50);
      expect(description.length).toBeLessThanOrEqual(1024);
    }
  });

  test("each agent's name maps to its folder, and a typo is not taken for a folder", () => {
    const here = process.cwd();
    expect(skillsTargets("all", false)).toEqual([join(here, ".claude/skills"), join(here, ".agents/skills")]);
    expect(skillsTargets("cursor", false)).toEqual([join(here, ".agents/skills")]);
    expect(skillsTargets("cursor", true)).toEqual([join(homedir(), ".cursor/skills")]);
    expect(skillsTargets("./my-skills", false)).toEqual([join(here, "my-skills")]);
    expect(() => skillsTargets("claud", false)).toThrow('Unknown target "claud"');
  });

  test("copies every skill into a folder, and again over an earlier copy", () => {
    const dir = join(mkdtempSync(join(tmpdir(), "labrats-skills-")), "skills");
    expect(installSkills(dir, false)).toEqual([dir]);
    expect(installSkills(dir, false)).toEqual([dir]);
    for (const n of names) {
      expect(readFileSync(join(dir, n, "SKILL.md"), "utf8")).toBe(readFileSync(join(SKILLS_DIR, n, "SKILL.md"), "utf8"));
    }
  });
});
