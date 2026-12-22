import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { extname, join, relative } from "node:path";
import { runDir } from "../paths.ts";
import { describeCheck } from "../trace.ts";
import { formatDuration } from "../util.ts";
import { renderReplays } from "./frames.ts";
import { buildModel, pathOf, type Issue, type RatSummary, type ReportModel } from "./model.ts";
import { LOGO_SVG } from "./logo.ts";

export interface ReportResult {
  html: string;
  /** Self-contained HTML with images inlined, when asked for. */
  single?: string;
  markdown: string;
  json: string;
  gifs: string[];
  warnings: string[];
  summary: string;
}

const OUTCOME_LABEL: Record<RatSummary["outcome"], string> = {
  success: "✅ made it",
  gave_up: "🏳️ gave up",
  stuck: "🪤 got stuck",
  error: "💥 error",
  abandoned: "⏹ abandoned",
  in_progress: "⏳ still running",
};

/** Where labrats' success check and the rat disagree. */
function checkNote(r: RatSummary, run: ReportModel["run"]): string {
  if (r.meta.claimed) return "thought it had made it";
  if (run.success && r.outcome === "success" && r.meta.verified === undefined) return "by its own word: the check is for another task";
  return r.meta.verified && r.outcome !== "success" ? "the task was done, but it did not notice" : "";
}

/** What "made it" rests on in this run. */
function madeItMeans(m: ReportModel): string {
  return m.run.success ? `"Made it" is checked by labrats: ${describeCheck(m.run.success)}.` : "\"Made it\" is the rats' own word: the run had no success check.";
}

const SEVERITY_ICON = { high: "🔴", medium: "🟠", low: "🟡" } as const;

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

function headline(m: ReportModel): string {
  const t = m.totals;
  const parts = [`${t.rats} rat${t.rats === 1 ? "" : "s"}`, `${t.success} made it`];
  if (t.gaveUp) parts.push(`${t.gaveUp} gave up`);
  if (t.stuck) parts.push(`${t.stuck} got stuck`);
  if (t.other) parts.push(`${t.other} other`);
  return parts.join(" · ");
}

/** Text for a Markdown table cell: backslashes and pipes escaped, on one line. */
export function mdCell(s: string): string {
  return s.replace(/\\/g, "\\\\").replace(/\|/g, "\\|").replace(/\s*[\r\n]+\s*/g, " ");
}

export function renderMarkdown(m: ReportModel): string {
  const lines: string[] = [];
  lines.push(`# 🐀 labrats report — ${m.run.id}`, "");
  lines.push(`**${headline(m)}** on ${m.run.url}`, "");
  for (const t of m.tasks) lines.push(`- Task: _${t.task}_ — ${t.success}/${t.total} succeeded`);
  lines.push("", madeItMeans(m), "", "| Rat | Outcome | Actions | Time | Last words |", "|---|---|---|---|---|");
  for (const r of m.rats) {
    const last = r.reason || r.quotes.at(-1) || "";
    const note = checkNote(r, m.run);
    lines.push(`| ${r.meta.emoji} ${r.meta.personaName} | ${OUTCOME_LABEL[r.outcome]}${note ? ` (${note})` : ""} | ${r.steps} | ${formatDuration(r.durationMs)} | ${mdCell(last.slice(0, 140))} |`);
  }
  if (m.consistency.length) {
    lines.push("", "## Consistency", "", "The same rat on the same task, run more than once:", "");
    for (const c of m.consistency) {
      const verdict = c.success === c.runs ? "always made it" : c.success === 0 ? "never made it" : "mixed: look closer";
      lines.push(`- ${c.emoji} ${c.name}: ${c.success}/${c.runs} made it (${verdict}) — _${c.task}_`);
    }
  }
  if (m.struggles.length) {
    lines.push("", "## Where rats struggled", "", "Pages where rats scrolled a lot, hit things that did not work, sounded puzzled or made it unsure, including rats that made it.", "");
    for (const st of m.struggles.slice(0, 5)) {
      lines.push(`### ${st.path}`, "", "| Rat | Outcome | Actions | Scrolls | Did not work | Time here | Signs |", "|---|---|---|---|---|---|---|");
      for (const r of st.rats) {
        lines.push(`| ${r.emoji} ${r.name} | ${OUTCOME_LABEL[r.outcome]} | ${r.actions} | ${r.scrolls} | ${r.failed} | ${formatDuration(r.ms)} | ${mdCell(r.signs.join(", "))} |`);
      }
      for (const q of st.quotes.slice(0, 2)) lines.push("", `> ${q.emoji} “${q.text.replace(/\s+/g, " ")}”`);
      lines.push("");
    }
  }
  lines.push("", "## Top issues", "");
  if (m.issues.length === 0) lines.push("No issues found. Either the app is great or the rats were not trying hard enough.");
  for (const i of m.issues.slice(0, 15)) {
    lines.push(`### ${SEVERITY_ICON[i.severity]} ${i.id} · ${i.title}`);
    lines.push(`Affected: ${i.rats.map((r) => `${r.emoji} ${r.name}`).join(", ")} · seen ${i.count}× on ${i.urls.join(", ")}`, "");
    lines.push(i.detail);
    if (i.voices.length) lines.push("", ...i.voices.slice(0, 3).map((v) => `- ${v.emoji} ${v.persona}: ${v.message}`));
    lines.push("", `**Fix:** ${i.suggestion}`, "");
  }
  if (m.quotes.length) {
    lines.push("## What they said", "");
    for (const q of m.quotes.slice(0, 12)) lines.push(`> “${q.text}” — ${q.emoji} ${q.name}, step ${q.step}`, "");
  }
  lines.push(
    "---",
    "_labrats is a first-pass filter: AI rats find real barriers fast, but they are not your users. Confirm important findings with people._",
  );
  return `${lines.join("\n")}\n`;
}

function shotSrc(runPath: string, reportDir: string, sessionId: string, shot?: string): string | undefined {
  if (!shot) return undefined;
  return relative(reportDir, join(runPath, "sessions", sessionId, shot)).split("\\").join("/");
}

