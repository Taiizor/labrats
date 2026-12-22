import type { Page } from "playwright-core";
import { applySight, eyesOf, mergeFakeControls, normalizeSnapshot, renderSnapshot, type SNode } from "../src/constraints.ts";
import type { DriverPage } from "../src/driver/types.ts";
import { effectiveInput, type Persona, resolveDevice } from "../src/persona.ts";

/**
 * Checks what a sighted rat is told against the pixels. `sightScript` reasons about layout and colours; this
 * asks the screen: make one run of text transparent, and see whether anything changes where it is. If so a
 * person could see it, and the rat's text must have it; if not, it must not. The persona's own filter is on the
 * page, so a colour-blind rat is checked with its own eyes.
 *
 * Left out: text drawn inside pictures (svg, canvas), icon fonts, letters cut out of a background, form values,
 * frames, lines mostly cut off by the edge of the screen, and regions that move.
 */

export interface SightCheck {
  /** Runs of text that could be judged. */
  judged: number;
  visible: number;
  /** On screen, but the rat is not told: a barrier that is not there. */
  missing: string[];
  /** Not on screen, but the rat is told: a superpower. */
  leaked: string[];
  /** Moving, or so little of it shows, or so faintly, that people would disagree. */
  unsure: number;
}

interface Run {
  words: string;
  x: number;
  y: number;
  width: number;
  height: number;
  /** Most of its lines' height is cut off by the edge of the screen: whether that can be read is a matter of taste. */
  sliver: boolean;
  /** Height of one line. */
  line: number;
}

/** The text of one look, made the way `Session` makes it, without a reading limit. */
export async function listing(page: DriverPage, persona: Persona): Promise<string> {
  const nodes = normalizeSnapshot(await page.snapshot());
  mergeFakeControls(nodes, await page.fakeControls());
  const sight = await page.sight(eyesOf(persona));
  if (!sight) throw new Error("what can be seen on the page could not be measured");
  applySight(nodes, sight);
  // What is in frames is told too, but not judged here.
  const own = (list: SNode[]): SNode[] => list.filter((n) => n.role !== "iframe").map((n) => (n.children ? { ...n, children: own(n.children) } : n));
  return renderSnapshot(own(nodes), { mode: "screen", viewport: resolveDevice(persona).viewport, sight, pointer: effectiveInput(persona) !== "keyboard", fullText: true }).text;
}

const COLLECT = `(() => {
  const clean = (s) => s.replace(/[\\ue000-\\uf8ff]/g, "").replace(/\\s+/g, " ").trim();
  const runs = [], out = [], roots = new Set([document]);
  const visit = (el) => {
    const slotted = el.tagName === "SLOT" ? el.assignedNodes({ flatten: true }) : [];
    if (el.shadowRoot) roots.add(el.shadowRoot);
    for (const n of slotted.length ? slotted : (el.shadowRoot || el).childNodes) {
      if (n.nodeType === 1) {
        if (!/^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|TITLE|OPTION|OPTGROUP|TEXTAREA|IFRAME|svg|CANVAS|OBJECT|VIDEO|AUDIO)$/i.test(n.tagName)) visit(n);
        continue;
      }
      if (n.nodeType !== 3) continue;
      const words = clean(n.data);
      if (!/[\\p{L}\\p{N}]/u.test(words)) continue;
      if (/material (icons|symbols)|font ?awesome|icomoon|glyphicons|bootstrap-icons|\\bicons?\\b/i.test(getComputedStyle(el).fontFamily.split(",")[0])) continue;
      let cut = false;
      for (let e = el; e && !cut; e = e.assignedSlot || e.parentElement || e.getRootNode().host) cut = getComputedStyle(e).backgroundClip.includes("text");
      if (cut) continue;
      const range = new Range();
      range.selectNodeContents(n);
      let l = Infinity, t = Infinity, r = -Infinity, b = -Infinity, whole = false, line = 0;
      for (const q of range.getClientRects()) {
        const x1 = Math.max(q.left, 0), y1 = Math.max(q.top, 0), x2 = Math.min(q.right, innerWidth), y2 = Math.min(q.bottom, innerHeight);
        if (x2 - x1 < 1 || y2 - y1 < 1) continue;
        if (y2 - y1 > 0.6 * q.height) whole = true;
        line = line || q.height;
        l = Math.min(l, x1); t = Math.min(t, y1); r = Math.max(r, x2); b = Math.max(b, y2);
      }
      runs.push(range);
      out.push({ words, x: l, y: t, width: r - l, height: b - t, sliver: !whole, line });
    }
  };
  visit(document.body);
  const sheet = new CSSStyleSheet();
  sheet.replaceSync("::highlight(labrats-oracle) { color: transparent; -webkit-text-fill-color: transparent; -webkit-text-stroke-color: transparent; text-shadow: none; text-decoration-color: transparent; }");
  for (const r of roots) r.adoptedStyleSheets = [...r.adoptedStyleSheets, sheet];
  window.__labratsRuns = runs;
  return out;
})()`;

const hide = (which: number[]) => `(() => {
  CSS.highlights.delete("labrats-oracle");
  const which = ${JSON.stringify(which)};
  if (which.length) CSS.highlights.set("labrats-oracle", new Highlight(...which.map((i) => window.__labratsRuns[i])));
})()`;

