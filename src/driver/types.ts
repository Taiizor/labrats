import type { Box, Eyes, FakeControl, Sight, SNode } from "../constraints.ts";
import type { Persona } from "../persona.ts";
import type { RunMeta } from "../trace.ts";

/**
 * Locator selector for a ref: `e<n>` (or `f<n>e<n>` inside an iframe) from the accessibility snapshot,
 * `c<n>` for tagged fake controls.
 */
export function refSelector(ref: string): string {
  return ref.startsWith("c") ? `[data-labrats-ref="${ref}"]` : `aria-ref=${ref}`;
}

export interface FocusInfo {
  /** Stable-ish key for the focused element, used to detect focus loops. */
  key: string;
  description: string;
  tag: string;
  box: Box;
  /** Style heuristic: an outline or box-shadow is drawn. Drivers that can compare pixels refine this. */
  indicatorVisible: boolean;
  /** Focus is inside a dialog (role=dialog, aria-modal or an open <dialog>). */
  inDialog: boolean;
  /** Number of visible, keyboard-reachable elements on the page. */
  tabbables: number;
}

/** An element the page took focus away from: by its name, and by the words on it (all a sighted person has to go by). */
export interface LostFocus {
  description: string;
  words: string;
}

/** Visible text whose contrast against its background is below WCAG AA. */
export interface ContrastIssue {
  text: string;
  ratio: number;
  required: number;
  fg: string;
  bg: string;
  box: Box;
  placeholder: boolean;
}

/** A file the browser downloaded. */
export interface Download {
  /** The name the site gave it. */
  name: string;
  /** Where it was saved. Only set once the whole file is on disk. */
  path?: string;
  /** Still downloading: it is reported again, with its path, when it is done. */
  pending?: boolean;
}

export interface PageEvents {
  /** Console errors and uncaught page errors since the last call. */
  drainErrors(): { kind: "console-error" | "page-error"; message: string }[];
  /** Navigations the allowlist blocked since the last call. */
  drainBlocked(): string[];
  /**
   * Files the browser downloaded since the last call, where the driver can see them. Waits a little for
   * downloads in progress, so a `path` always points at a complete file.
   */
  drainDownloads?(): Promise<Download[]>;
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
  /**
   * What a person with these eyes can see of the text and controls in the viewport (`sightScript`); without
   * eyes, what a screen reader passes over (`HEARING_SCRIPT`). Null when it could not be measured. Call after
   * `fakeControls()`, whose tags it uses.
   */
  sight(eyes: Eyes | null): Promise<Sight | null>;
  screenshot(path: string): Promise<void>;
  goto(url: string): Promise<void>;
  back(): Promise<void>;
  click(ref: string): Promise<void>;
  tap(ref: string): Promise<void>;
  clickAt(x: number, y: number): Promise<void>;
  /**
   * Fire a click on the element itself, without pointer hit-testing: what a screen reader does when the
   * user presses Enter on something announced as "clickable". Overlays do not block it.
   */
  dispatchClick(ref: string): Promise<void>;
  hover(ref: string): Promise<void>;
  /**
   * Type into the element with `ref` (clicking it first), or into whatever has focus when `ref` is
   * undefined. `replace` selects the existing text first, like a person pressing Ctrl+A.
   */
  type(ref: string | undefined, text: string, delayMs: number, replace?: boolean): Promise<void>;
  press(key: string): Promise<void>;
  select(ref: string, option: string): Promise<void>;
  check(ref: string): Promise<void>;
  /** The text a sighted person reads on `ref` (not its accessible name); null when it cannot be read. */
  visibleText?(ref: string): Promise<string | null>;
  /** Move keyboard focus to `ref`. Resolves to whether focus actually landed there. */
  focus(ref: string): Promise<boolean>;
  /** Scroll the page, or with `ref` the area it names. */
  scroll(deltaX: number, deltaY: number, ref?: string): Promise<void>;
  wait(ms: number): Promise<void>;
  /** Wait for the page to settle after an action. Resolves to the time it took in ms. */
  settle(): Promise<number>;
  focusInfo(): Promise<FocusInfo | null>;
  /**
   * Right after a key press that left nothing focused: the element the page took focus away from as soon as
   * it arrived (`onfocus="blur()"`), or null when focus simply left the page.
   */
  focusThrownAway?(): Promise<LostFocus | null>;
  /**
   * Compare how the focused element looks with and without focus. Resolves to whether anything changes
   * on screen, or null when the driver cannot tell (callers then fall back to `indicatorVisible`).
   */
  focusChangesPixels?(): Promise<boolean | null>;
  /** Visible text in the viewport that fails WCAG AA contrast. */
  contrastIssues(): Promise<ContrastIssue[]>;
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
