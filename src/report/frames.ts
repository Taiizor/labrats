import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Browser, Page } from "playwright-core";
import type { Frame, RatSummary, ReportModel } from "./model.ts";

const W = 720;
const H = 540;
const CAPTION = 118;
const MAX_FRAMES = 30;
const SECONDS_PER_FRAME = 1.4;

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

function frameHtml(rat: RatSummary, f: Frame | undefined, shotData: string | undefined, final: boolean): string {
  const vp = rat.meta.viewport;
  const areaH = H - CAPTION;
  let image = "";
  if (shotData) {
    const scale = Math.min(W / vp.width, areaH / vp.height);
    const dw = vp.width * scale;
    const dh = vp.height * scale;
    const ox = (W - dw) / 2;
    const oy = (areaH - dh) / 2;
    const tone = f?.result && f.result !== "ok" ? "#ef4444" : "#22c55e";
    const mark =
      f?.box && !final
        ? `<div style="position:absolute;left:${ox + f.box.x * scale - 4}px;top:${oy + f.box.y * scale - 4}px;width:${Math.max(f.box.width * scale, 10) + 8}px;height:${Math.max(f.box.height * scale, 10) + 8}px;border:4px solid ${tone};border-radius:8px;box-shadow:0 0 0 6px ${tone}55"></div>`
        : "";
    image = `<img src="${shotData}" style="position:absolute;left:${ox}px;top:${oy}px;width:${dw}px;height:${dh}px">${mark}`;
  } else {
    image = `<div style="position:absolute;inset:0;display:flex;align-items:center;justify-content:center;color:#9ca3af;font-size:22px">🦯 ${rat.meta.vision === "screen-reader" ? "navigating by ear — no screen" : "no screenshot"}</div>`;
  }
  const [icon, label] = OUTCOME_TEXT[rat.outcome];
  const action = f?.action ? `${f.action}${f.targetName ? ` “${f.targetName}”` : f.args?.length ? ` ${f.args.join(" ")}` : ""}` : "";
  const resultBadge = f?.result && f.result !== "ok" ? `<span style="background:#ef4444;color:#fff;border-radius:6px;padding:1px 7px;margin-left:6px;font-size:13px">${esc(f.result)}</span>` : "";
  const caption = final
    ? `<div style="font-size:26px;font-weight:700">${icon} ${label}</div><div style="font-size:16px;opacity:.85;margin-top:4px">${esc((rat.reason || "").slice(0, 160))}</div>`
    : `<div style="font-size:14px;opacity:.7">${rat.meta.emoji} ${esc(rat.meta.personaName)} · step ${f?.step ?? 0} · ${esc(action.slice(0, 70))}${resultBadge}</div>
       <div style="font-size:19px;margin-top:6px;line-height:1.3;display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden">${f?.thought ? `“${esc(f.thought)}”` : `<span style="opacity:.5">…</span>`}</div>`;
  return `<!doctype html><html><head><meta charset="utf-8"><style>body{margin:0;width:${W}px;height:${H}px;background:#0f0f0e;color:#f5f5f4;font-family:ui-sans-serif,system-ui,sans-serif;overflow:hidden}</style></head>
<body><div style="position:relative;width:${W}px;height:${H - CAPTION}px;overflow:hidden;background:#1c1c1a">${image}</div>
<div style="height:${CAPTION}px;padding:12px 18px;box-sizing:border-box;border-top:3px solid ${final ? (rat.outcome === "success" ? "#22c55e" : "#ef4444") : "#5b4bdb"}">${caption}</div></body></html>`;
}

async function renderFrames(page: Page, rat: RatSummary, runPath: string, outDir: string): Promise<string[]> {
  mkdirSync(outDir, { recursive: true });
  const acted = rat.frames.filter((f) => f.action);
  const frames = sample(acted, MAX_FRAMES - 1);
  const cache = new Map<string, string>();
  const data = (shot?: string) => {
    if (!shot) return undefined;
    let d = cache.get(shot);
    if (!d) {
      const file = join(runPath, "sessions", rat.meta.id, shot);
      if (!existsSync(file)) return undefined;
      d = `data:image/png;base64,${readFileSync(file).toString("base64")}`;
      cache.set(shot, d);
    }
    return d;
  };
  const files: string[] = [];
  const emit = async (html: string) => {
    await page.setContent(html, { waitUntil: "load" });
    const file = join(outDir, `${String(files.length + 1).padStart(4, "0")}.png`);
    await page.screenshot({ path: file });
    files.push(file);
  };
  for (const f of frames) await emit(frameHtml(rat, f, data(f.shot), false));
  const lastShot = [...rat.frames].reverse().find((f) => f.shot)?.shot;
  await emit(frameHtml(rat, undefined, data(lastShot), true));
  return files;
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
      "fps=8,split[a][b];[a]palettegen=max_colors=128:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=4",
      "-loop",
      "0",
      out,
    ],
    { stdio: "ignore" },
  );
  return res.status === 0 && existsSync(out);
}

async function renderGrid(page: Page, perRat: { rat: RatSummary; files: string[] }[], outDir: string): Promise<string[]> {
  mkdirSync(outDir, { recursive: true });
  const rats = perRat.slice(0, 9);
  const cols = Math.min(3, rats.length);
  const rows = Math.ceil(rats.length / cols);
  const tileW = 400;
  const tileH = Math.round((tileW * H) / W);
  await page.setViewportSize({ width: cols * tileW, height: rows * tileH });
  const longest = Math.max(...rats.map((r) => r.files.length));
  const datas = rats.map((r) => r.files.map((f) => `data:image/png;base64,${readFileSync(f).toString("base64")}`));
  const files: string[] = [];
  for (let i = 0; i < longest; i++) {
    const tiles = datas.map((d) => `<img src="${d[Math.min(i, d.length - 1)]}" style="width:${tileW}px;height:${tileH}px;display:block">`).join("");
    await page.setContent(
      `<!doctype html><html><body style="margin:0;background:#000;display:grid;grid-template-columns:repeat(${cols},${tileW}px)">${tiles}</body></html>`,
      { waitUntil: "load" },
    );
    const file = join(outDir, `${String(i + 1).padStart(4, "0")}.png`);
    await page.screenshot({ path: file });
    files.push(file);
  }
  return files;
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
    const page = await browser.newPage({ viewport: { width: W, height: H } });
    const rendered: { rat: RatSummary; files: string[] }[] = [];
    for (const rat of model.rats) {
      if (!rat.frames.some((f) => f.action)) continue;
      const dir = join(framesRoot, rat.meta.id);
      const files = await renderFrames(page, rat, runPath, dir);
      rendered.push({ rat, files });
      const gif = join(replays, `${rat.meta.id}.gif`);
      if (toGif(join(dir, "%04d.png"), gif, SECONDS_PER_FRAME)) perRat.set(rat.meta.id, `replays/${rat.meta.id}.gif`);
    }
    let grid: string | undefined;
    if (rendered.length > 1) {
      const dir = join(framesRoot, "_grid");
      await renderGrid(page, rendered, dir);
      const gif = join(replays, "all-rats.gif");
      if (toGif(join(dir, "%04d.png"), gif, SECONDS_PER_FRAME)) grid = "replays/all-rats.gif";
    } else if (rendered.length === 1) {
      grid = perRat.get(rendered[0]!.rat.meta.id);
    }
    writeFileSync(join(replays, "README.txt"), "Generated by labrats. Share them!\n");
    return { grid, perRat, warnings };
  } finally {
    await browser.close().catch(() => undefined);
    rmSync(framesRoot, { recursive: true, force: true });
  }
}
