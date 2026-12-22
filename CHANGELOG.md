# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses
[Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.3.0] - 2026-12-22

**Before you compare with an older run:** sighted rats now know less than they used to (only what is on the
screen), and the same seed makes other slips. A report made with 0.2.0 or earlier is no fair baseline. With the
Action's `baseline`, let the workflow run on that branch once with 0.3.0 first; pull requests before that may be
told of a regression that is not one.

### Added

- A success check: `--success-url "/orders/*"` and `--success-text "Thank you"` on `run start`, `session start`
  and `auto` (`success-url` and `success-text` in the Action). labrats looks for it by itself, and a rat's
  "success" without it counts as stuck, with a `false-success` finding. The report says what "made it" rests on,
  and marks a rat that gave up although the task was done. Until now it was always the rat's own word, also
  for `--fail-under`.
- `labrats mcp` serves the rat's body as MCP tools, and `skills install` adds a Claude Code agent,
  `labrats-rat`, that has these tools and no others. A subagent playing a rat could read the source code before;
  only its prompt told it not to.
- `scroll <ref> down` scrolls one area of the page, and `scroll <ref> right` a strip that goes on sideways: the rat
  is told how many items are out of sight there. Pointing at something (`hover`) tells its tooltip.
- `scripts/benchmark-sight.ts` checks what sighted rats are told against the pixels of real sites and writes
  [docs/sight.md](docs/sight.md): of 3,866 pieces of text on 26 sites, none was missing and 3 were told though not
  on screen. Each pattern it caught labrats out on is now a small page in `test/pages`, checked on every change.

### Changed

- Typos and missed clicks hang on the seed and on what is typed or aimed at, no longer on everything the rat
  did before. After a fix, the same rat makes the same slips where it does the same things, so a before/after
  comparison differs by the fix rather than by the dice. The same seed gives other slips than in 0.2.0.

### Fixed

- Sighted rats were told things nobody can see: names from `aria-label`, text for screen readers only, text
  under a popup, white on white or (for the colour-blind rat) red on green, and states such as "invalid" that
  the page only shows as a colour. Their text now holds what is on the screen, measured in the page
  with the persona's own eyes; a control without words on it is given by its place in the screenshot. The
  sample reports in `docs/demo` are new runs with this: 3 of 5 rats made it before the fixes, 5 of 5 after.
- On a page whose body is one screen tall (`body { height: 100% }`, Wikipedia for one), a sighted rat lost sight of
  everything once it had scrolled a screen down.
- A phone rat on a page made for desktops was told only of its left part, though the phone shows all of it, small.
- The other way round, sighted rats were not told about anything inside a `display: contents` wrapper (GitHub's
  "Sign in", for one), nor what a drop-down shows.
- The screen-reader rat heard text that is `aria-hidden`.
- With the browser-mcp driver and Power switched off in the extension, which is how browser-mcp 0.4.2 and later
  start, the rat was shown an empty page. labrats now refuses to send it and says what to switch on, also when the
  extension's site rules keep agents off the site.

- On Windows, the files that hold secrets were open to other accounts on the computer: the daemon's token
  (`.labrats/daemon.json`) and the cookies `auth save` stores (`.labrats/auth/*.json`). Windows ignores the
  owner-only mode labrats set, and a new file takes its folder's access list, which outside the user
  profile often lets every signed-in user read it. Both files are now made anew and closed to other users
  (`icacls`) before the secret goes in, and labrats says so when that cannot be done. A
  cookie file saved by an earlier version keeps its old access list until it is saved again.
- `labrats auto` without credentials, or with refused ones, played every rat into the same error and
  exited 0. It now checks the credentials first, with a free call for the model's details, and stops with
  what to do before any browser starts. A run in which every rat ended in an error exits 1.

## [0.2.0] - 2026-12-17

### Added

- A voice-control rat (`voice-control`, Lavinia): it can only click what answers to the words on it. A
  control whose accessible name does not contain its visible label (WCAG 2.5.3), or a `div` posing as a
  button, does not answer; the rat falls back to the mouse grid, which costs it 15 s of patience, and the
  report gets a `label-not-in-name` finding.
- A `focus-lost` finding: an element that throws keyboard focus away as it arrives (`onfocus="blur()"`,
  WCAG failure F55). The keyboard rat used to be told that focus had gone past the end of the page.
- `scripts/cost-experiment.ts` plays the same rats with cheaper `auto` settings (`--effort low`, no
  screenshots) and compares each with the default: success rate (could the difference be luck?), issues
  found in common, and tokens per rat.
