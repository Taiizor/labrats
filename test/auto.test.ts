import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import Anthropic from "@anthropic-ai/sdk";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { apiErrorReason, checkCredentials, runAuto } from "../src/auto.ts";
import { serveDemo } from "../src/demo.ts";
import { buildReport } from "../src/report/build.ts";
import { listSessions } from "../src/trace.ts";

/**
 * A stand-in for the Claude API that plays scripted rats: it reads the latest tool result, finds the
 * refs it needs and answers with tool_use blocks, so the whole loop runs without a key or network.
 */
type Body = {
  system: string;
  messages: { role: string; content: string | { type: string; content?: unknown; text?: string }[] }[];
  fallbacks?: unknown;
  output_config?: { effort?: string };
  cache_control?: { type: string };
  tools: { name: string; strict?: boolean }[];
};

function lastPerception(body: Body): string {
  for (let i = body.messages.length - 1; i >= 0; i--) {
    const m = body.messages[i]!;
    if (m.role !== "user") continue;
    if (typeof m.content === "string") return m.content;
    const texts: string[] = [];
    for (const b of m.content) {
      if (b.type === "text" && b.text) texts.push(b.text);
      if (b.type === "tool_result") {
        const c = b.content;
        if (typeof c === "string") texts.push(c);
        else if (Array.isArray(c)) for (const x of c as { type: string; text?: string }[]) if (x.type === "text" && x.text) texts.push(x.text);
      }
    }
    if (texts.length) return texts.join("\n");
  }
  return "";
}

const ref = (text: string, pattern: RegExp) => text.split("\n").find((l) => pattern.test(l))?.match(/\[((?:f\d+)?[ec]\d+)\]/)?.[1] ?? null;

function reply(content: unknown[], stop: string) {
  return Response.json({
    id: `msg_${Math.random().toString(36).slice(2)}`,
    type: "message",
    role: "assistant",
    model: "claude-opus-5-5",
    content,
    stop_reason: stop,
    stop_sequence: null,
    usage: { input_tokens: 100, output_tokens: 20, cache_creation_input_tokens: 10, cache_read_input_tokens: 50 },
  });
}

const act = (action: string, r: string | null, value: string | null, thought: string) => ({
  type: "tool_use",
  id: `toolu_${Math.random().toString(36).slice(2)}`,
  name: "act",
  input: { action, ref: r, value, replace: null, thought },
});
const call = (name: string, input: unknown) => ({ type: "tool_use", id: `toolu_${Math.random().toString(36).slice(2)}`, name, input });

const requests: { headers: Headers; body: Body }[] = [];
let api: ReturnType<typeof Bun.serve>;
let url = "";
const state = mkdtempSync(join(tmpdir(), "labrats-auto-"));

beforeAll(async () => {
  url = await serveDemo(0);
  api = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      // The credentials check before the run: the model's details.
      if (req.method === "GET") return Response.json({ type: "model", id: "claude-opus-5-5", display_name: "Claude Opus 5.5", created_at: "2026-01-01T00:00:00Z" });
      const body = (await req.json()) as Body;
      requests.push({ headers: req.headers, body });
      const seen = lastPerception(body);
      const turn = body.messages.filter((m) => m.role === "assistant").length;
      if (body.system.includes("Artemisia")) {
        // A careful buyer: look, dismiss the popup, open the teapot, add it, done.
        if (turn === 0) return reply([call("observe", {})], "tool_use");
        if (turn === 1) return reply([act("click", ref(seen, /no thanks/), null, "Close this popup.")], "tool_use");
        if (turn === 2) return reply([act("click", ref(seen, /link "Blue Teapot"/), null, "The blue teapot.")], "tool_use");
        if (turn === 3) return reply([act("click", ref(seen, /clickable "Add to cart"/), null, "Add it.")], "tool_use");
        return reply([call("end", { outcome: "success", reason: "It is in my basket." })], "tool_use");
      }
      if (body.system.includes("Leonardo")) {
        // Talks instead of acting once (gets nudged), then gives up.
        if (turn === 0) return reply([act("press", null, "Tab", "Tabbing in.")], "tool_use");
        if (turn === 1) return reply([{ type: "text", text: "I am thinking about it." }], "end_turn");
        return reply([call("end", { outcome: "stuck", reason: "I cannot see where the focus is." })], "tool_use");
      }
      return Response.json({
        id: "msg_refusal",
        type: "message",
        role: "assistant",
        model: "claude-opus-5-5",
        content: [],
        stop_reason: "refusal",
        stop_sequence: null,
        stop_details: { type: "refusal", category: null, explanation: "test" },
        usage: { input_tokens: 10, output_tokens: 0 },
      });
    },
  });
});

afterAll(() => api.stop());

