import type { Box } from "../constraints.ts";
import { listSessions, readRun, readTrace, type FindingKind, type Outcome, type RunMeta, type SessionMeta, type Severity, type TraceEvent } from "../trace.ts";

export interface Frame {
  step: number;
  /** Screenshot path relative to the session directory. */
  shot?: string;
  url: string;
  action?: string;
  args?: string[];
  thought?: string;
  result?: string;
  message?: string;
  box?: Box;
  targetName?: string;
  targetRole?: string;
}

export interface RatSummary {
  meta: SessionMeta;
  outcome: Outcome | "in_progress";
  reason: string;
  steps: number;
  durationMs: number;
  frames: Frame[];
  quotes: string[];
  lastUrl: string;
  findings: number;
}

export interface IssueExample {
  sessionId: string;
  persona: string;
  emoji: string;
  message: string;
  url: string;
  shot?: string;
  box?: Box;
  viewport: { width: number; height: number };
}

export interface Issue {
  id: string;
  kind: FindingKind | "gave-up-here" | "failed-action";
  severity: Severity;
  title: string;
  detail: string;
  suggestion: string;
  rats: { id: string; emoji: string; name: string }[];
  count: number;
  urls: string[];
  targets: string[];
  examples: IssueExample[];
  /** What individual rats reported, when it adds something to `detail`. */
  voices: { emoji: string; persona: string; message: string }[];
  score: number;
}

export interface Quote {
  text: string;
  sessionId: string;
  emoji: string;
  name: string;
  step: number;
  bad: boolean;
}

export interface ReportModel {
  run: RunMeta;
  rats: RatSummary[];
  issues: Issue[];
  quotes: Quote[];
  tasks: { task: string; total: number; success: number; gaveUp: number; stuck: number; other: number }[];
  totals: { rats: number; success: number; gaveUp: number; stuck: number; other: number };
  /** The same persona on the same task more than once: how often did it make it? */
  consistency: { persona: string; name: string; emoji: string; task: string; runs: number; success: number; outcomes: string[] }[];
}

const SEVERITY_WEIGHT: Record<Severity, number> = { high: 3, medium: 2, low: 1 };

const SUGGESTIONS: Record<Issue["kind"], string> = {
  "unlabeled-control":
    "Give the control a label that says what it does: visible text, or an aria-label such as aria-label=\"Cart, 2 items\". Icons and counters alone are not labels.",
  "not-a-control":
    "Use a real <button> (or <a href> for navigation) instead of a clickable <div>/<span>. Native elements are focusable and work with Enter/Space and screen readers for free.",
  "not-focusable": "Make it reachable by keyboard: use a native control, or add tabindex=\"0\" plus Enter/Space handling.",
  "focus-invisible":
    "Do not remove focus outlines. Style :focus-visible with a clear indicator (for example outline: 3px solid; outline-offset: 2px).",
  "keyboard-trap": "Make sure Tab can always leave the component. Dialogs should close on Escape and return focus to what opened them.",
  "small-target": "Make click and tap targets at least 24×24 CSS px (WCAG 2.5.8); 44×44 is better on touch screens. Add padding rather than shrinking icons.",
  "blocked-by-overlay": "Something covers the control. Make overlays easy to dismiss (a large close button, Escape, clicking outside) and never cover the primary action.",
  "slow-load": "Cut render-blocking JavaScript and CSS, lazy-load heavy assets and show useful content early. Test with network throttling.",
  "console-error": "Fix the JavaScript error; users never see the console, they only see that something did not work.",
  "low-contrast":
    "Darken the text or lighten its background until it reaches 4.5:1 (3:1 for large text). Placeholders count too, and light grey on white rarely passes.",
  "page-error": "An uncaught exception broke part of the page. Fix it and add error handling around the failing code.",
  "dead-end": "Rats reached this page and could not continue.",
  "gave-up-here": "Rats abandoned the task on this page. Read their last thoughts: the cause is usually wording, a hidden next step, or a surprise (fee, error, popup).",
  "failed-action": "Repeated failed attempts on the same element: it does not do what it looks like it does, or it is too hard to hit.",
};

const FRUSTRATION =
  /\?|\b(can't|cannot|couldn't|confus\w*|where|hmm+|annoy\w*|give up|gave up|stuck|not sure|why|unclear|lost|frustrat\w*|weird|strange|no idea|nothing happen\w*|what is|what does|ugh|surprise\w*|sneaky|worried|scared|afraid)\b|don't (know|understand|see|get)/i;

function pathOf(url: string): string {
  try {
    const u = new URL(url);
    return `${u.pathname}${u.hash}` || "/";
  } catch {
    return url;
  }
}

