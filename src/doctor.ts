import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { BridgeClient, bridgeHome, bridgePort } from "./driver/bridge.ts";
import { launchBrowser } from "./driver/playwright.ts";

export interface Check {
  name: string;
  ok: boolean | "warn";
  detail: string;
}

/** Actions the browser-mcp driver sends. Anything switched off in the extension popup breaks a rat. */
export const BROWSER_MCP_ACTIONS = [
  "tab_create",
  "tab_navigate",
  "tab_back",
  "tab_close",
  "js_evaluate",
  "dom_click",
  "dom_type",
  "dom_hover",
  "dom_focus",
  "dom_select",
  "dom_scroll",
  "keyboard_press",
  "page_screenshot",
  "cdp_send",
  "console_get",
  "emulation_viewport",
  "emulation_cpu",
  "network_throttle",
];

export async function runDoctor(opts: { browserMcp: boolean }): Promise<Check[]> {
  const checks: Check[] = [];
  const bun = (process.versions as { bun?: string }).bun;
  const major = Number(process.versions.node.split(".")[0]);
  checks.push(
    bun
      ? // Bun reports a Node version of its own; say what is really running (e.g. `bunx labrats` without Node).
        { name: "Runtime", ok: true, detail: `Bun ${bun}` }
      : { name: "Node", ok: major >= 20, detail: `${process.version}${major >= 20 ? "" : " (labrats needs Node 20 or newer)"}` },
  );

  try {
    const browser = await launchBrowser(true);
    checks.push({ name: "Browser", ok: true, detail: `Chromium ${browser.version()}` });
    await browser.close();
  } catch (err) {
    checks.push({ name: "Browser", ok: false, detail: (err as Error).message.split("\n").slice(0, 3).join(" ") });
  }

  let ffmpeg = false;
  try {
    ffmpeg = spawnSync("ffmpeg", ["-version"], { stdio: "ignore" }).status === 0;
  } catch {
    ffmpeg = false;
  }
  checks.push({
    name: "ffmpeg",
    ok: ffmpeg ? true : "warn",
    detail: ffmpeg ? "found (replay GIFs on)" : "not found: reports work, replay GIFs are skipped",
  });

  const skillDirs = [
    join(process.cwd(), ".claude", "skills", "user-test"),
    join(process.cwd(), ".agents", "skills", "user-test"),
    join(homedir(), ".claude", "skills", "user-test"),
    join(homedir(), ".agents", "skills", "user-test"),
  ].filter((d) => existsSync(d));
  checks.push({
    name: "Skills",
    ok: skillDirs.length ? true : "warn",
    detail: skillDirs.length ? skillDirs.join(", ") : "not installed: run `labrats skills install` so your agent knows the workflow",
  });

  if (opts.browserMcp) {
    const hasWs = typeof (globalThis as { WebSocket?: unknown }).WebSocket === "function";
    if (!hasWs) {
      checks.push({ name: "browser-mcp", ok: false, detail: "needs Node 22+ (global WebSocket)" });
    } else {
      const client = new BridgeClient();
      try {
        await client.connect();
        const perms = await client.send<{ disabled?: string[] }>("perm_list");
        const off = BROWSER_MCP_ACTIONS.filter((a) => perms.disabled?.includes(a));
        if (perms.disabled?.includes("trusted_key")) {
          checks.push({
            name: "Trusted keys",
            ok: "warn",
            detail: "trusted_key is switched off (Trusted Input): keys are emulated, so Escape cannot close a native dialog",
          });
        }
        checks.push({
          name: "browser-mcp",
          ok: off.length === 0,
          detail:
            off.length === 0
              ? `bridge on port ${client.port} answered; every action labrats uses is switched on`
              : `switched off in the extension popup: ${off.join(", ")} (js_evaluate is under Power)`,
        });
      } catch (err) {
        checks.push({
          name: "browser-mcp",
          ok: false,
          detail: `${(err as Error).message} (port ${bridgePort()}, token dir ${bridgeHome()})`,
        });
      } finally {
        client.close();
      }
    }
  }
  return checks;
}

export function formatChecks(checks: Check[]): string {
  return checks.map((c) => `${c.ok === true ? "✔" : c.ok === "warn" ? "!" : "✘"} ${c.name.padEnd(12)} ${c.detail}`).join("\n");
}
