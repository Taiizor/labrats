import { spawnSync } from "node:child_process";
import { existsSync, renameSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { chromium, type Browser, type BrowserContext, type Frame, type Page } from "playwright-core";
import { type Eyes, type FakeControl, NETWORK_PRESETS, type Sight, type SNode, visionInitScript } from "../constraints.ts";
import { resolveDevice, type Persona } from "../persona.ts";
import type { RunMeta } from "../trace.ts";
import { safeFileName, uniqueFileName, UserError } from "../util.ts";
import {
  type ContrastIssue,
  type Download,
  type Driver,
  type DriverPage,
  type FocusInfo,
  type LostFocus,
  navigationAllowed,
  refSelector,
  submitAllowed,
} from "./types.ts";
import { CONTRAST_SCRIPT, FAKE_CONTROLS_SCRIPT, FOCUS_INFO_SCRIPT, FOCUS_LOST_SCRIPT, FRAME_COVER_SCRIPT, type FrameCover, HEARING_SCRIPT, sightScript, VISIBLE_TEXT_FN } from "./page-scripts.ts";

const visibleTextOf = new Function("el", `return (${VISIBLE_TEXT_FN})(el);`) as (el: Element) => string;

const CLICK_EVENTS = new Set(["click", "mousedown", "mouseup", "pointerdown", "pointerup", "touchstart", "touchend"]);

const STATE_CHANGING = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/** How long an action waits for a download in progress before the rat is told it is still downloading. */
const DOWNLOAD_WAIT_MS = 10_000;

/** Frames looked into per look, and how long a frame that does not answer (still loading) may hold a look up. */
const MAX_FRAMES = 20;
const FRAME_WAIT_MS = 1500;

/** The result, or null when it fails or takes too long. */
async function within<T>(ms: number, work: Promise<T>): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), ms);
  });
  try {
    return await Promise.race([work.catch(() => null), late]);
  } finally {
    clearTimeout(timer);
  }
}

interface DownloadInProgress {
  name: string;
  path?: string;
  /** The file is completely on disk (or saving it failed, and `path` is unset). */
  done: boolean;
  /** The rat was already told it is still downloading. */
  told: boolean;
  /** Settles when `done` is set; never rejects. */
  saved: Promise<void>;
}

export async function launchBrowser(headless = true): Promise<Browser> {
  const explicit = process.env.LABRATS_CHROMIUM;
  if (explicit) return chromium.launch({ executablePath: explicit, headless });
  const errors: string[] = [];
  try {
    return await chromium.launch({ headless });
  } catch (err) {
    errors.push((err as Error).message.split("\n")[0] ?? "");
  }
  for (const channel of ["chrome", "msedge"]) {
    try {
      return await chromium.launch({ channel, headless });
    } catch (err) {
      errors.push(`${channel}: ${(err as Error).message.split("\n")[0] ?? ""}`);
    }
  }
  throw new UserError(
    `No browser found for labrats.\nInstall the matching Chromium with:  npx labrats install-browser\nor point LABRATS_CHROMIUM at a Chrome/Chromium binary.\n(${errors.join(" | ")})`,
  );
}

/** Run the bundled playwright-core's own installer, so the browser always matches the library version. */
export function installBrowser(withDeps: boolean): number {
  const require = createRequire(import.meta.url);
  const cli = join(dirname(require.resolve("playwright-core/package.json")), "cli.js");
  const args = [cli, "install", ...(withDeps ? ["--with-deps"] : []), "chromium"];
  return spawnSync(process.execPath, args, { stdio: "inherit" }).status ?? 1;
}

export class PlaywrightDriver implements Driver {
  readonly name = "playwright";
  private browsers = new Map<boolean, Promise<Browser>>();

  private browser(headless: boolean): Promise<Browser> {
    let b = this.browsers.get(headless);
    if (!b) {
      b = launchBrowser(headless);
      this.browsers.set(headless, b);
      b.catch(() => this.browsers.delete(headless));
    }
    return b;
  }

