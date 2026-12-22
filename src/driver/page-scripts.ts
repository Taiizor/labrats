import type { Box, Eyes } from "../constraints.ts";

/**
 * Scripts that run inside the page. They are plain strings so every driver (Playwright, browser-mcp's
 * js_evaluate) runs exactly the same code.
 */

/** Describe the focused element: what it is, whether a focus style is drawn, whether it is in a dialog. */
export const FOCUS_INFO_SCRIPT = `(() => {
  // Remember the last key press and the last element to get focus, so FOCUS_LOST_SCRIPT can tell focus
  // the page threw away from focus that left the page.
  if (!window.__labratsFocus) {
    const w = (window.__labratsFocus = { keyAt: 0, last: null });
    window.addEventListener("keydown", () => { w.keyAt = performance.now(); }, true);
    window.addEventListener("focus", (e) => { if (e.target instanceof Element) w.last = { el: e.target, at: performance.now() }; }, true);
  }
  const el = document.activeElement;
  if (!el || el === document.body || el === document.documentElement) return null;
  const cs = getComputedStyle(el);
  const outline = cs.outlineStyle !== "none" && parseFloat(cs.outlineWidth) > 0;
  const shadow = !!cs.boxShadow && cs.boxShadow !== "none";
  const text = (n) => ((n && (n.innerText ?? n.textContent)) || "").trim().replace(/\\s+/g, " ").slice(0, 60);
  const label = el.getAttribute("aria-label") || text(el.labels && el.labels[0]) || text(el) ||
    el.getAttribute("placeholder") || el.getAttribute("name") || "";
  const path = [];
  let n = el;
  while (n && path.length < 8) {
    let i = 0, s = n.previousElementSibling;
    while (s) { i++; s = s.previousElementSibling; }
    path.unshift(n.tagName + ":" + i);
    n = n.parentElement;
  }
  const tabbable = 'a[href],button,input,select,textarea,summary,iframe,[tabindex],[contenteditable="true"]';
  let tabbables = 0;
  for (const t of document.querySelectorAll(tabbable)) {
    if (t.disabled || t.tabIndex < 0 || t.type === "hidden") continue;
    const r = t.getBoundingClientRect();
    const st = getComputedStyle(t);
    if (r.width > 0 && r.height > 0 && st.visibility !== "hidden" && st.display !== "none") tabbables++;
  }
  const inDialog = !!el.closest('[role="dialog"],[role="alertdialog"],[aria-modal="true"],dialog[open]');
  const r = el.getBoundingClientRect();
  return { key: path.join(">"), description: el.tagName.toLowerCase() + (label ? ' "' + label + '"' : ""), tag: el.tagName.toLowerCase(),
    box: { x: r.x, y: r.y, width: r.width, height: r.height }, indicatorVisible: outline || shadow, inDialog, tabbables };
})()`;

/**
 * Find elements that react to clicks but are not controls, including inside open shadow roots. A click
 * handler counts when it is inline, an `onclick` property, or a React / Vue `onClick` prop; otherwise a
 * pointer cursor alone makes an element a suspect (handler: false). Drivers may refine `handler` with
 * real event listeners. Tagged with data-labrats-ref="c<n>".
 */
export const FAKE_CONTROLS_SCRIPT = `(() => {
  const semantic = '[data-labrats-ref^="e"],a[href],button,summary,label,select,input,textarea,option,[role=button],[role=link],[role=menuitem],[role=tab],[role=checkbox],[role=radio],[role=switch],[role=option],[role=combobox],[role=textbox]';
  const out = [];
  let i = 0;
  const frameworkHandler = (el) => {
    for (const k of Object.keys(el)) {
      if (k.startsWith("__reactProps$")) { const p = el[k]; if (p && (p.onClick || p.onMouseDown || p.onPointerDown)) return true; }
    }
    const vei = el._vei;
    return !!(vei && (vei.onClick || vei.onMousedown || vei.onPointerdown));
  };
  const visit = (root) => {
    for (const old of root.querySelectorAll('[data-labrats-ref^="c"]')) old.removeAttribute("data-labrats-ref");
    for (const el of root.querySelectorAll("*")) {
      if (el.shadowRoot) visit(el.shadowRoot);
      if (/^(svg|path|g|use|script|style|template|noscript|html|body)$/i.test(el.tagName)) continue;
      if (el.closest(semantic)) continue;
      const cs = getComputedStyle(el);
      if (cs.visibility === "hidden" || cs.display === "none") continue;
      const handler = typeof el.onclick === "function" || el.hasAttribute("onclick") || frameworkHandler(el);
      const pointer = cs.cursor === "pointer";
      const parent = el.parentElement;
      const parentPointer = parent && getComputedStyle(parent).cursor === "pointer";
      if (!handler && !(pointer && !parentPointer)) continue;
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) continue;
      const text = (el.getAttribute("aria-label") || el.innerText || el.textContent || "").trim().replace(/\\s+/g, " ").slice(0, 80);
      if (!handler && !text) continue;
      const id = "c" + ++i;
      el.setAttribute("data-labrats-ref", id);
      out.push({ id, text, box: { x: r.x, y: r.y, width: r.width, height: r.height }, handler });
    }
  };
  if (document.body) visit(document.body);
  return out;
})()`;

/**
 * WCAG 2.x contrast of visible text in the viewport (and of placeholders). The background is the first
 * opaque background-color up the tree; text over images or gradients is skipped because it cannot be
 * measured from styles. Disabled controls are exempt, as in WCAG.
 */
