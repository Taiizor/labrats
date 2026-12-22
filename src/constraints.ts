import { effectiveInput, type Persona } from "./persona.ts";

/** A node of Playwright's `ariaSnapshotJSON({ mode: "ai", boxes: true })`. */
export interface SNode {
  role: string;
  name?: string;
  text?: string;
  ref?: string;
  cursor?: string;
  box?: Box;
  children?: SNode[];
  url?: string;
  placeholder?: string;
  active?: boolean;
  checked?: boolean | "mixed";
  disabled?: boolean;
  expanded?: boolean;
  selected?: boolean;
  pressed?: boolean | "mixed";
  invalid?: boolean | string;
  level?: number;
  /** On screen, but hidden from assistive technology. */
  ariaHidden?: boolean;
  /** What a sighted person can tell about this element (set by `applySight`). */
  sight?: SeenControl;
  /** Text that is on screen, but too faint for this persona to read. */
  faint?: boolean;
  [key: string]: unknown;
}

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** What the persona's eyes do to colours, and the contrast below which they cannot read. See eyesOf(). */
export interface Eyes {
  /** 3x3 colour-vision matrix in linear RGB (the one the page is filtered with), or null for full colour vision. */
  matrix: number[] | null;
  /** Text under this contrast ratio is there, but too faint to read. 1 = no such limit. */
  minContrast: number;
}

/** Why something on the page cannot be seen. The scroll ones: it is further along in an area that scrolls on its own. */
export type Unseen = "gone" | "faint" | "icon" | "above" | "below" | `scroll-${"up" | "down" | "left" | "right"}`;

/** A control, or another element that can carry a name, as a sighted person sees it. */
export interface SeenControl {
  box: Box;
  /** A control rather than a heading, a cell... */
  control: boolean;
  /** Something that holds others and is named by a part of itself: a figure by its caption, a group by its legend. */
  holder?: boolean;
  /** The words visibly on it or, for a field, on its label. */
  label: string;
  /** It has words, but they are too faint for this persona to read. */
  faint?: boolean;
  /** Shown in an empty field. */
  placeholder?: string;
  /** What a closed drop-down shows. */
  value?: string;
  /** What pointing at it brings up. */
  tooltip?: string;
  why?: Unseen;
}

/** What `sightScript` measured in the page. */
export interface Sight {
  /** Runs of text that cannot be seen; `box` is the element they are in. `elsewhere`: the same words can be seen in another place. */
  hidden: { text: string; box: Box; why: Unseen; elsewhere?: boolean }[];
  controls: SeenControl[];
  /** Text on screen that is hidden from the accessibility tree (`aria-hidden`). */
  extra: { text: string; box: Box }[];
  /** Areas that scroll on their own, with the number of items out of sight each way. */
  areas: { ref: string; box: Box; up: number; down: number; left: number; right: number }[];
  /** What is on the screen in page pixels: more than the device's own when a phone shows a desktop page zoomed out. */
  viewport?: { width: number; height: number };
}

export const INTERACTIVE_ROLES = new Set([
  "button",
  "link",
  "textbox",
  "searchbox",
  "checkbox",
  "radio",
  "combobox",
  "listbox",
  "option",
  "menuitem",
  "menuitemcheckbox",
  "menuitemradio",
  "tab",
  "switch",
  "slider",
  "spinbutton",
  "treeitem",
]);

export const TEXT_ENTRY_ROLES = new Set(["textbox", "searchbox", "combobox", "spinbutton"]);

const TRANSPARENT_ROLES = new Set([
  "generic",
  "none",
  "presentation",
  "group",
  "paragraph",
  "list",
  "listitem",
  "text",
  "strong",
  "emphasis",
  "mark",
  "time",
  "subscript",
  "superscript",
  "code",
  "deletion",
  "insertion",
]);

function hasInteractiveDescendant(node: SNode): boolean {
  return (node.children ?? []).some((c) => INTERACTIVE_ROLES.has(c.role) || c.cursor === "pointer" || hasInteractiveDescendant(c));
}

/** What a control is called: its accessible name, or the text inside it. */
export function controlLabel(node: SNode): string {
  return (node.name || node.text || collectText({ ...node, name: undefined, text: undefined })).trim();
}

/** A label like "0", "×" or "→" tells nobody what the control does; "W3C" or "Q&A" does. */
export function labelIsUnclear(label: string): boolean {
  return (label.match(/\p{L}/gu) ?? []).length < 2;
}

export interface RenderOptions {
  mode: "screen" | "screen-reader";
  viewport: { width: number; height: number };
  readingChars?: number;
  /**
   * Lines the persona has already read this session (see `readingKey`). They are shown but cost no reading
   * budget: nobody re-reads a sticky menu on every look.
   */
  alreadyRead?: ReadonlySet<string>;
  /** Whether the persona can tell which element has focus. False when the page draws no focus indicator. */
  showFocus?: boolean;
  /**
   * What is visible in the page, already put into the snapshot with `applySight`. The `screen` text then says
   * only what is on screen. Without it, names come from the accessibility tree.
   */
  sight?: Sight;
  /** False when the persona's mind gets no screenshots: pictures and icons are then described by their name. */
  pictures?: boolean;
  /** Whether the persona can point at things (to scroll one area of the page). */
  pointer?: boolean;
  /** Do not shorten long texts. For checks; a rat gets the first 117 characters of each. */
  fullText?: boolean;
}