const OUTCOME_TEXT: Record<RatSummary["outcome"], string> = {
  success: "Made it",
  gave_up: "Gave up",
  stuck: "Got stuck",
  error: "Error",
  abandoned: "Abandoned",
  in_progress: "Still running",
};

const SEVERITIES = ["high", "medium", "low"] as const;

/** Issues open when the page loads; the rest are one click away. */
const OPEN_ISSUES = 3;

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

function badge(outcome: RatSummary["outcome"], text = OUTCOME_TEXT[outcome]): string {
  return `<span class="badge o-${outcome}">${esc(text)}</span>`;
}

/** Only http(s) targets become links: the run URL comes from the command line. */
function link(url: string): string {
  return /^https?:\/\//i.test(url) ? `<a href="${esc(url)}" rel="noopener noreferrer">${esc(url)}</a>` : esc(url);
}

type Box = { x: number; y: number; width: number; height: number };

/**
 * A screenshot that opens larger on click, with the target marked. Its box takes the viewport's
 * aspect ratio (--w, --h), so the mark lines up and a tall phone screenshot stays short.
 */
function shot(src: string, vp: { width: number; height: number }, label: string, box?: Box, tone = "bad"): string {
  const pct = (n: number, d: number, min = 0) => Math.max((n / d) * 100, min).toFixed(2);
  const mark = box
    ? `<span class="mark ${tone}" style="left:${pct(box.x, vp.width)}%;top:${pct(box.y, vp.height)}%;width:${pct(box.width, vp.width, 1.5)}%;height:${pct(box.height, vp.height, 1.5)}%"></span>`
    : "";
  return `<button type="button" class="shot zoom" style="--w:${vp.width};--h:${vp.height}" data-caption="${esc(label)}" aria-label="Enlarge screenshot: ${esc(label)}"><img loading="lazy" src="${esc(src)}" alt="">${mark}</button>`;
}

function issueCard(i: Issue, runPath: string, reportDir: string, open: boolean): string {
  const ex = i.examples.find((e) => e.shot) ?? i.examples[0];
  const src = ex ? shotSrc(runPath, reportDir, ex.sessionId, ex.shot) : undefined;
  const pages = i.urls
    .slice(0, 6)
    .map((u) => `<code title="${esc(u)}">${esc(u)}</code>`)
    .join(" ");
  const more = i.urls.length > 6 ? ` <span title="${esc(i.urls.slice(6).join("\n"))}">+${i.urls.length - 6} more</span>` : "";
  const voices = i.voices
    .slice(0, 3)
    .map((v) => `<li><span class="face" title="${esc(v.persona)}">${v.emoji}</span><q>${esc(v.message)}</q></li>`)
    .join("");
  const where = ex ? pathOf(ex.url) : "";
  const example =
    src && ex
      ? `<figure class="ex">${shot(src, ex.viewport, `${ex.persona} on ${where}`, ex.box)}<figcaption>${ex.emoji} ${esc(ex.persona)} on <code>${esc(where)}</code></figcaption></figure>`
      : "";
  const faces = i.rats.map((r) => `<span title="${esc(r.name)}">${r.emoji}</span>`).join("");
  return `<details class="issue s-${i.severity}" id="issue-${esc(i.id)}"${open ? " open" : ""}>
  <summary><span class="sev s-${i.severity}">${i.severity}</span><span class="iid">${esc(i.id)}</span><span class="ititle">${esc(i.title)}</span><span class="imeta"><span class="faces">${faces}</span>${plural(i.rats.length, "rat")} · ${i.count}×</span></summary>
  <div class="issue-body">
    <div class="issue-text">
      <p>${esc(i.detail)}</p>
      ${voices ? `<ul class="voices">${voices}</ul>` : ""}
      <div class="fix"><b>How to fix</b>${esc(i.suggestion)}</div>
      ${pages ? `<p class="where"><span>Seen on</span> ${pages}${more}</p>` : ""}
    </div>
    ${example}
  </div>
</details>`;
}

function stepItem(r: RatSummary, f: RatSummary["frames"][number], runPath: string, reportDir: string): string {
  const src = shotSrc(runPath, reportDir, r.meta.id, f.shot);
  const tone = f.result === "ok" ? "ok" : "bad";
  const what = [f.action, ...(f.args ?? [])].join(" ");
  return `<li class="step ${tone}${src ? "" : " noshot"}" id="step-${esc(r.meta.id)}-${f.step}">
  ${src ? shot(src, r.meta.viewport, `${r.meta.personaName}, step ${f.step}: ${what}`, f.box, tone) : ""}
  <div class="step-text">
    <p class="step-line"><span class="step-n">${f.step}</span><code>${esc(what)}</code>${f.targetName ? `<span class="target">→ “${esc(f.targetName)}”</span>` : ""}${f.result ? `<span class="res ${tone}">${esc(f.result)}</span>` : ""}</p>
    ${f.thought ? `<blockquote>${esc(f.thought)}</blockquote>` : ""}
    ${f.message ? `<p class="msg">${esc(f.message)}</p>` : ""}
  </div>
</li>`;
}