function summarise(meta: SessionMeta, trace: TraceEvent[]): RatSummary {
  const frames: Frame[] = [];
  const quotes: string[] = [];
  let lastObserve: Extract<TraceEvent, { type: "observe" }> | undefined;
  let end: Extract<TraceEvent, { type: "end" }> | undefined;
  let lastT = 0;
  let findings = 0;
  for (const e of trace) {
    lastT = Math.max(lastT, e.t);
    if (e.type === "observe") lastObserve = e;
    else if (e.type === "act") {
      frames.push({
        step: e.step,
        shot: e.shot,
        url: e.urlBefore,
        action: e.action,
        args: e.args,
        thought: e.thought || undefined,
        result: e.result,
        message: e.message,
        box: e.target?.box,
        targetName: e.target?.name,
        targetRole: e.target?.role,
      });
      if (e.thought) quotes.push(e.thought);
    } else if (e.type === "note" && !e.thought.startsWith("[labrats]")) quotes.push(e.thought);
    else if (e.type === "finding") findings++;
    else if (e.type === "end") end = e;
  }
  if (lastObserve) {
    frames.push({ step: lastObserve.step, shot: lastObserve.shot, url: lastObserve.url });
  }
  return {
    meta,
    outcome: end?.outcome ?? meta.outcome ?? "in_progress",
    reason: end?.reason ?? meta.reason ?? "",
    steps: meta.steps,
    durationMs: meta.personaMs ?? lastT,
    frames,
    quotes,
    lastUrl: lastObserve?.url ?? meta.url,
    findings,
  };
}

function normalise(s: string): string {
  return s.toLowerCase().replace(/\d+(\.\d+)?/g, "#").replace(/\s+/g, " ").trim();
}