  async newPage(persona: Persona, run: RunMeta, dir: string): Promise<DriverPage> {
    const device = resolveDevice(persona);
    const browser = await this.browser(!run.headed);
    const context = await browser.newContext({
      viewport: device.viewport,
      deviceScaleFactor: device.deviceScaleFactor,
      isMobile: device.isMobile,
      hasTouch: device.hasTouch,
      locale: persona.locale,
      reducedMotion: "no-preference",
      storageState: run.storageState,
      recordVideo: run.video ? { dir: join(dir, "video-tmp"), size: device.viewport } : undefined,
    });
    const script = visionInitScript(persona);
    if (script) await context.addInitScript({ content: script });
    const page = await context.newPage();
    const pwPage = new PwPage(context, page, run, dir);
    await pwPage.init(persona);
    return pwPage;
  }

  async shutdown(): Promise<void> {
    for (const b of this.browsers.values()) {
      try {
        await (await b).close();
      } catch {
        // already gone
      }
    }
    this.browsers.clear();
  }
}

class PwPage implements DriverPage {
  private errors: { kind: "console-error" | "page-error"; message: string }[] = [];
  private downloads: DownloadInProgress[] = [];
  /** File names given out in this session's downloads folder, also before the files exist. */
  private readonly downloadNames = new Set<string>();
  private blocked: string[] = [];

  constructor(
    private readonly context: BrowserContext,
    private page: Page,
    private readonly run: RunMeta,
    private readonly dir?: string,
  ) {}

  async init(persona: Persona): Promise<void> {
    await this.context.route("**/*", (route) => {
      const req = route.request();
      const url = req.url();
      if (req.isNavigationRequest() && req.frame().parentFrame() === null && !navigationAllowed(this.run, url)) {
        this.blocked.push(url);
        return route.abort("blockedbyclient");
      }
      if (STATE_CHANGING.has(req.method()) && !submitAllowed(this.run, url)) {
        this.blocked.push(`${req.method()} ${url}`);
        return route.abort("blockedbyclient");
      }
      return route.continue();
    });
    this.attach(this.page);
    this.context.on("page", (p) => {
      // The persona follows new tabs (target=_blank, window.open) like a person would.
      this.page = p;
      this.attach(p);
    });
    await this.applyThrottling(persona);
  }

  private attach(p: Page): void {
    // A person sees the browser's download bar; the rat is told the file name.
    p.on("download", (d) => {
      const name = d.suggestedFilename();
      const entry: DownloadInProgress = { name, done: true, told: false, saved: Promise.resolve() };
      if (this.dir) {
        // Kept in the session folder, so the rat can open the file like a person would. A second file
        // with the same name does not replace the first: "logo.svg", then "logo (1).svg", as in a browser.
        const folder = join(this.dir, "downloads");
        const file = uniqueFileName(safeFileName(name), (n) => this.downloadNames.has(n) || existsSync(join(folder, n)));
        this.downloadNames.add(file);
        entry.path = join(folder, file);
        entry.done = false;
        // saveAs resolves once the whole file is on disk: the rat is not told where it is before that.
        entry.saved = d.saveAs(entry.path).then(
          () => {
            entry.done = true;
          },
          () => {
            entry.done = true;
            entry.path = undefined;
          },
        );
      }
      this.downloads.push(entry);
    });
    p.on("console", (msg) => {
      if (msg.type() !== "error") return;
      const text = msg.text();
      // A request labrats blocked itself (route.abort): Chrome logs it with the ".Inspector" suffix. It is
      // already in the trace as "[labrats] blocked: …" and says nothing about the app. Seen with antivirus
      // web protection, which injects a script that posts to its own servers.
      if (text.includes("ERR_BLOCKED_BY_CLIENT.Inspector")) return;
      this.errors.push({ kind: "console-error", message: text.slice(0, 300) });
    });
    p.on("pageerror", (err) => this.errors.push({ kind: "page-error", message: err.message.slice(0, 300) }));
    p.setDefaultTimeout(5000);
    p.setDefaultNavigationTimeout(30_000);
  }