export const CONTRAST_SCRIPT = `(() => {
  const parse = (c) => { const m = c.match(/rgba?\\(([^)]+)\\)/); if (!m) return null;
    const p = m[1].split(/[ ,\\/]+/).filter(Boolean).map(Number); return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 }; };
  const lum = ({ r, g, b }) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
  const blend = (top, under) => ({ r: top.r * top.a + under.r * (1 - top.a), g: top.g * top.a + under.g * (1 - top.a), b: top.b * top.a + under.b * (1 - top.a), a: 1 });
  const background = (el) => {
    const layers = [];
    for (let n = el; n && n.nodeType === 1; n = n.parentElement) {
      const cs = getComputedStyle(n);
      if (cs.backgroundImage && cs.backgroundImage !== "none") return null;
      const c = parse(cs.backgroundColor);
      if (c && c.a > 0) { layers.push(c); if (c.a >= 1) break; }
    }
    let bg = { r: 255, g: 255, b: 255, a: 1 };
    for (const l of layers.reverse()) bg = blend(l, bg);
    return bg;
  };
  const ratio = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
  const hex = ({ r, g, b }) => "#" + [r, g, b].map((v) => Math.round(v).toString(16).padStart(2, "0")).join("");
  const vw = innerWidth, vh = innerHeight, out = [], seen = new Set();
  const check = (el, text, color, placeholder) => {
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0 || r.bottom <= 0 || r.top >= vh || r.right <= 0 || r.left >= vw) return;
    const cs = getComputedStyle(el);
    if (cs.visibility === "hidden" || parseFloat(cs.opacity) === 0 || el.closest("[disabled],[aria-disabled=true]")) return;
    const fg0 = parse(color), bg = background(el);
    if (!fg0 || !bg) return;
    const fg = fg0.a < 1 ? blend(fg0, bg) : fg0;
    const size = parseFloat(cs.fontSize), bold = parseInt(cs.fontWeight, 10) >= 700;
    const required = size >= 24 || (bold && size >= 18.66) ? 3 : 4.5;
    const value = ratio(fg, bg);
    const key = text + "|" + Math.round(value * 100);
    if (value >= required || seen.has(key)) return;
    seen.add(key);
    out.push({ text: text.slice(0, 80), ratio: Math.round(value * 100) / 100, required, fg: hex(fg), bg: hex(bg),
      box: { x: r.x, y: r.y, width: r.width, height: r.height }, placeholder });
  };
  const walker = document.createTreeWalker(document.body || document.documentElement, NodeFilter.SHOW_TEXT);
  for (let t = walker.nextNode(); t && out.length < 40; t = walker.nextNode()) {
    const text = t.textContent.replace(/\\s+/g, " ").trim();
    const el = t.parentElement;
    if (!text || !el || /^(SCRIPT|STYLE|NOSCRIPT|OPTION)$/.test(el.tagName)) continue;
    check(el, text, getComputedStyle(el).color, false);
  }
  for (const input of document.querySelectorAll("input[placeholder],textarea[placeholder]")) {
    if (input.value || out.length >= 40) continue;
    check(input, input.placeholder, getComputedStyle(input, "::placeholder").color, true);
  }
  return out;
})()`;

/** An iframe (its box in the page) and the parts of it nothing shows through (boxes inside it). */
export interface FrameCover {
  box: Box;
  solid: Box[];
}

/** Run inside an iframe: its `solid` parts, the largest first. A page cannot look into a frame of another site. */
export const FRAME_COVER_SCRIPT = `(() => {
  const alpha = (c) => { const m = /^rgba?\\(([^)]+)\\)$/.exec(c); if (!m) return 0; const p = m[1].split(/[ ,\\/]+/).filter(Boolean).map(parseFloat); return p.length > 3 ? p[3] : 1; };
  const out = [];
  for (const el of [document.documentElement, ...document.body.querySelectorAll("*"), document.body]) {
    const cs = getComputedStyle(el);
    if (alpha(cs.backgroundColor) < 0.9 || cs.visibility !== "visible") continue;
    let o = 1;
    for (let n = el; n; n = n.parentElement) o *= parseFloat(getComputedStyle(n).opacity);
    if (o < 0.9) continue;
    // The background of html or body fills the whole frame.
    if (el === document.documentElement || el === document.body) {
      out.push({ x: 0, y: 0, width: innerWidth, height: innerHeight });
      continue;
    }
    let { left, top, right, bottom } = el.getBoundingClientRect();
    for (let n = el.parentElement; n && n !== document.body; n = n.parentElement) {
      if (getComputedStyle(n).overflow === "visible") continue;
      const b = n.getBoundingClientRect();
      left = Math.max(left, b.left); top = Math.max(top, b.top); right = Math.min(right, b.right); bottom = Math.min(bottom, b.bottom);
    }
    if (right - left > 10 && bottom - top > 10) out.push({ x: left, y: top, width: right - left, height: bottom - top });
  }
  return out.sort((a, b) => b.width * b.height - a.width * a.height).slice(0, 100);
})()`;

/**
 * What a sighted person can see of the text and controls in the viewport. The accessibility tree also holds
 * what is not on screen: text for screen readers only, labels in attributes, text under a popup or in the
 * colour of its background. Returns the exceptions (hidden text) plus, for each control and each element
 * that can carry a name, the text that is visibly on it. `applySight` puts the answer into the snapshot.
 *
 * When something cannot be measured (text over a picture, a see-through layer, `pointer-events: none`), it
 * counts as seen: a made-up barrier would be worse than a missed one.
 */
