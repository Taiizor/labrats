# AGENTS.md

labrats: synthetic users with enforced limits. A CLI + background daemon (TypeScript, runs on Node,
developed with Bun) plus Agent Skills in `skills/`.

## Commands

```sh
bun install
bun test                 # unit + e2e (needs Chromium; set LABRATS_CHROMIUM if Playwright's is missing)
bun run typecheck
bun run build            # dist/cli.js, the published Node entry
bun run src/cli.ts demo  # demo shop on :4173 for manual runs
```

## Layout

- `src/constraints.ts` — what a persona perceives and may do (pure, unit-tested). Start here.
- `src/session.ts` — one rat: applies constraints, detects findings, writes `trace.jsonl`.
- `src/driver/` — `playwright.ts` (default), `browser-mcp.ts` + `bridge.ts` (user's real browser),
  `page-scripts.ts` (in-page scripts shared by both).
- `src/daemon.ts` / `src/client.ts` — loopback, token-authenticated RPC that keeps browsers alive.
- `src/report/` — `model.ts` (aggregation), `build.ts` (HTML/MD/JSON), `frames.ts` (captioned GIFs).
- `personas/*.yaml` — built-in rats. `skills/*/SKILL.md` — agent skills. `examples/demo-shop/` — traps.

## Rules

- Persona limits are enforced in code, never only in prompts. A new limit needs a test in
  `test/constraints.test.ts` or `test/e2e.test.ts`.
- Randomness (typos, missed clicks) must come from the session's seeded RNG.
- Runtime code must work on Node 20+: no `Bun.*` APIs outside tests.
- Keep skills short; they are instructions for agents, not docs.
- The demo shop's flaws are intentional. Do not fix them.