export interface Rendered {
  text: string;
  /** Refs the persona actually perceived (visible and read before the reading budget ran out). */
  refs: Map<string, SNode>;
  truncated: boolean;
  hiddenAbove: number;
  hiddenBelow: number;
  focused?: SNode;
  /** Interactive elements without an accessible name that the persona came across. */
  unlabeled: SNode[];
  /** Elements that look clickable (pointer cursor) but are not exposed as controls. */
  fakeControls: SNode[];
}

type Visibility = "visible" | "above" | "below" | "beside";

function visibility(box: Box | undefined, vp: RenderOptions["viewport"]): Visibility {
  if (!box) return "visible";
  if (box.width <= 0 || box.height <= 0) return "beside";
  if (box.y + box.height <= 0) return "above";
  if (box.y >= vp.height) return "below";
  if (box.x + box.width <= 0 || box.x >= vp.width) return "beside";
  return "visible";
}

function countMeaningful(node: SNode): number {
  let n = node.name || node.text || INTERACTIVE_ROLES.has(node.role) ? 1 : 0;
  for (const c of node.children ?? []) n += countMeaningful(c);
  return Math.max(n, 1);
}

/** Roles whose name is the text inside them. */
const NAMED_BY_TEXT = new Set(["heading", "cell", "gridcell", "columnheader", "rowheader", "row", "caption", "tooltip"]);

const CHECKABLE_ROLES = new Set(["checkbox", "radio", "switch", "menuitemcheckbox", "menuitemradio"]);

/**
 * The states told with a control. On screen, a state is told only when it is drawn as a shape (a tick, a
 * greyed-out button). The others are in the code, and on screen a colour at most: the picture has to show them.
 */
function flags(node: SNode, showFocus: boolean, sr: boolean): string {
  const out: string[] = [];
  if (node.active && showFocus) out.push("focused");
  if (node.checked === true) out.push("checked");
  else if (node.checked === "mixed") out.push("partly checked");
  else if (CHECKABLE_ROLES.has(node.role)) out.push("not checked"); // what NVDA says; silence would be ambiguous
  if (node.disabled) out.push("disabled");
  if (sr && node.expanded === true) out.push("expanded");
  if (sr && node.expanded === false) out.push("collapsed");
  if (node.selected && (sr || node.role === "option")) out.push("selected");
  if (sr && node.pressed === true) out.push("pressed");
  if (sr && node.invalid) out.push("invalid");
  if (node.role === "heading" && node.level) out.push(`level ${node.level}`);
  return out.length ? ` (${out.join(", ")})` : "";
}

function quoted(s: string, full = false): string {
  return JSON.stringify(s.length > 120 && !full ? `${s.slice(0, 117)}...` : s);
}

/** Playwright's snapshot also has what is on screen but `aria-hidden`: a screen reader passes over it. */
function announced(nodes: SNode[]): SNode[] {
  return nodes.filter((n) => n.ariaHidden !== true).map((n) => (n.children ? { ...n, children: announced(n.children) } : n));
}

/**
 * Render a snapshot the way a given persona perceives it.
 *
 * - `screen`: only what is inside the viewport; everything else is summarised as "N more below".
 *   Unnamed wrappers are flattened. A `div` with a pointer cursor shows up as "clickable", because a
 *   sighted user sees it as a button. With `sight`, a control is told by the words visibly on it (or by its
 *   place, when there are none), and what cannot be seen is left out.
 * - `screen-reader`: the whole page in reading order, but only real controls get a ref. A `div` with a
 *   known click handler is announced as "clickable" (as NVDA does in Chrome); one that only has a pointer
 *   cursor is plain text.
 */
