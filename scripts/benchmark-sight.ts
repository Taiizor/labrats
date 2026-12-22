// What sighted rats are told, against the pixels, on real sites → docs/sight.md (needs network).
// Usage: bun scripts/benchmark-sight.ts [url...]   With addresses: only those, printed, nothing written.
//
// See scripts/sight-oracle.ts for the method. A disagreement is worth a look: when labrats is wrong, put a small
// page of your own that does the same thing into test/pages (never a copy of the site: its content is not ours).
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "playwright-core";
import pkg from "../package.json" with { type: "json" };
import { launchBrowser, PlaywrightDriver } from "../src/driver/playwright.ts";
import { getPersona } from "../src/persona.ts";
import type { RunMeta } from "../src/trace.ts";
import { checkSight } from "./sight-oracle.ts";

/** Public pages that need no login, each here for something it does. */
const SITES: [url: string, personas: string[], why: string][] = [
  ["https://en.wikipedia.org/wiki/Teapot", ["power-user"], "a body one screen tall, a sticky menu, text for screen readers"],
  ["https://ar.wikipedia.org/wiki/%D8%B4%D8%A7%D9%8A", ["power-user"], "right to left"],
  ["https://ja.wikipedia.org/wiki/%E8%8C%B6", ["power-user"], "no spaces between words"],
  ["https://github.com/microsoft/playwright", ["power-user"], "display: contents, shortened lines, shadow DOM dates"],
  ["https://www.ikea.com/gb/en/cat/teapots-18862/", ["power-user", "impatient-teen"], "a cookie notice in nested shadow DOM, sideways strips"],
  ["https://www.theguardian.com/international", ["power-user", "impatient-teen"], "a consent dialog in an iframe over everything"],
  ["https://www.bbc.com/news", ["power-user", "colorblind"], "cards that are one big link"],
  ["https://www.gov.uk/", ["power-user", "colorblind"], "plain, accessible HTML"],
  ["https://developer.mozilla.org/en-US/docs/Web/HTML/Element/button", ["power-user"], "a code editor, a header that fades out"],
  ["https://getbootstrap.com/docs/5.3/components/modal/", ["power-user"], "a sticky bar painted by a pseudo-element"],
  ["https://shoelace.style/components/button", ["power-user"], "web components"],
  ["https://ant.design/components/button", ["colorblind"], "a component library's own controls"],
  ["https://mui.com/material-ui/react-button/", ["colorblind"], "a component library's own controls"],
  ["https://tailwindcss.com/", ["power-user"], "oklch() colours"],
  ["https://react.dev/", ["impatient-teen"], "dark sections, tabs"],
  ["https://www.allbirds.com/collections/mens", ["impatient-teen", "colorblind"], "a shop with popups"],
  ["https://www.apple.com/iphone/", ["power-user"], "slides set aside as inert"],
  ["https://www.w3.org/WAI/fundamentals/accessibility-intro/", ["impatient-teen"], "headings that name their region"],
  ["https://www.lemonde.fr/", ["power-user"], "a consent dialog that cuts through links"],
  ["https://www.spiegel.de/", ["power-user"], "a consent iframe with a cropped inside"],
  ["https://elpais.com/", ["power-user"], "links closed to clicks behind a dialog"],
  ["https://vuejs.org/", ["power-user"], "a documentation home page"],
  ["https://www.nhs.uk/", ["power-user", "impatient-teen"], "plain, accessible HTML"],
  ["https://www.nasa.gov/", ["power-user"], "words over large pictures"],
  ["https://www.zalando.co.uk/", ["power-user"], "a large shop"],
  ["https://archlinux.org/", ["power-user"], "dense tables and lists"],
];

interface Row {
  url: string;
  persona: string;
  judged: number;
  visible: number;
  unsure: number;
  missing: string[];
  leaked: string[];
  error?: string;
}

const only = process.argv.slice(2);
const jobs = only.length ? only.map((u) => [u, "power-user"] as const) : SITES.flatMap(([u, who]) => who.map((p) => [u, p] as const));
const driver = new PlaywrightDriver();
const browser = await launchBrowser();
const rows: Row[] = [];

