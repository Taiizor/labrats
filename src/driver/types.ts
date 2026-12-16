import type { FakeControl, SNode } from "../constraints.ts";

/** Runs in the page. Shared by all drivers so they detect fake controls identically. */
export const FAKE_CONTROLS_SCRIPT = `(() => {
  for (const el of document.querySelectorAll('[data-labrats-ref^="c"]')) el.removeAttribute("data-labrats-ref");
  const semantic = '[data-labrats-ref],a[href],button,summary,label,select,input,textarea,option,[role=button],[role=link],[role=menuitem],[role=tab],[role=checkbox],[role=radio],[role=switch],[role=option],[role=combobox],[role=textbox]';
  const out = [];
  let i = 0;
  for (const el of document.body ? document.body.querySelectorAll("*") : []) {
    if (/^(svg|path|g|use|script|style|template|noscript)$/i.test(el.tagName)) continue;
    if (el.closest(semantic)) continue;
    const cs = getComputedStyle(el);
    if (cs.visibility === "hidden" || cs.display === "none") continue;
    const handler = typeof el.onclick === "function" || el.hasAttribute("onclick");
    const pointer = cs.cursor === "pointer";
    const parentPointer = el.parentElement && getComputedStyle(el.parentElement).cursor === "pointer";
    if (!handler && !(pointer && !parentPointer)) continue;
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) continue;
    const id = "c" + ++i;
    el.setAttribute("data-labrats-ref", id);
    const text = (el.getAttribute("aria-label") || el.innerText || el.textContent || "").trim().replace(/\\s+/g, " ").slice(0, 80);
    out.push({ id, text, box: { x: r.x, y: r.y, width: r.width, height: r.height } });
  }
  return out;
})()`;

/** Locator selector for a ref: `e<n>` from the accessibility snapshot, `c<n>` for tagged fake controls. */
export function refSelector(ref: string): string {
  return ref.startsWith("c") ? `[data-labrats-ref="${ref}"]` : `aria-ref=${ref}`;
}
import type { Persona } from "../persona.ts";
import type { RunMeta } from "../trace.ts";

export interface FocusInfo {
  /** Stable-ish key for the focused element, used to detect focus loops. */
  key: string;
  description: string;
  /** Whether a focus indicator (outline or box-shadow) is drawn. */
  indicatorVisible: boolean;
}

export interface PageEvents {
  /** Console errors and uncaught page errors since the last call. */
  drainErrors(): { kind: "console-error" | "page-error"; message: string }[];
  /** Navigations the allowlist blocked since the last call. */
  drainBlocked(): string[];
}

/** One persona's browser tab. Everything a session needs, nothing persona-specific. */
export interface DriverPage extends PageEvents {
  url(): string;
  title(): Promise<string>;
  snapshot(): Promise<SNode[]>;
  /**
   * Find elements that react to clicks but are not controls, tag them so `c<n>` refs can reach them,
   * and return them. Call right after `snapshot()`.
   */
  fakeControls(): Promise<FakeControl[]>;
  screenshot(path: string): Promise<void>;
  goto(url: string): Promise<void>;
  back(): Promise<void>;
  click(ref: string): Promise<void>;
  tap(ref: string): Promise<void>;
  clickAt(x: number, y: number): Promise<void>;
  hover(ref: string): Promise<void>;
  /**
   * Type into the element with `ref` (clicking it first), or into whatever has focus when `ref` is
   * undefined. `replace` selects the existing text first, like a person pressing Ctrl+A.
   */
  type(ref: string | undefined, text: string, delayMs: number, replace?: boolean): Promise<void>;
  press(key: string): Promise<void>;
  select(ref: string, option: string): Promise<void>;
  check(ref: string): Promise<void>;
  /** Move keyboard focus to `ref`. Resolves to whether focus actually landed there. */
  focus(ref: string): Promise<boolean>;
  scroll(deltaY: number): Promise<void>;
  wait(ms: number): Promise<void>;
  /** Wait for the page to settle after an action. Resolves to the time it took in ms. */
  settle(): Promise<number>;
  focusInfo(): Promise<FocusInfo | null>;
  /** Saves the recording when the run records video. Returns its path. */
  close(videoPath?: string): Promise<string | undefined>;
}

export interface Driver {
  readonly name: string;
  /** `dir` is the session directory; drivers that record video write there. */
  newPage(persona: Persona, run: RunMeta, dir: string): Promise<DriverPage>;
  shutdown(): Promise<void>;
}

export const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]", "0.0.0.0"]);

export function isLocalHost(host: string): boolean {
  return LOCAL_HOSTS.has(host) || host.endsWith(".localhost");
}

/** The allowlist rule shared by all drivers: may the persona navigate to `url`? */
export function navigationAllowed(run: RunMeta, url: string): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (u.protocol === "about:" || u.protocol === "data:" || u.protocol === "blob:") return true;
  if (u.protocol !== "http:" && u.protocol !== "https:") return false;
  return run.allowHosts.includes(u.hostname) || isLocalHost(u.hostname);
}

/** May a state-changing request (POST, PUT, PATCH, DELETE) go to `url`? */
export function submitAllowed(run: RunMeta, url: string): boolean {
  try {
    const host = new URL(url).hostname;
    return run.allowSubmit || isLocalHost(host);
  } catch {
    return false;
  }
}
