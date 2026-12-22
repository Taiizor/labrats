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
node scripts/smoke.mjs   # end-to-end check of dist/cli.js on plain Node (what npx users run)
bun scripts/benchmark-bad.ts      # labrats' checks on W3C's BAD demo → docs/benchmark.md (needs network)
bun scripts/benchmark-sight.ts    # what sighted rats are told vs the pixels of real sites → docs/sight.md (network)
bun scripts/cost-experiment.ts    # cheaper `auto` settings vs the default (real Claude API; --dry-run first)
```

## Layout

- `src/constraints.ts` — what a persona perceives and may do (pure, unit-tested). Start here.
- `src/session.ts` — one rat: applies constraints, detects findings, writes `trace.jsonl`.
- `src/driver/` — `playwright.ts` (default), `browser-mcp.ts` + `bridge.ts` (user's real browser),
  `page-scripts.ts` (in-page scripts shared by both).
- `src/daemon.ts` / `src/client.ts` — loopback, token-authenticated RPC that keeps browsers alive.
- `src/mcp.ts` — `labrats mcp`: the rat's body as MCP tools, for a mind that has nothing else
  (`agents/labrats-rat.md`, a Claude Code agent installed with the skills).
- `src/report/` — `model.ts` (aggregation), `build.ts` (HTML/MD/JSON), `frames.ts` (captioned GIFs),
  `compare.ts` (before/after).
- `src/auto.ts` — `labrats auto`: Claude API loop (Anthropic TypeScript SDK) playing each rat in-process;
  `action.yml` wraps it as a GitHub Action.
- `src/auth.ts` (storage-state login capture), `src/doctor.ts` (environment checks), `src/skills.ts`
  (skill install targets per agent).
- `scripts/` — `smoke.mjs` (built CLI on Node), `browser-mcp-e2e.ts`, `benchmark-bad.ts` (checks vs W3C's BAD),
  `sight-oracle.ts` (sighted text vs the pixels, also used by `test/sight.test.ts`) and `benchmark-sight.ts` (the same
  on real sites), `publish-demo.ts` (a run's report → `docs/demo`), `cost-experiment.ts` (cheaper `auto` settings vs the default), `runners.ts` (a session through npx, pnpm,
  Yarn, Bun or Deno), `release-notes.ts`.
- `personas/*.yaml` — built-in rats. `skills/*/SKILL.md` — agent skills. `examples/demo-shop/` — traps.

## Rules

- Persona limits are enforced in code, never only in prompts. A new limit needs a test in
  `test/constraints.test.ts` or `test/e2e.test.ts`.
- What a persona gets as text must not exceed what its senses get: `sightScript` (sighted) and
  `HEARING_SCRIPT` (screen reader) in `page-scripts.ts` measure it, `applySight` applies it. When a site proves them
  wrong, add a small page of your own that does the same to `test/pages`; never copy the site.
- Randomness (typos, missed clicks) must come from the session's seed through `eventRng`, one roll per event.
- The success check is labrats' own: never tell a rat about it.
- Budgets use the persona clock (`actionCostMs`, `readingCostMs`), never the wall clock.
- In-page scripts live in `src/driver/page-scripts.ts` so both drivers run the same code.
- Runtime code must work on Node 20+: no `Bun.*` APIs outside tests.
- Keep skills short; they are instructions for agents, not docs.
- The demo shop's flaws are intentional. Do not fix them.