export function sightScript(eyes: Eyes, frames: FrameCover[] = []): string {
  return `(() => {
  const EYES = ${JSON.stringify(eyes)};
  const FRAMES = ${JSON.stringify(frames)};
  const vw = innerWidth, vh = innerHeight;
  const styles = new Map();
  const style = (el) => { let s = styles.get(el); if (!s) styles.set(el, (s = getComputedStyle(el))); return s; };
  const up = (n) => n.assignedSlot || n.parentElement || (n.getRootNode && n.getRootNode().host) || null;
  // Icons from an icon font, and characters that take no room (Playwright drops those too).
  const clean = (s) => (s || "").replace(/[\\ue000-\\uf8ff\\u200b\\u00ad]/g, "").replace(/\\s+/g, " ").trim();

  // Colours, as numbers and as these eyes get them.
  const colours = new Map();
  let ctx;
  const colour = (c) => {
    if (colours.has(c)) return colours.get(c);
    let out = null;
    const m = /^rgba?\\(([^)]+)\\)$/.exec(c || "");
    if (m) { const p = m[1].split(/[ ,\\/]+/).filter(Boolean).map(parseFloat); out = [p[0], p[1], p[2], p.length > 3 ? p[3] : 1]; }
    else if (c) {
      // oklch(), color(), lab()...: let the browser paint one pixel of it.
      try {
        if (!ctx) { const cv = document.createElement("canvas"); cv.width = cv.height = 1; ctx = cv.getContext("2d", { willReadFrequently: true }); }
        ctx.clearRect(0, 0, 1, 1); ctx.fillStyle = c; ctx.fillRect(0, 0, 1, 1);
        const d = ctx.getImageData(0, 0, 1, 1).data; out = [d[0], d[1], d[2], d[3] / 255];
      } catch { out = null; }
    }
    colours.set(c, out);
    return out;
  };
  const alpha = (c) => { const k = colour(c); return k ? k[3] : 0; };
  const lin = (v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
  const unlin = (v) => 255 * (v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055);
  const seen = (k) => {
    const l = [lin(k[0]), lin(k[1]), lin(k[2])], M = EYES.matrix;
    if (!M) return l;
    return [0, 3, 6].map((r) => Math.min(1, Math.max(0, M[r] * l[0] + M[r + 1] * l[1] + M[r + 2] * l[2])));
  };
  const over = (top, under) => [0, 1, 2].map((i) => top[i] * top[3] + under[i] * (1 - top[3])).concat(1);
  const compare = (fg, bg) => {
    const a = seen(fg), b = seen(bg);
    const lum = (l) => 0.2126 * l[0] + 0.7152 * l[1] + 0.0722 * l[2];
    const x = lum(a), y = lum(b);
    return { ratio: (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05), apart: Math.max(...a.map((v, i) => Math.abs(unlin(v) - unlin(b[i])))) };
  };

  const opacities = new Map();
  const opacity = (el) => {
    if (!el) return 1;
    let o = opacities.get(el);
    if (o === undefined) opacities.set(el, (o = parseFloat(style(el).opacity) * opacity(up(el))));
    return o;
  };

  /** What is left of a rectangle after every box that clips it: { rect }, or { why, scroller } when nothing is. */
  const clip = (from, position, rect, least = 2) => {
    let r = rect, pos = position;
    for (let n = from; n && n !== document.body && n !== document.documentElement; n = up(n)) {
      const cs = style(n);
      const anchors = cs.position !== "static" || cs.transform !== "none" || cs.filter !== "none" || cs.containerType !== "normal" && !!cs.containerType;
      if ((pos === "absolute" || pos === "fixed") && !anchors) continue;
      if (pos === "fixed" && cs.transform === "none" && cs.filter === "none") continue;
      pos = cs.position;
      // The usual "for screen readers only" recipes.
      if (/^inset\\((50|100)%/.test(cs.clipPath)) return { why: "gone" };
      if (cs.clip !== "auto" && (pos === "absolute" || pos === "fixed")) {
        const c = (cs.clip.match(/-?[\\d.]+/g) || []).map(Number);
        if (c.length === 4 && (c[1] - c[3] <= 1 || c[2] - c[0] <= 1)) return { why: "gone" };
      }
      if ((cs.overflowX === "visible" && cs.overflowY === "visible") || /^(inline|contents)$/.test(cs.display)) continue;
      const b = n.getBoundingClientRect();
      const next = { left: Math.max(r.left, b.left), right: Math.min(r.right, b.right), top: Math.max(r.top, b.top), bottom: Math.min(r.bottom, b.bottom) };
      if (next.bottom - next.top < Math.max(2, least)) {
        const scrolls = /auto|scroll/.test(cs.overflowY) && n.scrollHeight > n.clientHeight + 1 && b.height > 2;
        return scrolls ? { why: r.top >= b.bottom - 2 ? "scroll-down" : "scroll-up", scroller: n } : { why: "gone" };
      }
      if (next.right - next.left < 2) {
        const scrolls = /auto|scroll/.test(cs.overflowX) && n.scrollWidth > n.clientWidth + 1 && b.width > 2;
        return scrolls ? { why: r.left >= b.right - 2 ? "scroll-right" : "scroll-left", scroller: n } : { why: "gone" };
      }
      r = next;
    }
    return { rect: r };
  };

  /** Whether nothing shows through this element at this point. */
  const solid = (h, x, y) => {
    if (opacity(h) < 0.9) return false;
    const r = h.getBoundingClientRect();
    if (x < r.left - 1 || x > r.right + 1 || y < r.top - 1 || y > r.bottom + 1) {
      // Outside its own box: a modal dialog's backdrop, which hit-tests as the dialog.
      return h.tagName === "DIALOG" && alpha(getComputedStyle(h, "::backdrop").backgroundColor) >= 0.9;
    }
    if (h.tagName === "VIDEO") return true;
    if (h.tagName === "IMG") return /\\.jpe?g($|[?#])|^data:image\\/jpeg/i.test(h.currentSrc || "");
    const cs = style(h);
    if (alpha(cs.backgroundColor) >= 0.9) return true;
    // Bars often paint their background with a pseudo-element that fills them.
    for (const p of ["::before", "::after"]) {
      const ps = getComputedStyle(h, p);
      if (ps.content === "none" || ps.content === "normal" || ps.position !== "absolute" || parseFloat(ps.opacity) < 0.9) continue;
      if (parseFloat(ps.width) >= 0.95 * r.width && parseFloat(ps.height) >= 0.95 * r.height && alpha(ps.backgroundColor) >= 0.9) return true;
    }
    const blur = /blur\\(([\\d.]+)px/.exec(cs.backdropFilter || "");
    if (blur && parseFloat(blur[1]) >= 4) return true;
    return /gradient\\(/.test(cs.backgroundImage) && !/rgba\\(|transparent|url\\(/.test(cs.backgroundImage);
  };
  /** What lies at a point, top first. A shadow host stands for what is in it, so look inside. */
  const layers = (root, x, y) => root.elementsFromPoint(x, y).filter((h) => h.getRootNode() === root).flatMap((h) => (h.shadowRoot ? [...layers(h.shadowRoot, x, y), h] : [h]));
  const stacks = new Map();
  const stackAt = (x, y) => { const k = x + "," + y; let s = stacks.get(k); if (!s) stacks.set(k, (s = layers(document, x, y))); return s; };
  const framed = (h, x, y) => {
    const r = h.getBoundingClientRect();
    const f = FRAMES.find((c) => Math.abs(c.box.x - r.x) < 2 && Math.abs(c.box.y - r.y) < 2 && Math.abs(c.box.width - r.width) < 2 && Math.abs(c.box.height - r.height) < 2);
    const fx = x - r.x - h.clientLeft, fy = y - r.y - h.clientTop;
    return !!f && f.solid.some((s) => fx >= s.x && fx <= s.x + s.width && fy >= s.y && fy <= s.y + s.height);
  };
  /** Whether element a holds element n as laid out, across shadow roots and slots. */
  const holds = (a, n) => { for (let x = n; x; x = up(x)) if (x === a) return true; return false; };
  const related = (h, el) => holds(h, el) || holds(el, h);
  const coveredAt = (el, x, y) => {
    // Hit-testing skips what clicks pass through (a floating label over its field): ask about what holds it instead.
    let target = el;
    while (target && style(target).pointerEvents === "none") target = up(target);
    if (!target) return false;
    for (const h of stackAt(x, y)) {
      if (related(h, target)) return false;
      if (h.tagName === "IFRAME" ? opacity(h) >= 0.9 && framed(h, x, y) : solid(h, x, y)) return true;
    }
    return false;
  };
  const inView = (r) => ({ left: Math.max(r.left, 0), right: Math.min(r.right, vw), top: Math.max(r.top, 0), bottom: Math.min(r.bottom, vh) });
  const covered = (el, rect, spots) => {
    const r = inView(rect);
    if (r.right - r.left < 1 || r.bottom - r.top < 1) return false;
    return spots.every(([fx, fy]) => coveredAt(el, r.left + (r.right - r.left) * fx, r.top + (r.bottom - r.top) * fy));
  };
  const LINE = [[0.5, 0.5], [0.1, 0.5], [0.9, 0.5], [0.02, 0.5], [0.98, 0.5], [0.3, 0.25], [0.7, 0.25], [0.3, 0.75], [0.7, 0.75]];
  const AREA = [[0.5, 0.5], [0.15, 0.2], [0.85, 0.2], [0.15, 0.8], [0.85, 0.8]];

  // Painted things that hit-testing skips: behind text, they make its background unknown.
  let quiet;
  const quietAt = (x, y) => {
    if (!quiet) {
      quiet = [];
      for (const el of document.querySelectorAll("*")) {
        const cs = style(el);
        if (cs.pointerEvents !== "none" || !(cs.backgroundImage !== "none" || alpha(cs.backgroundColor) > 0 || /^(IMG|VIDEO|CANVAS|svg)$/.test(el.tagName))) continue;
        const r = el.getBoundingClientRect();
        if (r.width > 0 && r.height > 0) quiet.push(r);
      }
    }
    return quiet.some((r) => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom);
  };
  const pseudoPaints = (h) => ["::before", "::after"].some((p) => {
    const cs = getComputedStyle(h, p);
    return cs.content !== "none" && cs.content !== "normal" && (cs.backgroundImage !== "none" || alpha(cs.backgroundColor) > 0);
  });
  /** The plain colour behind a point of an element, or null when it is not one plain colour. */
  const behind = (el, x, y) => {
    if (quietAt(x, y)) return null;
    const layers = [];
    let below = false;
    const stack = stackAt(x, y);
    for (const h of stack) {
      if (holds(h, el)) below = true;
      if (!below) continue;
      const cs = style(h);
      if (/^(IMG|VIDEO|CANVAS|IFRAME|svg|OBJECT|EMBED)$/.test(h.tagName) || cs.backgroundImage !== "none" || cs.mixBlendMode !== "normal" || h.shadowRoot || pseudoPaints(h)) return null;
      const c = colour(cs.backgroundColor);
      if (!c) return null;
      const a = c[3] * opacity(h);
      if (a > 0) layers.push([c[0], c[1], c[2], a]);
      if (a >= 0.99) break;
    }
    // Its own box was not hit (inert, or clipped away): what lies behind it is anyone's guess.
    if (!below || !(stack.includes(el) || stack.includes(block(el)))) return null;
    let bg = [255, 255, 255, 1];
    for (const l of layers.reverse()) bg = over(l, bg);
    return bg;
  };
  /** "gone": the colour of its background. "faint": there, but these eyes cannot read it. */
  const fades = (el, r, text) => {
    const cs = text ? getComputedStyle(el, text) : style(el);
    if (cs.textShadow && cs.textShadow !== "none") return undefined;
    const c = colour(cs.webkitTextFillColor || cs.color);
    if (!c) return undefined;
    const v = inView(r), x = (v.left + v.right) / 2, y = (v.top + v.bottom) / 2;
    const bg = behind(el, x, y);
    if (!bg) return undefined;
    const fg = over([c[0], c[1], c[2], c[3] * opacity(el) * (text ? parseFloat(cs.opacity) : 1)], bg);
    const { ratio, apart } = compare(fg, bg);
    if (ratio < 1.1 && apart < 20) return "gone";
    const large = parseFloat(cs.fontSize) >= 24;
    return ratio < (large ? 1 + (EYES.minContrast - 1) / 2 : EYES.minContrast) ? "faint" : undefined;
  };

  const CONTROL = "a[href],button,summary,input,select,textarea,[role=button],[role=link],[role=textbox],[role=searchbox],[role=checkbox],[role=radio],[role=combobox],[role=listbox],[role=option],[role=menuitem],[role=menuitemcheckbox],[role=menuitemradio],[role=tab],[role=switch],[role=slider],[role=spinbutton],[role=treeitem],[contenteditable=true]";
  const NAMED = "h1,h2,h3,h4,h5,h6,[role=heading],td,th,[role=cell],[role=gridcell],[role=columnheader],[role=rowheader],[data-labrats-ref]";
  const HOLDER = "figure,fieldset,table,[aria-labelledby]";
  /** The part of a holder that names it on screen. */
  const caption = (el) => {
    const own = el.querySelector(":scope > figcaption,:scope > legend,:scope > caption");
    if (own) return [own];
    return (el.getAttribute("aria-labelledby") || "").split(/\\s+/).map((id) => id && el.getRootNode().getElementById && el.getRootNode().getElementById(id)).filter((l) => l && el.contains(l));
  };
  const ICON_FONT = /material (icons|symbols)|font ?awesome|icomoon|glyphicons|bootstrap-icons|\\bicons?\\b/i;
  const block = (el) => { let n = el; while (n && /^inline|^contents/.test(style(n).display)) n = up(n); return n; };
  const scrollers = new Map();
  const inside = (el, why) => {
    let s = scrollers.get(el);
    if (!s) scrollers.set(el, (s = { up: 0, down: 0, left: 0, right: 0 }));
    s[why.slice("scroll-".length)]++;
  };

  // Every run of text on the page: its words, and why they cannot be seen, if they cannot.
  const texts = new Map();
  const hidden = [];
  const judge = (node, el) => {
    const words = clean(node.data);
    if (!words) return node.data && /[\\ue000-\\uf8ff]/.test(node.data) ? { words: "", why: "icon" } : undefined;
    if (ICON_FONT.test(style(el).fontFamily.split(",")[0])) return { words, why: "icon" };
    const range = document.createRange();
    range.selectNodeContents(node);
    const rects = [...range.getClientRects()].filter((r) => r.width > 0 && r.height > 0);
    if (!rects.length) return { words, why: "gone" };
    if (opacity(el) < 0.05) return { words, why: "gone" };
    let why, scroller, shown;
    for (const r of rects.slice(0, 40)) {
      // A sliver of a line shows no letters.
      const sliver = 0.3 * (r.bottom - r.top);
      const c = clip(el, "static", r, sliver);
      if (c.why) { why = why || c.why; scroller = scroller || c.scroller; continue; }
      const v = c.rect;
      if (v.bottom <= sliver) { why = "above"; continue; }
      if (v.top >= vh - sliver) { why = why || "below"; continue; }
      if (v.right <= 0 || v.left >= vw) { why = why || "gone"; continue; }
      if (covered(el, v, LINE)) { why = why || "gone"; continue; }
      shown = v;
      break;
    }
    if (!shown) return { words, why: why || "gone", scroller };
    return { words, why: fades(el, shown) };
  };
  /** Every text node under an element as it is laid out (shadow roots and slots followed), with the element it is drawn in. */
  const eachText = (el, visit) => {
    const slotted = el.tagName === "SLOT" ? el.assignedNodes({ flatten: true }) : [];
    for (const n of slotted.length ? slotted : (el.shadowRoot || el).childNodes) {
      if (n.nodeType === 3) visit(n, el);
      else if (n.nodeType === 1 && !/^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|TITLE|OPTION|OPTGROUP|TEXTAREA|IFRAME)$/i.test(n.tagName)) eachText(n, visit);
    }
  };
  const boxOf = (el) => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; };
  const touches = (r) => r.bottom > 0 && r.top < vh && r.right > 0 && r.left < vw;
  const shownWords = new Set();
  if (document.body) eachText(document.body, (node, el) => {
    // Not laid out at all: not in the snapshot either. (display: contents has no box of its own.)
    if (style(el).visibility !== "visible" || (style(el).display !== "contents" && !el.getClientRects().length)) return;
    const t = judge(node, el);
    if (!t) return;
    texts.set(node, t);
    if (!t.why) shownWords.add(t.words);
    if (!t.why || !t.words) return;
    // Text above or below the screen matters only when its block is partly on it: else the block says so.
    if ((t.why === "above" || t.why === "below") && !touches((block(el) || el).getBoundingClientRect())) return;
    if (t.scroller && !el.closest(CONTROL)) inside(t.scroller, t.why);
    if (hidden.length < 3000) hidden.push({ text: t.words, box: boxOf(node.parentElement || el), why: t.why });
  });

  /** The words visibly inside an element, in reading order. */
  const wordsIn = (el) => {
    let out = "", faint = false, any = false, last;
    const visit = (node, parent) => {
      const t = texts.get(node);
      if (!t) { if (/^\\s+$/.test(node.data)) out += " "; return; }
      any = true;
      if (t.why === "faint") faint = true;
      if (t.why) return;
      const b = block(parent);
      out += (last && last !== b ? " " : "") + node.data;
      last = b;
    };
    eachText(el, visit);
    out = clean(out);
    if (!out) {
      // Words drawn by CSS (content: "Buy"): on screen, though not in the document.
      for (const p of ["::before", "::after"]) {
        const m = /^"(.*)"$/.exec(getComputedStyle(el, p).content);
        if (m && /\\p{L}{2}/u.test(m[1]) && !ICON_FONT.test(getComputedStyle(el, p).fontFamily.split(",")[0])) out = clean(out + " " + m[1]);
      }
    }
    return { text: out, faint: faint && !out, any };
  };
  const paints = (el) => [el, ...[...el.querySelectorAll("*")].slice(0, 60)].some((n) => {
    if (/^(IMG|SVG|CANVAS|VIDEO|INPUT|SELECT|TEXTAREA|PICTURE|IFRAME)$/i.test(n.tagName) || pseudoPaints(n)) return true;
    const cs = style(n);
    if (cs.backgroundImage !== "none" || alpha(cs.backgroundColor) > 0.05 || cs.boxShadow !== "none") return true;
    return ["Top", "Right", "Bottom", "Left"].some((s) => cs["border" + s + "Style"] !== "none" && parseFloat(cs["border" + s + "Width"]) > 0 && alpha(cs["border" + s + "Color"]) > 0.05);
  });

  const controls = [];
  const add = (el) => {
    const control = el.matches(CONTROL);
    if (!control && !el.matches(NAMED) && el.matches(HOLDER)) {
      const r = el.getBoundingClientRect(), label = clean(caption(el).map((l) => wordsIn(l).text).join(" "));
      if (label && r.width > 0 && r.height > 0) controls.push({ box: boxOf(el), control, holder: true, label });
      return;
    }
    if (!control && !el.matches(NAMED) && el !== document.activeElement && !(style(el).cursor === "pointer" && up(el) && style(up(el)).cursor !== "pointer")) return;
    const cs = style(el), r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0 || cs.visibility !== "visible" || cs.display === "none") return;
    if (!touches(r)) {
      // Off the screen, in an area that scrolls on its own: scrolling the page would not bring it.
      const away = control ? clip(up(el), cs.position, r) : {};
      if (away.scroller && touches(away.scroller.getBoundingClientRect())) {
        inside(away.scroller, away.why);
        controls.push({ box: boxOf(el), control, label: "", why: away.why });
      }
      return;
    }
    const tag = el.tagName;
    const push = tag === "INPUT" && /^(submit|button|reset|image)$/.test(el.type);
    const native = /^(INPUT|SELECT|TEXTAREA)$/.test(tag) && !push;
    const field = native || el.contentEditable === "true" || /^(textbox|searchbox|combobox|spinbutton|slider)$/.test(el.getAttribute("role") || "");
    const c = { box: boxOf(el), control, label: "" };
    let own = { text: "", faint: false, any: false };
    const labels = [];
    if (field || /^(checkbox|radio|switch)$/.test(el.getAttribute("role") || "")) {
      for (const l of el.labels || []) labels.push(l);
      for (const id of (el.getAttribute("aria-labelledby") || "").split(/\\s+/).filter(Boolean)) {
        const l = el.getRootNode().getElementById && el.getRootNode().getElementById(id);
        if (l) labels.push(l);
      }
      const words = labels.map(wordsIn);
      c.label = clean(words.map((w) => w.text).join(" "));
      if (!c.label && words.some((w) => w.faint)) c.faint = true;
    }
    if (push) own = { text: clean(el.type === "image" ? "" : el.value || (el.type === "submit" ? "Submit" : el.type === "reset" ? "Reset" : "")), faint: false, any: true };
    else if (!field) own = wordsIn(el);
    if (push && own.text) { const f = fades(el, r); if (f) own = { text: "", faint: f === "faint", any: true }; }
    if (!c.label) { c.label = own.text; if (own.faint) c.faint = true; }
    if (tag === "SELECT" && el.selectedOptions && el.selectedOptions.length) c.value = clean([...el.selectedOptions].map((o) => o.label).join(", "));
    else if (field && !native) c.value = wordsIn(el).text;
    if (native && el.placeholder && !el.value) {
      const f = fades(el, r, "::placeholder");
      if (!f) c.placeholder = clean(el.placeholder);
      else if (f === "faint" && !c.label) c.faint = true;
    }
    const title = el.closest("[title]");
    if (title && clean(title.title)) c.tooltip = clean(title.title);

    const cut = clip(up(el), cs.position, r);
    const self = clip(el, cs.position, r);
    let why = cut.why || (self.why === "gone" ? "gone" : undefined);
    if (!why && (r.width < 2 || r.height < 2)) why = "gone";
    if (!why && opacity(el) < 0.05) why = "gone";
    // A native box hidden behind a drawn one is still what the visible label works.
    if (why === "gone" && field && (c.label || (opacity(el) < 0.05 && r.width > 8 && !covered(el, r, AREA)))) why = undefined;
    // When its own words can be seen, so can it, however little of it that is.
    else if (!why && !own.text && covered(el, cut.rect, AREA)) why = "gone";
    if (!why && control && !field && !c.label && !c.faint && own.any && !paints(el)) why = "gone";
    if (why) c.why = why;
    if (cut.scroller && control) inside(cut.scroller, why);
    controls.push(c);
  };
  // Text a sighted person reads that is hidden from the accessibility tree.
  const extra = [];
  const each = (root) => {
    for (const el of root.querySelectorAll("*")) {
      if (el.shadowRoot) each(el.shadowRoot);
      add(el);
      if (el.getAttribute("aria-hidden") === "true" && !(up(el) && up(el).closest('[aria-hidden="true"]')) && !(up(el) && up(el).closest(CONTROL + "," + NAMED))) {
        const words = wordsIn(el).text;
        // Small pieces only: a whole page set aside behind a modal is not something to read out.
        if (words && words.length <= 200 && !el.querySelector(CONTROL) && touches(el.getBoundingClientRect())) extra.push({ text: words, box: boxOf(el) });
      }
    }
  };
  if (document.body) each(document.body);

  // Areas that scroll on their own, tagged so the persona can scroll them.
  let n = 1000;
  const areas = [];
  for (const [el, s] of scrollers) {
    if (!touches(el.getBoundingClientRect())) continue;
    let id = el.getAttribute("data-labrats-ref");
    if (!id) el.setAttribute("data-labrats-ref", (id = "c" + ++n));
    areas.push({ ref: id, box: boxOf(el), ...s });
  }
  // The same words are on screen elsewhere: a loose match must not take those away.
  for (const h of hidden) if (shownWords.has(h.text)) h.elsewhere = true;
  return { hidden, controls, extra, areas, viewport: { width: vw, height: vh } };
})()`;
}

