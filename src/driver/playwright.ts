import { renameSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright-core";
import { type FakeControl, NETWORK_PRESETS, type SNode, visionInitScript } from "../constraints.ts";
import { resolveDevice, type Persona } from "../persona.ts";
import type { RunMeta } from "../trace.ts";
import { UserError } from "../util.ts";
import {
  type Driver,
  type DriverPage,
  FAKE_CONTROLS_SCRIPT,
  type FocusInfo,
  navigationAllowed,
  refSelector,
  submitAllowed,
} from "./types.ts";
import { FOCUS_INFO_SCRIPT } from "./page-scripts.ts";

const STATE_CHANGING = new Set(["POST", "PUT", "PATCH", "DELETE"]);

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
    `No browser found for labrats.\nInstall one with:  npx playwright install chromium\nor point LABRATS_CHROMIUM at a Chrome/Chromium binary.\n(${errors.join(" | ")})`,
  );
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
      recordVideo: run.video ? { dir: join(dir, "video-tmp"), size: device.viewport } : undefined,
    });
    const script = visionInitScript(persona);
    if (script) await context.addInitScript({ content: script });
    const page = await context.newPage();
    const pwPage = new PwPage(context, page, run);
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
  private blocked: string[] = [];

  constructor(
    private readonly context: BrowserContext,
    private page: Page,
    private readonly run: RunMeta,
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
    p.on("console", (msg) => {
      if (msg.type() === "error") this.errors.push({ kind: "console-error", message: msg.text().slice(0, 300) });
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
    return this.page.evaluate(FAKE_CONTROLS_SCRIPT).then((r) => r as FakeControl[]).catch(() => []);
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

  async focus(ref: string): Promise<boolean> {
    const loc = this.ref(ref);
    await loc.focus();
    return loc.evaluate((el) => el === document.activeElement || el.contains(document.activeElement));
  }

  async scroll(deltaY: number): Promise<void> {
    await this.page.mouse.wheel(0, deltaY);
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
