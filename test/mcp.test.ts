import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { callIfRunning, stopDaemon } from "../src/client.ts";
import { serveDemo } from "../src/demo.ts";
import { McpServer } from "../src/mcp.ts";
import { createRun, listSessions } from "../src/trace.ts";

const state = mkdtempSync(join(tmpdir(), "labrats-mcp-"));
let url = "";
beforeAll(async () => {
  url = await serveDemo(0);
});
afterAll(async () => {
  await stopDaemon(state);
});

interface Answer {
  id: number;
  result?: { content?: { type: string; text?: string; data?: string; mimeType?: string }[]; isError?: boolean; [key: string]: unknown };
  error?: { code: number; message: string; data?: { supported?: string[] } };
}

/** The server as an agent starts it: a process of its own, spoken to over stdio. */
function connect() {
  const proc = Bun.spawn([process.execPath, join(import.meta.dir, "../src/cli.ts"), "mcp"], {
    stdin: "pipe",
    stdout: "pipe",
    stderr: "inherit",
    env: { ...process.env, LABRATS_HOME: state },
  });
  const waiting = new Map<number, (a: Answer) => void>();
  void (async () => {
    let rest = "";
    const decoder = new TextDecoder();
    for await (const chunk of proc.stdout) {
      const lines = (rest + decoder.decode(chunk, { stream: true })).split("\n");
      rest = lines.pop()!;
      for (const l of lines) {
        const a = JSON.parse(l) as Answer; // anything else on stdout would break the client: it throws here too
        waiting.get(a.id)?.(a);
      }
    }
  })();
  let id = 0;
  const send = (method: string, params: object = {}) =>
    new Promise<Answer>((resolve) => {
      waiting.set(++id, resolve);
      proc.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
      void proc.stdin.flush();
    });
  const use = async (name: string, args: object) => {
    const { result } = await send("tools/call", { name, arguments: args });
    return { words: (result?.content ?? []).filter((c) => c.type === "text").map((c) => c.text).join("\n"), images: (result?.content ?? []).filter((c) => c.type === "image"), isError: result?.isError === true };
  };
  const close = async () => {
    await proc.stdin.end();
    return proc.exited;
  };
  return { send, use, close };
}

describe("labrats mcp", () => {
  test("speaks to clients that shake hands and to those that send the version with each request", async () => {
    const server = new McpServer(state);
    const ask = async (method: string, params: object = {}) => (await server.handle({ jsonrpc: "2.0", id: 1, method, params } as never)) as Answer;
    const modern = (v: string) => ({ _meta: { "io.modelcontextprotocol/protocolVersion": v, "io.modelcontextprotocol/clientCapabilities": {} } });
    expect((await ask("initialize", { protocolVersion: "2025-06-18" })).result?.protocolVersion).toBe("2025-06-18");
    expect((await ask("initialize", { protocolVersion: "1999-01-01" })).result?.protocolVersion).toBe("2025-11-25");
    expect((await ask("server/discover", modern("2026-07-28"))).result).toMatchObject({ resultType: "complete", capabilities: { tools: {} } });
    const refused = (await ask("tools/list", modern("2099-01-01"))).error;
    expect(refused?.code).toBe(-32022);
    expect(refused?.data?.supported).toContain("2026-07-28");
    expect((await ask("tools/list", { _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28" } })).error?.code).toBe(-32602);
    expect((await ask("resources/list")).error?.code).toBe(-32601);
    expect(await server.handle({ jsonrpc: "2.0", method: "notifications/initialized" })).toBeUndefined();
  });

  test("a mind with only these tools plays a rat, and reaches no other rat", async () => {
    const run = createRun({ url, task: "Add the blue teapot to your basket", name: "mcp", success: { text: "never shown" }, state });
    const a = connect();
    const b = connect();
    await a.send("initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "test", version: "1" } });
    const { result } = await a.send("tools/list");
    expect((result?.tools as { name: string }[]).map((t) => t.name)).toEqual(["start", "act", "observe", "note", "end"]);

    const first = await a.use("start", { persona: "power-user", run: run.id });
    const session = first.words.match(/Your session: (\S+)/)![1]!;
    expect(first.words).toContain("You are Artemisia");
    expect(first.words).toContain("--- what you can see ---");
    // The picture itself, not a path: this mind has no tool to open a file, and must not be told what to look for.
    expect(first.images[0]?.mimeType).toBe("image/png");
    expect(first.words).not.toContain(".png");
    expect(first.words).not.toContain("never shown");

    const ref = (t: string, re: RegExp) => t.split("\n").find((l) => re.test(l))?.match(/\[(\w+)\]/)?.[1];
    const t = await a.use("act", { session, action: "click", ref: ref(first.words, /no thanks/), thought: "Go away." });
    expect(t.words).toContain("result: ok");
    expect((await a.use("act", { session, action: "scroll", value: "down 200", thought: "More?" })).words).toContain("result: ok");
    expect((await a.use("act", { session, action: "fly", thought: "Up." })).isError).toBe(true);
    expect((await a.use("start", { persona: "nobody" })).words).toContain('Unknown persona "nobody"');

    const peek = await b.use("observe", { session });
    expect(peek.isError).toBe(true);
    expect(peek.words).toContain("is not a session you have open");

    const ended = await a.use("end", { session, outcome: "success", reason: "It is in there, I think." });
    expect(ended.words).toContain("the task was not done");
    expect((await a.use("observe", { session })).isError).toBe(true);

    // A mind that stops halfway does not leave its browser running.
    const left = (await b.use("start", { persona: "screen-reader", run: run.id })).words.match(/Your session: (\S+)/)![1]!;
    expect(await a.close()).toBe(0);
    expect(await b.close()).toBe(0);
    expect((await callIfRunning<{ sessions: unknown[] }>(state, "status"))?.sessions).toEqual([]);
    expect(listSessions(run.id, state).find((s) => s.id === left)?.outcome).toBe("abandoned");
  }, 90_000);
});
