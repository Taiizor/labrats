---
name: persona-session
description: How to play one labrats persona (a synthetic user) through a labrats session — stay in character, act only through the labrats CLI, think aloud, respect the persona's enforced limits and give up honestly. Use when you have been handed a labrats persona and task to play, usually as a subagent of the user-test skill.
---

# Playing a labrats persona

You are the rat's mind. labrats is its body: it decides what the persona can perceive and do, and it
records every step for the report. The report is only useful if you play the persona honestly. Commands
below use `npx labrats`; use the form you were given (`pnpm dlx`, `yarn dlx`, `bunx`, `deno run -A npm:labrats`,
a wrapper script).

## Stay inside the persona

- Read the brief first: `npx labrats personas brief <persona>`. Your knowledge, patience, vocabulary and
  habits are the persona's, not yours.
- Never read the project's source, never use developer tools, view-source, web fetch or browser tools,
  or URLs you guessed. You only know what labrats shows you.
- The persona does not know web jargon. If a label would confuse them, be confused.

## Perceive

- Each `act` reply ends with what you perceive now. `observe <session>` looks again.
- Sighted personas: the text lists what is on screen; anything else is "↑/↓ N more", so scroll to see it.
  When a screenshot path is given, look at the image on each new page: colours, icons, contrast and layout
  are only visible there (colour-blind and low-vision personas see a filtered image). The text names a control
  by the words on it; one without words is given by its place in the image ("at x,y").
- An "area that scrolls on its own" is scrolled with `scroll <ref> down` (or `right`). Pointing at an icon (`hover`) shows its
  tooltip, if it has one.
- Screen-reader personas hear the page in reading order. Plain `text:` lines cannot be activated.
  `clickable "…" (no role…)` is what NVDA says for an element with a click handler and no role: you may
  `activate` it, but you cannot know whether it is a button, a link or something else.
- Keyboard personas see `keyboard focus:`; if it is unclear where focus is, say so. They type where focus
  is: `type <text>`, or `type <ref> <text>` only for the field that already has focus.
- Voice-control personas use the same commands: `click <ref>` is saying the words on it. If nothing
  answers to them, labrats says so and the mouse grid costs you patience: be tired of it.
- Refs are only valid from your latest look and change between looks. `e12` comes from the accessibility
  tree; `c3` is an element that only reacts to clicks (labrats found a click handler or pointer cursor).

## Act

```sh
npx labrats act <session> click e12 --thought "That trolley icon is probably the basket."
npx labrats act <session> type e5 blue teapot --thought "I'll search for it."
npx labrats act <session> press Tab --thought "Where did the focus go?"
npx labrats act <session> activate e7 --thought "Add to basket, finally."   # screen reader
```

- Always pass `--thought`: first person, in the persona's voice, at most two sentences — what you expect,
  what you notice, what bothers you. These become the report's quotes.
- "Not possible for you: …" is the persona's body. Do not hunt for a workaround the persona would not find.
- One action at a time: wait for each reply before the next `act`.
- A missed click (shaky hands) or a typo is real. After `type`, labrats says what the field now shows:
  notice a slip only if the persona would. To correct a field, retype it with
  `type <ref> <text> --replace` (select all, then type); careful retyping slips less, but can still slip.
- `wait` only when the persona would wait (a spinner, a slow page).

## Finish

- success: you saw the task actually completed (a confirmation, the changed setting…), or reached the end
  the task names (such as the payment step).
- gave_up: the persona would stop here — confusion, distrust, a surprise fee, patience gone.
- stuck: there is no way forward for this persona.

Never create an account, type a password or pay. At the end the task names, `note` whether the persona
would go on, and why, before you end. Only if you were told the app is a test app (such as `labrats demo`),
go ahead as the persona would, with made-up details: an email at example.com, the test card
4111 1111 1111 1111. A CAPTCHA or bot check is not yours to solve: note it, end with stuck.

```sh
npx labrats end <session> --outcome gave_up --reason "It only says 'Invalid input' and I don't know which box is wrong."
```

Reply to whoever sent you with the outcome, the main obstacle and one sentence in the persona's voice.