describe("labrats auto", () => {
  test("an API error says how to get past HTTPS inspection when that is the cause", () => {
    expect(apiErrorReason("Overloaded", 529)).toBe("Claude API error 529: Overloaded");
    const tls = apiErrorReason("Connection to api.anthropic.com failed: SELF_SIGNED_CERT_IN_CHAIN");
    expect(tls).toStartWith("Claude API error: Connection");
    expect(tls).toContain("NODE_USE_SYSTEM_CA=1");
  });

  test("plays each rat through the Claude API and records usage", async () => {
    const client = new Anthropic({ apiKey: "test-key", baseURL: `http://127.0.0.1:${api.port}`, maxRetries: 0 });
    const result = await runAuto({
      url,
      task: "Add the blue teapot to your basket",
      personas: ["power-user", "keyboard-only", "grandma"],
      model: "claude-opus-5-5",
      effort: "medium",
      parallel: 2,
      images: true,
      name: "auto-mock",
      state,
      client,
    });

    const by = Object.fromEntries(result.rats.map((r) => [r.persona, r]));
    expect(by["power-user"]?.outcome).toBe("success");
    expect(by["keyboard-only"]?.outcome).toBe("stuck");
    expect(by.grandma?.outcome).toBe("error");
    expect(by.grandma?.reason).toContain("declined");

    // 5 turns for the buyer, 3 for the keyboard rat (one nudge), 1 refused request.
    expect(result.usage.requests).toBe(9);
    expect(result.usage.cache_read_input_tokens).toBe(8 * 50);

    const first = requests[0]!;
    expect(first.headers.get("anthropic-beta")).toContain("server-side-fallback-2026-07-01");
    expect(first.body.fallbacks).toBe("default");
    expect(first.body.output_config?.effort).toBe("medium");
    expect(first.body.cache_control?.type).toBe("ephemeral");
    expect(first.body.tools.every((t) => t.strict === true)).toBe(true);

    // Sighted rats get screenshots; the conversation grows append-only.
    const buyer = requests.filter((r) => r.body.system.includes("Artemisia"));
    expect(JSON.stringify(buyer.at(-1)!.body.messages)).toContain('"type":"image"');
    expect(buyer.at(-1)!.body.messages.length).toBe(9);
    const kbd = requests.filter((r) => r.body.system.includes("Leonardo"));
    expect(JSON.stringify(kbd.at(-1)!.body.messages)).toContain("Stay in the test");

    expect(existsSync(join(state, "runs", "auto-mock", "auto.json"))).toBe(true);
    const usage = JSON.parse(readFileSync(join(state, "runs", "auto-mock", "sessions", by["power-user"]!.sessionId!, "usage.json"), "utf8"));
    expect(usage.requests).toBe(5);

    const report = await buildReport("auto-mock", state, { gif: false });
    expect(readFileSync(report.markdown, "utf8")).toContain("1 made it");
  }, 120_000);

  test("with a success check the rat's word is not enough, and the rat never hears of the check", async () => {
    const client = new Anthropic({ apiKey: "test-key", baseURL: `http://127.0.0.1:${api.port}`, maxRetries: 0 });
    const from = requests.length;
    const lines: string[] = [];
    const result = await runAuto({
      url, task: "Buy the blue teapot", personas: ["power-user"], model: "claude-opus-5-5", effort: "medium", parallel: 1, images: false,
      name: "auto-check", success: { text: "Your order is confirmed" }, state, client, log: (l) => lines.push(l),
    });
    expect(result.rats[0]).toMatchObject({ outcome: "stuck", reason: "It is in my basket." });
    expect(lines.at(-1)).toContain("said success");
    expect(JSON.stringify(requests.slice(from).map((r) => r.body))).not.toContain("order is confirmed");
  }, 60_000);

  test("--repeat plays each persona again, with a seed of its own", async () => {
    const client = new Anthropic({ apiKey: "test-key", baseURL: `http://127.0.0.1:${api.port}`, maxRetries: 0 });
    const task = "Add the blue teapot to your basket";
    const opts = { url, task, personas: ["power-user"], model: "claude-opus-5-5", effort: "medium" as const, parallel: 2, images: false, state, client };
    await expect(runAuto({ ...opts, repeat: 0, name: "auto-repeat-0" })).rejects.toThrow("--repeat");
    expect(existsSync(join(state, "runs", "auto-repeat-0"))).toBe(false);

    const result = await runAuto({ ...opts, repeat: 2, name: "auto-repeat" });
    expect(result.rats.map((r) => r.round).sort()).toEqual([1, 2]);
    expect(result.rats.every((r) => r.outcome === "success")).toBe(true);
    // Round 1 keeps the seed a single run uses, so it lines up with runs made without --repeat.
    expect(listSessions("auto-repeat", state).map((s) => s.seed).sort()).toEqual([`power-user:${task}`, `power-user:${task}#2`]);
    const report = await buildReport("auto-repeat", state, { gif: false });
    expect(readFileSync(report.markdown, "utf8")).toContain("2/2 made it");
  }, 120_000);
});

describe("credentials", () => {
  const failing = (err: Error) => ({ models: { retrieve: () => Promise.reject(err) } }) as unknown as Parameters<typeof checkCredentials>[0];

  test("no credentials, refused ones or an unreachable API stop the run before any browser starts", async () => {
    await expect(checkCredentials(failing(new Anthropic.CredentialsError("Could not resolve authentication method.")), "claude-opus-5-5")).rejects.toThrow(
      "labrats auto needs Claude API credentials: run `ant auth login`, or set ANTHROPIC_API_KEY.",
    );
    await expect(checkCredentials(failing(new Anthropic.AuthenticationError(401, { type: "error" }, "invalid x-api-key", new Headers())), "claude-opus-5-5")).rejects.toThrow(
      "The Claude API turned the credentials down (401",
    );
    await expect(checkCredentials(failing(new Anthropic.APIConnectionError({ message: "unable to verify: SELF_SIGNED_CERT_IN_CHAIN" })), "claude-opus-5-5")).rejects.toThrow(
      "NODE_USE_SYSTEM_CA=1",
    );
    await expect(checkCredentials(failing(new Error("failed to parse config file")), "claude-opus-5-5")).rejects.toThrow("Could not set up the Claude API client");
  });

  test("any other answer is left to the run, such as a proxy without the Models API", async () => {
    await expect(checkCredentials(failing(new Anthropic.NotFoundError(404, { type: "error" }, "not found", new Headers())), "claude-opus-5-5")).resolves.toBeUndefined();
    await expect(checkCredentials({ models: { retrieve: () => Promise.resolve({}) } } as unknown as Parameters<typeof checkCredentials>[0], "claude-opus-5-5")).resolves.toBeUndefined();
  });
});