export function renderSnapshot(roots: SNode[], opts: RenderOptions): Rendered {
  const lines: string[] = [];
  const refs = new Map<string, SNode>();
  const unlabeled: SNode[] = [];
  const fakeControls: SNode[] = [];
  let chars = 0;
  let truncated = false;
  let hiddenAbove = 0;
  let hiddenBelow = 0;
  let focused: SNode | undefined;
  const budget = opts.readingChars ?? Number.POSITIVE_INFINITY;
  const sr = opts.mode === "screen-reader";
  const quote = (s: string): string => quoted(s, opts.fullText);
  const sight = sr ? undefined : opts.sight;
  const pictures = opts.pictures !== false;
  const showFocus = opts.showFocus !== false;
  const viewport = sight?.viewport ?? opts.viewport;
  /** Page pixels to screenshot pixels. */
  const scale = opts.viewport.width / viewport.width;
  const place = (n: SNode): string => (n.box ? `, at ${Math.round((n.box.x + n.box.width / 2) * scale)},${Math.round((n.box.y + n.box.height / 2) * scale)}` : "");
  /** For a control with no words on it: where it is in the screenshot, or what it shows if there is none. */
  const wordless = (n: SNode, seen: SeenControl, what: string): string => {
    if (seen.faint) return ` (its text is too faint for you to read${place(n)})`;
    const name = pictures ? "" : controlLabel(n);
    return name ? ` (${what}; the picture on it suggests ${quote(name)})` : ` (${what}${place(n)})`;
  };

  // Once the reading budget is spent, a screen reader stops listening. A sighted persona skims on: it skips
  // text but still sees the headings and the controls on screen (and can use them).
  const emit = (depth: number, line: string, kind: "text" | "heading" | "control" = "text"): boolean => {
    if (truncated && (sr || kind === "text")) return false;
    const full = `${"  ".repeat(depth)}- ${line}`;
    const seen = opts.alreadyRead?.has(readingKey(full)) ?? false;
    if (!seen && !truncated && chars + full.length > budget) {
      truncated = true;
      if (sr || kind === "text") return false;
    }
    if (!seen) chars += full.length + 1;
    lines.push(full);
    return true;
  };

  const emitFaint = (depth: number): void => {
    const line = "text you can't read (too faint)";
    if (!lines.at(-1)?.endsWith(line)) emit(depth, line);
  };

  const inside = new Map<SNode, boolean>();
  /** Whether something in it is on screen, wherever its own box is: with `body { height: 100% }` the body scrolls away. */
  const holdsVisible = (node: SNode): boolean => {
    let v = inside.get(node);
    if (v === undefined) {
      v = (node.children ?? []).some((c) => (c.box !== undefined && visibility(c.box, viewport) === "visible") || holdsVisible(c));
      inside.set(node, v);
    }
    return v;
  };

  /** `around`: where the element around it is, for text without a box of its own. */
  const walk = (node: SNode, depth: number, around: Visibility): void => {
    if (truncated && sr) return;
    if (node.active && node.role !== "generic") focused = node;
    if (!sr) {
      if (sight && node.sight?.why?.startsWith("scroll-")) return; // counted with the area it is in
      // A wrapper without a box of its own (`display: contents`) says nothing about what is in it.
      if (sight && node.box && (node.box.width <= 0 || node.box.height <= 0) && !INTERACTIVE_ROLES.has(node.role)) {
        if (node.text) walk({ role: "text", text: node.text }, depth, around);
        for (const c of node.children ?? []) walk(c, depth, around);
        return;
      }
      const vis = node.box ? visibility(node.box, viewport) : around;
      if (vis !== "visible" && holdsVisible(node)) {
        for (const c of node.children ?? []) walk(c, depth, vis);
        return;
      }
      if (vis === "above") {
        hiddenAbove += countMeaningful(node);
        return;
      }
      if (vis === "below") {
        hiddenBelow += countMeaningful(node);
        return;
      }
      if (vis === "beside") return;
    }

    const interactive = INTERACTIVE_ROLES.has(node.role);
    const clickableDiv = !interactive && node.cursor === "pointer" && TRANSPARENT_ROLES.has(node.role);
    const seen = sight ? node.sight : undefined;
    if ((interactive || clickableDiv) && seen?.why) {
      // On the page, not on the screen. What it holds is judged on its own.
      for (const c of node.children ?? []) walk(c, depth, "visible");
      return;
    }
    // The name of a region, a dialog or a picture is only in the code; that of a heading or a cell is its text.
    const label = sight ? (seen && !seen.control ? seen.label : NAMED_BY_TEXT.has(node.role) ? (node.name ?? "") : "") : (node.name ?? "");

    if (interactive) {
      const ref = node.ref;
      const textEntry = TEXT_ENTRY_ROLES.has(node.role);
      // For text fields Playwright puts the typed value in `text`; it is not the label.
      const named = textEntry ? (node.name ?? "").trim() : controlLabel(node);
      const shown = seen ? seen.label : named;
      const fieldValue = textEntry ? (seen?.value ?? (typeof node.value === "string" ? node.value : node.text)) : undefined;
      const placeholder = seen ? seen.placeholder : node.placeholder;
      const iconish = node.role === "button" || node.role === "link";
      const missing = sr
        ? " (unlabelled)"
        : seen
          ? textEntry && (placeholder || fieldValue) && !seen.faint
            ? ""
            : wordless(node, seen, iconish ? "no text, icon only" : "no label")
          : textEntry
            ? ""
            : iconish
              ? " (no text, icon only)"
              : " (no label)";
      let line = `${node.role}${shown ? ` ${quote(shown)}` : missing}${flags(node, showFocus, sr)}`;
      if (placeholder && placeholder !== shown) line += ` placeholder ${quote(placeholder)}`;
      if (fieldValue) line += ` value ${quote(fieldValue)}`;
      else if (textEntry) line += " (empty)";
      if (ref) line += ` [${ref}]`;
      if (!emit(depth, line, "control")) return;
      if (ref) refs.set(ref, node);
      // Judged by the name in the code, whatever is on screen: that is the one assistive technology gets.
      if (!textEntry && labelIsUnclear(named)) unlabeled.push(node);
      if (hasInteractiveDescendant(node)) {
        for (const c of node.children ?? []) walk(c, depth + 1, "visible");
      }
      return;
    }

    if (clickableDiv) {
      const text = label || node.text || collectText(node);
      fakeControls.push(node);
      if (sr) {
        // Like NVDA in Chrome: an element with a click listener is announced as "clickable" and Enter on it
        // clicks it. An element that only has a pointer cursor is plain text to a screen reader.
        if (node.handler === true) {
          let line = `clickable ${quote(text || "(no text)")} (no role: announced only as "clickable")`;
          if (node.ref) line += ` [${node.ref}]`;
          if (!emit(depth, line, "control")) return;
          if (node.ref) refs.set(node.ref, node);
        } else if (text) {
          emit(depth, `text: ${quote(text)}`);
        }
        return;
      }
      const words = seen ? seen.label : sight ? node.text || collectText({ ...node, name: undefined }) : text;
      let line = `clickable${words || !seen ? ` ${quote(words || "(no text)")}` : wordless(node, seen, "no text on it")}`;
      if (node.ref) line += ` [${node.ref}]`;
      if (!emit(depth, line, "control")) return;
      if (node.ref) refs.set(node.ref, node);
      return;
    }

    if (node.role === "text") {
      if (node.faint) emitFaint(depth);
      else if (node.text) emit(depth, `text: ${quote(node.text)}`);
      return;
    }

    if (node.role === "img") {
      if (sight && node.name && !pictures) emit(depth, `img ${quote(node.name)}`);
      else if (label) emit(depth, `img ${quote(label)}`);
      else if (sr) emit(depth, "img (unlabelled graphic)");
      else emit(depth, "img");
      return;
    }

    if (TRANSPARENT_ROLES.has(node.role) && !label) {
      if (node.text) emit(depth, `text: ${quote(node.text)}`);
      for (const c of node.children ?? []) walk(c, depth, "visible");
      return;
    }

    if (sight && !label && (node.role === "heading" || seen?.why)) {
      // Its words cannot be seen: there is nothing there but what else it holds.
      if (seen?.faint) emitFaint(depth);
      for (const c of node.children ?? []) if (!c.faint) walk(c, depth, "visible");
      return;
    }

    let line = `${node.role}${label ? ` ${quote(label)}` : ""}${flags(node, showFocus, sr)}`;
    if (node.text && node.text !== label) line += `: ${quote(node.text)}`;
    const shown = emit(depth, line, node.role === "heading" ? "heading" : "text");
    // A container skipped while skimming still holds controls the persona can see.
    if (!shown && (sr || !truncated)) return;
    for (const c of node.children ?? []) walk(c, shown ? depth + 1 : depth, "visible");
  };

  for (const r of sr ? announced(roots) : roots) walk(r, 0, "visible");

  if (truncated) lines.push(sr ? "- … (you stop reading here)" : "- … (you stop reading: past this point you only skim headings, links, buttons and fields)");
  if (!sr && hiddenAbove > 0) lines.unshift(`- ↑ ${hiddenAbove} more item(s) above (scroll up to see)`);
  if (!sr && hiddenBelow > 0) lines.push(`- ↓ ${hiddenBelow} more item(s) below (scroll down to see)`);
  for (const a of sight?.areas ?? []) {
    for (const [way, arrow] of [["up", "↑"], ["down", "↓"], ["left", "←"], ["right", "→"]] as const) {
      const n = a[way];
      if (!n) continue;
      lines.push(`- ${arrow} ${n} more item(s) further ${way} in an area that scrolls on its own${opts.pointer ? ` (scroll ${a.ref} ${way})` : ""}`);
    }
    if (opts.pointer) refs.set(a.ref, { role: "generic", ref: a.ref, box: a.box });
  }
  if (lines.length === 0) lines.push("- (the page looks empty)");

  return { text: lines.join("\n"), refs, truncated, hiddenAbove, hiddenBelow, focused, unlabeled, fakeControls };
}

