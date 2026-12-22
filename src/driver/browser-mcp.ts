import { writeFileSync } from "node:fs";
import { COLOR_MATRICES, type Eyes, type FakeControl, NETWORK_PRESETS, type Sight, type SNode } from "../constraints.ts";
import { resolveDevice, type Persona } from "../persona.ts";
import type { RunMeta } from "../trace.ts";
import { UserError } from "../util.ts";
import { BridgeClient, type BridgeOptions } from "./bridge.ts";
import { CONTRAST_SCRIPT, DOM_SNAPSHOT_SCRIPT, FAKE_CONTROLS_SCRIPT, FOCUS_INFO_SCRIPT, FOCUS_LOST_SCRIPT, HEARING_SCRIPT, sightScript, VISIBLE_TEXT_FN } from "./page-scripts.ts";
import { type ContrastIssue, type Driver, type DriverPage, type FocusInfo, isLocalHost, type LostFocus, navigationAllowed } from "./types.ts";

/**
 * page_screenshot brings the tab to the front and captures the visible tab. With several rats in one
 * browser, two captures at once could grab each other's tab, so captures take turns.
 */
let captureQueue: Promise<unknown> = Promise.resolve();
/**
 * A JavaScript string literal for code that runs in the page. JSON.stringify leaves <, >, / and the
 * line separators U+2028/U+2029 as they are; escape them too, so the value can never end the code early.
 */