async function measure(url: string, id: string, lab: Page): Promise<Row> {
  const row: Row = { url, persona: id, judged: 0, visible: 0, unsure: 0, missing: [], leaked: [] };
  const persona = getPersona(id, "/nonexistent-labrats-state");
  const page = await driver.newPage(persona, { url, allowHosts: [new URL(url).hostname] } as unknown as RunMeta, "");
  try {
    await page.goto(url);
    await page.settle();
    await page.wait(2500); // cookie notices take a moment
    for (const scrolled of [false, true]) {
      if (scrolled) {
        await page.scroll(0, 900);
        await page.wait(1200);
      }
      const r = await checkSight(page, (page as unknown as { page: Page }).page, lab, persona);
      row.judged += r.judged;
      row.visible += r.visible;
      row.unsure += r.unsure;
      row.missing.push(...r.missing);
      row.leaked.push(...r.leaked);
    }
  } catch (err) {
    row.error = (err as Error).message.split("\n")[0]!;
  } finally {
    await page.close();
  }
  return row;
}

await Promise.all(
  Array.from({ length: 4 }, async () => {
    const lab = await browser.newPage();
    for (let job = jobs.shift(); job; job = jobs.shift()) {
      const r = await measure(job[0], job[1], lab);
      rows.push(r);
      console.log(`${r.url} (${r.persona}): ${r.error ?? `${r.judged} judged, ${r.missing.length} missing, ${r.leaked.length} leaked`}`);
      if (only.length) console.log(JSON.stringify({ missing: r.missing, leaked: r.leaked }, null, 2));
    }
  }),
);
await driver.shutdown();
await browser.close();

if (!only.length) {
  const done = rows.filter((r) => !r.error && r.judged > 0);
  const sum = (f: (r: Row) => number) => done.reduce((n, r) => n + f(r), 0);
  const [judged, missing, leaked] = [sum((r) => r.judged), sum((r) => r.missing.length), sum((r) => r.leaked.length)];
  const cell = (words: string[]) =>
    words.length ? words.slice(0, 3).map((w) => `"${(w.length > 32 ? `${w.slice(0, 30)}…` : w).replace(/[|\\`<>]/g, " ")}"`).join(", ") + (words.length > 3 ? ` and ${words.length - 3} more` : "") : "";
  const order = SITES.map(([u]) => u);
  const lines = [
    "# What sighted rats are told, against the pixels",
    "",
    `Generated by \`bun scripts/benchmark-sight.ts\` on ${new Date().toISOString().slice(0, 10)} with labrats ${pkg.version}.`,
    "",
    "A sighted rat gets a screenshot and, as text, what is on the screen. labrats works that text out from the page's",
    "layout and colours. This checks it against the screen itself: each run of text is made transparent, and only if the",
    "pixels change could a person see it. *Missing* text was on screen but not told; *leaked* text was told but not on screen.",
    "Every page is judged twice, on arrival and scrolled one screen down, as the persona named sees it.",
    "",
    `**${judged} runs of text on ${new Set(done.map((r) => r.url)).size} sites: ${missing} missing, ${leaked} leaked (${(((judged - missing - leaked) / judged) * 100).toFixed(1)}% agreement).**`,
    "",
    "| Page | Here for | Rat | Judged | Missing | Leaked |",
    "|---|---|---|---|---|---|",
    ...rows
      .sort((a, b) => order.indexOf(a.url) - order.indexOf(b.url))
      .map((r) => {
        const why = SITES.find(([u]) => u === r.url)![2];
        const page = `[${new URL(r.url).hostname.replace(/^www\./, "")}](${r.url})`;
        if (r.error || !r.judged) return `| ${page} | ${why} | ${r.persona} | — | not measured: ${r.error ?? "the page came up empty"} | |`;
        return `| ${page} | ${why} | ${r.persona} | ${r.judged} | ${r.missing.length ? `${r.missing.length}: ${cell(r.missing)}` : "0"} | ${r.leaked.length ? `${r.leaked.length}: ${cell(r.leaked)}` : "0"} |`;
      }),
    "",
    "Left out, because the pixels cannot settle it: text inside pictures, icon fonts and frames, form values, lines mostly cut",
    `off by the edge of the screen, and whatever moved meanwhile (${sum((r) => r.unsure)} runs here). The sites change, so the numbers do too.`,
    "",
    "Known to fool labrats: a header that fades out over the text below it, and stacks of animated pictures of an interface.",
    "The patterns found this way that labrats got wrong are now small pages in [test/pages](../test/pages), checked the same",
    "way on every change.",
    "",
  ];
  writeFileSync(join(import.meta.dir, "../docs/sight.md"), lines.join("\n"));
  console.log(`${judged} judged, ${missing} missing, ${leaked} leaked. Written to docs/sight.md`);
}
process.exit(0);
