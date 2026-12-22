import { describe, expect, test } from "bun:test";
import {
  actionCostMs,
  addressKey,
  applySight,
  applyTypos,
  type Box,
  budgetState,
  checkAction,
  checkGoto,
  eyesOf,
  labelIsUnclear,
  mergeFakeControls,
  missesTarget,
  normalizeSnapshot,
  readingCostMs,
  freshReadingChars,
  readingKey,
  renderSnapshot,
  type SeenControl,
  type Sight,
  type SNode,
  voiceClick,
} from "../src/constraints.ts";
import { getPersona, PersonaSchema } from "../src/persona.ts";
import { eventRng, seededRng } from "../src/util.ts";

const vp = { width: 800, height: 600 };
const box = (x: number, y: number, width = 100, height = 30) => ({ x, y, width, height });

const page = (): SNode[] => [
  {
    role: "generic",
    box: box(0, 0, 800, 2000),
    children: [
      { role: "heading", name: "Shop", level: 1, box: box(10, 10) },
      { role: "button", name: "0", ref: "e2", box: box(700, 10, 30, 30) },
      { role: "link", ref: "e3", box: box(10, 60), children: [{ role: "strong", text: "Blue Teapot" }] },
      { role: "generic", ref: "e4", cursor: "pointer", text: "Add to cart", box: box(10, 120) },
      { role: "button", name: "Pay", ref: "e5", box: box(10, 1500) },
    ],
  },
];

const persona = (over: Record<string, unknown> = {}) =>
  PersonaSchema.parse({ id: "t", name: "T", bio: "test", ...over });

