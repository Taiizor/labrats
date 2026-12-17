// GitHub release notes for a version, taken from its CHANGELOG.md section.
// Usage: bun scripts/release-notes.ts notes v0.1.1 [previous-tag]
// The release workflow uses it, so a release made with an empty title and description still gets both.
import { readFileSync } from "node:fs";

const REPO = "Taiizor/labrats";

export function releaseTitle(tag: string): string {
  return `labrats ${tag}`;
}

export function releaseNotes(changelog: string, tag: string, previousTag?: string): string {
  const version = tag.replace(/^v/, "");
  const lines = changelog.split(/\r?\n/);
  const start = lines.findIndex((l) => l.startsWith(`## [${version}]`));
  if (start === -1) {
    throw new Error(`CHANGELOG.md has no "## [${version}]" section. Move the [Unreleased] notes under it before tagging.`);
  }
  let end = lines.findIndex((l, i) => i > start && (l.startsWith("## ") || /^\[[^\]]+\]: /.test(l)));
  if (end === -1) end = lines.length;
  const body = lines.slice(start + 1, end).join("\n").trim();
  if (!body) throw new Error(`The "## [${version}]" section of CHANGELOG.md is empty.`);

  const links = [`[npm](https://www.npmjs.com/package/labrats/v/${version})`];
  if (previousTag) links.push(`[Full changelog](https://github.com/${REPO}/compare/${previousTag}...${tag})`);
  return [
    body,
    "",
    "## Get it",
    "",
    "```sh",
    `npx labrats@${version} skills install   # the skills for your coding agent`,
    `npx labrats@${version} doctor           # checks Node, the browser, ffmpeg and the skills`,
    "```",
    "",
    "GitHub Action:",
    "",
    "```yaml",
    `- uses: ${REPO}@${tag}`,
    "```",
    "",
    links.join(" · "),
    "",
  ].join("\n");
}

/** True when a release body has nothing a person wrote: empty, or only GitHub's generated stub. */
export function isEmptyReleaseBody(body: string | null | undefined): boolean {
  return (body ?? "")
    .split(/\r?\n/)
    .filter((l) => !l.startsWith("<!-- Release notes generated") && !l.startsWith("**Full Changelog**"))
    .join("")
    .trim() === "";
}

if (import.meta.main) {
  const [cmd, tag, previousTag] = process.argv.slice(2);
  if (cmd === "title" && tag) process.stdout.write(`${releaseTitle(tag)}\n`);
  else if (cmd === "notes" && tag) process.stdout.write(releaseNotes(readFileSync("CHANGELOG.md", "utf8"), tag, previousTag || undefined));
  else if (cmd === "is-empty") process.exit(isEmptyReleaseBody(readFileSync(0, "utf8")) ? 0 : 1);
  else {
    console.error("Usage: bun scripts/release-notes.ts notes <tag> [previous-tag] | title <tag> | is-empty < body");
    process.exit(2);
  }
}
