<p align="center">
  <img src="docs/media/logo.svg" width="128" height="128" alt="labrats logo: a white lab rat whose tail ends in a mouse cursor">
</p>

<h1 align="center">labrats</h1>

<p align="center">
  <a href="https://github.com/Taiizor/labrats/actions/workflows/ci.yml"><img src="https://github.com/Taiizor/labrats/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="https://github.com/Taiizor/labrats/actions/workflows/codeql.yml"><img src="https://github.com/Taiizor/labrats/actions/workflows/codeql.yml/badge.svg" alt="CodeQL"></a>
  <a href="https://www.npmjs.com/package/labrats"><img src="https://img.shields.io/npm/v/labrats" alt="npm"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-yellow.svg" alt="License: MIT"></a>
</p>

**Synthetic users with real limits.** Your coding agent sends a grandmother, a blind screen-reader user,
an impatient teenager on a phone and someone on rural 3G into your web app. labrats makes sure each of
them can only do what that person can do, and shows you where they gave up.

![Five AI rats try to buy a teapot in the demo shop: three make it](docs/demo/before/replays/all-rats.gif)

<sub>Five rats, each played by a Claude subagent (the `labrats-rat` agent, Claude Opus 5.6) that has the rat's
tools and nothing else, on the bundled demo shop. One run each, published as it came out. Open the full report: **[before the fixes](https://taiizor.github.io/labrats/demo/before/)** ·
**[after](https://taiizor.github.io/labrats/demo/after/)**.</sub>

```text
🐀 5 rats · 3 made it · 1 gave up · 1 got stuck
Top issues:
  🔴 L01 "0" has no meaningful label (📱🎨⌨️🦯👵)
  🔴 L02 Text with too little contrast (📱🎨⌨️👵)
  🔴 L03 A checkbox has no meaningful label (📱🎨🦯👵)
  🔴 L04 "×" is not a real button (⌨️🦯)
  🔴 L05 "Add to cart" is not a real button (⌨️🦯)
```

Nobody told them where the traps were. In their own words:

> ⌨️ “Tab goes from "All products" straight out of the page and never stops on Add to cart, forwards or
> backwards. Without a mouse I can't put the teapot in the cart, so I can't buy it.”
>
> 📱 “It rejected my phone number twice and only said "Invalid input.", never what format it wants. Plus the
> price jumped from 24 to 31.99 with no explanation, so I'm out.”
>
> 👵 “"Invalid input", oh dear, what did I do, and have they taken the money or not? My telephone number has
> gone red; the one that was there before began with +90, as when my sister rings from abroad, so perhaps they
> want it like that.”

Sofonisba (👵) made it, and still the shop lost. It took 21 of 25 actions. Three times an unsteady hand missed a
13-pixel checkbox, so the daily tea news stays ordered; and while guessing the phone format a finger slipped, so
the courier has a wrong number. "3 of 5 made it" does not tell you that; the replay does.

## Then fix it, and prove it

The `fix-friction` skill turns the report into code changes, then sends the same rats, with the same
seeds, through again: a rat that types the same text or aims at the same target makes the same slips,
whatever the fix changed before it. `labrats compare` shows what changed:

```text
Before: 3/5 made it · After: 5/5 made it

Could be luck: with 5 runs before and 5 after, a gap this size can happen by chance alone (p = 0.44,
Fisher's exact test). Send each rat more than once for a firmer answer: `labrats auto --repeat 3`, or
more sessions with other `--seed`s.

| Rat                              | Before       | After      |    |
|----------------------------------|--------------|------------|----|
| 📱 Raphael, 16                   | 🏳️ gave up   | ✅ made it | ⬆️ |
| 🎨 Botticelli, 29 (deuteranopia) | ✅ made it   | ✅ made it |    |
| ⌨️ Leonardo, 33 (keyboard only)  | 🪤 got stuck | ✅ made it | ⬆️ |
| 🦯 Donatello, 38 (blind)         | ✅ made it   | ✅ made it |    |
| 👵 Sofonisba, 72                 | ✅ made it   | ✅ made it |    |

Resolved (14) · Still there (2) · New (0)
```

"Made it" is not the rats' word: labrats looked for "Your order is confirmed" by itself.

And the fixed shop is not done. Four of the five asked the same thing on the way out:

> ⌨️ “I did it all with Tab and Enter without losing the focus once. I just wonder where they will deliver it,
> because nobody asked for my address and there is no order number.”

No check of labrats looks for that, and whoever fixed the shop had not noticed either. That is the next fix. When a
fix concerns one rat, send only that rat again: `compare` says which rats were not re-run.

The fixed shop ships with labrats (`npx labrats demo --fixed`). To see what each fix took, diff
[`examples/demo-shop`](examples/demo-shop) against [`examples/demo-shop-fixed`](examples/demo-shop-fixed).

## Why

AI writes interfaces faster than anyone can test them. Linters and accessibility scanners check the
markup; they cannot tell you whether a person can actually *finish checkout*.

Asking an AI to "pretend to be a blind user" does not work: it still reads the DOM, clicks whatever it
likes and never gets tired. **labrats takes those superpowers away.** The persona is enforced by the tool,
not by the prompt:

| Persona | A role-play prompt | A labrats rat |
|---|---|---|
| 🦯 Screen-reader user | is asked to imagine it | only receives the accessibility tree. A `div` with a click handler is announced as "clickable" (as NVDA does in Chrome); one with only a pointer cursor is plain text |
| ⌨️ Keyboard only | is asked not to click | `click` is refused; it moves with Tab, and cannot tell where focus is if the page draws no indicator (measured by comparing pixels) |
| 📱 Impatient teen | is asked to hurry | has 12 actions, 4 minutes and reads ~900 characters per screen, on a phone viewport |
| 👀 Every sighted rat | is asked to go by looks | is told what is on the screen, not what is in the code: no hidden labels or states, nothing covered, clipped or in the colour of its background. An icon is an icon, at its place in the screenshot |
| 🔍 Low vision | is asked to squint | browses at real 200% zoom with a blur; text under 2:1 contrast is "too faint to read", and low contrast is measured against WCAG |
| 🎨 Colour blind | is told it is colour blind | sees screenshots through a deuteranopia filter, and its text goes through the same one; red-only error states vanish |
| 🐌 Slow 3G | is told the network is slow | gets real network and CPU throttling, and the waiting counts against its patience |
| 🤲 Shaky hands | — | misses targets smaller than 24 px, reproducibly (seeded) |
| 👵 Clumsy typing | — | makes seeded neighbour-key slips: in the run above "Sofonisba Rossi" first came out as "Sofonisba Tossi" |
| 🎙️ Voice control | — | can only click what answers to the words on it: a button that reads "Add to cart" but is named "Submit" in code does not answer, and the slow mouse grid costs it patience |
| 🧭 Every rat but the power user | is told not to guess URLs | `goto` only reaches addresses it has seen (a link, a page it was on); only the power user types URLs |

Patience runs on a **persona clock** (reading speed, how long each action takes the persona, real page
waits), not on how fast your AI model thinks. Your agent plays each rat's mind: it thinks aloud, gets
confused, gives up. labrats is the body and the recorder. **No API key is needed**: the rats run on the
agent you already use.

### What a rat actually gets

The same product page, two rats. The screen-reader rat gets no screenshot, only what NVDA would say:

```text
--- what your screen reader announces ---
- main
  - link "← All products" [e9]
  - heading "Blue Teapot" (level 1)
  - text: "€24"
  - clickable "Add to cart" (no role: announced only as "clickable") [c1]
```

The keyboard rat can see the page, but not where it is, and its hands do what keyboard hands do:

```text
keyboard focus: somewhere on the page, but you can't see where: nothing is highlighted

$ labrats act keyboard-only-3f2a click c1 --thought "There's the button."
Not possible for you: You only use the keyboard. Move focus with `press Tab` / `press Shift+Tab`,
then `press Enter` or `press Space`.
```

### How much do its own checks catch?

On W3C's [Before and After Demonstration](https://www.w3.org/WAI/demos/bad/), scripted rats with no AI
caught 17 of the 69 WCAG failures W3C documents on the inaccessible pages (17 of the 20 that labrats has a
check for), with 1 false alarm on the repaired pages. The rest (alt text, page titles, headings, language,
markup) is for markup checkers, or for a rat's own judgement, which this does not count. Details:
[docs/benchmark.md](docs/benchmark.md), made by `bun scripts/benchmark-bad.ts`.

## How it works

```mermaid
flowchart LR
  A["Your coding agent<br/>(Claude Code, Codex, Cursor…)"] -- "user-test skill:<br/>one subagent per rat" --> M["👵 🦯 📱 ⌨️ 🎨<br/>the rats' minds"]
  M -- "labrats observe / act<br/>--thought" --> D["labrats daemon<br/>the rats' bodies:<br/>limits enforced here"]
  D -- "Playwright" --> B[("A real browser<br/>per rat")]
  D --> R["Report: HTML, GIFs,<br/>findings.json"]
  R -- "fix-friction skill" --> A
```

## Try it

```sh
npx labrats demo                     # a deliberately flawed shop on http://127.0.0.1:4173
npx labrats skills install           # .claude/skills (Claude Code) and .agents/skills (Codex, Cursor,
                                     # Gemini CLI, OpenCode, Copilot...)
npx labrats doctor                   # checks Node, the browser, ffmpeg and the skills
```

Other package managers work the same: `pnpm dlx labrats`, `yarn dlx labrats` (Yarn 2+), `bunx labrats` or
`deno run -A npm:labrats`.

Then ask your agent:

> User-test http://127.0.0.1:4173 with labrats. Task: buy the blue teapot.

The `user-test` skill picks the rats, tells you the rough cost, starts one subagent per rat, and ends with
`npx labrats report --open`. In Claude Code each rat is played by the `labrats-rat` agent, which `skills install`
adds (restart Claude Code if it does not find it): its only tools are the rat's, served by `labrats mcp`, so it
cannot peek at your source code. Other agents are asked not to. If labrats cannot find a browser, `npx labrats install-browser` downloads the
Chromium build that matches it.

**What it costs.** Each rat is a full agent run. In earlier runs one rat used about 65–95k tokens for a
task of 10–30 actions, so 5 rats are roughly 400k tokens; at API prices, the five rats of each run above came to
about $2 with Claude Opus 5.6. Start with 3 rats if you are on a usage limit.

## Who really made it

A rat can believe it is done when it is not. Tell labrats what only a finished task shows, and it checks by
itself; the rats are never told:

```sh
npx labrats run start --url http://localhost:3000 --task "Buy the blue teapot" --success-url "/orders/*" --success-text "Thank you"
```

A rat that says it made it without that address (`*` is anything) and text on the page counts as stuck, and
the report gets a "Rats thought they were done, but were not" issue. One that gives up after the task was
done is marked too. Without a check, "made it" is the rats' own word, and the report says so. `labrats auto` and the
GitHub Action take the same check: use it with `--fail-under`. In Git Bash, write "*/orders/*": it turns a leading
`/` into a Windows path.

## Without an agent: CI and scheduled runs

`labrats auto` lets Claude play every rat through the Claude API, in parallel, with the screenshots of each
look. It needs `ANTHROPIC_API_KEY` (or `ant auth login` on your own machine), prints the token use, and
with `--fail-under 60` exits 1 when fewer than 60% of the rats make it. `--repeat 3` plays each persona three
times, so a result is a rate rather than one try (and costs three times the tokens). Bun reads `.env` by
itself; Node does not (`node --env-file=.env`). Behind antivirus web protection or a proxy that inspects
HTTPS, run it with `NODE_USE_SYSTEM_CA=1`.

```sh
npx labrats auto --url http://localhost:3000 --task "Buy the blue teapot" --personas grandma,screen-reader,keyboard-only
```

There is a GitHub Action that runs it on pull requests, comments the summary and, with `baseline: main`,
fails the pull request when it makes things clearly worse than `main`:
[docs/github-action.md](docs/github-action.md).

## What you get

`.labrats/runs/<run>/report/`

- **`index.html`**: who made it at a glance, then every issue, worst first, with a marked screenshot that
  enlarges on click and a filter by severity; **where rats struggled** (pages where they scrolled a lot,
  hit things that did not work, sounded puzzled or made it unsure, also when they made it); a wall of
  quotes; and every rat's replay and step-by-step trail. Light and dark. `--single-file` also writes one
  HTML file with every image inside (each stored once), to send.
- **`replays/*.gif`**: captioned replays (what the rat saw, or for the screen-reader rat what it heard;
  where it aimed; what it thought) and `all-rats.gif`, everyone side by side with a live scoreboard.
- **`report.md`**: the summary, ready for a PR comment.
- **`findings.json`**: for your agent. The `fix-friction` skill turns it into code fixes, re-runs the same
  rats with the same seeds, and `labrats compare <before> <after>` shows what changed.

Detected automatically, whatever the rats say: fake buttons (click handlers on `div`s, also in shadow DOM
and React/Vue), unlabelled controls, invisible focus, keyboard traps (a focus loop in a dialog only
counts if Escape fails), targets under 24 px, elements covered by overlays, low contrast, slow pages,
console errors and the pages where rats gave up. Run the same rat more than once and the report shows how
consistent it was.

## Apps behind a login

```sh
npx labrats auth save --url https://staging.example.com/login     # log in by hand; saved to .labrats/auth/
npx labrats run start --url https://staging.example.com --task "Invite a teammate" \
  --storage-state .labrats/auth/default.json --allow-submit
```

Any Playwright storage-state file works (`npx playwright codegen --save-storage=auth.json <url>`). It holds
session cookies; labrats keeps `.labrats/auth/` out of git. Use a test account. Or drive your own browser
with [browser-mcp](docs/browser-mcp.md) (experimental).

## The rats

`npx labrats personas list`. Like four famous turtles, the rats are named after Renaissance artists.

| | id | who | limits |
|---|---|---|---|
| 👵 | `grandma` | Sofonisba, 72 | 150% zoom, unsteady hand, typos, jargon confuses her |
| 📱 | `impatient-teen` | Raphael, 16 | phone, touch, 4G, 12 actions, skims |
| 🦯 | `screen-reader` | Donatello, 38, blind | accessibility tree only, keyboard |
| 🔍 | `low-vision` | Titian, 64 | 200% zoom, blur |
| 🎨 | `colorblind` | Botticelli, 29 | deuteranopia |
| 🐌 | `slow-3g` | Giotto, 45 | phone, slow 3G, 4× slower CPU |
| 🌏 | `non-native` | Caravaggio, 31 | basic English, typos |
| ⚡ | `power-user` | Artemisia, 27 | fast, expects shortcuts |
| 🧐 | `skeptical-buyer` | Brunelleschi, 41 | wants totals, fees and trust signals |
| 👀 | `skimmer` | Tintoretto, 35 | reads 700 characters per screen, 15 actions |
| ⌨️ | `keyboard-only` | Leonardo, 33 | no mouse |
| 🤲 | `shaky-hands` | Michelangelo, 78 | tablet, tremor, typos |
| 🎙️ | `voice-control` | Lavinia, 52 | speaks every command (Dragon); labels must match names |

### Your own rats

`npx labrats init` adds `.labrats/personas/my-customer.yaml`. Describe one of your real customers:

```yaml
id: busy-nurse
name: "Elena, 34 (night-shift nurse)"
bio: "Orders supplies on her phone during a 10-minute break. Has no patience for accounts or popups."
style: impatient
traits:
  - Refuses to create an account just to buy something.
  - Uses autofill; if it breaks, she leaves.
motor: { input: touch, typing: fast, typo_rate: 0.02 }
device: { type: mobile, network: 4g }
budget: { max_steps: 10, max_minutes: 5, reading_chars: 1200 }
```

Every field and its limits: [`src/persona.ts`](src/persona.ts).

<details>
<summary><b>Driving it by hand</b></summary>

```sh
labrats run start --url http://localhost:3000 --task "Change your password"
labrats session start --persona keyboard-only        # prints a session id and what the rat perceives
labrats act keyboard-only-3f2a press Tab --thought "Where is the settings link?"
labrats act keyboard-only-3f2a press Enter --thought "Settings, finally."
labrats end keyboard-only-3f2a --outcome gave_up --reason "I can't tell which field has focus."
labrats report --open
```

`labrats help` lists everything. A small background daemon keeps the browser open between commands; it
listens on 127.0.0.1 only, requires a per-run token, and exits when idle.

</details>

## Safety

- Rats only navigate to the run's host and `localhost` (`--allow-host` adds more).
- With the default driver, form submissions (POST, PUT, PATCH, DELETE) to non-local hosts are blocked
  unless the run was started with `--allow-submit`. The browser-mcp driver cannot block them, so it
  refuses non-local sites without `--allow-submit`.
- Runs, screenshots, logins and reports stay in `.labrats/` on your machine.

## Tested with

- **CI:** Linux, macOS and Windows; the full suite on Node 22 and a smoke test of the built CLI on Node 20.
- **Agents:** tried end to end with Claude Code subagents: the ten runs above (five rats before the fixes, five
  after), each played by the `labrats-rat` agent. Codex, Cursor, Gemini CLI, OpenCode and Copilot read the same
  `.agents/skills` folder, but we have not run a test with them yet. Reports welcome.
- **Windows:** Windows 11 with only Bun 1.4.5 (no Node), from Windows PowerShell 5.1, with Kaspersky
  web protection on: a scripted mouse, keyboard and screen-reader rat on both demo shops, reports
  (single file, replay GIFs), `compare`, `report --open` in the default browser, `skills install`,
  `auth save` in a visible browser, and stopping the daemon. All 25 checks passed.
- **Bun without Node:** with only Bun on the `PATH` (Linux), `bunx labrats` ran a whole session: demo
  shop, background daemon, a keyboard rat and the report. The test suite itself runs on Bun in CI on
  Linux, macOS and Windows.
- **Package runners:** `npx` (Node 22), `pnpm dlx` (pnpm 12), `yarn dlx` (Yarn 4, Plug'n'Play), `bunx` and
  `deno run -A` (Deno 2.9) each ran a session, the daemon, the report, `skills install` and `init` on
  Windows 11 (`scripts/runners.ts`), and CI runs the same through each of them on Linux. Yarn and Deno skip
  packages younger than their minimum age: on a
  release day, or while a dependency's newest release is that young, they refuse labrats until it ages.
- **Logins:** `auth save` was run in a virtual display (a visible Chromium) against a page that signs
  you in; a rat started with the saved file was signed in, one without it was not.
- **browser-mcp driver:** tested in CI against the real browser-mcp server and extension (headless
  Chromium, extension loaded unpacked): a full purchase, a screen-reader and a keyboard rat
  ([details](docs/browser-mcp.md)). Also on Windows 11 in a desktop browser with a real profile, sharing the
  bridge of a running MCP client: 19 scripted checks passed.
- **`labrats auto` and the GitHub Action:** the Action runs on GitHub against the real Claude API in the
  [Action self-test](.github/workflows/action-selftest.yml) whenever the Action or `labrats auto` changes:
  two rats on the demo shop, with the report uploaded and the summary commented on the pull request
  ([first run](https://github.com/Taiizor/labrats/pull/2)). The agent loop is also tested end to end
  against a simulated Claude API (tool calls, screenshots, refusals, token accounting), and
  `scripts/cost-experiment.ts` played 36 rats through the real API on Windows 11 behind Kaspersky web
  protection (`NODE_USE_SYSTEM_CA=1`). The Action's `baseline` comparison was checked locally with a
  simulated report artifact; downloading the baseline from GitHub has not run yet.
- **Voice-control rat:** tested with scripted actions in real Chromium (a label that does not match the
  name, a fake button, a matching button); no AI has played it yet.
- **Checks on a site we did not build:** W3C's Before and After Demonstration, scripted rats, no AI
  ([results](docs/benchmark.md)).

## Be honest about what this is

AI rats are a **first-pass filter**. They find real barriers fast and cheaply, but they are not your
users: they know the web better than a real grandmother, and research shows agents are better at
noticing friction than at explaining its root cause. Known limits:

- Only `labrats auto` and Claude Code's `labrats-rat` agent cut the mind off from everything but the rat's
  tools. Any other agent playing a rat could read your source, and is only told not to.
- What a sighted rat can see is measured from the page's layout and colours, and checked against the pixels: on
  26 real sites it agreed on 99.9% of 3,866 pieces of text ([docs/sight.md](docs/sight.md)). When it cannot tell
  (text over a picture, a header that fades out), the text counts as seen; text cut off with "…" is told in full.
- The screen-reader rat hears Chromium's accessibility tree; it does not reproduce NVDA, JAWS or VoiceOver
  exactly (no heading-by-heading navigation, no live-region announcements, and field descriptions from
  `aria-describedby` are not read out).
- Detections are heuristics with known blind spots: a click handler attached by a framework other than
  React or Vue to a plain `div` without a pointer cursor is missed; text over images or gradients is not
  contrast-checked.
- The voice-control rat models how voice software matches words to accessible names (Dragon, Voice
  Control, Voice Access); it does not reproduce each product's command grammar, and the mouse grid is a
  fixed cost, not a simulation.
- An AI run is not deterministic: run important flows more than once and read the consistency section.
- Antivirus web protection (Kaspersky, for example) can inject its own script into the pages the rats
  see. labrats blocks what that script sends out, but anything it adds to the page, the rats see too.

Use labrats to catch the obvious before people hit it, and confirm what matters with real people.

## Requirements

- Node 20+ (22+ for the browser-mcp driver), or [Bun](https://bun.sh): `bunx labrats …` works without Node.
- Chromium: `npx labrats install-browser`, an installed Chrome/Edge, or `LABRATS_CHROMIUM=/path/to/chrome`.
- `ffmpeg` on the `PATH` for the replay GIFs (optional).

## The demo shop's traps

`npx labrats demo` serves a shop with deliberate flaws, so you can see what labrats catches: a
render-blocking 1.2 MB script, a promo modal with a 14 px close `div` and no Escape, an icon-only cart
button whose name is "0", an "Add to cart" `div`, case-sensitive search with no suggestions,
"Proceed to Legacy Checkout v2", near-invisible secondary links, placeholder-only labels, a strict phone
format, red-only errors that just say "Invalid input", a pre-ticked newsletter box and shipping that only
appears on the Pay button. `npx labrats demo --fixed` serves the same shop with all of it fixed.
`/whoami` is a tiny page for trying logins.

## Contributing

Issues, new personas and pull requests are welcome: read [CONTRIBUTING.md](CONTRIBUTING.md) first.
Questions and shared reports go to [Discussions](https://github.com/Taiizor/labrats/discussions); security
issues to [SECURITY.md](SECURITY.md). Changes are listed in [CHANGELOG.md](CHANGELOG.md).

## License

[MIT](LICENSE) © 2026 Taiizor
