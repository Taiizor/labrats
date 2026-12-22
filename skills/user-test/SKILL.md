---
name: user-test
description: Usability-test a web app with labrats — synthetic users with enforced limits (screen-reader user, keyboard-only, impatient teen on a phone, grandmother at 150% zoom, slow 3G, shaky hands…) who try real tasks in a real browser and report where they got stuck. Use when asked to user-test an app, find UX or accessibility problems by actually using it, check whether people can complete a flow (sign-up, checkout, onboarding), or "see where users get stuck". Not for writing unit or end-to-end tests.
---

# User-testing with labrats

labrats is the rats' body (a real browser that enforces each persona's limits and records everything);
you and your subagents are their minds. Run every command with `npx labrats`, or the runner of the
project's package manager: `pnpm dlx labrats`, `yarn dlx labrats` (Yarn 2+), `bunx labrats`, `deno run -A npm:labrats`; or `labrats` if installed. Yarn and Deno skip packages younger
than their minimum age, so right after a labrats release one may refuse it: use another runner.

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

On a live site, rats never create accounts, type passwords or pay. If the real end is off limits, the task
says where it ends ("…and get to the payment step"); reaching it counts as success.

## 3. Choose the rats

`npx labrats personas list` shows them. Default mix (5): `grandma`, `screen-reader`, `keyboard-only`,
`impatient-teen`, plus `skeptical-buyer` for purchase flows or `slow-3g` for content-heavy pages. Use
3 for a quick check, more (up to ~10) for a launch. Project personas live in `.labrats/personas/`.

The built-in rats speak English. For an app in another language, copy the ones you need into
`.labrats/personas/` (same id: it replaces the built-in in this project), set `locale`, and add to the
traits that the app's language is theirs, that they quote its labels exactly and think in the language the
user reads. Or test the app's English version.

**Say the cost first.** Each rat is a full agent run: in labrats' own tests one rat used about
65–95k tokens for a 10–30 action task. Before starting, tell the user how many rats you will send and the
rough total (5 rats ≈ 400k tokens), and start smaller if they are on a usage limit.

If the app needs a login, ask for a test account and use `npx labrats auth save --url <login page>` (or a
Playwright storage-state file), then add `--storage-state <file>` to `run start` below.

## 4. Look first, then start the run

Take one look yourself in a throwaway run, so it stays out of the report: `run start --url <url> --task
"Look around" --name <name>-look`, `session start --persona power-user`, a few `act`s, then
`end <session> --outcome abandoned`. Note popups, login or payment walls, and the `[labrats] blocked:`
lines in `.labrats/runs/<name>-look/sessions/*/trace.jsonl`: requests labrats stopped that the page may
need. Adjust the task, or ask the user about a test account or `--allow-submit`. Then:

```sh
npx labrats run start --url http://localhost:3000 --task "Buy the blue teapot" --success-text "Thank you for your order"
```

Give the run a success check whenever you can: `--success-url "/orders/*"` (`*` is anything) or
`--success-text`, something only the finished task shows. Find it in your first look or in the code. labrats
then checks by itself who made it, and reports a rat that only thought so. Never tell the rats what it is. In
Git Bash, start the address with `*` ("*/orders/*").

## 5. Send in the rats

Run one rat per subagent, all in parallel, if you can start subagents (in Claude Code: the Agent tool, one
call per rat in a single message).

**In Claude Code, use the `labrats-rat` agent** (`labrats skills install` adds it): it has the rat's tools and
no others, so it cannot peek at the source or the app. Its whole prompt: `Persona: <PERSONA>. Run: <RUN>.`
It gets the run's task by itself; add `Task: <TASK>.` only for a task other than the run's. On a local or test
app where finishing harms no one, add `This is a test app.` Say nothing about the app, its code or the
success check. Just installed? Claude Code may need a restart to see the agent.

If there is no such agent, or it answers that it has no `start` tool, start general subagents, or play the
rats yourself one after another. Nothing but the prompt then keeps them from peeking: say so in your report.
Give each exactly this prompt, filled in (with the labrats command that works here):

```
You are a participant in a usability test. Do NOT read, search or open this project's source code, do
not use developer tools, do not see the app any other way (web fetch, browser tools) and do not guess
URLs: you only know what the persona perceives.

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
6. Never create an account, type a password or pay. At the end the task names (such as the payment
   step), first `npx labrats note <SESSION> --thought "..."`: would the persona go on, and why? A CAPTCHA
   or bot check is not yours to solve: note it and end with stuck.
7. Finish with `npx labrats end <SESSION> --outcome success|gave_up|stuck --reason "<why, in the
   persona's voice>"`. success only if you saw the task completed, or reached the end it names.
8. Reply with: outcome, the main obstacle, and one sentence in the persona's voice.
```

On a test app (such as `labrats demo`), replace step 6 in it with: "6. This
is a test app: if the persona goes ahead, fill in forms as they would, with made-up details (an email at
example.com, the test card 4111 1111 1111 1111). A CAPTCHA or bot check is not yours to solve: note it and
end with stuck."

If you have the `persona-session` skill, the subagent should follow it too.

## 6. Report

```sh
npx labrats report          # add --open on a desktop
```

Then read `.labrats/runs/<run>/report/report.md` and tell the user:

- the headline (`5 rats · 1 made it · 3 gave up · 1 got stuck`),
- the top 3–5 issues, each with the rats it hit and one quote,
- where the HTML report and the shareable `replays/all-rats.gif` are.

Before blaming the app, set apart what the test itself caused: trouble right after a request labrats
blocked (`[labrats] blocked:` in the traces, such as a cookie-consent or cart call), bot checks (a CAPTCHA,
or a Cloudflare Turnstile `page-error`) and scripts that antivirus software injects. Call them test
effects, not app issues.

Be honest: AI rats are a first-pass filter that finds real barriers fast; they are not the user's real
customers. Offer to fix the issues with the `fix-friction` skill.