describe("renderSnapshot", () => {
  test("screen mode hides what is below the fold and lists clickable divs", () => {
    const r = renderSnapshot(page(), { mode: "screen", viewport: vp });
    expect(r.text).toContain('link "Blue Teapot" [e3]');
    expect(r.text).toContain('clickable "Add to cart" [e4]');
    expect(r.text).not.toContain("Pay");
    expect(r.text).toContain("↓ 1 more item(s) below");
    expect(r.refs.has("e5")).toBe(false);
    expect(r.refs.has("e4")).toBe(true);
  });

  test("screen-reader mode reads everything but cannot target fake controls", () => {
    const r = renderSnapshot(page(), { mode: "screen-reader", viewport: vp });
    expect(r.text).toContain('button "Pay" [e5]');
    expect(r.text).toContain('text: "Add to cart"');
    expect(r.refs.has("e4")).toBe(false);
    expect(r.fakeControls).toHaveLength(1);
  });

  test("controls labelled only with a number are reported as unlabelled", () => {
    const r = renderSnapshot(page(), { mode: "screen", viewport: vp });
    expect(r.unlabeled.map((n) => n.ref)).toEqual(["e2"]);
    expect(labelIsUnclear("0")).toBe(true);
    expect(labelIsUnclear("Cart")).toBe(false);
    expect(labelIsUnclear("W3C")).toBe(false); // a false alarm on W3C's own site, found by scripts/benchmark-bad.ts
    expect(labelIsUnclear("×")).toBe(true);
    expect(labelIsUnclear("→ 2")).toBe(true);
  });

  test("reading budget truncates and drops unread refs", () => {
    const r = renderSnapshot(page(), { mode: "screen-reader", viewport: vp, readingChars: 60 });
    expect(r.truncated).toBe(true);
    expect(r.text).toContain("you stop reading here");
    expect(r.refs.has("e5")).toBe(false);
  });

  test("a sighted persona past its reading budget skims: headings and controls stay, text goes", () => {
    const nodes: SNode[] = [
      { role: "text", text: "A long paragraph about the brand that a skimmer will not read at all, really.", box: box(0, 0) },
      { role: "heading", name: "Vectors (SVG)", level: 3, box: box(0, 40) },
      { role: "text", text: "More words that nobody reads.", box: box(0, 80) },
      { role: "list", box: box(0, 120), children: [{ role: "link", name: "wordmark-horizontal-dark.svg", ref: "e9", box: box(0, 120) }] },
    ];
    const r = renderSnapshot(nodes, { mode: "screen", viewport: vp, readingChars: 40 });
    expect(r.truncated).toBe(true);
    expect(r.text).toContain('heading "Vectors (SVG)" (level 3)');
    expect(r.text).toContain('link "wordmark-horizontal-dark.svg" [e9]');
    expect(r.refs.has("e9")).toBe(true); // visible, so it can be clicked
    expect(r.text).not.toContain("More words");
    expect(r.text).toContain("you only skim headings, links, buttons and fields");
  });

  test("lines read on an earlier look cost no reading budget (a sticky menu)", () => {
    const sticky: SNode = { role: "navigation", name: "Themes", box: box(0, 0), children: [
      { role: "link", name: "01. Satin Spectrum", ref: "e1", box: box(0, 0) },
      { role: "link", name: "02. Ocean & Mint", ref: "e2", box: box(0, 0) },
    ] };
    const body: SNode = { role: "text", text: "The SVG files are listed below.", box: box(0, 40) };
    const first = renderSnapshot([sticky], { mode: "screen", viewport: vp });
    const read = new Set(first.text.split("\n").map(readingKey));
    const budget = 'text: "The SVG files are listed below."'.length + 4;
    const again = renderSnapshot([sticky, body], { mode: "screen", viewport: vp, readingChars: budget, alreadyRead: read });
    expect(again.truncated).toBe(false);
    expect(again.text).toContain("The SVG files are listed below.");
    const fresh = renderSnapshot([sticky, body], { mode: "screen", viewport: vp, readingChars: budget });
    expect(fresh.text).not.toContain("The SVG files are listed below."); // without the earlier look, the menu eats the budget
  });

  test("checkboxes say whether they are checked, as a screen reader does", () => {
    const nodes: SNode[] = [
      { role: "checkbox", name: "Newsletter", ref: "e1", checked: false, box: box(0, 0) },
      { role: "checkbox", name: "Terms", ref: "e2", checked: true, box: box(0, 40) },
      { role: "checkbox", name: "Gift wrap", ref: "e3", box: box(0, 80) },
    ];
    const r = renderSnapshot(nodes, { mode: "screen-reader", viewport: vp });
    expect(r.text).toContain('checkbox "Newsletter" (not checked) [e1]');
    expect(r.text).toContain('checkbox "Terms" (checked) [e2]');
    expect(r.text).toContain('checkbox "Gift wrap" (not checked) [e3]');
  });

  test("text fields show their typed value separately from their label", () => {
    const nodes: SNode[] = [
      { role: "textbox", name: "Full name", ref: "e1", text: "Ayse", box: box(0, 0) },
      { role: "textbox", placeholder: "Email", ref: "e2", text: "a@b.co", box: box(0, 40) },
      { role: "textbox", placeholder: "Phone", ref: "e3", box: box(0, 80) },
    ];
    const r = renderSnapshot(nodes, { mode: "screen", viewport: vp });
    expect(r.text).toContain('textbox "Full name" value "Ayse" [e1]');
    expect(r.text).toContain('textbox placeholder "Email" value "a@b.co" [e2]');
    expect(r.text).toContain('textbox placeholder "Phone" (empty) [e3]');
  });

  test("iframe boxes are shifted into page coordinates", () => {
    const nodes = normalizeSnapshot([
      { role: "iframe", ref: "e3", box: box(100, 700), children: [{ role: "button", name: "Pay", ref: "f1e2", box: box(10, 10, 60, 30) }] },
    ]);
    const button = nodes[0]!.children![0]!;
    expect(button.box).toEqual(box(110, 710, 60, 30));
    expect(renderSnapshot(nodes, { mode: "screen", viewport: vp }).text).toContain("↓");
  });

  test("screen readers announce a div with a known click handler as clickable", () => {
    const nodes: SNode[] = [
      { role: "generic", ref: "c1", cursor: "pointer", text: "Add", handler: true, box: box(0, 0) },
      { role: "generic", ref: "c2", cursor: "pointer", text: "Decor", handler: false, box: box(0, 40) },
    ];
    const r = renderSnapshot(nodes, { mode: "screen-reader", viewport: vp });
    expect(r.text).toContain('clickable "Add" (no role: announced only as "clickable") [c1]');
    expect(r.text).toContain('text: "Decor"');
    expect(r.refs.has("c2")).toBe(false);
  });

  test("bare strings from Playwright become text nodes", () => {
    const nodes = normalizeSnapshot([{ role: "paragraph", children: [{ role: "checkbox", ref: "e1" }, "Send me news"] }]);
    const r = renderSnapshot(nodes, { mode: "screen-reader", viewport: vp });
    expect(r.text).toContain('text: "Send me news"');
    expect(r.text).not.toContain("undefined");
  });
});