/** Runs that do not touch each other can be hidden together: groups of them, each with its own screenshot. */
function groups(runs: Run[]): number[][] {
  const out: number[][] = [];
  const apart = (a: Run, b: Run) => a.x > b.x + b.width + 3 || b.x > a.x + a.width + 3 || a.y > b.y + b.height + 3 || b.y > a.y + a.height + 3;
  runs.forEach((r, i) => {
    const g = out.find((ids) => ids.every((j) => apart(r, runs[j]!)));
    if (g) g.push(i);
    else out.push([i]);
  });
  return out;
}

/**
 * How many pixels differ between two screenshots, inside each box: clearly, and at all. Decoded in a page, so no
 * image library is needed.
 */
async function differences(lab: Page, before: Buffer, after: Buffer, boxes: Run[]): Promise<{ clearly: number; atAll: number; tall: number }[]> {
  return lab.evaluate(
    async ([a, b, list]) => {
      const read = async (data: string) => {
        const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
        const ctx = new OffscreenCanvas(bitmap.width, bitmap.height).getContext("2d")!;
        ctx.drawImage(bitmap, 0, 0);
        return ctx.getImageData(0, 0, bitmap.width, bitmap.height);
      };
      const [p, q] = [await read(a), await read(b)];
      return list.map((r) => {
        let clearly = 0;
        let atAll = 0;
        let first = Infinity;
        let last = -Infinity;
        for (let y = Math.max(0, Math.floor(r.y)); y < Math.min(p.height, Math.ceil(r.y + r.height)); y++) {
          for (let x = Math.max(0, Math.floor(r.x)); x < Math.min(p.width, Math.ceil(r.x + r.width)); x++) {
            const i = (y * p.width + x) * 4;
            const d = Math.max(Math.abs(p.data[i]! - q.data[i]!), Math.abs(p.data[i + 1]! - q.data[i + 1]!), Math.abs(p.data[i + 2]! - q.data[i + 2]!));
            if (d > 20) clearly++;
            if (d > 4) {
              atAll++;
              first = Math.min(first, y);
              last = y;
            }
          }
        }
        return { clearly, atAll, tall: atAll ? last - first + 1 : 0 };
      });
    },
    [before.toString("base64"), after.toString("base64"), boxes] as const,
  );
}

const squash = (s: string) => s.toLowerCase().replace(/[\ue000-\uf8ff\u200b\u00ad]/g, "").replace(/[\s\\"]+/g, "");

export async function checkSight(driverPage: DriverPage, page: Page, lab: Page, persona: Persona): Promise<SightCheck> {
  if ((await page.evaluate(() => innerWidth)) !== resolveDevice(persona).viewport.width) throw new Error("the page is shown zoomed out: its pixels are not the screenshot's");
  const before = await listing(driverPage, persona);
  const all = (await page.evaluate(COLLECT)) as Run[];
  const runs = all.map((r, i) => ({ ...r, i })).filter((r) => Number.isFinite(r.x) && r.width > 0);
  const shot = () => page.screenshot({ scale: "css", animations: "disabled", caret: "hide", timeout: 15_000 });
  const changed = runs.map(() => ({ clearly: 0, atAll: 0, tall: 0 }));
  const still = await shot();
  for (const g of groups(runs)) {
    await page.evaluate(hide(g.map((k) => runs[k]!.i)));
    const n = await differences(lab, still, await shot(), g.map((k) => runs[k]!));
    g.forEach((k, j) => (changed[k] = n[j]!));
  }
  await page.evaluate(hide([]));
  const moved = await differences(lab, still, await shot(), runs);
  // Only what the rat is told, or not told, both before and after the screenshots counts: pages move.
  const after = await listing(driverPage, persona);
  const told = squash(before) + squash(after);
  const plain = (s: string) => s.toLowerCase().replace(/[\ue000-\uf8ff\u200b\u00ad]/g, "").replace(/\s+/g, " ");
  const both = [plain(before), plain(after)];
  /** Told as words of their own, not as a part of others. */
  const says = (words: string) => {
    const re = new RegExp(`(?<![\\p{L}\\p{N}])${plain(words).trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/"/g, '\\\\?"')}(?![\\p{L}\\p{N}])`, "u");
    return both.every((t) => re.test(t));
  };

  const out: SightCheck = { judged: 0, visible: 0, missing: [], leaked: [], unsure: 0 };
  const seen = new Set<string>();
  const hidden: string[] = [];
  runs.forEach((r, k) => {
    if (r.sliver || moved[k]!.atAll > 0 || (changed[k]!.atAll > 0 && (changed[k]!.clearly < 8 || changed[k]!.tall < 0.3 * r.line))) {
      out.unsure++;
      seen.add(squash(r.words)); // it may be there: not held against the listing either way
      return;
    }
    out.judged++;
    if (!changed[k]!.atAll) {
      hidden.push(r.words);
      return;
    }
    out.visible++;
    seen.add(squash(r.words));
    if (!told.includes(squash(r.words))) out.missing.push(r.words.slice(0, 80));
  });
  // Words also on screen elsewhere, or part of longer visible ones, prove nothing; nor do one or two letters.
  const visible = [...seen];
  for (const w of hidden) {
    const s = squash(w);
    if (s.length > 2 && says(w) && !visible.some((v) => v.includes(s))) out.leaked.push(w.slice(0, 80));
  }
  return out;
}
