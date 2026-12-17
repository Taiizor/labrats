import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { extname, join, relative } from "node:path";
import { runDir } from "../paths.ts";
import { formatDuration } from "../util.ts";
import { renderReplays } from "./frames.ts";
import { buildModel, type Issue, type RatSummary, type ReportModel } from "./model.ts";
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
  lines.push("", "| Rat | Outcome | Actions | Time | Last words |", "|---|---|---|---|---|");
  for (const r of m.rats) {
    const last = r.reason || r.quotes.at(-1) || "";
    lines.push(`| ${r.meta.emoji} ${r.meta.personaName} | ${OUTCOME_LABEL[r.outcome]} | ${r.steps} | ${formatDuration(r.durationMs)} | ${mdCell(last.slice(0, 140))} |`);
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

function marked(src: string, vp: { width: number; height: number }, box?: { x: number; y: number; width: number; height: number }, tone = "bad"): string {
  const mark = box
    ? `<span class="mark ${tone}" style="left:${((box.x / vp.width) * 100).toFixed(2)}%;top:${((box.y / vp.height) * 100).toFixed(2)}%;width:${Math.max((box.width / vp.width) * 100, 1.5).toFixed(2)}%;height:${Math.max((box.height / vp.height) * 100, 1.5).toFixed(2)}%"></span>`
    : "";
  return `<div class="shot"><img loading="lazy" src="${esc(src)}" alt="">${mark}</div>`;
}

function issueCard(i: Issue, runPath: string, reportDir: string): string {
  const ex = i.examples.find((e) => e.shot) ?? i.examples[0];
  const src = ex ? shotSrc(runPath, reportDir, ex.sessionId, ex.shot) : undefined;
  return `<article class="issue sev-${i.severity}">
  <div class="issue-head"><span class="pill ${i.severity}">${i.severity}</span><span class="iid">${i.id}</span><h3>${esc(i.title)}</h3></div>
  <div class="issue-body">
    <div>
      <p class="rats-line">${i.rats.map((r) => `<span title="${esc(r.name)}">${r.emoji}</span>`).join("")} <span class="muted">${i.rats.length} rat${i.rats.length === 1 ? "" : "s"} · seen ${i.count}× · ${esc(i.urls.join(", "))}</span></p>
      <p>${esc(i.detail)}</p>
      ${i.voices.slice(0, 3).map((v) => `<p class="also">${v.emoji} <em>${esc(v.message)}</em></p>`).join("")}
      <p class="fix"><strong>Fix:</strong> ${esc(i.suggestion)}</p>
    </div>
    ${src && ex ? marked(src, ex.viewport, ex.box) : ""}
  </div>
</article>`;
}

function ratCard(r: RatSummary, runPath: string, reportDir: string, gif?: string): string {
  const vp = r.meta.viewport;
  const steps = r.frames
    .filter((f) => f.action)
    .map((f) => {
      const src = shotSrc(runPath, reportDir, r.meta.id, f.shot);
      const tone = f.result === "ok" ? "ok" : "bad";
      return `<li class="step ${tone}">
        ${src ? marked(src, vp, f.box, tone) : `<div class="noshot">${r.meta.vision === "screen-reader" ? "🦯 no screen" : ""}</div>`}
        <div class="step-text">
          <div class="step-n">#${f.step} · <code>${esc([f.action, ...(f.args ?? [])].join(" "))}</code>${f.targetName ? ` → “${esc(f.targetName)}”` : ""} <span class="res ${tone}">${esc(f.result ?? "")}</span></div>
          ${f.thought ? `<blockquote>${esc(f.thought)}</blockquote>` : ""}
          ${f.message ? `<div class="msg">${esc(f.message)}</div>` : ""}
        </div>
      </li>`;
    })
    .join("\n");
  const cover = gif
    ? `<img class="cover" src="${esc(gif)}" alt="Replay of ${esc(r.meta.personaName)}">`
    : (() => {
        const last = [...r.frames].reverse().find((f) => f.shot);
        const src = last ? shotSrc(runPath, reportDir, r.meta.id, last.shot) : undefined;
        return src ? `<img class="cover" src="${esc(src)}" alt="">` : `<div class="cover noshot">🦯 navigated by ear</div>`;
      })();
  return `<article class="rat out-${r.outcome}">
  ${cover}
  <div class="rat-body">
    <h3>${r.meta.emoji} ${esc(r.meta.personaName)}</h3>
    <div class="badge">${OUTCOME_LABEL[r.outcome]}</div>
    <p class="muted">${r.steps} actions · ${formatDuration(r.durationMs)} · ${esc(r.meta.input)}${r.meta.vision === "screen-reader" ? " · screen reader" : ""}</p>
    ${r.reason ? `<blockquote>${esc(r.reason)}</blockquote>` : ""}
    <details><summary>Step by step (${r.frames.filter((f) => f.action).length})</summary><ol class="steps">${steps}</ol></details>
  </div>
</article>`;
}

/** Pages where rats struggled, with each rat's numbers: friction shows here even when they made it. */
function struggleSection(m: ReportModel): string {
  if (!m.struggles.length) return "";
  const blocks = m.struggles
    .slice(0, 5)
    .map((st) => {
      const rows = st.rats
        .map(
          (r) =>
            `<tr><td>${r.emoji} ${esc(r.name)}</td><td>${esc(OUTCOME_LABEL[r.outcome])}</td><td>${r.actions}</td><td>${r.scrolls}</td><td>${r.failed}</td><td>${esc(formatDuration(r.ms))}</td><td>${esc(r.signs.join(", "))}</td></tr>`,
        )
        .join("");
      const said = st.quotes
        .slice(0, 2)
        .map((q) => `<blockquote>${q.emoji} “${esc(q.text)}”</blockquote>`)
        .join("");
      return `<h3><code>${esc(st.path)}</code> <span class="muted">${st.rats.length} of ${st.visitors} rat${st.visitors === 1 ? "" : "s"}${st.unsure ? ` · ${st.unsure} made it unsure` : ""}</span></h3>
<table class="struggle"><tr><th>Rat</th><th>Outcome</th><th>Actions</th><th>Scrolls</th><th>Did not work</th><th>Time here</th><th>Signs</th></tr>${rows}</table>${said}`;
    })
    .join("\n");
  return `<h2>Where rats struggled</h2><p class="muted">Pages where rats scrolled a lot, hit things that did not work, sounded puzzled or made it without being sure. A rat that made it can still have had a hard time.</p>${blocks}`;
}

export function renderHtml(m: ReportModel, runPath: string, reportDir: string, gifs: { grid?: string; perRat: Map<string, string> }): string {
  const t = m.totals;
  const pct = (n: number, d: number) => (d ? ((n / d) * 100).toFixed(1) : "0");
  const funnels = m.tasks
    .map(
      (task) => `<div class="funnel"><div class="funnel-label">${esc(task.task)} <span class="muted">${task.success}/${task.total} made it</span></div>
      <div class="bar"><span class="seg success" style="width:${pct(task.success, task.total)}%"></span><span class="seg gave_up" style="width:${pct(task.gaveUp, task.total)}%"></span><span class="seg stuck" style="width:${pct(task.stuck, task.total)}%"></span><span class="seg other" style="width:${pct(task.other, task.total)}%"></span></div></div>`,
    )
    .join("");
  const quotes = m.quotes
    .slice(0, 12)
    .map((q) => `<figure class="quote ${q.bad ? "bad" : ""}"><blockquote>${esc(q.text)}</blockquote><figcaption>${q.emoji} ${esc(q.name)} · step ${q.step}</figcaption></figure>`)
    .join("");
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>labrats · ${esc(m.run.id)}</title>
<link rel="icon" type="image/svg+xml" href="data:image/svg+xml;base64,${Buffer.from(LOGO_SVG).toString("base64")}">
<style>
:root{--bg:#f6f5f1;--card:#fff;--ink:#1c1c1a;--muted:#6b6a64;--line:#e6e3da;--ok:#1f8a4c;--bad:#c2410c;--high:#dc2626;--medium:#ea580c;--low:#ca8a04;--accent:#5b4bdb}
@media (prefers-color-scheme:dark){:root{--bg:#141413;--card:#1e1e1c;--ink:#f0efe9;--muted:#a3a29b;--line:#33322e}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.55 ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif}
.wrap{max-width:1120px;margin:0 auto;padding:32px 20px 64px}
header h1{font-size:30px;margin:0 0 4px;letter-spacing:-.02em}header p{margin:0;color:var(--muted)}
.score{display:grid;grid-template-columns:repeat(4,1fr);gap:12px;margin:24px 0}
.score div{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:16px}.score b{display:block;font-size:34px;line-height:1.1}
.score .s-ok b{color:var(--ok)}.score .s-bad b{color:var(--bad)}
h2{font-size:20px;margin:36px 0 12px}
.funnel{margin:10px 0}.funnel-label{margin-bottom:6px}.bar{display:flex;height:14px;border-radius:7px;overflow:hidden;background:var(--line)}
.seg.success{background:var(--ok)}.seg.gave_up{background:var(--bad)}.seg.stuck{background:#9333ea}.seg.other{background:#9ca3af}
.grid-gif{width:100%;border-radius:14px;border:1px solid var(--line);display:block}
.issue{background:var(--card);border:1px solid var(--line);border-left:5px solid var(--low);border-radius:12px;padding:16px;margin:12px 0}
.issue.sev-high{border-left-color:var(--high)}.issue.sev-medium{border-left-color:var(--medium)}
.issue-head{display:flex;gap:10px;align-items:center}.issue-head h3{margin:0;font-size:17px}.iid{color:var(--muted);font:12px ui-monospace,monospace}
.issue-body{display:grid;grid-template-columns:1fr 340px;gap:16px;margin-top:8px}@media(max-width:800px){.issue-body{grid-template-columns:1fr}}
.pill{font-size:11px;text-transform:uppercase;letter-spacing:.05em;color:#fff;border-radius:999px;padding:2px 8px}.pill.high{background:var(--high)}.pill.medium{background:var(--medium)}.pill.low{background:var(--low)}
.rats-line{font-size:20px;margin:0}.muted{color:var(--muted);font-size:13px}.also{margin:4px 0;color:var(--muted)}.fix{background:color-mix(in srgb,var(--accent) 8%,transparent);border-radius:8px;padding:8px 10px}
.shot{position:relative;border-radius:8px;overflow:hidden;border:1px solid var(--line);align-self:start}.shot img{display:block;width:100%}
.mark{position:absolute;border:3px solid var(--bad);border-radius:6px;box-shadow:0 0 0 4px color-mix(in srgb,var(--bad) 25%,transparent)}.mark.ok{border-color:var(--ok);box-shadow:0 0 0 4px color-mix(in srgb,var(--ok) 25%,transparent)}
.quotes{columns:3 260px;column-gap:14px}.quote{break-inside:avoid;margin:0 0 14px;background:var(--card);border:1px solid var(--line);border-radius:12px;padding:14px}
.quote blockquote{margin:0;font-size:16px}.quote.bad blockquote::before{content:"“";color:var(--bad);font-size:28px;line-height:0;vertical-align:-10px;margin-right:2px}.quote figcaption{color:var(--muted);font-size:13px;margin-top:6px}
.rats{display:grid;grid-template-columns:repeat(auto-fill,minmax(320px,1fr));gap:14px}
.rat{background:var(--card);border:1px solid var(--line);border-radius:14px;overflow:hidden}.rat-body{padding:14px}.rat h3{margin:0 0 6px}
.cover{display:block;width:100%;aspect-ratio:4/3;object-fit:cover;object-position:top;background:#111;color:#ddd}.cover.noshot{display:flex;align-items:center;justify-content:center;font-size:18px}
.badge{display:inline-block;font-weight:600}.out-success .badge{color:var(--ok)}.out-gave_up .badge,.out-stuck .badge,.out-error .badge{color:var(--bad)}
blockquote{margin:8px 0;padding-left:10px;border-left:3px solid var(--line)}
table.struggle{width:100%;border-collapse:collapse;margin:8px 0 12px;font-size:14px}table.struggle th,table.struggle td{text-align:left;padding:6px 8px;border-bottom:1px solid var(--line);vertical-align:top}table.struggle th{color:var(--muted);font-weight:600}
.steps{list-style:none;padding:0;margin:10px 0 0}.step{display:grid;grid-template-columns:120px 1fr;gap:10px;padding:10px 0;border-top:1px solid var(--line)}
.step .shot{width:120px}.noshot{width:120px;height:80px;background:#222;color:#bbb;border-radius:8px;display:flex;align-items:center;justify-content:center;font-size:12px}
.step-n{font-size:13px}.res{font-size:11px;border-radius:6px;padding:1px 6px;margin-left:4px}.res.ok{background:color-mix(in srgb,var(--ok) 15%,transparent);color:var(--ok)}.res.bad{background:color-mix(in srgb,var(--bad) 15%,transparent);color:var(--bad)}
.msg{font-size:13px;color:var(--bad)}summary{cursor:pointer;color:var(--accent);margin-top:8px}
footer{margin-top:48px;color:var(--muted);font-size:13px;border-top:1px solid var(--line);padding-top:16px}
code{font:12px ui-monospace,monospace;background:color-mix(in srgb,var(--ink) 7%,transparent);padding:1px 4px;border-radius:4px}
</style></head>
<body><div class="wrap">
<header><h1>🐀 ${esc(headline(m))}</h1><p>${esc(m.run.url)} · run <code>${esc(m.run.id)}</code> · ${esc(new Date(m.run.createdAt).toLocaleString("en-GB"))}</p></header>
<section class="score">
  <div><b>${t.rats}</b>rats sent in</div>
  <div class="s-ok"><b>${t.success}</b>made it</div>
  <div class="s-bad"><b>${t.gaveUp + t.stuck}</b>gave up or got stuck</div>
  <div><b>${m.issues.length}</b>issues found</div>
</section>
${funnels}
${gifs.grid ? `<h2>Watch them try</h2><img class="grid-gif" src="${esc(gifs.grid)}" alt="Replays of all rats side by side">` : ""}
${
  m.consistency.length
    ? `<h2>Consistency</h2><p class="muted">The same rat on the same task, run more than once.</p><ul>${m.consistency
        .map(
          (c) =>
            `<li>${c.emoji} ${esc(c.name)}: <strong>${c.success}/${c.runs}</strong> made it${c.success > 0 && c.success < c.runs ? " — mixed results, look closer" : ""} <span class="muted">· ${esc(c.task)}</span></li>`,
        )
        .join("")}</ul>`
    : ""
}
<h2>Top issues</h2>
${m.issues.length ? m.issues.slice(0, 20).map((i) => issueCard(i, runPath, reportDir)).join("\n") : "<p>No issues found.</p>"}
${struggleSection(m)}
${quotes ? `<h2>What they said</h2><div class="quotes">${quotes}</div>` : ""}
<h2>The rats</h2>
<div class="rats">${m.rats.map((r) => ratCard(r, runPath, reportDir, gifs.perRat.get(r.meta.id))).join("\n")}</div>
<footer>Made with <a href="https://github.com/Taiizor/labrats">labrats</a>. AI rats are a first-pass filter: they find real barriers fast, but they are not your users. Confirm what matters with people.<br>Machine-readable findings: <code>findings.json</code> · summary: <code>report.md</code></footer>
</div></body></html>
`;
}

const MIME: Record<string, string> = { ".png": "image/png", ".gif": "image/gif", ".jpg": "image/jpeg", ".webp": "image/webp" };

/** Inline every local image as a data URI so the report is one file you can send to anyone. */
export function inlineImages(html: string, baseDir: string): string {
  return html.replace(/(<img\b[^>]*?\bsrc=")([^"]+)(")/g, (whole, pre: string, src: string, post: string) => {
    if (/^(data:|https?:)/.test(src)) return whole;
    const file = join(baseDir, src.replace(/&amp;/g, "&"));
    const mime = MIME[extname(file).toLowerCase()];
    if (!mime || !existsSync(file)) return whole;
    return `${pre}data:${mime};base64,${readFileSync(file).toString("base64")}${post}`;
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
