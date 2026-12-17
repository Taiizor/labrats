import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { isEmptyReleaseBody, releaseNotes } from "../scripts/release-notes.ts";

const changelog = `# Changelog

## [Unreleased]

### Fixed

- Not released yet.

## [0.2.0] - 2027-01-02

### Added

- A thing.

## [0.1.0] - 2026-12-16

- First.

[Unreleased]: https://github.com/Taiizor/labrats/compare/v0.2.0...HEAD
[0.2.0]: https://github.com/Taiizor/labrats/compare/v0.1.0...v0.2.0
`;

describe("release notes", () => {
  test("take the version's CHANGELOG section, install lines and links", () => {
    const notes = releaseNotes(changelog, "v0.2.0", "v0.1.0");
    expect(notes).toStartWith("### Added\n\n- A thing.");
    expect(notes).not.toContain("Not released yet");
    expect(notes).not.toContain("First.");
    expect(notes).toContain("npx labrats@0.2.0 doctor");
    expect(notes).toContain("- uses: Taiizor/labrats@v0.2.0");
    expect(notes).toContain("https://github.com/Taiizor/labrats/compare/v0.1.0...v0.2.0");
    expect(releaseNotes(changelog, "v0.1.0")).toStartWith("- First.\n\n## Get it");
  });

  test("refuse a version without a section", () => {
    expect(() => releaseNotes(changelog, "v9.9.9")).toThrow('no "## [9.9.9]" section');
  });

  test("the real CHANGELOG has a section for the version in package.json", () => {
    const { version } = JSON.parse(readFileSync("package.json", "utf8"));
    expect(() => releaseNotes(readFileSync("CHANGELOG.md", "utf8"), `v${version}`)).not.toThrow();
  });

  test("a body GitHub generated without any pull requests counts as empty", () => {
    expect(isEmptyReleaseBody("")).toBe(true);
    expect(isEmptyReleaseBody(null)).toBe(true);
    expect(
      isEmptyReleaseBody(
        "<!-- Release notes generated using configuration in .github/release.yml at main -->\r\n\r\n\r\n\r\n**Full Changelog**: https://github.com/Taiizor/labrats/commits/v0.1.0",
      ),
    ).toBe(true);
    expect(isEmptyReleaseBody("Hand-written notes.")).toBe(false);
  });
});