describe("applySight", () => {
  const seen = (c: Partial<SeenControl> & { box: Box }): SeenControl => ({ control: true, label: "", ...c });
  const none: Sight = { hidden: [], controls: [], extra: [], areas: [] };

  test("the screen text uses the words on a control, not its name in the code", () => {
    const nodes: SNode[] = [
      { role: "button", name: "Close dialog", ref: "e1", box: box(0, 0) },
      { role: "button", name: "Cart", ref: "e2", box: box(200, 0, 40, 40) },
      { role: "textbox", name: "Email", ref: "e3", invalid: true, box: box(0, 40) },
      { role: "link", name: "Under the popup", ref: "e4", box: box(0, 80) },
    ];
    const sight: Sight = {
      ...none,
      controls: [seen({ box: box(0, 0), label: "×" }), seen({ box: box(200, 0, 40, 40) }), seen({ box: box(0, 40), placeholder: "Email" }), seen({ box: box(0, 80), label: "Under the popup", why: "gone" })],
    };
    applySight(nodes, sight);
    const r = renderSnapshot(nodes, { mode: "screen", viewport: vp, sight });
    expect(r.text).toBe('- button "×" [e1]\n- button (no text, icon only, at 220,20) [e2]\n- textbox placeholder "Email" (empty) [e3]');
    expect(r.refs.has("e4")).toBe(false); // what is not seen cannot be clicked
    expect(r.unlabeled).toEqual([]); // both have a good name in the code
    const nopics = renderSnapshot(nodes, { mode: "screen", viewport: vp, sight, pictures: false });
    expect(nopics.text).toContain('button (no text, icon only; the picture on it suggests "Cart") [e2]');
  });

  test("text that cannot be seen is taken out of the text around it, whole words only", () => {
    const line: SNode = { role: "paragraph", box: box(0, 0, 400, 20), text: "28 teapots 8 left" };
    const faint: SNode = { role: "paragraph", box: box(0, 30, 400, 20), text: "Terms apply" };
    const sight: Sight = { ...none, hidden: [{ text: "8", box: box(80, 0, 10, 20), why: "gone" }, { text: "Terms apply", box: box(0, 30, 400, 20), why: "faint" }] };
    applySight([line, faint], sight);
    const { text } = renderSnapshot([line, faint], { mode: "screen", viewport: vp, sight });
    expect(text).toContain('"28 teapots left"');
    expect(text).not.toContain("Terms");
    expect(text).toContain("text you can't read (too faint)");
  });

  test("states that are only a colour on screen are left to the screenshot; a screen reader announces them", () => {
    const tab: SNode[] = [{ role: "tab", name: "Prices", ref: "e1", selected: true, expanded: false, pressed: true, invalid: true, disabled: true, box: box(0, 0) }];
    expect(renderSnapshot(tab, { mode: "screen", viewport: vp }).text).toBe('- tab "Prices" (disabled) [e1]');
    expect(renderSnapshot(tab, { mode: "screen-reader", viewport: vp }).text).toContain("(disabled, collapsed, selected, pressed, invalid)");
  });

  test("the eyes that judge the text are the ones the page is filtered with", () => {
    expect(eyesOf(getPersona("power-user"))).toEqual({ matrix: null, minContrast: 1 });
    expect(eyesOf(getPersona("colorblind")).matrix).toEqual([0.367, 0.861, -0.228, 0.28, 0.673, 0.047, -0.012, 0.043, 0.969]);
    expect(eyesOf(getPersona("low-vision")).minContrast).toBe(2);
  });

  test("moving along the page does not make a control without words new to read", () => {
    expect(readingKey("- button (no text, icon only, at 220,20) [e2]")).toBe(readingKey("- button (no text, icon only, at 220,-40) [e9]"));
  });
});

describe("mergeFakeControls", () => {
  test("re-inserts a clickable div that the snapshot folded into its parent", () => {
    const nodes: SNode[] = [{ role: "generic", ref: "e7", text: "Add to cart", box: box(0, 500, 900, 40) }];
    mergeFakeControls(nodes, [{ id: "c1", text: "Add to cart", box: box(0, 505, 120, 30), handler: true }]);
    const r = renderSnapshot(nodes, { mode: "screen", viewport: { width: 1000, height: 800 } });
    expect(r.text).toContain('clickable "Add to cart" [c1]');
  });

  test("does not duplicate a clickable node the snapshot already shows", () => {
    const nodes = page();
    mergeFakeControls(nodes, [{ id: "c1", text: "Add to cart", box: box(10, 120), handler: false }]);
    const r = renderSnapshot(nodes, { mode: "screen", viewport: vp });
    expect(r.text.match(/Add to cart/g)).toHaveLength(1);
  });
});

