import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stopDaemon } from "../src/client.ts";
import { daemonFile, daemonLockFile } from "../src/daemon.ts";

const state = mkdtempSync(join(tmpdir(), "labrats-daemon-"));
const client = join(import.meta.dir, "fixtures", "daemon-client.ts");

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

afterAll(async () => {
  await stopDaemon(state);
});

describe("daemon", () => {
  test("clients that start at the same moment all get the same daemon", async () => {
    // Five rats started in parallel each run `session start`: each finds no daemon and starts one.
    const runs = Array.from({ length: 5 }, () => Bun.spawn([process.execPath, client, state], { stdout: "pipe", stderr: "pipe" }));
    const pids = await Promise.all(
      runs.map(async (p) => {
        const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
        expect(err).toBe("");
        expect(code).toBe(0);
        return Number(out.trim());
      }),
    );
    expect(new Set(pids).size).toBe(1);
    const info = JSON.parse(readFileSync(daemonFile(state), "utf8")) as { pid: number };
    expect(pids[0]).toBe(info.pid);
    expect(alive(info.pid)).toBe(true);
    expect(readFileSync(daemonLockFile(state), "utf8")).toBe(String(info.pid));
    expect(readFileSync(join(state, "daemon.log"), "utf8")).not.toContain("Error");
  }, 60_000);

  test("a lock left by a daemon that died is taken over, and a stopped daemon gives it back", async () => {
    await stopDaemon(state);
    expect(existsSync(daemonLockFile(state))).toBe(false);
    const gone = Bun.spawn([process.execPath, "-e", ""]);
    await gone.exited;
    writeFileSync(daemonLockFile(state), String(gone.pid));
    const p = Bun.spawn([process.execPath, client, state], { stdout: "pipe", stderr: "pipe" });
    const [out, err] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
    expect(err).toBe("");
    expect(readFileSync(daemonLockFile(state), "utf8")).toBe(out.trim());
    await stopDaemon(state);
    expect(existsSync(daemonLockFile(state))).toBe(false);
  }, 60_000);
});