/**
 * The counterpart of `sightScript` for a screen reader: text on screen that is hidden from it (`aria-hidden`),
 * in the same shape. Playwright's snapshot has such text, mixed in with the rest.
 */
export const HEARING_SCRIPT = `(() => {
  const hidden = [];
  const visit = (el, silent) => {
    const slotted = el.tagName === "SLOT" ? el.assignedNodes({ flatten: true }) : [];
    for (const n of slotted.length ? slotted : (el.shadowRoot || el).childNodes) {
      if (n.nodeType === 3) {
        const text = silent ? n.data.replace(/\\s+/g, " ").trim() : "";
        if (!text) continue;
        const r = (n.parentElement || el).getBoundingClientRect();
        hidden.push({ text, box: { x: r.x, y: r.y, width: r.width, height: r.height }, why: "gone", elsewhere: true });
      } else if (n.nodeType === 1 && !/^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE)$/i.test(n.tagName)) {
        visit(n, silent || n.getAttribute("aria-hidden") === "true");
      }
    }
  };
  if (document.body) visit(document.body, false);
  return { hidden, controls: [], extra: [], areas: [] };
})()`;

/**
 * An approximation of the accessibility tree built from the DOM, in the same shape as Playwright's
 * `ariaSnapshotJSON({ mode: "ai", boxes: true })`. Used by drivers that cannot call Playwright.
 * Every element that gets a ref is tagged with `data-labrats-ref` so actions can find it again.
 */