- `scripts/benchmark-bad.ts` measures labrats' own checks on W3C's Before and After Demonstration and
  writes [docs/benchmark.md](docs/benchmark.md): 17 of the 69 documented failures caught (17 of the 20 it
  has a check for), 1 false alarm on the repaired pages. Its first run (5 caught, 13 different false alarms)
  found the two problems fixed here: `focus-lost` and the label rule below.
- `compare` takes a report folder or `findings.json` (such as a CI artifact) on either side, lists
  regressions, and `--fail-on-regression` exits 1 on one: clearly fewer rats making it, or a new
  high-severity barrier labrats measured itself. The Action's `baseline` input compares a pull request with
  the latest report from that branch and fails on a regression (`fail-on-regression`).

- `labrats auto --repeat <n>` (and the Action's `repeat` input) plays each persona n times, each round
  with its own seed, so a result is a rate rather than one try.
- `compare` says whether a change in how many rats made it could be luck (two-sided Fisher's exact test,
  also in `--json` as `chance`), and shows a rat that went more than once as "3/5 made it".

### Changed

- The HTML report, redesigned after a run on a real shop: a summary up top (who made it, the task, issues
  by severity) with the replay beside it rather than above everything; every issue, not only the first 20,
  in a list you open one by one and filter by severity; screenshots kept to a set height and enlarged on
  click, so a phone screenshot no longer makes each issue a screen tall; tables that turn into cards on a
  phone; each rat full width with its steps as a timeline; a section menu that stays on screen; dark mode
  throughout. `--single-file` stores an image used more than once only once. The sample reports in
  `docs/demo` come from a fresh run with it: still 2 of 5 before the fixes and 4 of 5 after.
- Skills, from a test on a live shop in another language: `user-test` takes a first look in a throwaway
  run, says where a task ends when the real end (payment, sign-up) is off limits, adapts the rats to an
  app in another language, and sets apart what the test itself caused (blocked requests, bot checks).
  On a live site rats never create accounts, type passwords or pay (on a test app such as `labrats demo`
  they may, with made-up details), and they do not see the app other than through labrats.
  Commands name the runner of each package manager (`pnpm dlx`, `yarn dlx`, `bunx`, `deno run -A`), all
  of which `scripts/runners.ts` ran a session with; CI runs it through each on Linux.
- `goto` only reaches addresses the rat has met (where it started, pages it was on, links it perceived),
  unless the persona types URLs (`types_urls: true`, only `power-user` among the built-in rats). "Do not
  guess URLs" used to be a rule in the prompt only.

### Fixed

- Rats started at the same moment, as the `user-test` skill sends them, could each start a daemon. A
  session opened on one that lost the race was gone at its first action ("No live session"), and that
  daemon kept its browser running. One daemon now serves a state folder (`daemon.lock`); the others exit,
  and every client uses the one that serves. A lock left by a daemon that died is taken over.
- A control with no name that a rat failed on twice was reported by its ref (`Repeated failed attempts on
  "e131"`), which changes with every look. It is now told by its role: "on a checkbox with no label".
- `skills install` and `init` failed under Yarn's Plug'n'Play (`yarn dlx labrats`): `cpSync` cannot read
  the package's zip archive. They copy with plain reads and writes now.
- `skills install --target` with an unknown name (a typo such as `claud` for `claude`) installed the skills into a
  new folder of that name; it now says the name is unknown. A folder is written as a path (`./my-skills`).
- `auto`: when antivirus web protection or a company proxy inspects HTTPS (`SELF_SIGNED_CERT_IN_CHAIN`),
  the rat's error says to run with `NODE_USE_SYSTEM_CA=1` or `NODE_EXTRA_CA_CERTS`.
- A control labelled "W3C" or "Q&A" was reported as having no meaningful label: a label now needs two
  letters, not two letters in a row.
- Downloads: the rat was told where a file was saved before it was completely on disk (on Windows,
  opening it right away failed with `EBUSY`), and a second file with the same name replaced the first.
  An action now waits for its downloads (up to 10 s; a bigger file is reported as still downloading, and
  again once it is done), and names are made safe and numbered as a browser does (`logo (1).svg`).

## [0.1.1] - 2026-12-17

### Changed

- The built-in rats are named after Renaissance artists, like four famous turtles: Leonardo, Raphael,
  Donatello, Michelangelo, Botticelli, Titian, Giotto, Caravaggio, Brunelleschi, Tintoretto, Sofonisba and
  Artemisia. Persona ids (`grandma`, `screen-reader`, …) are unchanged.
- The fixed demo shop checks a flagged checkout field again as you type, so its error goes away as soon as
  it is right. A re-run showed the phone rat giving up because the card error stayed after the card was fixed.
- GitHub Action: with `version` left empty it installs the labrats version it was released with, so
  `@v0.1.1` keeps running 0.1.1 (it used to install the latest). Its Marketplace name is
  "labrats AI user testing".

### Added

- A logo (a white lab rat whose tail ends in a mouse cursor) and a social preview image in
  `docs/media/`; HTML reports use the logo as their tab icon.
- Reports have a "Where rats struggled" section, and struggles are issues (in `findings.json` and
  `compare` too): pages where rats scrolled a lot, hit things that did not work, sounded puzzled or made
  it without being sure, including rats that made it. In-page anchors (`#explorer`) count as the page
  they are on.
- Rats are told when their browser downloads a file, as a person sees the download bar; the file is saved
  in the session folder so the rat can open it, and kept in the trace.
- `scroll down|up <pixels>` for smaller scrolls. Rats are told when a page took a noticeable time to
  respond.
- Releases get their title and notes from `CHANGELOG.md` when they are made with those fields empty
  (GitHub's generated notes list only pull requests), and the `v0` tag follows the latest release.
  `RELEASING.md` covers listing the Action on the GitHub Marketplace.
- GitHub Action: `version` also takes the path to an `npm pack` tarball, and a self-test workflow runs
  the Action against the demo shop with the real Claude API when the Action or `labrats auto` changes.

### Fixed

- `compare` after re-running only the affected rats, as the `fix-friction` skill does: rats that were not
  sent again showed as worse and their issues as resolved. They now show as "not re-run", the headline
  counts only the rats that went again, and their issues are listed as "Not re-checked".
- A sighted persona whose reading budget ran out lost every control further down the screen, so links it
  could see in the screenshot had no ref. It now skims on: headings and controls stay usable, text is
  skipped. Lines it already read (a sticky menu) no longer use up the budget on every look.
- browser-mcp driver: keys are sent as real key events (`trusted_key`) when the extension allows it.
  `keyboard_press` only emulates Enter, Tab, Space and typing, so Escape could not close a native
  `<dialog>`. `doctor --browser-mcp` warns when Trusted Input is off.
- `report --open` no longer crashes when there is nothing to open the report with (no `xdg-open` on a
  server); it prints the path as before.
- A request labrats blocks itself (a post to a host outside the allowlist) is no longer reported as a
  console error of the app; it stays in the trace as a note. Seen on Windows with antivirus web
  protection, whose injected script posts to its own servers.
- `doctor` says the runtime is Bun when labrats runs on it (`bunx labrats`), instead of the Node version
  Bun reports.
- `docs/github-action.md` used `Taiizor/labrats@v0` before that tag existed. From this release on, `v0`
  follows the latest release.
- `auth save` writes the saved session (it holds cookies) readable by its owner only.
- `report --open` on Windows no longer goes through `cmd`, which could read characters such as `&` in
  the report's path as commands.
- Markdown report: a backslash in a rat's words no longer breaks the table.
- browser-mcp driver: selectors placed in page scripts escape every character that could end the code.

## [0.1.0] - 2026-12-16

First release.

### Added

- CLI and loopback daemon that give an agent a persona's body in a real browser: `run`, `session`,
  `observe`, `act`, `end`, `report`, `compare`, `personas`, `doctor`, `install-browser`, `auth save`.
- Twelve built-in personas with enforced limits: screen reader, keyboard only, touch, zoom and blur,
  colour-vision filters, network and CPU throttling, seeded typos and missed clicks, step, time and
  reading budgets on a persona clock.
- Findings: fake buttons (inline, React/Vue and real listeners, shadow DOM), unlabelled controls,
  invisible focus (pixel comparison), keyboard traps, small targets, overlays, low contrast, slow
  pages, console errors, pages where rats gave up.
- Reports: HTML (optionally one self-contained file), Markdown, `findings.json`, captioned replay GIFs
  (the screen-reader rat's shows what it heard; the all-rats grid has title and outcome cards and a live
  scoreboard), consistency across repeated runs, before/after comparison.
- Agent skills: `user-test`, `persona-session`, `fix-friction`; installable for Claude Code and the
  shared `.agents/skills` folder.
- Logins with Playwright storage state.
- `labrats auto`: Claude plays the rats through the Claude API; GitHub Action for pull requests.
- browser-mcp driver to use your own browser (experimental).
- A deliberately flawed demo shop, and `labrats demo --fixed`: the same shop with every trap fixed,
  for before/after runs (`examples/demo-shop-fixed/`).

[Unreleased]: https://github.com/Taiizor/labrats/compare/v0.3.0...HEAD
[0.3.0]: https://github.com/Taiizor/labrats/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/Taiizor/labrats/compare/v0.1.1...v0.2.0
[0.1.1]: https://github.com/Taiizor/labrats/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/Taiizor/labrats/releases/tag/v0.1.0
