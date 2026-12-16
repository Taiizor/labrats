# Releasing

1. Make sure `main` is green in CI.
2. Bump `version` in `package.json` (the CLI reads it from there), commit.
3. Tag and push: `git tag v0.1.0 && git push origin v0.1.0`.
4. The `Release` workflow checks that the tag matches `package.json`, runs the full test suite and the
   Node smoke test (`prepublishOnly`), then publishes to npm with provenance.

The workflow needs either an `NPM_TOKEN` repository secret (npm automation token) or npm trusted
publishing configured for `Taiizor/labrats`. npm provenance requires a public repository; to publish
while the repository is still private, set `"provenance": false` in `publishConfig` for that release.

First release by hand, if you prefer: `npm login`, then `npm publish` from a clean checkout.