  private async applyThrottling(persona: Persona): Promise<void> {
    const net = NETWORK_PRESETS[persona.device.network];
    if (!net && persona.device.cpu <= 1) return;
    const cdp = await this.context.newCDPSession(this.page);
    if (net) {
      await cdp.send("Network.enable");
      await cdp.send("Network.emulateNetworkConditions", { offline: false, ...net });
    }
    if (persona.device.cpu > 1) await cdp.send("Emulation.setCPUThrottlingRate", { rate: persona.device.cpu });
  }

  drainErrors() {
    const e = this.errors;
    this.errors = [];
    return e;
  }

  drainBlocked() {
    const b = this.blocked;
    this.blocked = [];
    return b;
  }

  async drainDownloads(): Promise<Download[]> {
    if (!this.downloads.length) return [];
    // Wait for new downloads only: one the rat already knows is still downloading does not hold up every action.
    const fresh = this.downloads.filter((d) => !d.told).map((d) => d.saved);
    if (fresh.length) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        Promise.all(fresh),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, DOWNLOAD_WAIT_MS);
        }),
      ]);
      clearTimeout(timer);
    }
    const out: Download[] = [];
    const later: DownloadInProgress[] = [];
    for (const d of this.downloads) {
      if (d.done) {
        out.push({ name: d.name, path: d.path });
        continue;
      }
      // A big file: the rat sees it still downloading, and hears about it again once it is done.
      if (!d.told) out.push({ name: d.name, pending: true });
      d.told = true;
      later.push(d);
    }
    this.downloads = later;
    return out;
  }

  url(): string {
    return this.page.url();
  }

  async title(): Promise<string> {
    return this.page.title().catch(() => "");
  }

  async snapshot(): Promise<SNode[]> {
    const body = this.page.locator("body");
    try {
      return (await body.ariaSnapshotJSON({ mode: "ai", boxes: true, timeout: 5000 })) as unknown as SNode[];
    } catch {
      return [];
    }
  }

  async screenshot(path: string): Promise<void> {
    await this.page.screenshot({ path, scale: "css", timeout: 10_000 }).catch(() => undefined);
  }

  async fakeControls(): Promise<FakeControl[]> {
    const found = await this.page
      .evaluate(FAKE_CONTROLS_SCRIPT)
      .then((r) => r as FakeControl[])
      .catch(() => [] as FakeControl[]);
    // A pointer cursor alone is only a suspect. Ask the browser whether a click listener is attached.
    const suspects = found.filter((f) => !f.handler).slice(0, 25);
    if (suspects.length === 0) return found;
    const cdp = await this.context.newCDPSession(this.page).catch(() => undefined);
    if (!cdp) return found;
    try {
      for (const f of suspects) {
        const { result } = (await cdp.send("Runtime.evaluate", {
          expression: `(() => { const find = (root) => { const el = root.querySelector('[data-labrats-ref="${f.id}"]'); if (el) return el; for (const h of root.querySelectorAll("*")) if (h.shadowRoot) { const x = find(h.shadowRoot); if (x) return x; } return null; }; return find(document); })()`,
        })) as { result: { objectId?: string } };
        if (!result.objectId) continue;
        const { listeners } = (await cdp.send("DOMDebugger.getEventListeners", { objectId: result.objectId })) as {
          listeners: { type: string }[];
        };
        if (listeners.some((l) => CLICK_EVENTS.has(l.type))) f.handler = true;
      }
    } catch {
      // keep the heuristic answer
    } finally {
      await cdp.detach().catch(() => undefined);
    }
    return found;
  }

  async sight(eyes: Eyes | null): Promise<Sight | null> {
    const script = eyes ? sightScript(eyes) : HEARING_SCRIPT;
    // The snapshot reaches into iframes, so what can be seen in them is measured there too; and what an iframe
    // hides behind it (a consent dialog, often) only its own document can tell.
    const main = this.page.mainFrame();
    const frames = this.page.frames().filter((f) => f !== main).slice(0, MAX_FRAMES);
    const covers = eyes ? await Promise.all(frames.filter((f) => f.parentFrame() === main).map((f) => within(FRAME_WAIT_MS, this.frameCover(f)))) : [];
    const top = (await this.page.evaluate(eyes ? sightScript(eyes, covers.filter((c) => c !== null)) : script).catch(() => null)) as Sight | null;
    if (!top) return null;
    const inner = await Promise.all(frames.map((f) => within(FRAME_WAIT_MS, this.frameSight(f, script))));
    for (const s of inner) {
      if (!s) continue;
      top.hidden.push(...s.hidden);
      top.controls.push(...s.controls);
      top.extra.push(...s.extra);
    }
    return top;
  }

  private async frameCover(frame: Frame): Promise<FrameCover | null> {
    const box = await (await frame.frameElement()).boundingBox();
    if (!box || box.width < 2 || box.height < 2) return null;
    return { box, solid: (await frame.evaluate(FRAME_COVER_SCRIPT)) as FrameCover["solid"] };
  }

  private async frameSight(frame: Frame, script: string): Promise<Sight | null> {
    const at = await (await frame.frameElement()).boundingBox();
    if (!at || at.width < 2 || at.height < 2) return null;
    const s = (await frame.evaluate(script)) as Sight | null;
    // Boxes in a frame count from the frame's corner; the snapshot's are shifted the same way.
    for (const x of s ? [...s.hidden, ...s.controls, ...s.extra] : []) x.box = { ...x.box, x: x.box.x + at.x, y: x.box.y + at.y };
    return s;
  }

  async contrastIssues(): Promise<ContrastIssue[]> {
    return this.page
      .evaluate(CONTRAST_SCRIPT)
      .then((r) => r as ContrastIssue[])
      .catch(() => []);
  }

  async focusChangesPixels(): Promise<boolean | null> {
    const box = await this.page
      .evaluate(() => {
        const el = document.activeElement;
        if (!el || el === document.body || el === document.documentElement || el.tagName === "IFRAME") return null;
        const r = el.getBoundingClientRect();
        return { x: r.x, y: r.y, w: r.width, h: r.height, vw: innerWidth, vh: innerHeight };
      })
      .catch(() => null);
    if (!box) return null;
    const pad = 6;
    const x = Math.max(0, box.x - pad);
    const y = Math.max(0, box.y - pad);
    const width = Math.min(box.vw, box.x + box.w + pad) - x;
    const height = Math.min(box.vh, box.y + box.h + pad) - y;
    if (width < 2 || height < 2) return null;
    const shot = () =>
      this.page.screenshot({ clip: { x, y, width, height }, animations: "disabled", caret: "hide", scale: "css", timeout: 5000 });
    try {
      const focused = await shot();
      await this.page.evaluate(() => {
        const w = window as unknown as { __labratsRefocus?: HTMLElement };
        w.__labratsRefocus = document.activeElement as HTMLElement;
        w.__labratsRefocus.blur();
      });
      const unfocused = await shot();
      // Give focus back. Keyboard-driven focus keeps :focus-visible, so fall back to Shift+Tab, Tab.
      const restored = await this.page.evaluate(() => {
        const w = window as unknown as { __labratsRefocus?: HTMLElement };
        const el = w.__labratsRefocus;
        delete w.__labratsRefocus;
        if (!el) return true;
        el.focus({ preventScroll: true, focusVisible: true } as FocusOptions);
        return el.matches(":focus-visible");
      });
      if (!restored) {
        await this.page.keyboard.press("Shift+Tab");
        await this.page.keyboard.press("Tab");
      }
      return !focused.equals(unfocused);
    } catch {
      return null;
    }
  }

  private ref(ref: string) {
    return this.page.locator(refSelector(ref));
  }

  async goto(url: string): Promise<void> {
    await this.page.goto(url, { waitUntil: "commit" });
  }

  async back(): Promise<void> {
    await this.page.goBack({ waitUntil: "commit" }).catch(() => undefined);
  }

  async click(ref: string): Promise<void> {
    await this.ref(ref).click();
  }

  async tap(ref: string): Promise<void> {
    await this.ref(ref).tap();
  }

  async dispatchClick(ref: string): Promise<void> {
    // locator.dispatchEvent() can wait forever on an aria-ref selector; clicking from inside the page cannot.
    await this.ref(ref).evaluate(
      (el) => {
        if (typeof (el as HTMLElement).click === "function") (el as HTMLElement).click();
        else el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
      },
      undefined,
      { timeout: 5000 },
    );
  }

  async clickAt(x: number, y: number): Promise<void> {
    await this.page.mouse.click(x, y);
  }

  async hover(ref: string): Promise<void> {
    await this.ref(ref).hover();
  }

  async type(ref: string | undefined, text: string, delayMs: number, replace = false): Promise<void> {
    if (ref) await this.ref(ref).click();
    if (replace) {
      await this.page.keyboard.press("ControlOrMeta+a");
      await this.page.keyboard.press("Backspace");
    }
    await this.page.keyboard.type(text, { delay: delayMs });
  }

  async press(key: string): Promise<void> {
    await this.page.keyboard.press(key);
  }

  async select(ref: string, option: string): Promise<void> {
    const loc = this.ref(ref);
    try {
      await loc.selectOption({ label: option });
    } catch {
      await loc.selectOption(option);
    }
  }

  async check(ref: string): Promise<void> {
    await this.ref(ref).click();
  }

  async visibleText(ref: string): Promise<string | null> {
    return this.ref(ref)
      .evaluate(visibleTextOf)
      .catch(() => null);
  }

  async focus(ref: string): Promise<boolean> {
    const loc = this.ref(ref);
    await loc.focus();
    return loc.evaluate((el) => el === document.activeElement || el.contains(document.activeElement));
  }

  async scroll(deltaX: number, deltaY: number, ref?: string): Promise<void> {
    if (ref) {
      const box = await this.ref(ref).boundingBox();
      const vp = this.page.viewportSize();
      // The pointer goes over the part of the area that is on screen, as a hand would put it.
      const middle = (from: number, size: number, max: number) => (Math.max(from, 0) + Math.min(from + size, max)) / 2;
      if (box && vp) await this.page.mouse.move(middle(box.x, box.width, vp.width), middle(box.y, box.height, vp.height));
    }
    await this.page.mouse.wheel(deltaX, deltaY);
  }

  async wait(ms: number): Promise<void> {
    await this.page.waitForTimeout(ms);
  }

  async settle(): Promise<number> {
    const start = Date.now();
    await this.page.waitForLoadState("domcontentloaded", { timeout: 8000 }).catch(() => undefined);
    await this.page.waitForLoadState("networkidle", { timeout: 1500 }).catch(() => undefined);
    await this.page.waitForTimeout(200);
    return Date.now() - start;
  }

  async focusInfo(): Promise<FocusInfo | null> {
    return this.page
      .evaluate(FOCUS_INFO_SCRIPT)
      .then((r) => r as FocusInfo | null)
      .catch(() => null);
  }

  async focusThrownAway(): Promise<LostFocus | null> {
    return this.page
      .evaluate(FOCUS_LOST_SCRIPT)
      .then((r) => r as LostFocus | null)
      .catch(() => null);
  }

  async close(videoPath?: string): Promise<string | undefined> {
    const video = this.page.video();
    await this.context.close().catch(() => undefined);
    if (!video || !videoPath) return undefined;
    try {
      const recorded = await video.path();
      renameSync(recorded, videoPath);
      rmSync(dirname(recorded), { recursive: true, force: true });
      return videoPath;
    } catch {
      return undefined;
    }
  }
}
