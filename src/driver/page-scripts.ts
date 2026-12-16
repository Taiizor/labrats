/**
 * Scripts that run inside the page. They are plain strings so every driver (Playwright, browser-mcp's
 * js_evaluate) runs exactly the same code.
 */

/** Describe the focused element and whether a focus indicator is drawn. */
export const FOCUS_INFO_SCRIPT = `(() => {
  const el = document.activeElement;
  if (!el || el === document.body || el === document.documentElement) return null;
  const cs = getComputedStyle(el);
  const outline = cs.outlineStyle !== "none" && parseFloat(cs.outlineWidth) > 0;
  const shadow = !!cs.boxShadow && cs.boxShadow !== "none";
  const label = el.getAttribute("aria-label") || (el.textContent || "").trim().replace(/\\s+/g, " ").slice(0, 60) ||
    el.getAttribute("placeholder") || el.getAttribute("name") || "";
  const path = [];
  let n = el;
  while (n && path.length < 8) {
    let i = 0, s = n.previousElementSibling;
    while (s) { i++; s = s.previousElementSibling; }
    path.unshift(n.tagName + ":" + i);
    n = n.parentElement;
  }
  return { key: path.join(">"), description: el.tagName.toLowerCase() + (label ? ' "' + label + '"' : ""), indicatorVisible: outline || shadow };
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
    OPTION: "option", SECTION: "region", ARTICLE: "article" };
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
      return (el.getAttribute("title") || "").trim();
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
    if (INTERACTIVE.has(r) || node.cursor === "pointer") {
      node.ref = "e" + ++next;
      el.setAttribute("data-labrats-ref", node.ref);
    }
    if (INTERACTIVE.has(r) && r !== "listbox" && r !== "combobox") return [node];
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
