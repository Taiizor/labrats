import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";
import { MCP_TOOLS } from "../src/mcp.ts";
import { AGENTS_DIR, SKILLS_DIR } from "../src/paths.ts";
import { agentFile, installSkills, runnerCommand, skillsTargets } from "../src/skills.ts";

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

  test("Claude Code also gets the labrats-rat agent, which has the rat's tools and nothing else", () => {
    const before = process.cwd();
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "labrats-agent-")));
    try {
      process.chdir(dir);
      const file = join(dir, ".claude/agents/labrats-rat.md");
      expect(installSkills("claude", false)).toEqual([join(dir, ".claude/skills"), file]);
      const front = parseYaml(readFileSync(file, "utf8").match(/^---\r?\n([\s\S]*?)\r?\n---/)![1]!);
      expect(front.tools).toBe("mcp__labrats__*");
      expect(front.omitClaudeMd).toBe(true);
      expect(front.mcpServers[0].labrats.args.at(-1)).toBe("mcp");
      installSkills("codex", false); // other agents have no use for it
      expect(existsSync(join(dir, ".agents/agents"))).toBe(false);
    } finally {
      process.chdir(before);
    }
  });

  test("the agent starts its tools with the runner labrats was installed with", () => {
    const by = (agent: string | undefined, versions = {}) => runnerCommand({ npm_config_user_agent: agent }, "/x/dist/cli.js", versions).join(" ");
    expect(by("npm/11.6.0 node/v24.1.0 linux x64")).toBe("npx -y labrats");
    expect(by("pnpm/12.1.0 npm/? node/v24.1.0")).toBe("pnpm dlx labrats");
    expect(by("yarn/4.9.1 npm/? node/v24.1.0")).toBe("yarn dlx labrats");
    expect(by("bun/1.5.0 npm/? node/v26.12.1 win32 x64")).toBe("bunx labrats");
    expect(by(undefined, { bun: "1.5.0" })).toBe("bunx labrats");
    expect(by(undefined, { deno: "2.9.0" })).toBe("deno run -A npm:labrats");
    const source = readFileSync(join(AGENTS_DIR, "labrats-rat.md"), "utf8");
    const server = parseYaml(agentFile(source, ["bunx", "labrats"]).match(/^---\r?\n([\s\S]*?)\r?\n---/)![1]!).mcpServers[0].labrats;
    expect(server).toEqual({ type: "stdio", command: "bunx", args: ["labrats", "mcp"] });
    // What the agent is told to call exists.
    for (const t of ["start", "act", "note", "end"]) {
      expect(source).toContain(`\`${t}\``);
      expect(MCP_TOOLS.some((m) => m.name === t)).toBe(true);
    }
  });
});
