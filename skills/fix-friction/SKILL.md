---
name: fix-friction
description: Turn a labrats report into fixes — read findings.json, find the code behind each issue, propose fixes, apply them after the user approves, then re-run the same rats with the same seeds to show before/after. Use after a labrats run when the user wants the usability or accessibility issues it found fixed.
---

# Fixing what the rats found

## 1. Read the findings

Commands use `npx labrats`; `pnpm dlx`, `yarn dlx`, `bunx` or `deno run -A npm:labrats` work the same. The latest run is `npx labrats run current`. Read `.labrats/runs/<run>/report/findings.json`:

- `issues[]` is sorted by impact. Each has `kind`, `severity`, `title`, `detail`, `targets` (visible
  names of the elements), `urls`, `rats` and a generic `suggestion`.
- `rats[]` has each rat's `outcome`, `reason`, `persona` and `seed`.
- `quotes[]` is what the rats said; use it to understand intent, not as a spec.
- Leave out what the test caused, not the app: trouble right after a request labrats blocked
  (`[labrats] blocked:` in the session's `trace.jsonl`) and `page-error`s from bot checks.

## 2. Find the cause

For each of the top issues, locate the code: search for the visible text in `targets` and the route in
`urls`, then the component that renders it. Explain the cause in one line. Typical fixes:

| kind | usual fix |
|---|---|
| `not-a-control`, `not-focusable` | use `<button>` / `<a href>` instead of a clickable `div` |
| `unlabeled-control` | visible text or `aria-label` that says what it does (`aria-label="Cart, 2 items"`) |
| `focus-invisible` | restore outlines; style `:focus-visible` |
| `keyboard-trap`, `blocked-by-overlay` | dialogs close on Escape, have a real close button, return focus |
| `focus-lost` | never move focus away on focus (`onfocus="blur()"`) |
| `label-not-in-name` | the accessible name must contain the visible label; fix or drop the `aria-label` |
| `small-target` | at least 24×24 px hit area (44×44 on touch) |
| `slow-load` | remove render-blocking scripts, lazy-load heavy assets |
| `gave-up-here` | read the rats' reasons: wording, hidden next step, vague errors, surprise costs |
| `struggle` | rats got there slowly or unsure: move the next step up, plain labels, confirm the choice |

## 3. Propose, then fix

Show the user a short numbered fix list (issue → cause → change, with files) and wait for approval
before editing. Copy and pricing changes (wording, fees shown earlier) are product decisions: propose
them, do not make them silently. Keep each fix minimal and in the project's style.

## 4. Prove it

Re-run only the rats an issue affected, with the same task and seeds:

```sh
npx labrats run start --url <same url> --task "<same task>" --name <run>-after   # and the same success check
npx labrats session start --persona <persona> --seed "<seed from findings.json>"   # one per rat
```

Play them again as the `user-test` skill says (with the `labrats-rat` agent, add `Seed: <seed>.` to its prompt
and skip `session start`: it does that itself). The success check, if any, is `run.success` in
`findings.json`. Then:

```sh
npx labrats report
npx labrats compare <run> <run>-after     # which rats now make it, which issues are resolved or new
```

Rats you did not send again show as "not re-run", and issues only they hit as "Not re-checked": do not
call those fixed. Tell the user before/after plainly ("Before: 1/5 made it. After: 4/5.") and list what
still fails. When `compare` says the change could be luck, say that too: it is a sign, not proof.
Never claim a fix worked if the rat still failed.
