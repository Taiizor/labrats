# 🐀 labrats

**Synthetic users with real limits.** Your coding agent sends a grandmother, a blind screen-reader user,
an impatient teenager on a phone and someone on rural 3G into your web app. labrats makes sure each of
them can only do what that person can do, and shows you where they gave up.

![Five rats trying to buy a teapot in the demo shop](docs/media/all-rats.gif)

<sub>Five rats, each played by a Claude subagent with the `user-test` skill's prompt, on the bundled demo
shop. [See the report](docs/media/report.png).</sub>

```text
🐀 5 rats · 1 made it · 2 gave up · 2 got stuck
Top issues:
  🔴 L01 "0" has no meaningful label (👵🦯📱⌨️🎨)
  🔴 L02 Rats gave up on /#/checkout (👵📱)
  🔴 L03 "×" is not a real button (🦯⌨️)
  🔴 L04 "Add to cart" is not a real button (🦯⌨️)
  🔴 L05 Rats gave up on /#/product/blue-teapot (🦯⌨️)
```

Nobody told them where the traps were. In their own words:

> 👵 “The teapot said 24 euros but the pay button says 31.99 and nothing tells me why. I will not press
> Pay when I do not understand the price; I will wait for my grandson to come on Sunday.”
>
> 🦯 “The 'Add to cart' on the Blue Teapot page is plain text to NVDA, not a button: Tab skips it and I
> can't activate it.”
>
> 🎨 “The error just said 'Invalid input.' in the same olive colour as this success message.”

## Why

AI writes interfaces faster than anyone can test them. Linters and accessibility scanners check the
markup; they cannot tell you whether a person can actually *finish checkout*.

Asking an AI to "pretend to be a blind user" does not work: it still reads the DOM, clicks whatever it
likes and never gets tired. **labrats takes those superpowers away.** The persona is enforced by the tool,
not by the prompt:

| Persona | A role-play prompt | A labrats rat |
|---|---|---|
| 🦯 Screen-reader user | is asked to imagine it | only receives the accessibility tree; a clickable `<div>` is plain text it cannot activate |
| ⌨️ Keyboard only | is asked not to click | `click` is refused; it moves with Tab, and invisible focus or keyboard traps are detected |
| 📱 Impatient teen | is asked to hurry | has 8 actions and reads only ~900 characters per screen, on a phone viewport |
| 🔍 Low vision | is asked to squint | browses at real 200% zoom with a blur, so layouts break the way they really do |
| 🎨 Colour blind | is told it is colour blind | sees screenshots through a deuteranopia filter; red-only error states vanish |
| 🐌 Slow 3G | is told the network is slow | gets real network and CPU throttling |
| 🤲 Shaky hands | — | misses targets smaller than 24 px, reproducibly (seeded) |
| 👵 Fast, clumsy typing | — | makes seeded neighbour-key typos, so "ayse@example.com" becomes "ahse@examplr.com" |

Your agent (Claude Code, Codex, Cursor, Gemini CLI, OpenCode…) plays each rat's mind: it thinks aloud,
gets confused, gives up. labrats is the body and the recorder. **No API key is needed**: the rats run on
the agent you already use.

## Try it in 30 seconds

```sh
npx labrats demo                     # a deliberately flawed shop on http://127.0.0.1:4173
npx labrats skills install           # adds the skills to .claude/skills (or: --target agents)
```

Then ask your agent:

> User-test http://127.0.0.1:4173 with labrats. Task: buy the blue teapot.

The `user-test` skill picks the rats, starts one subagent per rat, and ends with
`npx labrats report --open`.

## What you get

`.labrats/runs/<run>/report/`

- **`index.html`**: funnel, the issues ranked by impact with marked screenshots, a wall of quotes
  ("Proceed to *Legacy Checkout v2*? Is this the old one?"), and every rat's step-by-step replay.
- **`replays/*.gif`**: captioned replays (what the rat saw, where it aimed, what it thought) and
  `all-rats.gif` with everyone side by side. Made to be shared.
- **`report.md`**: the summary, ready for a PR comment.
- **`findings.json`**: for your agent. The `fix-friction` skill turns it into code fixes, then re-runs
  the same rats with the same seeds to show before/after.