/**
 * Clean up a raw snapshot: Playwright may emit bare strings for text fragments (turned into `text`
 * nodes), and boxes inside an iframe are relative to that iframe (shifted into page coordinates).
 */
export function normalizeSnapshot(raw: unknown): SNode[] {
  const fix = (n: unknown, ox: number, oy: number): SNode | undefined => {
    if (typeof n === "string") return n.trim() ? { role: "text", text: n.trim() } : undefined;
    if (!n || typeof n !== "object") return undefined;
    const node = n as SNode;
    if (typeof node.role !== "string") node.role = "text";
    if (node.box) node.box = { ...node.box, x: node.box.x + ox, y: node.box.y + oy };
    const inner = node.role === "iframe" && node.box ? [node.box.x, node.box.y] : [ox, oy];
    if (Array.isArray(node.children)) {
      node.children = node.children.map((c) => fix(c, inner[0]!, inner[1]!)).filter((c): c is SNode => c !== undefined);
    }
    return node;
  };
  return (Array.isArray(raw) ? raw : [raw]).map((c) => fix(c, 0, 0)).filter((c): c is SNode => c !== undefined);
}

/** An element that reacts to clicks (pointer cursor or click handler) but is not exposed as a control. */
export interface FakeControl {
  id: string;
  text: string;
  box: Box;
  /** A click handler was found (inline, property, React/Vue props or a listener). False: pointer cursor only. */
  handler: boolean;
}

function contains(outer: Box, inner: Box, tolerance = 2): boolean {
  return (
    inner.x >= outer.x - tolerance &&
    inner.y >= outer.y - tolerance &&
    inner.x + inner.width <= outer.x + outer.width + tolerance &&
    inner.y + inner.height <= outer.y + outer.height + tolerance
  );
}

export function sameBox(a: Box, b: Box, tolerance = 2): boolean {
  return (
    Math.abs(a.x - b.x) <= tolerance &&
    Math.abs(a.y - b.y) <= tolerance &&
    Math.abs(a.width - b.width) <= tolerance &&
    Math.abs(a.height - b.height) <= tolerance
  );
}