export function buildModel(runId: string, state: string): ReportModel {
  const run = readRun(runId, state);
  const metas = listSessions(runId, state);
  const rats: RatSummary[] = [];
  const issues = new Map<string, Issue>();
  const quotes: Quote[] = [];

  const add = (
    key: string,
    base: Omit<Issue, "rats" | "count" | "urls" | "targets" | "examples" | "voices" | "score" | "suggestion"> & { suggestion?: string },
    meta: SessionMeta,
    example: Omit<IssueExample, "sessionId" | "persona" | "emoji" | "viewport">,
    target?: string,
  ) => {
    let issue = issues.get(key);
    if (!issue) {
      issue = {
        ...base,
        suggestion: base.suggestion ?? SUGGESTIONS[base.kind],
        rats: [],
        count: 0,
        urls: [],
        targets: [],
        examples: [],
        voices: [],
        score: 0,
      };
      issues.set(key, issue);
    }
    issue.count++;
    if (SEVERITY_WEIGHT[base.severity] > SEVERITY_WEIGHT[issue.severity]) {
      issue.severity = base.severity;
      issue.detail = base.detail;
    }
    if (!issue.rats.some((r) => r.id === meta.persona)) issue.rats.push({ id: meta.persona, emoji: meta.emoji, name: meta.personaName });
    const path = pathOf(example.url);
    if (!issue.urls.includes(path)) issue.urls.push(path);
    if (target && !issue.targets.includes(target)) issue.targets.push(target);
    if (issue.examples.length < 4 && !issue.examples.some((e) => e.sessionId === meta.id)) {
      issue.examples.push({ ...example, sessionId: meta.id, persona: meta.personaName, emoji: meta.emoji, viewport: meta.viewport });
    }
  };

  for (const meta of metas) {
    const trace = readTrace(runId, meta.id, state);
    const rat = summarise(meta, trace);
    rats.push(rat);

    const failedOn = new Map<string, number>();
    for (const e of trace) {
      if (e.type === "finding") {
        const target = e.target?.name ?? "";
        const groupBy =
          e.kind === "focus-invisible" || e.kind === "slow-load" || e.kind === "low-contrast"
            ? e.kind
            : // Unnamed targets group by message, minus the per-persona aside ("(the screen reader only says …)").
              `${e.kind}|${normalise(target || e.message.replace(/\s*\([^)]*\)\s*\.?$/, "").replace(/[.\s]+$/, ""))}`;
        add(
          groupBy,
          {
            id: "",
            kind: e.kind,
            severity: e.severity,
            title: titleFor(e.kind, target, e.message),
            detail: e.message,
          },
          meta,
          { message: e.message, url: e.url, shot: e.shot, box: e.target?.box },
          target || undefined,
        );
      } else if (e.type === "act" && (e.result === "error" || e.result === "missed" || e.result === "blocked")) {
        const target = e.target?.name ?? e.args.join(" ");
        const k = `${e.action}|${target}`;
        failedOn.set(k, (failedOn.get(k) ?? 0) + 1);
        if ((failedOn.get(k) ?? 0) === 2) {
          add(
            `failed-action|${normalise(target)}`,
            {
              id: "",
              kind: "failed-action",
              severity: "medium",
              title: `Repeated failed attempts on "${target}"`,
              detail: e.message ?? `${e.action} failed`,
            },
            meta,
            { message: `${e.action} failed twice: ${e.message ?? ""}`, url: e.urlBefore, shot: e.shot, box: e.target?.box },
            target,
          );
        }
      }
    }

    if (rat.outcome === "gave_up" || rat.outcome === "stuck") {
      const path = pathOf(rat.lastUrl);
      const lastShot = [...rat.frames].reverse().find((f) => f.shot)?.shot;
      add(
        `gave-up-here|${path}`,
        {
          id: "",
          kind: "gave-up-here",
          severity: "high",
          title: `Rats gave up on ${path}`,
          detail: rat.reason,
        },
        meta,
        { message: rat.reason || rat.outcome, url: rat.lastUrl, shot: lastShot },
      );
    }

    const seen = new Set<string>();
    const pick = (text: string, step: number, bad: boolean) => {
      const t = text.trim();
      if (!t || seen.has(t)) return;
      seen.add(t);
      quotes.push({ text: t, sessionId: meta.id, emoji: meta.emoji, name: meta.personaName, step, bad });
    };
    for (const f of rat.frames) {
      if (f.thought && (f.result !== "ok" || FRUSTRATION.test(f.thought))) pick(f.thought, f.step, f.result !== "ok");
    }
    if (rat.reason && rat.outcome !== "in_progress") pick(rat.reason, rat.steps, rat.outcome !== "success");
  }

  const core = (m: string) => m.replace(/\s*\([^)]*\)\s*\.?$/, "").replace(/[.\s]+$/, "").toLowerCase();
  const issueList = [...issues.values()];
  for (const i of issueList) {
    const seenVoices = new Set([core(i.detail)]);
    for (const e of i.examples) {
      const k = core(e.message);
      if (seenVoices.has(k)) continue;
      seenVoices.add(k);
      i.voices.push({ emoji: e.emoji, persona: e.persona, message: e.message });
    }
    i.score = SEVERITY_WEIGHT[i.severity] * (1 + i.rats.length) + Math.min(i.count, 5) * 0.1;
  }
  issueList.sort((a, b) => b.score - a.score);
  issueList.forEach((i, n) => {
    i.id = `L${String(n + 1).padStart(2, "0")}`;
  });

  const byTask = new Map<string, ReportModel["tasks"][number]>();
  const totals = { rats: rats.length, success: 0, gaveUp: 0, stuck: 0, other: 0 };
  for (const r of rats) {
    let t = byTask.get(r.meta.task);
    if (!t) {
      t = { task: r.meta.task, total: 0, success: 0, gaveUp: 0, stuck: 0, other: 0 };
      byTask.set(r.meta.task, t);
    }
    t.total++;
    const bucket = r.outcome === "success" ? "success" : r.outcome === "gave_up" ? "gaveUp" : r.outcome === "stuck" ? "stuck" : "other";
    t[bucket]++;
    totals[bucket]++;
  }

  // Keep at most 3 quotes per rat, bad ones first, so one chatty rat does not fill the wall.
  const perRat = new Map<string, number>();
  const wall = quotes
    .sort((a, b) => Number(b.bad) - Number(a.bad))
    .filter((q) => {
      const n = perRat.get(q.sessionId) ?? 0;
      perRat.set(q.sessionId, n + 1);
      return n < 3;
    });

  const groups = new Map<string, ReportModel["consistency"][number]>();
  for (const r of rats) {
    const key = `${r.meta.persona}|${r.meta.task}`;
    let g = groups.get(key);
    if (!g) {
      g = { persona: r.meta.persona, name: r.meta.personaName, emoji: r.meta.emoji, task: r.meta.task, runs: 0, success: 0, outcomes: [] };
      groups.set(key, g);
    }
    g.runs++;
    if (r.outcome === "success") g.success++;
    g.outcomes.push(r.outcome);
  }
  const consistency = [...groups.values()].filter((g) => g.runs > 1);

  return { run, rats, issues: issueList, quotes: wall, tasks: [...byTask.values()], totals, consistency };
}

function titleFor(kind: FindingKind, target: string, message: string): string {
  // Unnamed: use the kind of control the message names ("A checkbox has no text…"), else "A control".
  const t = target ? `"${target}"` : (/^An? [a-z]+\b/.exec(message)?.[0] ?? "A control");
  switch (kind) {
    case "unlabeled-control":
      return `${t} has no meaningful label`;
    case "not-a-control":
      return target ? `${t} is not a real button` : "Clickable elements that are not real buttons";
    case "not-focusable":
      return `${t} cannot be reached with the keyboard`;
    case "focus-invisible":
      return "Keyboard focus is invisible";
    case "keyboard-trap":
      return "Keyboard trap";
    case "small-target":
      return `${t} is too small to hit`;
    case "blocked-by-overlay":
      return `${t} is covered by something else`;
    case "slow-load":
      return "Pages are slow on a weak connection";
    case "low-contrast":
      return "Text with too little contrast";
    case "console-error":
      return `Console error: ${message.slice(0, 80)}`;
    case "page-error":
      return `Page crashed: ${message.slice(0, 80)}`;
    default:
      return message.slice(0, 100);
  }
}
