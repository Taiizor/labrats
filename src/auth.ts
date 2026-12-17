import { mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { launchBrowser } from "./driver/playwright.ts";
import { ensureStateGitignore } from "./trace.ts";
import { UserError, writePrivateFile } from "./util.ts";

/**
 * Open a visible browser at `url`, let the user log in by hand, then save cookies and localStorage as a
 * Playwright storage state. Rats started with `run start --storage-state <file>` begin logged in.
 * The file holds session cookies: it is written under .labrats/auth/, which labrats keeps out of git.
 */
export async function saveAuth(url: string, state: string, out?: string): Promise<string> {
  const target = resolve(out ?? join(state, "auth", "default.json"));
  ensureStateGitignore(state);
  mkdirSync(dirname(target), { recursive: true });

  let browser: Awaited<ReturnType<typeof launchBrowser>>;
  try {
    browser = await launchBrowser(false);
  } catch (err) {
    const reason = (err as Error).message.split("\n").find((l) => l.includes("|") || l.includes("display")) ?? "";
    throw new UserError(
      `Could not open a visible browser window: \`auth save\` needs a desktop session.\nOn a machine without a display, create the file on your computer and copy it here, e.g.:\n  npx playwright codegen --save-storage=auth.json ${url}${reason ? `\n(${reason.trim().replace(/^\(|\)$/g, "").slice(0, 300)})` : ""}`,
    );
  }
  try {
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.goto(url);
    process.stdout.write(`Log in to ${url} in the browser window, then press Enter here to save the session.\n`);
    await new Promise<void>((done) => {
      const rl = createInterface({ input: process.stdin });
      rl.once("line", () => {
        rl.close();
        done();
      });
      page.on("close", () => {
        rl.close();
        done();
      });
    });
    // It holds session cookies: readable by the owner only, like the daemon's token file.
    if (!writePrivateFile(target, JSON.stringify(await context.storageState(), undefined, 2))) {
      process.stderr.write(`Saved, but could not limit ${target} to your account: other accounts on this computer may read its cookies.\n`);
    }
    return target;
  } finally {
    await browser.close().catch(() => undefined);
  }
}