export const DOM_SNAPSHOT_SCRIPT = `(() => {
  for (const el of document.querySelectorAll('[data-labrats-ref^="e"]')) el.removeAttribute("data-labrats-ref");
  let next = 0;
  const INPUT_ROLES = { checkbox: "checkbox", radio: "radio", range: "slider", number: "spinbutton", search: "searchbox",
    button: "button", submit: "button", reset: "button", image: "button" };
  const TAG_ROLES = { BUTTON: "button", SELECT: "combobox", TEXTAREA: "textbox", NAV: "navigation", MAIN: "main",
    ASIDE: "complementary", FORM: "form", UL: "list", OL: "list", LI: "listitem", P: "paragraph", DIALOG: "dialog",
    TABLE: "table", TR: "row", TD: "cell", TH: "columnheader", SUMMARY: "button", STRONG: "strong", EM: "emphasis",
    OPTION: "option", ARTICLE: "article" };
  const INTERACTIVE = new Set(["button","link","textbox","searchbox","checkbox","radio","combobox","listbox","option",
    "menuitem","menuitemcheckbox","menuitemradio","tab","switch","slider","spinbutton","treeitem"]);
  const hidden = (el) => {
    if (el.hidden || el.getAttribute("aria-hidden") === "true") return true;
    const cs = getComputedStyle(el);
    return cs.display === "none" || cs.visibility === "hidden";
  };
  const role = (el) => {
    const explicit = (el.getAttribute("role") || "").split(" ")[0];
    if (explicit) return explicit;
    const t = el.tagName;
    if (t === "A") return el.hasAttribute("href") ? "link" : "generic";
    if (t === "INPUT") return INPUT_ROLES[(el.type || "text").toLowerCase()] || (el.type === "hidden" ? "none" : "textbox");
    if (/^H[1-6]$/.test(t)) return "heading";
    if (t === "IMG") return el.getAttribute("alt") === "" ? "none" : "img";
    if (t === "HEADER") return el.closest("main,article,section,aside,nav") ? "generic" : "banner";
    if (t === "FOOTER") return el.closest("main,article,section,aside,nav") ? "generic" : "contentinfo";
    if (t === "SELECT" && el.multiple) return "listbox";
    if (t === "SECTION") return el.hasAttribute("aria-label") || el.hasAttribute("aria-labelledby") ? "region" : "generic";
    return TAG_ROLES[t] || "generic";
  };
  const text = (el) => (el.innerText || el.textContent || "").replace(/\\s+/g, " ").trim();
  const name = (el, r) => {
    const aria = el.getAttribute("aria-label");
    if (aria) return aria.trim();
    const by = el.getAttribute("aria-labelledby");
    if (by) return by.split(/\\s+/).map((id) => { const x = document.getElementById(id); return x ? text(x) : ""; }).join(" ").trim();
    if (el.tagName === "IMG") return (el.getAttribute("alt") || el.getAttribute("title") || "").trim();
    if (/^(INPUT|SELECT|TEXTAREA)$/.test(el.tagName)) {
      if (el.id) { const l = document.querySelector('label[for="' + CSS.escape(el.id) + '"]'); if (l) return text(l); }
      const wrap = el.closest("label");
      if (wrap) { const c = wrap.cloneNode(true); for (const f of c.querySelectorAll("input,select,textarea")) f.remove(); const t = text(c); if (t) return t; }
      if (["submit","button","reset"].includes(el.type)) return el.value || "";
      // Like Chromium: with no <label> at all, the title or placeholder names the field.
      const labelled = !!el.closest("label") || (el.id && document.querySelector('label[for="' + CSS.escape(el.id) + '"]'));
      return labelled ? "" : (el.getAttribute("title") || el.getAttribute("placeholder") || "").trim();
    }
    if (INTERACTIVE.has(r) || r === "heading") return text(el).slice(0, 200);
    return "";
  };
  const walk = (el) => {
    if (hidden(el)) return [];
    const r = role(el);
    if (r === "none" || /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|svg)$/i.test(el.tagName)) return [];
    const box = el.getBoundingClientRect();
    const node = { role: r, box: { x: box.x, y: box.y, width: box.width, height: box.height } };
    const nm = name(el, r);
    if (nm) node.name = nm;
    if (el.tagName === "INPUT" || el.tagName === "TEXTAREA") {
      if (el.placeholder) node.placeholder = el.placeholder;
      if (el.type !== "password" && el.value && !["checkbox","radio","submit","button"].includes(el.type)) node.value = el.value;
    }
    if (el.type === "checkbox" || el.type === "radio") node.checked = el.checked;
    else if (el.getAttribute("aria-checked")) node.checked = el.getAttribute("aria-checked") === "true";
    if (el.disabled) node.disabled = true;
    if (el.getAttribute("aria-expanded")) node.expanded = el.getAttribute("aria-expanded") === "true";
    if (/^H[1-6]$/.test(el.tagName)) node.level = Number(el.tagName[1]);
    if (document.activeElement === el) node.active = true;
    if (getComputedStyle(el).cursor === "pointer") node.cursor = "pointer";
    if (!INTERACTIVE.has(r) && (node.cursor === "pointer" || typeof el.onclick === "function" || el.hasAttribute("onclick"))) {
      let handler = typeof el.onclick === "function" || el.hasAttribute("onclick");
      for (const k of Object.keys(el)) {
        if (k.startsWith("__reactProps$") && el[k] && el[k].onClick) handler = true;
      }
      if (el._vei && el._vei.onClick) handler = true;
      node.handler = handler;
      node.cursor = "pointer";
    }
    if (INTERACTIVE.has(r) || node.cursor === "pointer") {
      node.ref = "e" + ++next;
      el.setAttribute("data-labrats-ref", node.ref);
    }
    if (INTERACTIVE.has(r) && r !== "listbox" && r !== "combobox") return [node];
    // A heading's text is its name; do not repeat it as a child.
    if (r === "heading" && nm && el.children.length === 0) return [node];
    const kids = [];
    for (const c of el.childNodes) {
      if (c.nodeType === 3) { const t = c.textContent.replace(/\\s+/g, " ").trim(); if (t) kids.push({ role: "text", text: t }); }
      else if (c.nodeType === 1) kids.push(...walk(c));
    }
    if (kids.length) node.children = kids;
    return [node];
  };
  return document.body ? walk(document.body) : [];
})()`;

