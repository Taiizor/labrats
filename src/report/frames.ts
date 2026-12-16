import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Browser, Page } from "playwright-core";
import type { Frame, RatSummary, ReportModel } from "./model.ts";

/** Sizes for one rat's frame: alone (per-rat GIF) or as a tile in the all-rats grid. */
interface Layout {
  w: number;
  h: number;
  caption: number;
  meta: number;
  thought: number;
  title: number;
  reason: number;
  pad: number;
  /** Lines of the screen reader's announcement log that fit. */
  heard: number;
}
const SOLO: Layout = { w: 720, h: 540, caption: 124, meta: 14, thought: 19, title: 26, reason: 16, pad: 18, heard: 9 };
const TILE: Layout = { w: 360, h: 300, caption: 116, meta: 13, thought: 16, title: 20, reason: 13, pad: 10, heard: 5 };
const MAX_FRAMES = 30;
/** The grid is meant to be shared: keep it short. Each rat is sampled down to this many steps. */
const MAX_GRID_STEPS = 14;
const SECONDS_PER_FRAME = 1.4;
const GRID_SECONDS_PER_FRAME = 1.8;
const BG = "#0f0f0e";
const FONT = "ui-sans-serif,system-ui,-apple-system,'Segoe UI',sans-serif";

function hasFfmpeg(): boolean {
  try {
    return spawnSync("ffmpeg", ["-version"], { stdio: "ignore" }).status === 0;
  } catch {
    return false;
  }
}

function esc(s: string): string {
  return s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
}

function clip(s: string, n: number): string {
  return s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s;
}

const OUTCOME_TEXT: Record<RatSummary["outcome"], [string, string]> = {
  success: ["✅", "Made it"],
  gave_up: ["🏳️", "Gave up"],
  stuck: ["🪤", "Got stuck"],
  error: ["💥", "Error"],
  abandoned: ["⏹", "Abandoned"],
  in_progress: ["⏳", "Still trying"],
};

function sample<T>(items: T[], max: number): T[] {
  if (items.length <= max) return items;
  const out: T[] = [];
  for (let i = 0; i < max; i++) out.push(items[Math.round((i * (items.length - 1)) / (max - 1))]!);
  return out;
}

