import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "playwright-core";
import { checkSight, listing } from "../scripts/sight-oracle.ts";
import type { DriverPage } from "../src/driver/types.ts";
import { launchBrowser, PlaywrightDriver } from "../src/driver/playwright.ts";
import { getPersona } from "../src/persona.ts";
import type { RunMeta } from "../src/trace.ts";

/**
 * What a sighted rat is told, against the pixels. Each page in test/pages holds one thing real sites do that
 * labrats once got wrong; `bun scripts/benchmark-sight.ts` finds new ones on the sites themselves.
 */
const PAGES = join(import.meta.dir, "pages");
const driver = new PlaywrightDriver();
let lab: Page;
let server: ReturnType<typeof Bun.serve>;
beforeAll(async () => {
  lab = await (await launchBrowser()).newPage();
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: (req) => new Response(readFileSync(join(PAGES, new URL(req.url).pathname)), { headers: { "content-type": "text/html" } }),
  });
});
afterAll(async () => {
  await lab.context().browser()?.close();
  await driver.shutdown();
  server.stop(true);
});

async function open(page: string, persona: string): Promise<{ page: DriverPage; raw: Page }> {
  const url = `http://127.0.0.1:${server.port}/${page}.html`;
  const p = await driver.newPage(getPersona(persona), { url, allowHosts: ["127.0.0.1"] } as unknown as RunMeta, "");
  await p.goto(url);
  await p.settle();
  return { page: p, raw: (p as unknown as { page: Page }).page };
}

describe("what a sighted rat is told, checked against the pixels", () => {
  for (const file of readdirSync(PAGES).sort()) {
    const name = file.replace(".html", "");
    if (name === "zoomed-out") continue;
    for (const persona of ["power-user", "impatient-teen", "colorblind"]) {
      test(`${name}, ${persona}`, async () => {
        const { page, raw } = await open(name, persona);
        for (const scrolled of [false, true]) {
          if (scrolled) await raw.evaluate(() => scrollBy(0, innerHeight * 1.2));
          const r = await checkSight(page, raw, lab, getPersona(persona));
          expect({ scrolled, missing: r.missing, leaked: r.leaked }).toEqual({ scrolled, missing: [], leaked: [] });
          expect(r.visible).toBeGreaterThan(0);
        }
        await page.close();
      }, 60_000);
    }
  }

  test("the pixels themselves tell a colour-blind rat's red on green from everybody else's", async () => {
    const told = async (persona: string) => {
      const { page } = await open("hidden-ways", persona);
      const text = await listing(page, getPersona(persona));
      await page.close();
      return text;
    };
    expect(await told("power-user")).toContain("red on green");
    expect(await told("colorblind")).not.toContain("red on green");
  }, 60_000);

  test("what is out of sight in a strip is counted, and scrolling the strip brings it", async () => {
    const { page } = await open("strips", "power-user");
    const text = await listing(page, getPersona("power-user"));
    const more = text.match(/→ (\d) more item\(s\) further right in an area that scrolls on its own \(scroll (c\d+) right\)/);
    expect(Number(more?.[1])).toBeGreaterThanOrEqual(5);
    expect(text).toMatch(/↓ \d more item\(s\) further down in an area that scrolls on its own/);
    expect(text).not.toContain("Second offer"); // only the slider's own arrows could show it
    await page.scroll(2000, 0, more![2]!);
    await page.wait(300);
    const after = await listing(page, getPersona("power-user"));
    expect(after).toContain('link "Tiny teapot"');
    expect(after).toMatch(/← \d more item\(s\) further left/);
    await page.close();
  }, 60_000);

  test("a phone shows a page made for desktops zoomed out: all of its width is on the screen", async () => {
    const { page, raw } = await open("zoomed-out", "impatient-teen");
    const text = await listing(page, getPersona("impatient-teen"));
    expect(text).toContain("Far right");
    // The icon's place is given in the screenshot's pixels, not the page's.
    const x = Number(text.match(/no text, icon only, at (\d+),/)?.[1]);
    expect(x).toBeGreaterThan(300);
    expect(x).toBeLessThan(390);
    expect(await raw.evaluate(() => innerWidth)).toBeGreaterThan(900);
    await page.close();
  }, 60_000);
});