function ratCard(r: RatSummary, run: ReportModel["run"], runPath: string, reportDir: string, gif?: string): string {
  const acted = r.frames.filter((f) => f.action);
  const last = [...r.frames].reverse().find((f) => f.shot);
  const lastSrc = last ? shotSrc(runPath, reportDir, r.meta.id, last.shot) : undefined;
  const name = r.meta.personaName;
  const cover = gif
    ? `<button type="button" class="cover gif zoom" data-caption="Replay of ${esc(name)}" aria-label="Enlarge the replay of ${esc(name)}"><img loading="lazy" src="${esc(gif)}" alt=""></button>`
    : lastSrc && last
      ? `<div class="cover">${shot(lastSrc, r.meta.viewport, `${name}, last screen`, last.box)}</div>`
      : `<div class="cover blind">🦯 Navigated by ear: no screen to show</div>`;
  const facts = [
    plural(r.steps, "action"),
    formatDuration(r.durationMs),
    r.meta.input,
    ...(r.meta.vision === "screen-reader" ? ["screen reader"] : []),
    plural(r.findings, "finding"),
    ...(checkNote(r, run) ? [checkNote(r, run)] : []),
  ];
  const steps = acted.length
    ? `<details class="steps-box"><summary>Step by step <span class="muted">(${acted.length})</span></summary><ol class="steps${acted.every((f) => !f.shot) ? " noshots" : ""}">${acted.map((f) => stepItem(r, f, runPath, reportDir)).join("\n")}</ol></details>`
    : "";
  return `<article class="rat o-${r.outcome}" id="rat-${esc(r.meta.id)}">
  <div class="rat-head">
    ${cover}
    <div class="rat-info">
      <div class="rat-title"><span class="face big">${r.meta.emoji}</span><h3>${esc(name)}</h3>${badge(r.outcome)}</div>
      <ul class="facts">${facts.map((f) => `<li>${esc(f)}</li>`).join("")}</ul>
      ${r.reason ? `<blockquote class="last">${esc(r.reason)}</blockquote>` : ""}
      ${r.lastUrl ? `<p class="small muted">Ended on <code>${esc(pathOf(r.lastUrl))}</code></p>` : ""}
    </div>
  </div>
  ${steps}
</article>`;
}

/** Pages where rats struggled, with each rat's numbers: friction shows here even when they made it. */
function struggleSection(m: ReportModel): string {
  if (!m.struggles.length) return "";
  const cols = ["Rat", "Outcome", "Actions", "Scrolls", "Did not work", "Time here", "Signs"];
  const head = cols.map((c, k) => `<th scope="col"${k >= 2 && k <= 5 ? ' class="num"' : ""}>${c}</th>`).join("");
  const blocks = m.struggles
    .slice(0, 5)
    .map((st, n) => {
      const rows = st.rats
        .map(
          (r) =>
            `<tr><th scope="row"><a href="#rat-${esc(r.sessionId)}">${r.emoji} ${esc(r.name)}</a></th><td data-label="Outcome">${badge(r.outcome)}</td><td class="num" data-label="Actions">${r.actions}</td><td class="num" data-label="Scrolls">${r.scrolls}</td><td class="num${r.failed ? " hot" : ""}" data-label="Did not work">${r.failed}</td><td class="num" data-label="Time here">${esc(formatDuration(r.ms))}</td><td data-label="Signs">${esc(r.signs.join(", "))}</td></tr>`,
        )
        .join("");
      const said = st.quotes
        .slice(0, 2)
        .map((q) => `<li><span class="face" title="${esc(q.name)}">${q.emoji}</span><q>${esc(q.text)}</q></li>`)
        .join("");
      return `<article class="struggle">
  <header class="struggle-head"><code id="struggle-${n}">${esc(st.path)}</code><span class="muted">${st.rats.length} of ${plural(st.visitors, "rat")} had a hard time here${st.unsure ? ` · ${st.unsure} made it unsure` : ""}</span></header>
  <div class="tbl" role="region" aria-labelledby="struggle-${n}" tabindex="0"><table>
    <colgroup><col class="c-rat"><col class="c-out"><col class="c-n"><col class="c-n"><col class="c-n2"><col class="c-n2"><col></colgroup>
    <thead><tr>${head}</tr></thead>
    <tbody>${rows}</tbody>
  </table></div>
  ${said ? `<ul class="voices">${said}</ul>` : ""}
</article>`;
    })
    .join("\n");
  return `<section id="struggles">
<div class="sec-head"><h2>Where rats struggled</h2><p>Pages where rats scrolled a lot, hit things that did not work, sounded puzzled or made it without being sure. A rat that made it can still have had a hard time.</p></div>
${blocks}
</section>`;
}