export function jsString(value: string): string {
  return JSON.stringify(value).replace(/[<>/\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
}

const TRUSTED_KEYS = new Set(["Enter", "Tab", "Escape", "Backspace", "Delete", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End", "PageUp", "PageDown"]);
const MODIFIER_BITS: Record<string, number> = { alt: 1, control: 2, ctrl: 2, meta: 4, cmd: 4, shift: 8 };

/** A labrats key ("Shift+Tab", "Space", "a") as browser-mcp's trusted_key payload, or undefined if it has none. */
export function trustedKey(spec: string): { key: string; modifiers?: number } | undefined {
  const parts = spec.split("+");
  let name = parts.pop() ?? "";
  if (name === "" && spec.endsWith("+")) name = "+";
  let modifiers = 0;
  for (const m of parts) {
    const bit = MODIFIER_BITS[m.toLowerCase()];
    if (bit === undefined) return undefined;
    modifiers |= bit;
  }
  if (name === "Space") name = " ";
  if (!TRUSTED_KEYS.has(name) && [...name].length !== 1) return undefined;
  return modifiers ? { key: name, modifiers } : { key: name };
}

function serialCapture<T>(fn: () => Promise<T>): Promise<T> {
  const next = captureQueue.then(fn, fn);
  captureQueue = next.catch(() => undefined);
  return next;
}

/**
 * Drives the user's own browser through browser-mcp (https://github.com/Taiizor/browser-mcp): real
 * profile, real logins. Each rat gets its own tab. The accessibility tree is approximated from the DOM,
 * and requests cannot be intercepted, so state-changing requests are not blocked: labrats refuses to
 * start on a non-local host unless the run was created with --allow-submit.
 */
export class BrowserMcpDriver implements Driver {
  readonly name = "browser-mcp";
  private client: Promise<BridgeClient> | undefined;

  constructor(private readonly opts: BridgeOptions = {}) {}

  private bridge(): Promise<BridgeClient> {
    if (!this.client) {
      const c = new BridgeClient(this.opts);
      this.client = c.connect().then(() => c);
      this.client.catch(() => {
        this.client = undefined;
      });
    }
    return this.client;
  }

  async newPage(persona: Persona, run: RunMeta, _dir: string): Promise<DriverPage> {
    const host = new URL(run.url).hostname;
    if (!isLocalHost(host) && !run.allowSubmit) {
      throw new UserError(
        "The browser-mcp driver uses your real browser and cannot block form submissions. For a non-local site, create the run with --allow-submit to confirm that the rats may submit forms there.",
      );
    }
    const bridge = await this.bridge();
    await bridge.checkPermissions();
    const created = await bridge.send<{ id: number }>("tab_create", { url: "about:blank", active: true });
    const page = new BmcpPage(bridge, created.id, run, persona);
    await page.init();
    return page;
  }

  async shutdown(): Promise<void> {
    if (this.client) (await this.client.catch(() => undefined))?.close();
    this.client = undefined;
  }
}

class BmcpPage implements DriverPage {
  private currentUrl = "about:blank";
  private blocked: string[] = [];
  private errors: { kind: "console-error" | "page-error"; message: string }[] = [];
  private lastConsoleTs = 0;

  constructor(
    private readonly bridge: BridgeClient,
    private readonly tabId: number,
    private readonly run: RunMeta,
    private readonly persona: Persona,
  ) {}

  private send<T>(action: string, payload: Record<string, unknown> = {}, timeoutMs?: number): Promise<T> {
    return this.bridge.send<T>(action, payload, this.tabId, timeoutMs);
  }

  private async js<T>(expression: string): Promise<T> {
    const r = await this.send<{ value: T }>("js_evaluate", { expression, awaitPromise: true });
    return r.value;
  }

  async init(): Promise<void> {
    const d = resolveDevice(this.persona);
    await this.send("emulation_viewport", {
      width: d.viewport.width,
      height: d.viewport.height,
      deviceScaleFactor: d.deviceScaleFactor,
      mobile: d.isMobile,
      touch: d.hasTouch,
    });
    const net = NETWORK_PRESETS[this.persona.device.network];
    if (net) await this.send("network_throttle", { profile: "custom", ...net });
    if (this.persona.device.cpu > 1) await this.send("emulation_cpu", { rate: this.persona.device.cpu });
  }

  /** browser-mcp has no init scripts: re-apply the persona's eyes after every navigation. */
  private async applyVision(): Promise<void> {
    const cv = this.persona.senses.color_vision;
    const blur = this.persona.senses.blur;
    if (cv === "normal" && blur === 0) return;
    const filters = [cv !== "normal" ? "url(#labrats-cv)" : "", blur > 0 ? `blur(${blur}px)` : ""].filter(Boolean).join(" ");
    const matrix = cv !== "normal" ? COLOR_MATRICES[cv] : "";
    await this.js(`(() => {
      if (document.getElementById("labrats-vision")) return true;
      const style = document.createElement("style");
      style.id = "labrats-vision";
      style.textContent = "html { filter: ${filters} !important; }";
      document.documentElement.appendChild(style);
      ${matrix ? `const h = document.createElement("div"); h.setAttribute("aria-hidden","true"); h.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg" style="position:absolute;width:0;height:0"><filter id="labrats-cv"><feColorMatrix type="matrix" values="${matrix}"/></filter></svg>'; document.body.appendChild(h);` : ""}
      return true;
    })()`).catch(() => undefined);
  }

  drainErrors() {
    const e = this.errors;
    this.errors = [];
    return e;
  }

  /** Pull console errors for this tab that arrived since the last pull. */
  private async pullConsoleErrors(): Promise<void> {
    const r = await this.send<{ logs?: { level: string; text: string; ts?: number }[] }>("console_get", {
      level: "error",
      limit: 50,
    }).catch(() => undefined);
    for (const log of r?.logs ?? []) {
      const ts = log.ts ?? 0;
      if (ts <= this.lastConsoleTs) continue;
      this.lastConsoleTs = ts;
      this.errors.push({ kind: "console-error", message: String(log.text).slice(0, 300) });
    }
  }

  drainBlocked() {
    const b = this.blocked;
    this.blocked = [];
    return b;
  }

  url(): string {
    return this.currentUrl;
  }

  async title(): Promise<string> {
    return this.js<string>("document.title").catch(() => "");
  }

  async snapshot(): Promise<SNode[]> {
    return this.js<SNode[]>(DOM_SNAPSHOT_SCRIPT).catch(() => []);
  }

  async fakeControls(): Promise<FakeControl[]> {
    return this.js<FakeControl[]>(FAKE_CONTROLS_SCRIPT).catch(() => []);
  }

  async sight(eyes: Eyes | null): Promise<Sight | null> {
    return this.js<Sight | null>(eyes ? sightScript(eyes) : HEARING_SCRIPT).catch(() => null);
  }

  async contrastIssues(): Promise<ContrastIssue[]> {
    return this.js<ContrastIssue[]>(CONTRAST_SCRIPT).catch(() => []);
  }

  async screenshot(path: string): Promise<void> {
    // Page.captureScreenshot through the tab's debugger captures exactly the emulated viewport. page_screenshot
    // captures the whole window (with blank space around a smaller emulated viewport), so it is the fallback.
    const cdp = await this.send<{ result?: { data?: string } }>("cdp_send", {
      method: "Page.captureScreenshot",
      params: { format: "png" },
    }).catch(() => undefined);
    let data = cdp?.result?.data;
    if (!data) {
      const r = await serialCapture(() => this.send<{ dataUrl?: string }>("page_screenshot", {})).catch(() => undefined);
      data = r?.dataUrl?.replace(/^data:image\/png;base64,/, "");
    }
    if (data) writeFileSync(path, Buffer.from(data, "base64"));
  }

  /** A selector as a string literal inside code that runs in the page. */
  private selLiteral(ref: string): string {
    return jsString(this.sel(ref));
  }

  private sel(ref: string): string {
    return `[data-labrats-ref="${ref}"]`;
  }

  async goto(url: string): Promise<void> {
    await this.send("tab_navigate", { url }).catch((err: Error) => {
      if (!/Site blocked/.test(err.message)) throw err;
      throw new UserError(`The browser-mcp extension keeps agents off ${new URL(url).host}: allow it in the Sites tab of its popup.`);
    });
  }

  async back(): Promise<void> {
    await this.send("tab_back");
  }

  async click(ref: string): Promise<void> {
    await this.send("dom_click", { selector: this.sel(ref) });
  }

  async tap(ref: string): Promise<void> {
    await this.click(ref);
  }

  async dispatchClick(ref: string): Promise<void> {
    const ok = await this.js<boolean>(
      `(() => { const el = document.querySelector(${this.selLiteral(ref)}); if (!el) return false; el.click(); return true; })()`,
    );
    if (!ok) throw new Error(`Element ${ref} is gone.`);
  }

  async clickAt(x: number, y: number): Promise<void> {
    await this.js(`(() => { const el = document.elementFromPoint(${x}, ${y}); if (el) el.click(); return !!el; })()`);
  }

  async hover(ref: string): Promise<void> {
    await this.send("dom_hover", { selector: this.sel(ref) });
  }

  async type(ref: string | undefined, text: string, delayMs: number, replace = false): Promise<void> {
    let selector = ref ? this.sel(ref) : undefined;
    if (!selector) {
      const tagged = await this.js<boolean>(
        `(() => { const el = document.activeElement; if (!el || el === document.body) return false; el.setAttribute("data-labrats-ref", "focused"); return true; })()`,
      );
      if (!tagged) throw new UserError("Nothing has keyboard focus, so the text went nowhere.");
      selector = '[data-labrats-ref="focused"]';
    } else {
      await this.click(ref!);
    }
    await this.send("dom_type", { selector, text, delayMs, clearFirst: replace }, 60_000);
  }

  /** Whether trusted_key (real key events through CDP) works here; undefined until the first key. */
  private trustedKeys: boolean | undefined;

  async press(key: string): Promise<void> {
    // Real keys through CDP when the extension allows it. keyboard_press only emulates a few defaults
    // (Enter, Tab, Space, Backspace, typing), so with it Escape does not close a native <dialog>, for one.
    const trusted = this.trustedKeys === false ? undefined : trustedKey(key);
    if (trusted) {
      try {
        await this.send("trusted_key", trusted);
        this.trustedKeys = true;
        return;
      } catch (err) {
        if (this.trustedKeys === true) throw err; // it worked before: this is a real failure
        this.trustedKeys = false; // switched off (Trusted Input) or unavailable: emulate from now on
      }
    }
    await this.send("keyboard_press", { key });
  }

  async select(ref: string, option: string): Promise<void> {
    await this.send("dom_select", { selector: this.sel(ref), value: option });
  }

  async check(ref: string): Promise<void> {
    await this.click(ref);
  }

  async visibleText(ref: string): Promise<string | null> {
    return this.js<string | null>(
      `(() => { const el = document.querySelector(${this.selLiteral(ref)}); return el ? (${VISIBLE_TEXT_FN})(el) : null; })()`,
    ).catch(() => null);
  }

  async focus(ref: string): Promise<boolean> {
    await this.send("dom_focus", { selector: this.sel(ref) });
    return this.js<boolean>(
      `(() => { const el = document.querySelector(${this.selLiteral(ref)}); return !!el && (el === document.activeElement || el.contains(document.activeElement)); })()`,
    );
  }

  async scroll(deltaX: number, deltaY: number, ref?: string): Promise<void> {
    if (ref || deltaX) {
      const what = ref ? `document.querySelector(${this.selLiteral(ref)})` : "window";
      await this.js(`(() => { const el = ${what}; if (el) el.scrollBy(${Math.round(deltaX)}, ${Math.round(deltaY)}); return !!el; })()`);
      return;
    }
    await this.send("dom_scroll", { direction: deltaY >= 0 ? "down" : "up", pixels: Math.abs(Math.round(deltaY)) });
  }

  async wait(ms: number): Promise<void> {
    await new Promise((r) => setTimeout(r, ms));
  }

  async settle(): Promise<number> {
    const start = Date.now();
    const deadline = start + 8000;
    while (Date.now() < deadline) {
      const state = await this.js<{ ready: string; url: string }>("({ ready: document.readyState, url: location.href })").catch(() => undefined);
      if (state) {
        this.currentUrl = state.url;
        if (state.ready === "complete") break;
      }
      await new Promise((r) => setTimeout(r, 250));
    }
    if (!navigationAllowed(this.run, this.currentUrl)) {
      this.blocked.push(this.currentUrl);
      await this.back().catch(() => undefined);
      const back = await this.js<string>("location.href").catch(() => undefined);
      if (back) this.currentUrl = back;
    }
    await this.applyVision();
    await new Promise((r) => setTimeout(r, 300));
    await this.pullConsoleErrors();
    return Date.now() - start;
  }

  async focusInfo(): Promise<FocusInfo | null> {
    return this.js<FocusInfo | null>(FOCUS_INFO_SCRIPT).catch(() => null);
  }

  async focusThrownAway(): Promise<LostFocus | null> {
    return this.js<LostFocus | null>(FOCUS_LOST_SCRIPT).catch(() => null);
  }

  async close(): Promise<string | undefined> {
    await this.send("network_throttle", { profile: "online" }).catch(() => undefined);
    // The tab is in the user's own browser: if it stays open, say so in the daemon log.
    await this.send("tab_close").catch((err) =>
      process.stderr.write(`[labrats] browser-mcp could not close tab ${this.tabId}: ${(err as Error).message}\n`),
    );
    return undefined;
  }
}