/**
 * Playwright's AI snapshot folds single-child wrappers together, which can hide a clickable `div` inside
 * its parent. Put each DOM-detected fake control back into the tree as its own clickable node, at the
 * deepest node that contains it.
 */
export function mergeFakeControls(roots: SNode[], fakes: FakeControl[]): void {
  const all: SNode[] = [];
  const collect = (n: SNode) => {
    all.push(n);
    for (const c of n.children ?? []) collect(c);
  };
  for (const r of roots) collect(r);

  for (const fc of fakes) {
    const existing = all.find((n) => n.box && sameBox(n.box, fc.box) && (INTERACTIVE_ROLES.has(n.role) || n.cursor === "pointer"));
    if (existing) {
      // Already visible as a control or as a clickable node: only record what we learned about its handler.
      if (!INTERACTIVE_ROLES.has(existing.role)) existing.handler = fc.handler;
      continue;
    }
    let host: SNode | undefined;
    let hostArea = Number.POSITIVE_INFINITY;
    for (const n of all) {
      if (!n.box || !contains(n.box, fc.box) || INTERACTIVE_ROLES.has(n.role)) continue;
      const area = n.box.width * n.box.height;
      if (area < hostArea) {
        host = n;
        hostArea = area;
      }
    }
    const synthetic: SNode = { role: "generic", ref: fc.id, cursor: "pointer", text: fc.text, box: fc.box, handler: fc.handler };
    if (!host) {
      roots.push(synthetic);
      continue;
    }
    const hostText = (host.text ?? "").trim();
    if (!host.children?.length && hostText === fc.text) {
      // The wrapper only held the fake control: it *is* the control as far as the user is concerned.
      host.cursor = "pointer";
      host.ref = fc.id;
      host.box = fc.box;
      host.role = "generic";
      host.handler = fc.handler;
      continue;
    }
    if (hostText && hostText.includes(fc.text)) {
      host.text = hostText.replace(fc.text, "").trim() || undefined;
    }
    host.children = [...(host.children ?? []), synthetic];
    all.push(synthetic);
  }
}

const oneLine = (s: string): string => s.replace(/[\u200b\u00ad]/g, "").replace(/\s+/g, " ").trim();

/**
 * Take one run of text out of a longer one. Never from inside a word or a number: a hidden footnote mark "5"
 * must not turn "50 years" into "0 years". Only a run too long to be there by accident may touch others (text
 * without spaces between the words).
 */
function without(text: string, run: string): string {
  const escaped = run.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const alone = new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, "u");
  if (alone.test(text)) return oneLine(text.replace(alone, ""));
  return run.length >= 4 ? oneLine(text.replace(run, () => " ")) : text;
}

/**
 * Put what `sightScript` measured into the snapshot: text that cannot be seen is taken out (or marked as too
 * faint to read), text on screen that the accessibility tree lacks is added, and each control gets the words
 * visibly on it. Elements are matched by their boxes. One that matches nothing (the page moved in between)
 * keeps its accessible name.
 */
export function applySight(roots: SNode[], sight: Sight): void {
  const boxed: SNode[] = [];
  /** Every piece of text, with the box of the element that holds it. */
  const pieces: { node: SNode; box?: Box }[] = [];
  const collect = (n: SNode, around?: Box): void => {
    const box = n.box ?? around;
    if (n.box) boxed.push(n);
    if (n.text && !TEXT_ENTRY_ROLES.has(n.role)) pieces.push({ node: n, box });
    for (const c of n.children ?? []) collect(c, box);
  };
  for (const r of roots) collect(r);

  const taken = new Set<SNode>();
  for (const c of sight.controls) {
    const same = boxed.filter((n) => !taken.has(n) && sameBox(n.box!, c.box));
    const match = c.control
      ? same.find((n) => INTERACTIVE_ROLES.has(n.role))
      : c.holder
        ? same.find((n) => n.name && !INTERACTIVE_ROLES.has(n.role) && !NAMED_BY_TEXT.has(n.role))
        : (same.find((n) => NAMED_BY_TEXT.has(n.role)) ?? same.find((n) => n.cursor === "pointer" && !INTERACTIVE_ROLES.has(n.role)));
    if (!match) continue;
    taken.add(match);
    match.sight = c;
  }

  const area = (b: Box | undefined): number => (b ? b.width * b.height : Number.POSITIVE_INFINITY);
  for (const h of sight.hidden) {
    const run = oneLine(h.text);
    if (!run) continue;
    const holding = pieces.filter((p) => p.node.text && oneLine(p.node.text).includes(run));
    // The text itself rather than a longer one next to it that happens to have the same words.
    const extra = (p: { node: SNode }): number => oneLine(p.node.text!).length - run.length;
    const around = holding.filter((p) => p.box && contains(p.box, h.box)).sort((a, b) => area(a.box) - area(b.box) || extra(a) - extra(b));
    // Placed outside the element that holds it: only when there is no doubt which text it is.
    const piece = around[0] ?? (!h.elsewhere && holding.length === 1 && oneLine(holding[0]!.node.text!) === run ? holding[0] : undefined);
    if (!piece) continue;
    const node = piece.node;
    node.text = without(oneLine(node.text!), run) || undefined;
    const left: SNode | undefined =
      h.why === "faint" ? { role: "text", faint: true } : h.why === "above" || h.why === "below" ? { role: "text", text: run, box: h.box } : undefined;
    if (!left) continue;
    if (node.role === "text" && !node.text) Object.assign(node, left);
    else node.children = [...(node.children ?? []), left];
  }

  const squash = (s: string): string => s.replace(/\s+/g, "");
  const allText = (n: SNode): string => squash(`${n.name ?? ""}${n.text ?? ""}`) + (n.children ?? []).map(allText).join("");
  for (const x of sight.extra) {
    const host = boxed.filter((n) => !INTERACTIVE_ROLES.has(n.role) && contains(n.box!, x.box)).sort((a, b) => area(a.box) - area(b.box))[0];
    // Playwright's snapshot has such text already; the one made from the DOM leaves it out.
    if ((host ? [host] : roots).some((n) => allText(n).includes(squash(x.text)))) continue;
    const list = host ? (host.children ??= []) : roots;
    const next = list.findIndex((n) => n.box && n.box.y > x.box.y + 2);
    list.splice(next < 0 ? list.length : next, 0, { role: "text", text: x.text, box: x.box });
  }
}

