# Contributing to labrats

Thanks for helping! labrats is small on purpose: every limit a rat has must be enforced in code, and every
claim in the docs must be something a test or a real run showed.

## Code of Conduct

This project follows the [Contributor Covenant](CODE_OF_CONDUCT.md). By participating you agree to uphold it.

## How to Contribute

### Reporting Bugs

Use the [bug report form](https://github.com/Taiizor/labrats/issues/new?template=bug_report.yml). Include
`labrats --version`, the output of `labrats doctor`, the persona, the commands you ran and, if you can, a
public URL or a minimal page that shows the problem. Remove anything private from logs and traces (URLs,
cookies, text the rats typed).

Security issues go to [Security Advisories](https://github.com/Taiizor/labrats/security/advisories/new),
not to public issues. See [SECURITY.md](SECURITY.md).

### Suggesting Features and Personas

- [Feature request](https://github.com/Taiizor/labrats/issues/new?template=feature_request.yml): a new limit,
  finding, report section or command.
- [New persona](https://github.com/Taiizor/labrats/issues/new?template=persona_request.yml): a group of real
  users with limits labrats could enforce.

### Pull Requests

1. Open an issue first for anything bigger than a small fix, so we agree on the approach.
2. Branch from `main`, keep the diff focused, and fill in the PR template.
3. Make sure typecheck, tests and the smoke test pass (below).

## Development Setup

Requirements: [Bun](https://bun.sh) 1.4+, Node 20+, a Chromium (`bun run src/cli.ts install-browser`, or set
`LABRATS_CHROMIUM`), and `ffmpeg` for replay GIFs (optional).

```sh
bun install
bun run src/cli.ts demo          # the demo shop on :4173
bun run src/cli.ts help          # the CLI, straight from source
```

## Tests

```sh
bun run typecheck
bun test                         # unit + end-to-end against the demo shop in real Chromium
bun run build && node scripts/smoke.mjs   # the built CLI on plain Node, as npx users run it
bun scripts/browser-mcp-e2e.ts <browser-mcp checkout>   # only when touching the browser-mcp driver
bun scripts/benchmark-bad.ts     # when changing a check: what it catches on W3C's BAD demo, and false alarms
bun scripts/runners.ts "pnpm --package=$PWD/labrats-x.y.z.tgz dlx labrats"   # a session through a package runner
```

CI runs the same on Linux, macOS and Windows, a Node 20 smoke test, the browser-mcp test against the
real extension, and `scripts/runners.ts` through npx, pnpm, Yarn, Bun and Deno.

## Change Rules

- **Limits live in code.** A new persona limit or finding needs a test in `test/constraints.test.ts`
  (pure logic) or `test/e2e.test.ts` (real browser).
- **Randomness is seeded.** Typos and missed clicks come from the seed and the event (`eventRng`), so runs replay
  and a fix elsewhere does not change them.
- **Budgets use the persona clock**, never the wall clock.
- **Both drivers behave the same.** In-page code goes in `src/driver/page-scripts.ts`.
- **Runtime code runs on Node 20+.** No `Bun.*` APIs outside tests and scripts.
- **Skills stay short.** They are instructions for agents, not documentation.
- **The demo shop's flaws are intentional.** Do not fix them; add new ones only with a test that finds them.
- **Be honest in docs.** Say what was tested where; do not describe untested behavior as working.
- **Pin actions to a commit.** In workflows and `action.yml`, write `uses: owner/action@<full sha> # vX.Y.Z`;
  Dependabot keeps both up to date.

## Project Structure

See [AGENTS.md](AGENTS.md) for the layout and the commands.

## Commit Messages

Use clear, imperative messages. Conventional Commits style (`feat:`, `fix:`, `docs:`, `chore:`, `ci:`) is
preferred, e.g. `fix: keep focus visible after the pixel check`.

## Releases

See [RELEASING.md](RELEASING.md).

## License

Contributions are licensed under the [MIT License](LICENSE).