describe("checkAction", () => {
  const button: SNode = { role: "button", name: "Pay", ref: "e1" };
  const fake: SNode = { role: "generic", ref: "e2", cursor: "pointer", text: "Add" };

  test("keyboard users cannot click", () => {
    const r = checkAction(getPersona("keyboard-only"), "click", button, true);
    expect(r.ok).toBe(false);
  });

  test("keyboard users type into the focused element only", () => {
    expect(checkAction(getPersona("keyboard-only"), "type", undefined, false).ok).toBe(true);
    expect(checkAction(getPersona("keyboard-only"), "type", button, true).ok).toBe(false);
    // Naming the field that already has focus is not a click.
    const focused: SNode = { role: "textbox", name: "Email", ref: "e3", active: true };
    expect(checkAction(getPersona("keyboard-only"), "type", focused, true).ok).toBe(true);
  });

  test("screen-reader users activate real controls but not fake ones", () => {
    const sr = getPersona("screen-reader");
    expect(checkAction(sr, "activate", button, true).ok).toBe(true);
    const r = checkAction(sr, "activate", fake, true);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.finding).toBe("not-a-control");
  });

  test("touch has no hover, and click becomes tap", () => {
    const teen = getPersona("impatient-teen");
    expect(checkAction(teen, "hover", button, true).ok).toBe(false);
    const r = checkAction(teen, "click", button, true);
    expect(r.ok && r.action).toBe("tap");
  });

  test("screen readers can activate a clickable div only when it has a handler", () => {
    const sr = getPersona("screen-reader");
    expect(checkAction(sr, "activate", { ...fake, handler: true }, true).ok).toBe(true);
    expect(checkAction(sr, "activate", { ...fake, handler: false }, true).ok).toBe(false);
  });

  test("activate is only for screen readers", () => {
    expect(checkAction(persona(), "activate", button, true).ok).toBe(false);
  });
});

describe("motor and patience", () => {
  test("typos are deterministic for a seed", () => {
    const a = applyTypos("hello world", 0.3, seededRng("s"));
    const b = applyTypos("hello world", 0.3, seededRng("s"));
    expect(a).toEqual(b);
    expect(a.typos).toBeGreaterThan(0);
    expect(applyTypos("hello", 0, seededRng("s")).typed).toBe("hello");
  });

  test("a slip belongs to what is typed or aimed at, not to what the rat did before", () => {
    const text = "Sofonisba Rossi, 12 Garden Street";
    const slip = (seed: string, nth: number, rate = 0.1) => applyTypos(text, rate, eventRng(seed, "type", text, nth)).typed;
    expect(slip("s", 1)).toBe(slip("s", 1));
    // Typed again, or by a rat with another seed: other slips.
    expect(new Set([slip("s", 1), slip("s", 2), slip("t", 1)]).size).toBe(3);
    // The parts of the key cannot run into each other.
    expect(eventRng("s", "a", "b|c", 1)()).not.toBe(eventRng("s", "a|b", "c", 1)());
    // The same draw against a bigger target: enlarging it can only turn a miss into a hit.
    for (let i = 0; i < 50; i++) {
      const draw = () => eventRng(`seed ${i}`, "aim", "Close", 1);
      if (missesTarget(box(0, 0, 14, 14), 0.3, draw())) expect(missesTarget(box(0, 0, 14, 14), 0.6, draw())).toBe(true);
      expect(missesTarget(box(0, 0, 24, 24), 0.6, draw())).toBe(false);
    }
  });

  test("only small targets can be missed", () => {
    expect(missesTarget(box(0, 0, 100, 40), 1, seededRng("x"))).toBe(false);
    expect(missesTarget(box(0, 0, 14, 14), 1, seededRng("x"))).toBe(true);
    expect(missesTarget(box(0, 0, 14, 14), 0, seededRng("x"))).toBe(false);
  });

  test("the persona clock follows the persona, not the model", () => {
    const cautious = persona({ style: "cautious", motor: { typing: "slow" } });
    const hurried = persona({ style: "impatient", motor: { typing: "fast" } });
    expect(actionCostMs(cautious, "click")).toBeGreaterThan(actionCostMs(hurried, "click"));
    expect(actionCostMs(cautious, "type", 10)).toBeGreaterThan(actionCostMs(hurried, "type", 10));
    expect(actionCostMs(hurried, "wait", 0, 5000)).toBe(5000);
    expect(readingCostMs(cautious, 1200)).toBe(100_000);
    expect(readingCostMs(getPersona("screen-reader"), 300)).toBe(10_000);
  });

  test("only new lines cost reading time: moving focus or a new ref is not new text", () => {
    const read = new Set<string>();
    const page = '- heading "Basket" (level 1)\n- button "Go to checkout" [e71]\n- text: "Subtotal €24"';
    const lines = ['- heading "Basket" (level 1)', '- button "Go to checkout"', '- text: "Subtotal €24"'];
    expect(freshReadingChars(page, read)).toBe(lines.join("").length);
    expect(freshReadingChars(page.replace("[e71]", "[e90]").replace('"Basket" (level 1)', '"Basket" (focused, level 1)'), read)).toBe(0);
    expect(freshReadingChars('- button "Go to checkout" (focused) [e71]', read)).toBe(0);
    expect(freshReadingChars('- text: "Total €31.99"', read)).toBe('- text: "Total €31.99"'.length);
  });

  test("budget runs out on steps or time", () => {
    const p = persona({ budget: { max_steps: 3, max_minutes: 1 } });
    expect(budgetState(p, 2, 1000).exhausted).toBe(false);
    expect(budgetState(p, 3, 1000).exhausted).toBe(true);
    expect(budgetState(p, 0, 61_000).exhausted).toBe(true);
  });
});