export function collectText(node: SNode): string {
  const parts: string[] = [];
  const go = (n: SNode) => {
    if (n.name) parts.push(n.name);
    else if (n.text) parts.push(n.text);
    else for (const c of n.children ?? []) go(c);
  };
  go(node);
  return parts.join(" ").replace(/\s+/g, " ").trim();
}

export const ACTIONS = [
  "click",
  "tap",
  "type",
  "press",
  "select",
  "check",
  "hover",
  "scroll",
  "back",
  "goto",
  "wait",
  "activate",
] as const;
export type ActionName = (typeof ACTIONS)[number];

export function isAction(s: string): s is ActionName {
  return (ACTIONS as readonly string[]).includes(s);
}

export type ActionCheck = { ok: true; action: ActionName } | { ok: false; reason: string; finding?: string };

/**
 * Decide whether this persona can physically do an action. The answer does not depend on the page, only
 * on the persona and on what the target is exposed as.
 */
export function checkAction(p: Persona, action: ActionName, target?: SNode, hasRef = false): ActionCheck {
  const input = effectiveInput(p);
  const sr = p.senses.vision === "screen-reader";

  if (action === "activate") {
    if (!sr) return { ok: false, reason: "`activate` is for screen-reader users. Use `click` (or `tap`)." };
    if (!target) return { ok: false, reason: "`activate` needs the ref of a control from your latest look, e.g. `activate e12`." };
    if (!INTERACTIVE_ROLES.has(target.role) && target.handler !== true) {
      return {
        ok: false,
        reason: "Your screen reader announces this as plain text, not as a button or link, so you have no reliable way to activate it (this is the page's fault, not yours).",
        finding: "not-a-control",
      };
    }
    return { ok: true, action };
  }

  if (input === "keyboard") {
    if (action === "click" || action === "tap" || action === "hover" || action === "select" || action === "check") {
      return {
        ok: false,
        reason: sr
          ? "You don't use a mouse. Use `activate <ref>` on a control, or move focus with `press Tab` and use `press Enter` / `press Space`."
          : "You only use the keyboard. Move focus with `press Tab` / `press Shift+Tab`, then `press Enter` or `press Space`.",
      };
    }
    if (action === "type") {
      if (sr && target && !TEXT_ENTRY_ROLES.has(target.role)) {
        return { ok: false, reason: "That is not a text field." };
      }
      // Typing into the field that already has focus is fine; aiming at another one would be a click.
      if (!sr && hasRef && !target?.active) {
        return { ok: false, reason: "You can't click into a field. Move focus to it with Tab, then `type` without a ref." };
      }
    }
    return { ok: true, action };
  }

  if (input === "voice") {
    // Every command is spoken; what a spoken click reaches is decided against the page (see `voiceClick`).
    if (action === "tap") return { ok: true, action: "click" };
    return { ok: true, action };
  }

  if (input === "touch") {
    if (action === "hover") return { ok: false, reason: "There is no hover on a touchscreen." };
    if (action === "click") return { ok: true, action: "tap" };
    return { ok: true, action };
  }

  if (action === "tap") return { ok: true, action: "click" };
  if (action === "type" && !hasRef) return { ok: true, action };
  return { ok: true, action };
}

/** The address bar's form of a URL: an empty `#` is the same page. */
export function addressKey(url: string): string {
  try {
    const href = new URL(url).href;
    return href.endsWith("#") ? href.slice(0, -1) : href;
  } catch {
    return url;
  }
}

/**
 * May the persona `goto` this address? Anyone can open an address they have met: the page they started on,
 * a page they were on, a link they saw or heard. Typing one they never met is a guess, which only personas
 * who type addresses (`types_urls`) make.
 */
export function checkGoto(p: Persona, url: string, known: ReadonlySet<string>): { ok: true } | { ok: false; reason: string } {
  if (p.types_urls || known.has(addressKey(url))) return { ok: true };
  return {
    ok: false,
    reason: "You don't type web addresses you have never seen. You get around with what is on the page (links, buttons, menus) and `back`.",
  };
}

