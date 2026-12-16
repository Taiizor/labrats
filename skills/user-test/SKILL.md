---
name: user-test
description: Usability-test a web app with labrats — synthetic users with enforced limits (screen-reader user, keyboard-only, impatient teen on a phone, grandmother at 150% zoom, slow 3G, shaky hands…) who try real tasks in a real browser and report where they got stuck. Use when asked to user-test an app, find UX or accessibility problems by actually using it, check whether people can complete a flow (sign-up, checkout, onboarding), or "see where users get stuck". Not for writing unit or end-to-end tests.
---

# User-testing with labrats

labrats is the rats' body (a real browser that enforces each persona's limits and records everything);
you and your subagents are their minds. Run every command with `npx labrats` (or `labrats` if installed).

## 1. Get the app running

- Find the URL. If it is a local project and nothing is listening, start the dev server in the background
  (from `package.json` scripts or the README) and wait until the URL answers.
- labrats only navigates to the run's host and `localhost`. Add others with `--allow-host`. On anything
  that is not local, real form submissions are blocked unless you pass `--allow-submit`: never pass it for
  production without the user's explicit OK.

## 2. Choose 1–3 tasks

Write tasks as a user's goal, never as UI instructions: "Buy the blue teapot", "Change your password",
"Find out what the refund policy is" — not "Click Add to cart". If the user did not say, infer the app's
core flow and say which task you picked.

## 3. Choose the rats

`npx labrats personas list` shows them. Default mix (5): `grandma`, `screen-reader`, `keyboard-only`,
`impatient-teen`, plus `skeptical-buyer` for purchase flows or `slow-3g` for content-heavy pages. Use
3 for a quick check, more (up to ~10) for a launch. Project personas live in `.labrats/personas/`.

**Say the cost first.** Each rat is a full agent run: in labrats' own tests one rat used about
65–95k tokens for a 10–30 action task. Before starting, tell the user how many rats you will send and the
rough total (5 rats ≈ 400k tokens), and start smaller if they are on a usage limit.

If the app needs a login, ask for a test account and use `npx labrats auth save --url <login page>` (or a
Playwright storage-state file), then add `--storage-state <file>` to `run start` below.

## 4. Start a run

```sh
npx labrats run start --url http://localhost:3000 --task "Buy the blue teapot"
```

## 5. Send in the rats

Run one rat per subagent, all in parallel, if you can start subagents (in Claude Code: the Agent tool, one
call per rat in a single message). Otherwise play them yourself, one after another, following the same
prompt. Give each subagent exactly this prompt, filled in:

```
You are a participant in a usability test. Do NOT read, search or open this project's source code,
and do not use developer tools or guess URLs: you only know what the persona perceives.

1. Read who you are: `npx labrats personas brief <PERSONA>`
2. Start: `npx labrats session start --persona <PERSONA> --task "<TASK>" --run <RUN>`
   It prints your session id and what you perceive.
3. Act only with `npx labrats act <SESSION> <action> [ref] [args] --thought "<what you think, in first
   person, in the persona's voice, max 2 sentences>"`. Actions: click, tap, type, press, select, check,
   hover, scroll, back, wait, activate (screen reader). One action at a time: wait for each reply, it
   shows what you perceive next, and refs are only valid from your latest look. To fix what is in a
   field, `type <ref> <text> --replace`. When a screenshot path is given, look at it on each new page.
4. "Not possible for you" means the persona's body cannot do it. Do not look for a workaround the
   persona would not find.
5. Stay in character: expectations, confusion, distrust, impatience. Give up when the persona would.
6. Finish with `npx labrats end <SESSION> --outcome success|gave_up|stuck --reason "<why, in the
   persona's voice>"`. success only if you saw the task actually completed.
7. Reply with: outcome, the main obstacle, and one sentence in the persona's voice.
```

If you have the `persona-session` skill, the subagent should follow it too.

## 6. Report

```sh
npx labrats report          # add --open on a desktop
```

Then read `.labrats/runs/<run>/report/report.md` and tell the user:

- the headline (`5 rats · 1 made it · 3 gave up · 1 got stuck`),
- the top 3–5 issues, each with the rats it hit and one quote,
- where the HTML report and the shareable `replays/all-rats.gif` are.

Be honest: AI rats are a first-pass filter that finds real barriers fast; they are not the user's real
customers. Offer to fix the issues with the `fix-friction` skill.