const CSS = `
:root{color-scheme:light dark;
--bg:light-dark(#f6f5f1,#131312);--card:light-dark(#fff,#1d1d1b);--sunk:light-dark(#eeece5,#272724);--ink:light-dark(#1c1c1a,#f0efe9);
--muted:light-dark(#5e5d57,#a8a79f);--line:light-dark(#e3e0d7,#35342f);--accent:light-dark(#4f3fd0,#aaa0f8);
--ok:light-dark(#15803d,#4ade80);--bad:light-dark(#c2410c,#fb923c);--stuck:light-dark(#7e22ce,#c084fc);--other:light-dark(#57534e,#a8a29e);
--high:light-dark(#b91c1c,#f87171);--medium:light-dark(#b45309,#fbbf24);--low:light-dark(#a16207,#facc15)}
*{box-sizing:border-box}
html{scroll-padding-top:72px}
body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.55 ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;-webkit-text-size-adjust:100%}
a{color:var(--accent)}
code{font:12.5px/1.4 ui-monospace,SFMono-Regular,Consolas,monospace;background:var(--sunk);padding:1px 5px;border-radius:5px}
q{quotes:"“" "”"}
.wrap{max-width:1160px;margin:0 auto;padding:0 20px}
.muted{color:var(--muted)}.small{font-size:13px}
.sr-only{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
.face{font-size:16px;line-height:1}.face.big{font-size:28px}
.top{position:sticky;top:0;z-index:10;background:color-mix(in srgb,var(--bg) 88%,transparent);backdrop-filter:blur(8px);border-bottom:1px solid var(--line)}
.top .wrap{display:flex;align-items:center;gap:16px;height:56px}
.brand{display:flex;align-items:center;gap:8px;font-weight:700;font-size:16px;color:var(--ink);text-decoration:none;flex:none}
.top nav{display:flex;gap:2px;overflow-x:auto;scrollbar-width:none;margin-left:auto}
.top nav a{color:var(--muted);text-decoration:none;padding:6px 10px;border-radius:8px;white-space:nowrap;font-size:14px}
.top nav a:hover{background:var(--sunk);color:var(--ink)}
.top nav b{color:var(--ink);font-weight:600;margin-left:3px;font-variant-numeric:tabular-nums}
@media (max-width:640px){.brand span{display:none}}
main>section{margin-top:52px}
.sec-head{margin-bottom:14px}.sec-head h2{font-size:23px;letter-spacing:-.01em;margin:0}.sec-head p{margin:4px 0 0;color:var(--muted);font-size:14px;max-width:75ch}
.hero{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,440px);gap:32px;align-items:start}
main>.hero{margin-top:32px}
.hero.solo{grid-template-columns:minmax(0,1fr)}
@media (max-width:920px){.hero{grid-template-columns:minmax(0,1fr)}}
.eyebrow{margin:0;color:var(--muted);font-size:13.5px}
h1{font-size:clamp(30px,4.4vw,46px);line-height:1.06;letter-spacing:-.025em;margin:8px 0 6px}
.target{margin:0;color:var(--muted);overflow-wrap:anywhere}
.stats{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px;margin:22px 0 0}
@media (max-width:560px){.stats{grid-template-columns:repeat(2,minmax(0,1fr))}}
.stat{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:12px 14px}
.stat dt{font-size:13px;color:var(--muted)}
.stat dd{margin:2px 0 0;font-size:30px;font-weight:700;line-height:1.1;font-variant-numeric:tabular-nums}
.stat dd small{font-size:16px;color:var(--muted);font-weight:600}
.stat.st-ok dd{color:var(--ok)}.stat.st-bad dd{color:var(--bad)}.stat.st-stuck dd{color:var(--stuck)}.stat dd.zero{color:var(--muted)}
.stat dd.sub{margin-top:4px;font-size:12px;font-weight:400;line-height:1.4;color:var(--muted)}
.task{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:14px 16px;margin-top:10px}
.label{font-size:11.5px;font-weight:700;letter-spacing:.07em;text-transform:uppercase;color:var(--muted)}
.task>p{margin:2px 0 12px;font-size:15.5px}
.bar{display:flex;gap:3px;height:10px}.seg{border-radius:3px;min-width:6px}
.g-success{background:var(--ok)}.g-gave_up{background:var(--bad)}.g-stuck{background:var(--stuck)}.g-other{background:var(--other)}
.legend{display:flex;flex-wrap:wrap;gap:4px 14px;margin:8px 0 0;font-size:13px}
.legend i{display:inline-block;width:9px;height:9px;border-radius:2px;margin-right:6px}
.replay{margin:0}.replay figcaption{font-size:12.5px;color:var(--muted);margin-top:6px}
.roster{list-style:none;padding:0;margin:20px 0 0;display:flex;flex-wrap:wrap;gap:8px}
.roster a{display:flex;align-items:center;gap:8px;padding:5px 7px 5px 10px;background:var(--card);border:1px solid var(--line);border-radius:999px;color:var(--ink);text-decoration:none;font-size:14px}
.roster a:hover{border-color:var(--muted)}
.consistency{margin-top:18px}.consistency h3{font-size:15px;margin:0}.consistency ul{margin:6px 0 0;padding-left:20px}
.badge{display:inline-flex;align-items:center;gap:6px;font-size:12.5px;font-weight:600;padding:2px 9px 2px 8px;border-radius:999px;background:color-mix(in srgb,var(--c) 13%,transparent);color:var(--c);white-space:nowrap}
.badge::before{content:"";width:7px;height:7px;border-radius:50%;background:currentColor}
.o-success{--c:var(--ok)}.o-gave_up{--c:var(--bad)}.o-stuck{--c:var(--stuck)}.o-error,.o-abandoned,.o-in_progress{--c:var(--other)}.badge.warn{--c:var(--medium)}
.s-high{--s:var(--high)}.s-medium{--s:var(--medium)}.s-low{--s:var(--low)}
.sev{font-size:11px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;padding:2px 8px;border-radius:6px;background:color-mix(in srgb,var(--s) 13%,transparent);color:var(--s)}
.sev-dot{display:inline-block;width:8px;height:8px;border-radius:50%;background:var(--s);margin-right:5px}
.tools{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px;margin-bottom:8px}
.filter{display:flex;flex-wrap:wrap;gap:6px;border:0;margin:0;padding:0;min-width:0}
.filter label{position:relative;display:inline-flex;align-items:center;gap:4px;padding:5px 12px;border:1px solid var(--line);border-radius:999px;background:var(--card);cursor:pointer;font-size:13.5px;user-select:none}
.filter label b{font-weight:600;color:var(--muted);font-variant-numeric:tabular-nums;margin-left:2px}
.filter input{position:absolute;opacity:0;width:1px;height:1px;margin:0}
.filter label:has(input:checked){background:var(--ink);border-color:var(--ink);color:var(--bg)}
.filter label:has(input:checked) b{color:inherit}
.filter label:has(input:focus-visible){outline:2px solid var(--accent);outline-offset:2px}
.issues:has(#f-high:checked) .issue:not(.s-high),.issues:has(#f-medium:checked) .issue:not(.s-medium),.issues:has(#f-low:checked) .issue:not(.s-low){display:none}
.expand{font:inherit;font-size:13.5px;padding:5px 12px;border:1px solid var(--line);border-radius:8px;background:var(--card);color:var(--ink);cursor:pointer}
.expand[aria-expanded="true"] .when-closed,.expand[aria-expanded="false"] .when-open{display:none}
.issue{background:var(--card);border:1px solid var(--line);border-left:4px solid var(--s);border-radius:12px;margin:8px 0}
.issue>summary,.steps-box>summary{display:flex;flex-wrap:wrap;align-items:center;gap:6px 12px;padding:12px 16px;cursor:pointer;list-style:none}
.issue>summary::-webkit-details-marker,.steps-box>summary::-webkit-details-marker{display:none}
.issue>summary::before,.steps-box>summary::before{content:"";flex:none;width:7px;height:7px;border:solid currentColor;border-width:0 2px 2px 0;rotate:-45deg;margin:0 3px 0 1px;opacity:.6}
.issue[open]>summary::before,.steps-box[open]>summary::before{rotate:45deg}
.issue>summary:hover .ititle{text-decoration:underline;text-underline-offset:3px}
.iid{font:12px ui-monospace,monospace;color:var(--muted)}
.ititle{font-weight:600;font-size:15.5px;flex:1 1 260px;min-width:0}
.imeta{display:flex;align-items:center;gap:8px;margin-left:auto;font-size:13px;color:var(--muted);white-space:nowrap}
.faces{letter-spacing:1px;font-size:15px}
.issue-body{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:22px;padding:2px 16px 16px 38px}
.issue-text>p{margin:0 0 10px}
.voices{list-style:none;padding:0;margin:0 0 12px;display:grid;gap:6px}
.voices li{display:flex;gap:8px;align-items:baseline;font-size:14px;color:var(--muted)}.voices q{font-style:italic}
.fix{background:color-mix(in srgb,var(--accent) 7%,var(--card));border:1px solid color-mix(in srgb,var(--accent) 20%,transparent);border-radius:10px;padding:10px 12px;margin:0 0 10px}
.fix b{display:block;font-size:11.5px;letter-spacing:.07em;text-transform:uppercase;color:var(--accent);margin-bottom:2px}
.where{margin:0;font-size:13px;color:var(--muted);display:flex;flex-wrap:wrap;align-items:center;gap:6px}
.where code{max-width:36ch;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ex{margin:0}.ex figcaption{font-size:12.5px;color:var(--muted);margin-top:6px;max-width:340px}
.ex .shot{width:min(340px,calc(320px * var(--w) / var(--h)))}
@media (max-width:760px){.issue-body{grid-template-columns:minmax(0,1fr);padding-left:16px}.ex .shot{width:min(100%,calc(420px * var(--w) / var(--h)))}}
button.zoom{display:block;padding:0;margin:0;font:inherit;color:inherit;background:#111;border:1px solid var(--line);border-radius:10px;overflow:hidden;cursor:zoom-in}
button.zoom:focus-visible{outline:3px solid var(--accent);outline-offset:2px}
.shot{position:relative;aspect-ratio:var(--w)/var(--h)}
.shot img{display:block;width:100%;height:100%;object-fit:cover;object-position:top}
.mark{position:absolute;border:3px solid #ef4444;border-radius:6px;box-shadow:0 0 0 3px rgb(239 68 68 / .3);pointer-events:none}
.mark.ok{border-color:#22c55e;box-shadow:0 0 0 3px rgb(34 197 94 / .3)}
.struggle{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:14px 16px;margin:12px 0}
.struggle-head{display:flex;flex-wrap:wrap;align-items:baseline;gap:6px 12px;margin-bottom:6px}
.struggle-head code{font-size:13.5px;overflow-wrap:anywhere}
.struggle .voices{margin:10px 0 0}
.tbl{overflow-x:auto;container-type:inline-size}
.tbl table{width:100%;border-collapse:collapse;table-layout:fixed;font-size:14px}
.tbl th,.tbl td{text-align:left;padding:8px 10px;border-bottom:1px solid var(--line);vertical-align:top}
.tbl thead th{font-size:11.5px;text-transform:uppercase;letter-spacing:.06em;color:var(--muted);font-weight:600}
.tbl tbody tr:last-child>*{border-bottom:0}
.tbl tbody th{font-weight:500}.tbl tbody th a{color:var(--ink);text-decoration:none}.tbl tbody th a:hover{text-decoration:underline}
.tbl .num{text-align:right;font-variant-numeric:tabular-nums}.tbl td.hot{color:var(--bad);font-weight:700}
col.c-rat{width:24%}col.c-out{width:13%}col.c-n{width:8%}col.c-n2{width:11%}
@container (width < 640px){
.tbl table,.tbl tbody,.tbl tr,.tbl th,.tbl td{display:block}.tbl thead{display:none}
.tbl tr{border:1px solid var(--line);border-radius:10px;padding:8px 12px;margin:8px 0}
.tbl tbody th{border:0;padding:2px 0 6px;font-weight:600}
.tbl td,.tbl td.num{border:0;padding:3px 0;display:flex;justify-content:space-between;gap:16px;text-align:right}
.tbl td::before{content:attr(data-label);color:var(--muted);text-align:left;font-weight:400}}
.quotes{columns:3 280px;column-gap:14px}
.quote{break-inside:avoid;margin:0 0 14px;background:var(--card);border:1px solid var(--line);border-radius:12px;padding:14px 16px}
.quote.bad{border-left:3px solid var(--bad)}
.quote blockquote{margin:0;font-size:15px}
.quote figcaption{margin-top:8px;font-size:13px}.quote figcaption a{color:var(--muted);text-decoration:none}.quote figcaption a:hover{text-decoration:underline}
.rat{background:var(--card);border:1px solid var(--line);border-top:4px solid var(--c);border-radius:14px;margin:16px 0;overflow:hidden}
.rat-head{display:grid;grid-template-columns:auto minmax(0,1fr);gap:22px;padding:16px}
.cover{width:300px}.replay .cover{width:100%}.cover.gif img{display:block;width:100%;height:auto}
.cover .shot{width:min(100%,calc(300px * var(--w) / var(--h)))}
.cover.blind{display:flex;align-items:center;justify-content:center;aspect-ratio:4/3;background:#1c1c1a;color:#d6d3d1;border-radius:10px;font-size:14px;text-align:center;padding:16px}
@media (max-width:760px){.rat-head{grid-template-columns:minmax(0,1fr)}.cover{width:100%}}
.rat-title{display:flex;flex-wrap:wrap;align-items:center;gap:8px 12px}.rat-title h3{margin:0;font-size:20px;letter-spacing:-.01em}
.facts{list-style:none;display:flex;flex-wrap:wrap;gap:6px;padding:0;margin:12px 0}
.facts li{font-size:13px;background:var(--sunk);border-radius:6px;padding:2px 8px}
.last{margin:0 0 10px;font-size:15.5px;border-left:3px solid var(--c);padding:2px 0 2px 12px}
.steps-box>summary{border-top:1px solid var(--line);font-weight:600;color:var(--accent)}
.steps{list-style:none;margin:0;padding:0 16px 6px}
.step{display:grid;grid-template-columns:auto minmax(0,1fr);gap:18px;padding:14px 0;border-top:1px solid var(--line)}
.steps.noshots .step,.step.noshot{grid-template-columns:minmax(0,1fr)}
.step .shot{width:min(180px,calc(220px * var(--w) / var(--h)))}
.step-line{display:flex;flex-wrap:wrap;align-items:center;gap:6px 8px;margin:0;font-size:14px}
.step-n{display:inline-grid;place-items:center;min-width:24px;height:24px;padding:0 6px;border-radius:12px;background:var(--sunk);font-size:12px;font-weight:700;font-variant-numeric:tabular-nums}
.target{color:var(--muted)}
.res{font-size:12px;font-weight:600;border-radius:6px;padding:1px 7px;background:color-mix(in srgb,var(--c) 13%,transparent);color:var(--c)}
.res.ok{--c:var(--ok)}.res.bad{--c:var(--bad)}
.step blockquote{margin:8px 0 0;padding-left:12px;border-left:3px solid var(--line);font-size:14.5px}
.msg{margin:6px 0 0;font-size:13px;color:var(--muted)}.step.bad .msg{color:var(--bad)}
@media (max-width:560px){.step{grid-template-columns:minmax(0,1fr)}.step .shot{width:min(100%,calc(300px * var(--w) / var(--h)))}}
.empty{background:var(--card);border:1px dashed var(--line);border-radius:12px;padding:18px;color:var(--muted)}
.foot{color:var(--muted);font-size:13px;border-top:1px solid var(--line);padding-top:18px;margin-top:56px;margin-bottom:40px}
.viewer{padding:0;border:0;border-radius:12px;background:#111;color:#eee;max-width:96vw;max-height:94vh;overflow:auto}
.viewer:modal{overscroll-behavior:contain}
.viewer::backdrop{background:rgb(0 0 0 / .78);overflow:hidden;overscroll-behavior:contain}
.viewer .shot{width:min(94vw,calc(84vh * var(--w) / var(--h)))}
.viewer .gif img{display:block;max-width:94vw;max-height:84vh;width:auto;height:auto}
.viewer .cap{margin:0;padding:8px 52px 10px 14px;font-size:14px;color:#d6d3d1}
.viewer form{position:absolute;top:8px;right:8px;z-index:1;margin:0}
.viewer .close{width:36px;height:36px;border-radius:50%;border:0;background:rgb(0 0 0 / .65);color:#fff;font-size:22px;line-height:1;cursor:pointer}
.viewer .close:focus-visible{outline:3px solid #aaa0f8;outline-offset:2px}
@media print{:root{color-scheme:light}.top,.tools,.viewer{display:none!important}body{background:#fff}.issue,.struggle,.quote,.step,.stat{break-inside:avoid}}
`;