describe("goto", () => {
  const shop = "http://shop.test/";
  const known = new Set([addressKey(shop), addressKey(`${shop}#/product/blue-teapot`)]);

  test("a persona only opens addresses it has met, unless it types URLs", () => {
    const grandma = getPersona("grandma");
    expect(checkGoto(grandma, `${shop}#`, known).ok).toBe(true); // an empty # is the same page
    expect(checkGoto(grandma, `${shop}#/product/blue-teapot`, known).ok).toBe(true);
    const guess = checkGoto(grandma, `${shop}#/checkout`, known);
    expect(guess.ok).toBe(false);
    expect(guess.ok ? "" : guess.reason).toContain("never seen");
    expect(checkGoto(getPersona("power-user"), `${shop}#/checkout`, known).ok).toBe(true);
    expect(checkGoto(persona({ types_urls: true }), "http://elsewhere.test/admin", new Set()).ok).toBe(true);
  });
});

describe("voice control", () => {
  test("every command is spoken: clicks, taps and hovers are allowed", () => {
    const voice = getPersona("voice-control");
    expect(checkAction(voice, "tap", undefined, true)).toEqual({ ok: true, action: "click" });
    expect(checkAction(voice, "hover", undefined, true).ok).toBe(true);
    expect(checkAction(voice, "activate", undefined, true).ok).toBe(false);
  });

  test("a spoken click reaches a control only if its name contains the words on it", () => {
    expect(voiceClick({ role: "button", name: "Add to cart, Blue Teapot" }, "Add to cart")).toEqual({ ok: true, said: "Add to cart" });
    expect(voiceClick({ role: "button", name: "Cart, 2 items" }, "🛒 Cart (2)")).toMatchObject({ ok: true });
    expect(voiceClick({ role: "button", name: "Put the teapot in your basket" }, "Add to cart")).toEqual({
      ok: false,
      said: "Add to cart",
      why: "label-not-in-name",
    });
    // Whole words: "art" is not in "Cart".
    expect(voiceClick({ role: "button", name: "Cart" }, "art")).toMatchObject({ ok: false, why: "label-not-in-name" });
    expect(voiceClick({ role: "button", name: "Close" }, "×")).toEqual({ ok: false, why: "no-words" });
    expect(voiceClick({ role: "generic", cursor: "pointer", text: "Add to cart" }, "Add to cart")).toMatchObject({ ok: false, why: "not-a-control" });
    // Fields and checkboxes are labelled from outside: not judged here.
    expect(voiceClick({ role: "textbox", name: "Email" }, "")).toBeUndefined();
    // A driver that cannot read the visible text: a real control is taken at its name.
    expect(voiceClick({ role: "link", name: "Blue Teapot" }, null)).toEqual({ ok: true, said: "Blue Teapot" });
  });
});
