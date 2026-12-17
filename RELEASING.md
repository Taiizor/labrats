# Releasing

1. Make sure `main` is green in CI.
2. Bump `version` in `package.json` (the CLI reads it from there). In `CHANGELOG.md`, move the
   `[Unreleased]` notes under a new `## [x.y.z] - YYYY-MM-DD` heading and update the links at the
   bottom. Commit. (A test checks that the changelog has a section for the version in `package.json`.)
3. Make the tag, either way:
   - On GitHub: Releases → Draft a new release → new tag `vx.y.z` on `main`. The title and description
     can stay empty. To list the GitHub Action on the Marketplace, tick "Publish this Action to the
     GitHub Marketplace" (see below).
   - With git: `git tag vx.y.z && git push origin vx.y.z`.
4. The `Release` workflow:
   - checks that the tag matches `package.json` and that `CHANGELOG.md` has notes for it;
   - runs the full test suite and the Node smoke test (`prepublishOnly`), then publishes to npm with
     provenance;
   - gives the GitHub release the title `labrats vx.y.z` and the changelog section as its notes, when
     they were left empty (GitHub's "Generate release notes" lists only pull requests, and most changes
     here go straight to `main`). A title or notes you wrote yourself are kept. A tag pushed with git
     gets its release made here;
   - moves the major tag (`v0`) to the release, so `uses: Taiizor/labrats@v0` gets it.

The workflow needs either an `NPM_TOKEN` repository secret (npm automation token) or npm trusted
publishing configured for `Taiizor/labrats`. npm provenance requires a public repository; to publish
while the repository is still private, set `"provenance": false` in `publishConfig` for that release.

First release by hand, if you prefer: `npm login`, then `npm publish` from a clean checkout.

## GitHub Marketplace

The action (`action.yml` at the root) is listed on the Marketplace from a release; only the
repository owner can do it, in the browser:

1. Once: accept the GitHub Marketplace Developer Agreement (the release page links to it) and have
   two-factor authentication on.
2. When drafting the release (step 3 above), tick "Publish this Action to the GitHub Marketplace", wait
   for "Everything looks good!", and pick the categories (Testing; Code quality).
3. An existing release can be listed too: edit it, tick the box, "Update release".

The box belongs to one release: tick it on each release that should show on the Marketplace.
