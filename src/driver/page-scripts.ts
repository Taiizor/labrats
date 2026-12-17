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
  return { key: path.join(">"), description: el.tagName.toLowerCase() + (label ? ' "' + label + '"' : ""),
    indicatorVisible: outline || shadow, inDialog, tabbables };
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
  const label = el.getAttribute("aria-label") || (el.innerText || "").trim().replace(/\\s+/g, " ").slice(0, 60) ||
    (img && img.getAttribute("alt")) || el.getAttribute("title") || "";
  return el.tagName.toLowerCase() + (label ? ' "' + label + '"' : "");
})()`;