Detected automatically, whatever the rats say: fake buttons, unlabelled controls, invisible focus,
keyboard traps, targets under 24 px, elements covered by overlays, slow pages, console errors and the
pages where rats gave up.

## The rats

`npx labrats personas list`

| | id | who | limits |
|---|---|---|---|
| 👵 | `grandma` | Ayşe, 72 | 150% zoom, unsteady hand, typos, jargon confuses her |
| 📱 | `impatient-teen` | Deniz, 16 | phone, touch, 4G, 8 actions, skims |
| 🦯 | `screen-reader` | Mehmet, 38, blind | accessibility tree only, keyboard |
| 🔍 | `low-vision` | Gül, 64 | 200% zoom, blur |
| 🎨 | `colorblind` | Can, 29 | deuteranopia |
| 🐌 | `slow-3g` | Fatma, 45 | phone, slow 3G, 4× slower CPU |
| 🌏 | `non-native` | Yuki, 31 | basic English, typos |
| ⚡ | `power-user` | Elif, 27 | fast, expects shortcuts |
| 🧐 | `skeptical-buyer` | Burak, 41 | wants totals, fees and trust signals |
| 👀 | `skimmer` | Ali, 35 | reads 700 characters per screen, 15 actions |
| ⌨️ | `keyboard-only` | Selin, 33 | no mouse |
| 🤲 | `shaky-hands` | Hasan, 78 | tablet, tremor, typos |

### Your own rats

`npx labrats init` adds `.labrats/personas/my-customer.yaml`. Describe one of your real customers:

```yaml
id: busy-nurse
name: "Zeynep, 34 (night-shift nurse)"
bio: "Orders supplies on her phone during a 10-minute break. Has no patience for accounts or popups."
style: impatient
traits:
  - Refuses to create an account just to buy something.
  - Uses autofill; if it breaks, she leaves.
motor: { input: touch, typing: fast, typo_rate: 0.03 }
device: { type: mobile, network: 4g }
budget: { max_steps: 10, max_minutes: 5, reading_chars: 1200 }
```

Every field and its limits: [`src/persona.ts`](src/persona.ts).

## Driving it by hand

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

## Use your real browser (experimental)

For flows behind a login, labrats can drive your own Chrome or Edge through
[browser-mcp](https://github.com/Taiizor/browser-mcp):

```sh
labrats run start --url https://app.example.com --task "Invite a teammate" --driver browser-mcp --allow-submit
```

This driver approximates the accessibility tree from the DOM, and it cannot intercept requests, so on
any non-local site it refuses to start without `--allow-submit`. Use a test account.

## Safety

- Rats only navigate to the run's host and `localhost` (`--allow-host` adds more).
- With the default Playwright driver, form submissions (POST, PUT, PATCH, DELETE) to non-local hosts are
  blocked unless the run was started with `--allow-submit`.
- Runs, screenshots and reports stay in `.labrats/` on your machine.

## Be honest about what this is

AI rats are a **first-pass filter**. They find real barriers fast and cheaply, but they are not your
users: they know the web better than a real grandmother, and research shows agents are better at
noticing friction than at explaining its root cause. Use labrats to catch the obvious before people hit
it, and confirm what matters with real people.

## Requirements

- Node 20+ (22+ for the browser-mcp driver).
- A Chromium browser: `npx playwright install chromium`, an installed Chrome/Edge, or
  `LABRATS_CHROMIUM=/path/to/chrome`.
- `ffmpeg` on the `PATH` for the replay GIFs (optional).

## The demo shop's traps

`npx labrats demo` serves a shop with deliberate flaws, so you can see what labrats catches: a
render-blocking 1.2 MB script, a promo modal with a 14 px close `div` and no Escape, an icon-only cart
button whose name is "0", an "Add to cart" `div`, case-sensitive search with no suggestions,
"Proceed to Legacy Checkout v2", placeholder-only labels, a strict phone format, red-only errors that
just say "Invalid input", a pre-ticked newsletter box and shipping that only appears on the Pay button.

## Contributing

Issues and pull requests are welcome. `bun install`, then `bun test`, `bun run typecheck` and
`bun run build`. See [AGENTS.md](AGENTS.md).

## License

[MIT](LICENSE) © 2026 Taiizor