function firstName(rat: RatSummary): string {
  return rat.meta.personaName.split(/[ ,(]/)[0] || rat.meta.persona;
}

/** What a screen reader says for the element the rat acted on, as NVDA would (name, then role). */
function announcement(f: Frame): string {
  if (f.action === "press") return `⌨ ${f.args?.join(" ") ?? ""}`;
  const name = f.targetName ? `“${clip(f.targetName, 40)}”` : "";
  const role = f.targetRole && f.targetRole !== "generic" ? f.targetRole : f.targetRole === "generic" ? "clickable" : "";
  const what = [name, role].filter(Boolean).join(" ");
  if (f.action === "type") return `${what} ⌨ ${clip(f.args?.filter((a) => !/^(?:f\d+)?[ec]\d+$/.test(a)).join(" ") ?? "", 24)}`;
  return what || f.action || "";
}

/** The screen-reader rat has no screen: show the last announcements it heard, newest highlighted. */
function heardLog(rat: RatSummary, acted: Frame[], upto: number, l: Layout, final: boolean): string {
  const lines = acted.slice(0, upto + 1).map(announcement).slice(-l.heard);
  const items = lines
    .map((line, i) => {
      const current = !final && i === lines.length - 1;
      return `<div style="padding:${l.pad / 5}px ${l.pad / 2}px;border-radius:6px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;${
        current ? "background:#2e2a5c;color:#fff" : "color:#a8a29e"
      }">${current ? "▶ " : ""}${esc(line)}</div>`;
    })
    .join("");
  return `<div style="position:absolute;inset:0;padding:${l.pad}px;box-sizing:border-box;font:${l.meta + 1}px/1.35 ui-monospace,SFMono-Regular,Menlo,monospace;display:flex;flex-direction:column;justify-content:flex-end">
    <div style="color:#c4b5fd;font-family:${FONT};font-size:${l.meta}px;margin-bottom:${l.pad / 2}px">🔊 what ${esc(firstName(rat))} hears (no screen)</div>${items}</div>`;
}

/**
 * One rat at one moment: what it saw (or heard), a box around what it aimed at, and what it thought.
 * `idx` indexes `acted`; past the end is the final frame with the outcome.
 */
function tileHtml(rat: RatSummary, acted: Frame[], idx: number, shotData: string | undefined, l: Layout): string {
  const final = idx >= acted.length;
  const f = final ? undefined : acted[idx];
  const vp = rat.meta.viewport;
  const areaH = l.h - l.caption;
  let image = "";
  if (rat.meta.vision === "screen-reader") {
    image = heardLog(rat, acted, Math.min(idx, acted.length - 1), l, final);
  } else if (shotData) {
    const scale = Math.min(l.w / vp.width, areaH / vp.height);
    const dw = vp.width * scale;
    const dh = vp.height * scale;
    const ox = (l.w - dw) / 2;
    const oy = (areaH - dh) / 2;
    const tone = f?.result && f.result !== "ok" ? "#ef4444" : "#22c55e";
    const border = Math.max(2, Math.round(l.w / 180));
    const mark =
      f?.box && !final
        ? `<div style="position:absolute;left:${ox + f.box.x * scale - border}px;top:${oy + f.box.y * scale - border}px;width:${Math.max(f.box.width * scale, 8) + border * 2}px;height:${Math.max(f.box.height * scale, 8) + border * 2}px;border:${border}px solid ${tone};border-radius:6px;box-shadow:0 0 0 ${border + 2}px ${tone}55"></div>`
        : "";
    image = `<img src="${shotData}" style="position:absolute;left:${ox}px;top:${oy}px;width:${dw}px;height:${dh}px">${mark}`;
  } else {
    image = `<div style="position:absolute;inset:0;display:flex;align-items:center;justify-content:center;color:#9ca3af;font-size:${l.thought}px">no screenshot</div>`;
  }
  const [icon, label] = OUTCOME_TEXT[rat.outcome];
  const action = f?.action ? `${f.action}${f.targetName ? ` “${clip(f.targetName, 32)}”` : f.args?.length ? ` ${clip(f.args.join(" "), 32)}` : ""}` : "";
  const resultBadge =
    f?.result && f.result !== "ok"
      ? `<span style="background:#ef4444;color:#fff;border-radius:5px;padding:0 6px;margin-left:5px;font-size:${l.meta - 1}px">${esc(f.result)}</span>`
      : "";
  const caption = final
    ? `<div style="font-size:${l.meta}px;opacity:.7">${rat.meta.emoji} ${esc(rat.meta.personaName)}</div>
       <div style="font-size:${l.title}px;font-weight:700;margin-top:2px">${icon} ${label}</div>
       <div style="font-size:${l.reason}px;opacity:.85;margin-top:2px;line-height:1.3;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden">${esc(rat.reason || "")}</div>`
    : `<div style="font-size:${l.meta}px;opacity:.7;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${rat.meta.emoji} ${esc(firstName(rat))} · step ${f?.step ?? 0} · ${esc(action)}${resultBadge}</div>
       <div style="font-size:${l.thought}px;margin-top:${l.pad / 3}px;line-height:1.3;display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden">${f?.thought ? `“${esc(f.thought)}”` : `<span style="opacity:.5">…</span>`}</div>`;
  const tone = final ? (rat.outcome === "success" ? "#22c55e" : "#ef4444") : "#5b4bdb";
  return `<div style="position:relative;width:${l.w}px;height:${l.h}px;overflow:hidden;background:${BG};color:#f5f5f4;font-family:${FONT}">
<div style="position:relative;width:${l.w}px;height:${areaH}px;overflow:hidden;background:#1c1c1a">${image}</div>
<div style="height:${l.caption}px;padding:${l.pad}px ${l.pad + 2}px;box-sizing:border-box;border-top:3px solid ${tone}">${caption}</div></div>`;
}

function page(w: number, h: number, body: string): string {
  return `<!doctype html><html><head><meta charset="utf-8"><style>body{margin:0;width:${w}px;height:${h}px;background:${BG};overflow:hidden;font-family:${FONT};color:#f5f5f4}</style></head><body>${body}</body></html>`;
}

/** Acted frames, sampled, plus where to find each screenshot. */
function framesOf(rat: RatSummary, runPath: string, cache: Map<string, string>, max = MAX_FRAMES - 1) {
  const acted = sample(
    rat.frames.filter((f) => f.action),
    max,
  );
  const data = (shot?: string) => {
    if (!shot) return undefined;
    let d = cache.get(shot + rat.meta.id);
    if (!d) {
      const file = join(runPath, "sessions", rat.meta.id, shot);
      if (!existsSync(file)) return undefined;
      d = `data:image/png;base64,${readFileSync(file).toString("base64")}`;
      cache.set(shot + rat.meta.id, d);
    }
    return d;
  };
  const lastShot = [...rat.frames].reverse().find((f) => f.shot)?.shot;
  /** Screenshot for index i (past the end: the last one). */
  const shotAt = (i: number) => data(i < acted.length ? acted[i]!.shot : lastShot);
  return { acted, shotAt };
}

async function snap(pg: Page, html: string, file: string): Promise<void> {
  await pg.setContent(html, { waitUntil: "load" });
  await pg.screenshot({ path: file });
}

async function renderFrames(pg: Page, rat: RatSummary, runPath: string, outDir: string, cache: Map<string, string>): Promise<number> {
  mkdirSync(outDir, { recursive: true });
  await pg.setViewportSize({ width: SOLO.w, height: SOLO.h });
  const { acted, shotAt } = framesOf(rat, runPath, cache);
  for (let i = 0; i <= acted.length; i++) {
    await snap(pg, page(SOLO.w, SOLO.h, tileHtml(rat, acted, i, shotAt(i), SOLO)), join(outDir, `${String(i + 1).padStart(4, "0")}.png`));
  }
  return acted.length + 1;
}

function toGif(pattern: string, out: string, secondsPerFrame: number): boolean {
  const res = spawnSync(
    "ffmpeg",
    [
      "-y",
      "-loglevel",
      "error",
      "-framerate",
      (1 / secondsPerFrame).toFixed(3),
      "-i",
      pattern,
      "-vf",
      "split[a][b];[a]palettegen=max_colors=128:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=4",
      "-loop",
      "0",
      out,
    ],
    { stdio: "ignore" },
  );
  return res.status === 0 && existsSync(out);
}

/** A short name for where a rat is: the route ("checkout", "product/blue-teapot") or "home". */
function pageLabel(url: string): string {
  try {
    const u = new URL(url);
    const route = `${u.pathname}${u.hash}`.replace(/^\/+|#\/?/g, "").replace(/\/+$/, "");
    return clip(route || "home", 22);
  } catch {
    return "";
  }
}

/** A live scoreboard tile for the grid: the task and where every rat is at this moment. */
function scoreboardHtml(task: string, rats: { rat: RatSummary; acted: Frame[] }[], idx: number, l: Layout): string {
  const rows = rats
    .map(({ rat, acted }) => {
      const done = idx >= acted.length;
      const [icon, label] = OUTCOME_TEXT[rat.outcome];
      const status = done ? `${icon} ${label}` : `${esc(pageLabel(acted[idx]?.url ?? ""))}…`;
      return `<div style="display:flex;justify-content:space-between;gap:8px;padding:3px 0;border-bottom:1px solid #292524">
        <span>${rat.meta.emoji} ${esc(firstName(rat))}</span><span style="${done ? `font-weight:700;color:${rat.outcome === "success" ? "#4ade80" : "#f87171"}` : "color:#a8a29e"}">${status}</span></div>`;
    })
    .join("");
  return `<div style="width:${l.w}px;height:${l.h}px;box-sizing:border-box;padding:${l.pad + 6}px;background:#161513;font-size:${l.thought}px">
    <div style="font-size:${l.meta}px;color:#a8a29e;text-transform:uppercase;letter-spacing:.08em">🐀 labrats · task</div>
    <div style="font-size:${l.title}px;font-weight:700;margin:4px 0 10px;line-height:1.2">${esc(clip(task, 60))}</div>${rows}</div>`;
}

function titleCardHtml(task: string, rats: RatSummary[], w: number, h: number): string {
  const list = rats
    .map((r) => `<div style="font-size:20px;padding:4px 0">${r.meta.emoji} ${esc(r.meta.personaName)}</div>`)
    .join("");
  return `<div style="width:${w}px;height:${h}px;box-sizing:border-box;padding:48px 64px;display:flex;flex-direction:column;justify-content:center">
    <div style="font-size:22px;color:#a8a29e">🐀 labrats · synthetic users with real limits</div>
    <div style="font-size:40px;font-weight:800;margin:14px 0 6px;line-height:1.15">${rats.length} AI rats try to: “${esc(clip(task, 70))}”</div>
    <div style="font-size:19px;color:#a8a29e;margin-bottom:22px">Each one can only do what that person can do. Nobody told them where the problems are.</div>
    <div style="columns:2;column-gap:40px">${list}</div></div>`;
}

function endCardHtml(rats: RatSummary[], w: number, h: number): string {
  const made = rats.filter((r) => r.outcome === "success").length;
  const list = rats
    .map((r) => {
      const [icon, label] = OUTCOME_TEXT[r.outcome];
      return `<div style="display:flex;gap:14px;padding:7px 0;border-bottom:1px solid #292524;font-size:18px;line-height:1.3">
        <div style="width:250px;flex:none">${r.meta.emoji} ${esc(firstName(r))} · <b style="color:${r.outcome === "success" ? "#4ade80" : "#f87171"}">${icon} ${label}</b></div>
        <div style="color:#d6d3d1;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden">${esc(r.reason || "")}</div></div>`;
    })
    .join("");
  return `<div style="width:${w}px;height:${h}px;box-sizing:border-box;padding:44px 64px;display:flex;flex-direction:column;justify-content:center">
    <div style="font-size:44px;font-weight:800">${made} of ${rats.length} made it</div>
    <div style="font-size:19px;color:#a8a29e;margin:6px 0 18px">The full report has every step, the issues ranked by impact and how to fix them.</div>
    ${list}</div>`;
}

async function renderGrid(
  pg: Page,
  task: string,
  rats: RatSummary[],
  runPath: string,
  outDir: string,
  cache: Map<string, string>,
): Promise<void> {
  mkdirSync(outDir, { recursive: true });
  const shown = rats.slice(0, 8);
  const tiles = shown.length + 1; // + the scoreboard
  const cols = tiles <= 4 ? 2 : 3;
  const rows = Math.ceil(tiles / cols);
  const w = cols * TILE.w;
  const h = rows * TILE.h;
  await pg.setViewportSize({ width: w, height: h });
  const playing = shown.map((rat) => ({ rat, ...framesOf(rat, runPath, cache, MAX_GRID_STEPS) }));
  const longest = Math.max(...playing.map((r) => r.acted.length));
  let n = 0;
  const emit = (html: string) => snap(pg, page(w, h, html), join(outDir, `${String(++n).padStart(4, "0")}.png`));
  // Two frames of title card, one frame per step, three of the outcome card.
  const title = titleCardHtml(task, shown, w, h);
  await emit(title);
  await emit(title);
  for (let i = 0; i <= longest; i++) {
    const cells = playing.map((r) => tileHtml(r.rat, r.acted, Math.min(i, r.acted.length), r.shotAt(Math.min(i, r.acted.length)), TILE));
    cells.push(scoreboardHtml(task, playing, i, TILE));
    await emit(`<div style="display:grid;grid-template-columns:repeat(${cols},${TILE.w}px)">${cells.join("")}</div>`);
  }
  const end = endCardHtml(shown, w, h);
  for (let i = 0; i < 3; i++) await emit(end);
}

/**
 * Captioned replays: one frame per action (screenshot, a box around what the rat aimed at, and what it
 * was thinking), plus a grid of all rats side by side. Needs ffmpeg and a browser; skipped otherwise.
 */
export async function renderReplays(
  model: ReportModel,
  runPath: string,
  reportDir: string,
): Promise<{ grid?: string; perRat: Map<string, string>; warnings: string[] }> {
  const perRat = new Map<string, string>();
  const warnings: string[] = [];
  if (!hasFfmpeg()) {
    warnings.push("ffmpeg not found: replay GIFs skipped (screenshots are still in the report).");
    return { perRat, warnings };
  }
  let browser: Browser;
  try {
    const { launchBrowser } = await import("../driver/playwright.ts");
    browser = await launchBrowser(true);
  } catch (err) {
    warnings.push(`could not start a browser to draw replays: ${(err as Error).message.split("\n")[0]}`);
    return { perRat, warnings };
  }
  const framesRoot = join(reportDir, "frames");
  const replays = join(reportDir, "replays");
  rmSync(framesRoot, { recursive: true, force: true });
  mkdirSync(replays, { recursive: true });
  try {
    const pg = await browser.newPage({ viewport: { width: SOLO.w, height: SOLO.h } });
    const cache = new Map<string, string>();
    const rendered: RatSummary[] = [];
    for (const rat of model.rats) {
      if (!rat.frames.some((f) => f.action)) continue;
      const dir = join(framesRoot, rat.meta.id);
      await renderFrames(pg, rat, runPath, dir, cache);
      rendered.push(rat);
      const gif = join(replays, `${rat.meta.id}.gif`);
      if (toGif(join(dir, "%04d.png"), gif, SECONDS_PER_FRAME)) perRat.set(rat.meta.id, `replays/${rat.meta.id}.gif`);
    }
    let grid: string | undefined;
    if (rendered.length > 1) {
      const dir = join(framesRoot, "_grid");
      const task = model.run.task ?? rendered[0]!.meta.task;
      await renderGrid(pg, task, rendered, runPath, dir, cache);
      const gif = join(replays, "all-rats.gif");
      if (toGif(join(dir, "%04d.png"), gif, GRID_SECONDS_PER_FRAME)) grid = "replays/all-rats.gif";
    } else if (rendered.length === 1) {
      grid = perRat.get(rendered[0]!.meta.id);
    }
    writeFileSync(join(replays, "README.txt"), "Generated by labrats. Share them!\n");
    return { grid, perRat, warnings };
  } finally {
    await browser.close().catch(() => undefined);
    rmSync(framesRoot, { recursive: true, force: true });
  }
}