/**
 * A function (as source) from an element to the text a sighted person reads on it: its rendered text, or
 * the value of an `<input type="submit|button|reset">`. Called by both drivers on one element.
 */
export const VISIBLE_TEXT_FN = `(el) => {
  const text = (el.innerText || "").replace(/\\s+/g, " ").trim();
  if (text) return text;
  if (el instanceof HTMLInputElement && /^(submit|button|reset)$/.test(el.type)) return el.value || "";
  return "";
}`;

/**
 * After a key press: the element that got focus from it but no longer has it, while nothing else does.
 * That is focus the page threw away (`onfocus="blur()"`, WCAG failure F55), not focus that left the page.
 * Null otherwise. Relies on the watcher FOCUS_INFO_SCRIPT installs.
 */
export const FOCUS_LOST_SCRIPT = `(() => {
  const w = window.__labratsFocus;
  if (!w || !w.last || w.last.at < w.keyAt) return null;
  const el = w.last.el;
  const now = document.activeElement;
  if (!el.isConnected || el === now || el.contains(now)) return null;
  if (now && now !== document.body && now !== document.documentElement) return null;
  const img = el.querySelector && el.querySelector("img[alt]");
  const words = (el.innerText || "").trim().replace(/\\s+/g, " ").slice(0, 60);
  const label = el.getAttribute("aria-label") || words ||
    (img && img.getAttribute("alt")) || el.getAttribute("title") || "";
  const tag = el.tagName.toLowerCase();
  return { description: tag + (label ? ' "' + label + '"' : ""), words: tag + (words ? ' "' + words + '"' : "") };
})()`;