/** Controls whose visible label is the text inside them: what a voice user reads off the screen and says. */
const SPOKEN_LABEL_ROLES = new Set(["button", "link", "menuitem", "menuitemcheckbox", "menuitemradio", "tab", "option", "treeitem"]);

/** Words as speech recognition hears them: lower case, no punctuation or symbols. */
export function spokenForm(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

export type VoiceClick = { ok: true; said: string } | { ok: false; said?: string; why: "no-words" | "not-a-control" | "label-not-in-name" };

/** A spoken click that found nothing falls back to the mouse grid: about five more commands. */
export const VOICE_GRID_MS = 15_000;

/**
 * What a voice-control user's "click <what they see>" reaches. Voice software (Dragon, Voice Control, Voice
 * Access) matches the words against the accessible names of real controls, so a control whose name does
 * not contain its visible label (WCAG 2.5.3 Label in Name), or that is no control at all, does not answer.
 * Undefined for controls labelled from outside (fields, checkboxes): the check does not apply to them.
 * `visibleText` null means the driver could not read it: a real control is then taken at its name.
 */
export function voiceClick(target: SNode, visibleText: string | null): VoiceClick | undefined {
  const control = INTERACTIVE_ROLES.has(target.role);
  if (control && !SPOKEN_LABEL_ROLES.has(target.role)) return undefined;
  const visible = (visibleText ?? (control ? controlLabel(target) : collectText(target))).replace(/\s+/g, " ").trim();
  const said = spokenForm(visible);
  if (!said) return { ok: false, why: "no-words" };
  if (!control) return { ok: false, said: visible, why: "not-a-control" };
  if (!` ${spokenForm(target.name ?? "")} `.includes(` ${said} `)) return { ok: false, said: visible, why: "label-not-in-name" };
  return { ok: true, said: visible };
}

const KEY_ROWS = ["`1234567890-=", "qwertyuiop[]", "asdfghjkl;'", "zxcvbnm,./"];
const NEIGHBOURS = new Map<string, string>();
for (let r = 0; r < KEY_ROWS.length; r++) {
  const row = KEY_ROWS[r]!;
  for (let c = 0; c < row.length; c++) {
    const n = [row[c - 1], row[c + 1], KEY_ROWS[r - 1]?.[c], KEY_ROWS[r + 1]?.[c]].filter(
      (x): x is string => typeof x === "string",
    );
    NEIGHBOURS.set(row[c]!, n.join(""));
  }
}

/** Replace characters with a neighbouring key at the given rate. Deterministic for a given rng. */
export function applyTypos(text: string, rate: number, rng: () => number): { typed: string; typos: number } {
  if (rate <= 0) return { typed: text, typos: 0 };
  let typos = 0;
  let out = "";
  for (const ch of text) {
    const lower = ch.toLowerCase();
    const near = NEIGHBOURS.get(lower);
    if (near && rng() < rate) {
      const pick = near[Math.floor(rng() * near.length)]!;
      out += ch === lower ? pick : pick.toUpperCase();
      typos++;
    } else {
      out += ch;
    }
  }
  return { typed: out, typos };
}

export const SMALL_TARGET_PX = 24;

/** Whether an unsteady hand misses this target. Only small targets (WCAG 2.5.8: under 24px) can be missed. */
export function missesTarget(box: Box | undefined, tremor: number, rng: () => number): boolean {
  if (!box || tremor <= 0) return false;
  if (Math.min(box.width, box.height) >= SMALL_TARGET_PX) return false;
  return rng() < tremor;
}

/** A point just outside the box, where a missed click lands. */
export function missPoint(box: Box, rng: () => number): { x: number; y: number } {
  const side = Math.floor(rng() * 4);
  const off = 4 + Math.floor(rng() * 6);
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  switch (side) {
    case 0:
      return { x: cx, y: box.y - off };
    case 1:
      return { x: box.x + box.width + off, y: cy };
    case 2:
      return { x: cx, y: box.y + box.height + off };
    default:
      return { x: box.x - off, y: cy };
  }
}

/** Characters per second the persona reads (or hears, for screen-reader users). */
export function readingSpeed(p: Persona): number {
  if (p.senses.vision === "screen-reader") return 30;
  const base = { cautious: 12, methodical: 17, explorer: 20, skimmer: 35, impatient: 35 }[p.style];
  return p.senses.zoom >= 2 || p.senses.blur > 0 ? base * 0.7 : base;
}

const ACTION_MS: Record<ActionName, number> = {
  click: 1500,
  tap: 1300,
  type: 1000,
  press: 400,
  select: 2000,
  check: 1200,
  hover: 800,
  scroll: 800,
  back: 1000,
  goto: 3000,
  wait: 0,
  activate: 900,
};

const CHAR_MS = { slow: 450, normal: 220, fast: 110 } as const;

/**
 * Time the action takes the persona, before the page responds. Budgets run on this persona clock rather
 * than the wall clock, so a slow or fast AI model does not change how patient the rat is.
 */
export function actionCostMs(p: Persona, action: ActionName, typedChars = 0, waitMs = 0): number {
  const pace = p.style === "cautious" ? 1.5 : p.style === "impatient" || p.style === "skimmer" ? 0.6 : 1;
  const motor = p.motor.tremor > 0 && (action === "click" || action === "tap") ? 1 + p.motor.tremor : 1;
  return Math.round(ACTION_MS[action] * pace * motor + typedChars * CHAR_MS[p.motor.typing] + waitMs);
}

export function readingCostMs(p: Persona, chars: number): number {
  return Math.round((chars / readingSpeed(p)) * 1000);
}

/** A rendered line without its ref, focus marker and indentation: the same text read again has the same key. */
export function readingKey(line: string): string {
  return line
    .replace(/\s*\[(?:f\d+)?[ec]\d+\]/g, "")
    .replace(/, at -?\d+,-?\d+\)/g, ")")
    .replace(/\(focused(?:, )?/g, "(")
    .replace(/\s*\(\)/g, "")
    .trim();
}

/** What a second look at text already read costs: a glance, not a re-read. */
export const GLANCE_MS = 1000;

/**
 * Characters a persona has not read yet in this session. People do not re-read a whole page after every
 * key press: only new or changed lines cost reading time. Refs and focus markers are ignored, so moving
 * focus does not make a line "new". Adds the new lines to `alreadyRead`.
 */
export function freshReadingChars(text: string, alreadyRead: Set<string>): number {
  let fresh = 0;
  for (const raw of text.split("\n")) {
    const line = readingKey(raw);
    if (!line || alreadyRead.has(line)) continue;
    alreadyRead.add(line);
    fresh += line.length;
  }
  return fresh;
}

export interface BudgetState {
  exhausted: boolean;
  reason?: string;
}

export function budgetState(p: Persona, steps: number, elapsedMs: number): BudgetState {
  if (steps >= p.budget.max_steps) {
    return { exhausted: true, reason: `ran out of patience after ${steps} actions` };
  }
  if (elapsedMs >= p.budget.max_minutes * 60_000) {
    return { exhausted: true, reason: `ran out of patience after ${p.budget.max_minutes} minutes` };
  }
  return { exhausted: false };
}

export const NETWORK_PRESETS = {
  fast: null,
  "4g": { latency: 60, downloadThroughput: (9 * 1024 * 1024) / 8, uploadThroughput: (2 * 1024 * 1024) / 8 },
  "3g": { latency: 562, downloadThroughput: (1.44 * 1024 * 1024) / 8, uploadThroughput: (675 * 1024) / 8 },
  "slow-3g": { latency: 2000, downloadThroughput: (400 * 1024) / 8, uploadThroughput: (400 * 1024) / 8 },
} as const;

/** Colour-blindness simulation matrices (Machado et al. 2009, severity 1.0). */
export const COLOR_MATRICES: Record<Exclude<Persona["senses"]["color_vision"], "normal">, string> = {
  protanopia: "0.152 1.053 -0.205 0 0  0.115 0.786 0.099 0 0  -0.004 -0.048 1.052 0 0  0 0 0 1 0",
  deuteranopia: "0.367 0.861 -0.228 0 0  0.280 0.673 0.047 0 0  -0.012 0.043 0.969 0 0  0 0 0 1 0",
  tritanopia: "1.256 -0.077 -0.179 0 0  -0.078 0.931 0.148 0 0  0.005 0.691 0.304 0 0  0 0 0 1 0",
  achromatopsia: "0.299 0.587 0.114 0 0  0.299 0.587 0.114 0 0  0.299 0.587 0.114 0 0  0 0 0 1 0",
};

/** Weak eyes need about twice the contrast before letters come apart at all (WCAG asks 4.5 to read with ease). */
const WEAK_EYES_CONTRAST = 2;

/** The persona's eyes, for `sightScript`: the text a rat gets goes through the same limits as its screenshots. */
export function eyesOf(p: Persona): Eyes {
  const cv = p.senses.color_vision;
  const m = cv === "normal" ? null : COLOR_MATRICES[cv].split(/\s+/).map(Number);
  return {
    matrix: m && [0, 5, 10].flatMap((row) => m.slice(row, row + 3)),
    minContrast: p.senses.blur > 0 ? WEAK_EYES_CONTRAST : 1,
  };
}

/** Script injected into every page to make the persona's eyes part of the page itself (and the screenshots). */
export function visionInitScript(p: Persona): string | undefined {
  const cv = p.senses.color_vision;
  const blur = p.senses.blur;
  if (cv === "normal" && blur === 0) return undefined;
  const filters: string[] = [];
  if (cv !== "normal") filters.push("url(#labrats-cv)");
  if (blur > 0) filters.push(`blur(${blur}px)`);
  const svg =
    cv === "normal"
      ? ""
      : `<svg xmlns="http://www.w3.org/2000/svg" style="position:absolute;width:0;height:0" aria-hidden="true"><filter id="labrats-cv"><feColorMatrix type="matrix" values="${COLOR_MATRICES[cv]}"/></filter></svg>`;
  return `(() => {
  const apply = () => {
    if (document.getElementById("labrats-vision")) return;
    const style = document.createElement("style");
    style.id = "labrats-vision";
    style.textContent = "html { filter: ${filters.join(" ")} !important; }";
    document.documentElement.appendChild(style);
    ${svg ? `const holder = document.createElement("div"); holder.setAttribute("aria-hidden", "true"); holder.innerHTML = ${JSON.stringify(svg)}; (document.body || document.documentElement).appendChild(holder);` : ""}
  };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", apply); else apply();
})();`;
}