// Runs in the report page. Copies repeated images in single-file reports, enlarges screenshots,
// opens collapsed parts that a link points into, keeps "Expand all" in step, and prints everything.
const SCRIPT = `
(() => {
  const first = {};
  for (const img of document.querySelectorAll("img[data-img]")) first[img.dataset.img] = img.getAttribute("src");
  for (const img of document.querySelectorAll("img[data-same]")) img.src = first[img.dataset.same];

  const viewer = document.getElementById("viewer");
  const body = viewer.querySelector(".viewer-body");
  const reveal = (hash) => {
    let el = null;
    try { el = document.getElementById(decodeURIComponent(hash)); } catch {}
    for (let d = el && el.closest("details"); d; d = d.parentElement && d.parentElement.closest("details")) d.open = true;
    return el;
  };
  document.addEventListener("click", (e) => {
    const zoom = e.target.closest("button.zoom");
    if (zoom) {
      const big = document.createElement("div");
      big.className = zoom.classList.contains("shot") ? "shot" : "gif";
      big.setAttribute("style", zoom.getAttribute("style") || "");
      big.innerHTML = zoom.innerHTML;
      for (const img of big.querySelectorAll("img")) img.loading = "eager";
      const cap = document.createElement("p");
      cap.className = "cap";
      cap.textContent = zoom.dataset.caption || "";
      body.replaceChildren(big, cap);
      viewer.showModal();
      return;
    }
    const a = e.target.closest('a[href^="#"]');
    if (a) reveal(a.getAttribute("href").slice(1));
  });
  // Light dismiss where <dialog closedby> is missing: a press and release both outside the dialog.
  if (!("closedBy" in HTMLDialogElement.prototype)) {
    const outside = (e) => {
      const r = viewer.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    let pressedOutside = false;
    viewer.addEventListener("pointerdown", (e) => { pressedOutside = outside(e); });
    viewer.addEventListener("pointerup", (e) => { if (pressedOutside && outside(e)) viewer.close(); });
  }
  if (location.hash) reveal(location.hash.slice(1))?.scrollIntoView();
  addEventListener("hashchange", () => reveal(location.hash.slice(1)));

  const expand = document.querySelector(".expand");
  const issues = [...document.querySelectorAll(".issue")];
  const sync = () => expand?.setAttribute("aria-expanded", String(issues.every((d) => d.open)));
  expand?.addEventListener("click", () => {
    const open = expand.getAttribute("aria-expanded") !== "true";
    for (const d of issues) d.open = open;
    sync();
  });
  document.addEventListener("toggle", (e) => { if (e.target.classList?.contains("issue")) sync(); }, true);

  let reopen = [];
  addEventListener("beforeprint", () => {
    reopen = [...document.querySelectorAll("details:not([open])")];
    for (const d of reopen) d.open = true;
  });
  addEventListener("afterprint", () => { for (const d of reopen) d.open = false; });
})();
`;

export function renderHtml(m: ReportModel, runPath: string, reportDir: string, gifs: { grid?: string; perRat: Map<string, string> }): string {
  const t = m.totals;
  const bySev = Object.fromEntries(SEVERITIES.map((s) => [s, m.issues.filter((i) => i.severity === s).length])) as Record<(typeof SEVERITIES)[number], number>;
  const sevs = SEVERITIES.filter((s) => bySev[s] > 0);
  const created = new Date(m.run.createdAt);
  const when = Number.isNaN(created.getTime()) ? m.run.createdAt : created.toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" });
  const verdict = t.rats ? `${t.success} of ${plural(t.rats, "rat")} made it` : "No rats ran";
  const logo = `data:image/svg+xml;base64,${Buffer.from(LOGO_SVG).toString("base64")}`;

  const stat = (cls: string, label: string, n: number, extra = "") =>
    `<div class="stat ${cls}"><dt>${label}</dt><dd${n ? "" : ' class="zero"'}>${n}${extra}</dd></div>`;
  const stats = `<dl class="stats">
  ${stat("st-ok", "Made it", t.success, `<small>/${t.rats}</small>`)}
  ${stat("st-bad", "Gave up", t.gaveUp)}
  ${stat("st-stuck", "Got stuck", t.stuck)}
  <div class="stat"><dt>Issues</dt><dd>${m.issues.length}</dd>${sevs.length ? `<dd class="sub">${sevs.map((s) => `<span class="sev-dot s-${s}"></span>${bySev[s]} ${s}`).join(" · ")}</dd>` : ""}</div>
</dl>`;
  const tasks = m.tasks
    .map((task) => {
      const parts = (
        [
          ["success", task.success, "made it"],
          ["gave_up", task.gaveUp, "gave up"],
          ["stuck", task.stuck, "got stuck"],
          ["other", task.other, "ended otherwise"],
        ] as const
      ).filter(([, n]) => n > 0);
      const said = parts.map(([, n, l]) => `${n} ${l}`).join(", ");
      return `<div class="task"><span class="label">Task</span><p>${esc(task.task)}</p>
  <div class="bar" role="img" aria-label="${esc(`${said}, of ${task.total}`)}">${parts.map(([k, n]) => `<span class="seg g-${k}" style="flex:${n}"></span>`).join("")}</div>
  <p class="legend">${parts.map(([k, n, l]) => `<span><i class="g-${k}"></i>${n} ${l}</span>`).join("")}</p>
</div>`;
    })
    .join("\n");
  const replay = gifs.grid
    ? `<figure class="replay"><button type="button" class="cover gif zoom" data-caption="Every rat, side by side" aria-label="Enlarge the replay of every rat"><img src="${esc(gifs.grid)}" alt=""></button><figcaption>Every rat, side by side. Click to enlarge.</figcaption></figure>`
    : "";
  const roster = `<ul class="roster">${m.rats
    .map((r) => `<li><a href="#rat-${esc(r.meta.id)}"><span class="face">${r.meta.emoji}</span>${esc(r.meta.personaName)} ${badge(r.outcome)}</a></li>`)
    .join("")}</ul>`;
  const consistency = m.consistency.length
    ? `<div class="consistency"><h3>Repeated runs</h3><p class="small muted">The same rat on the same task, run more than once.</p><ul>${m.consistency
        .map(
          (c) =>
            `<li>${c.emoji} ${esc(c.name)}: <strong>${c.success}/${c.runs}</strong> made it${c.success > 0 && c.success < c.runs ? ` ${badge("in_progress", "mixed results, look closer").replace("o-in_progress", "warn")}` : ""} <span class="muted">· ${esc(c.task)}</span></li>`,
        )
        .join("")}</ul></div>`
    : "";

  const filter = m.issues.length
    ? `<div class="tools"><fieldset class="filter"><legend class="sr-only">Show issues</legend><label><input type="radio" name="sev" id="f-all" checked>All <b>${m.issues.length}</b></label>${sevs
        .map((s) => `<label><input type="radio" name="sev" id="f-${s}"><span class="sev-dot s-${s}"></span>${s[0]!.toUpperCase()}${s.slice(1)} <b>${bySev[s]}</b></label>`)
        .join("")}</fieldset><button type="button" class="expand" aria-expanded="${m.issues.length <= OPEN_ISSUES}"><span class="when-closed">Expand all</span><span class="when-open">Collapse all</span></button></div>`
    : "";
  const issues = m.issues.length
    ? m.issues.map((i, k) => issueCard(i, runPath, reportDir, k < OPEN_ISSUES)).join("\n")
    : `<p class="empty">No issues found. Either the app is great or the rats were not trying hard enough.</p>`;
  // A quote links to its step, or to the rat when it was said before the first action.
  const steps = new Set(m.rats.flatMap((r) => r.frames.filter((f) => f.action).map((f) => `${r.meta.id}-${f.step}`)));
  const quotes = m.quotes
    .slice(0, 12)
    .map(
      (q) =>
        `<figure class="quote${q.bad ? " bad" : ""}"><blockquote>${esc(q.text)}</blockquote><figcaption><a href="#${steps.has(`${q.sessionId}-${q.step}`) ? `step-${esc(q.sessionId)}-${q.step}` : `rat-${esc(q.sessionId)}`}">${q.emoji} ${esc(q.name)} · step ${q.step}</a></figcaption></figure>`,
    )
    .join("");
  const nav = [
    `<a href="#summary">Summary</a>`,
    `<a href="#issues">Issues<b>${m.issues.length}</b></a>`,
    m.struggles.length ? `<a href="#struggles">Struggles</a>` : "",
    quotes ? `<a href="#voices">What they said</a>` : "",
    `<a href="#rats">Rats<b>${t.rats}</b></a>`,
  ].join("");

  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark">
<title>labrats · ${esc(verdict)} · ${esc(m.run.id)}</title>
<link rel="icon" type="image/svg+xml" href="${logo}">
<style>${CSS}</style></head>
<body>
<header class="top"><div class="wrap"><a class="brand" href="https://github.com/Taiizor/labrats"><img src="${logo}" width="26" height="26" alt=""><span>labrats</span></a><nav aria-label="Report sections">${nav}</nav></div></header>
<main class="wrap">
<section id="summary" class="hero${replay ? "" : " solo"}">
  <div>
    <p class="eyebrow">Run <code>${esc(m.run.id)}</code> · ${esc(when)}</p>
    <h1>${esc(verdict)}</h1>
    <p class="target">on ${link(m.run.url)}</p>
    ${stats}
    ${tasks}
    <p class="small muted">${esc(madeItMeans(m))}</p>
  </div>
  ${replay}
</section>
<div aria-label="The rats at a glance" role="group">${roster}${consistency}</div>
<section id="issues" class="issues">
<div class="sec-head"><h2>Issues</h2><p>Worst first. Open one to see what happened, what the rats said and how to fix it.</p></div>
${filter}
${issues}
</section>
${struggleSection(m)}
${quotes ? `<section id="voices"><div class="sec-head"><h2>What they said</h2><p>Thoughts the rats had along the way. Click a name to see that step.</p></div><div class="quotes">${quotes}</div></section>` : ""}
<section id="rats">
<div class="sec-head"><h2>The rats</h2><p>Each rat's replay, last words and every step it took.</p></div>
${m.rats.map((r) => ratCard(r, m.run, runPath, reportDir, gifs.perRat.get(r.meta.id))).join("\n")}
</section>
</main>
<footer class="wrap foot">Made with <a href="https://github.com/Taiizor/labrats">labrats</a>. AI rats are a first-pass filter: they find real barriers fast, but they are not your users. Confirm what matters with people.<br>Machine-readable findings: <code>findings.json</code> · summary: <code>report.md</code></footer>
<dialog class="viewer" id="viewer" closedby="any" aria-label="Enlarged image"><form method="dialog"><button class="close" aria-label="Close">×</button></form><div class="viewer-body"></div></dialog>
<script>${SCRIPT}</script>
</body></html>
`;
}

const MIME: Record<string, string> = { ".png": "image/png", ".gif": "image/gif", ".jpg": "image/jpeg", ".webp": "image/webp" };

/** A 1×1 transparent GIF: what a repeated image holds until the page's script copies the first one in. */
const BLANK_GIF = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";

/**
 * Inline every local image as a data URI so the report is one file you can send to anyone. An image
 * used more than once (an issue's screenshot is also a step's) is stored once; the page fills in the rest.
 */
export function inlineImages(html: string, baseDir: string): string {
  const ids = new Map<string, number>();
  return html.replace(/<img\b([^>]*?)\ssrc="([^"]+)"/g, (whole, attrs: string, src: string) => {
    if (/^(data:|https?:)/.test(src)) return whole;
    const file = join(baseDir, src.replace(/&amp;/g, "&"));
    const mime = MIME[extname(file).toLowerCase()];
    if (!mime || !existsSync(file)) return whole;
    const seen = ids.get(file);
    if (seen !== undefined) return `<img${attrs} data-same="${seen}" src="${BLANK_GIF}"`;
    const id = ids.size;
    ids.set(file, id);
    return `<img${attrs} data-img="${id}" src="data:${mime};base64,${readFileSync(file).toString("base64")}"`;
  });
}

export async function buildReport(runId: string, state: string, opts: { gif?: boolean; singleFile?: boolean } = {}): Promise<ReportResult> {
  const model = buildModel(runId, state);
  const runPath = runDir(runId, state);
  const reportDir = join(runPath, "report");
  mkdirSync(reportDir, { recursive: true });

  const warnings: string[] = [];
  let gifs: { grid?: string; perRat: Map<string, string> } = { perRat: new Map() };
  if (opts.gif !== false && model.rats.length > 0) {
    const r = await renderReplays(model, runPath, reportDir);
    gifs = r;
    warnings.push(...r.warnings);
  }

  const json = join(reportDir, "findings.json");
  writeFileSync(
    json,
    `${JSON.stringify(
      {
        run: model.run,
        totals: model.totals,
        tasks: model.tasks,
        struggles: model.struggles,
        rats: model.rats.map((r) => ({
          session: r.meta.id,
          persona: r.meta.persona,
          name: r.meta.personaName,
          emoji: r.meta.emoji,
          task: r.meta.task,
          outcome: r.outcome,
          reason: r.reason,
          steps: r.steps,
          durationMs: r.durationMs,
          lastUrl: r.lastUrl,
          seed: r.meta.seed,
          verified: r.meta.verified,
          claimed: r.meta.claimed,
        })),
        issues: model.issues.map(({ examples, ...i }) => ({
          ...i,
          examples: examples.map((e) => ({ ...e, shot: e.shot ? join("sessions", e.sessionId, e.shot) : undefined })),
        })),
        quotes: model.quotes,
      },
      null,
      2,
    )}\n`,
  );
  const markdown = join(reportDir, "report.md");
  writeFileSync(markdown, renderMarkdown(model));
  const html = join(reportDir, "index.html");
  const page = renderHtml(model, runPath, reportDir, gifs);
  writeFileSync(html, page);
  let single: string | undefined;
  if (opts.singleFile) {
    single = join(reportDir, `labrats-${runId}.html`);
    writeFileSync(single, inlineImages(page, reportDir));
  }

  const allGifs = [...gifs.perRat.values(), ...(gifs.grid ? [gifs.grid] : [])].map((g) => join(reportDir, g)).filter((g) => existsSync(g));
  const top = model.issues
    .slice(0, 5)
    .map((i) => `  ${SEVERITY_ICON[i.severity]} ${i.id} ${i.title} (${i.rats.map((r) => r.emoji).join("")})`)
    .join("\n");
  const summary = [
    `🐀 ${headline(model)}`,
    top ? `Top issues:\n${top}` : "No issues found.",
    `Report: ${html}`,
    ...(single ? [`Single-file report: ${single}`] : []),
    `Summary for agents: ${markdown} · findings: ${json}`,
    ...warnings.map((w) => `note: ${w}`),
  ].join("\n");
  return { html, single, markdown, json, gifs: allGifs, warnings, summary };
}
