import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";
import { call } from "./client.ts";
import { ACTIONS } from "./constraints.ts";
import { VERSION } from "./daemon.ts";
import { getPersona, personaBrief } from "./persona.ts";
import { currentRunId } from "./trace.ts";
import { UserError } from "./util.ts";

/**
 * `labrats mcp`: the rat's body as MCP tools over stdio. A mind that is given these tools and nothing else
 * (see agents/labrats-rat.md) cannot read the source, open the page another way or look at another rat: what
 * the persona cannot do is out of its reach, not only against its instructions.
 *
 * Speaks both protocol eras: per-request metadata (2026-07-28) and the `initialize` handshake before it.
 */

const MODERN = ["2026-07-28"];
const LEGACY = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const META = "io.modelcontextprotocol/";
/** The tools are the same for as long as this process runs. */
const CACHE = { ttlMs: 3_600_000, cacheScope: "public" };

const text = (description: string) => ({ type: "string", description });
const SESSION = text("Your session id, from `start`.");
const THOUGHT = text("What you think right now: first person, in the persona's voice, at most two sentences. It becomes a quote in the report.");

const tool = (name: string, description: string, properties: Record<string, unknown>, required: string[]) => ({
  name,
  description,
  inputSchema: { type: "object", properties, required, additionalProperties: false },
  // A long page heard by a screen reader must reach the rat whole, not as a file it has no tool to open.
  _meta: { "anthropic/maxResultSizeChars": 500_000 },
});

export const MCP_TOOLS = [
  tool(
    "start",
    "Become a persona and arrive at the app. Returns who you are, your session id and what you perceive. Call it once, first.",
    {
      persona: text("Persona id you were given, such as grandma."),
      run: text("Run id you were given. Without it: the current run."),
      task: text("Only when you were given a task. Without it you get the run's own."),
      seed: text("Only when you were given one."),
    },
    ["persona"],
  ),
  tool(
    "act",
    "Do one thing on the page, as the persona. Returns what you perceive next. Refs are only valid from your latest look.",
    {
      session: SESSION,
      action: { type: "string", enum: [...ACTIONS], description: "activate is for screen-reader users only." },
      ref: text("Element ref from your latest look (e12, c3, f1e4), when the action needs one."),
      value: text("Text to type, key to press (Tab, Enter, Shift+Tab, Escape), option to select, which way to scroll (down, up, left, right; with a ref: that area only), ms to wait, or an address for goto."),
      replace: { type: "boolean", description: "For type: select what is already in the field first, to fix it in one go." },
      thought: THOUGHT,
    },
    ["session", "action", "thought"],
  ),
  tool("observe", "Look at the page again without doing anything.", { session: SESSION }, ["session"]),
  tool("note", "Think aloud without acting.", { session: SESSION, thought: THOUGHT }, ["session", "thought"]),
  tool(
    "end",
    "Finish the session. success only if you saw the task completed; gave_up when the persona would stop; stuck when there is no way forward for them.",
    {
      session: SESSION,
      outcome: { type: "string", enum: ["success", "gave_up", "stuck"] },
      reason: text("Why, in the persona's voice, one or two sentences."),
    },
    ["session", "outcome", "reason"],
  ),
];

type Content = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };
interface Request {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: { [key: string]: unknown; _meta?: Record<string, unknown> };
}

class RpcError extends Error {
  constructor(
    readonly code: number,
    message: string,
    readonly data?: unknown,
  ) {
    super(message);
  }
}

/** The look as the mind gets it: the picture itself instead of a path it could not open. */
function look(r: { text: string; shot?: string }): Content[] {
  const words = r.text.replace(/^screenshot \(what you see\): .*$/m, "").trimEnd();
  const content: Content[] = [{ type: "text", text: words }];
  if (r.shot) {
    try {
      content.push({ type: "image", data: readFileSync(r.shot).toString("base64"), mimeType: "image/png" });
    } catch {
      // The screenshot could not be taken: the words are still there.
    }
  }
  return content;
}

export class McpServer {
  /** Sessions started through this server and still open. No other session can be reached from here. */
  private readonly mine = new Set<string>();

  constructor(private readonly state: string) {}

  /** The answer to one message, or undefined for a notification. */
  async handle(msg: Request): Promise<object | undefined> {
    if (msg.id === undefined || msg.id === null) return undefined;
    try {
      const result = await this.answer(msg);
      return { jsonrpc: "2.0", id: msg.id, result: { resultType: "complete", ...result, _meta: { [`${META}serverInfo`]: { name: "labrats", version: VERSION } } } };
    } catch (err) {
      const e = err instanceof RpcError ? err : new RpcError(-32603, (err as Error).message);
      return { jsonrpc: "2.0", id: msg.id, error: { code: e.code, message: e.message, ...(e.data ? { data: e.data } : {}) } };
    }
  }

  private async answer(msg: Request): Promise<object> {
    const params = msg.params ?? {};
    const version = params._meta?.[`${META}protocolVersion`];
    if (version !== undefined) {
      if (typeof version !== "string" || !MODERN.includes(version)) {
        throw new RpcError(-32022, "Unsupported protocol version", { supported: [...MODERN, ...LEGACY], requested: version });
      }
      if (!params._meta?.[`${META}clientCapabilities`]) throw new RpcError(-32602, `Missing ${META}clientCapabilities in _meta`);
    }
    switch (msg.method) {
      case "server/discover":
        return { supportedVersions: [...MODERN, ...LEGACY], capabilities: { tools: {} }, ...CACHE };
      case "initialize": {
        const asked = params.protocolVersion;
        return {
          protocolVersion: typeof asked === "string" && LEGACY.includes(asked) ? asked : LEGACY[0],
          capabilities: { tools: {} },
          serverInfo: { name: "labrats", version: VERSION },
        };
      }
      case "ping":
        return {};
      case "tools/list":
        return { tools: MCP_TOOLS, ...CACHE };
      case "tools/call": {
        const known = MCP_TOOLS.find((t) => t.name === params.name);
        if (!known) throw new RpcError(-32602, `Unknown tool: ${String(params.name)}`);
        try {
          return { content: await this.use(known.name, (params.arguments ?? {}) as Record<string, unknown>) };
        } catch (err) {
          // For the rat to read and act on, unlike a protocol error.
          return { content: [{ type: "text", text: (err as Error).message }], isError: true };
        }
      }
      default:
        throw new RpcError(-32601, `Method not found: ${String(msg.method)}`);
    }
  }

  private async use(name: string, a: Record<string, unknown>): Promise<Content[]> {
    const str = (key: string): string | undefined => (typeof a[key] === "string" && a[key] ? (a[key] as string) : undefined);
    const need = (key: string): string => {
      const v = str(key);
      if (!v) throw new UserError(`Missing ${key}.`);
      return v;
    };
    if (name === "start") {
      const persona = need("persona");
      const brief = personaBrief(getPersona(persona, this.state));
      const r = await call<{ sessionId: string; text: string; shot?: string }>(this.state, "session.start", {
        runId: str("run") ?? currentRunId(this.state),
        persona,
        task: str("task"),
        seed: str("seed"),
      });
      this.mine.add(r.sessionId);
      return [{ type: "text", text: `Your session: ${r.sessionId}\n\n${brief}` }, ...look(r)];
    }

    const sessionId = need("session");
    if (!this.mine.has(sessionId)) throw new UserError(`"${sessionId}" is not a session you have open. Use the id \`start\` gave you.`);
    if (name === "act") {
      const args = [str("ref"), str("value")].filter((x): x is string => x !== undefined);
      const r = await call<{ text: string; shot?: string; ended?: boolean }>(this.state, "session.act", {
        sessionId,
        action: need("action"),
        args,
        thought: str("thought") ?? "",
        replace: a.replace === true,
      });
      if (r.ended) this.mine.delete(sessionId);
      return look(r);
    }
    if (name === "observe") return look(await call(this.state, "session.observe", { sessionId }));
    if (name === "note") return look(await call(this.state, "session.note", { sessionId, thought: need("thought") }));
    const r = await call<{ text: string }>(this.state, "session.end", { sessionId, outcome: need("outcome"), reason: str("reason") ?? "" });
    this.mine.delete(sessionId);
    return look(r);
  }

  /** The mind is gone: a session it left open would keep its browser running for half an hour. */
  async close(): Promise<void> {
    const open = [...this.mine];
    this.mine.clear();
    await Promise.all(
      open.map((sessionId) => call(this.state, "session.end", { sessionId, outcome: "abandoned", reason: "The agent playing this rat stopped." }, 10_000).catch(() => undefined)),
    );
  }
}

/** Serve until the client closes stdin. Requests are answered as they finish: several rats may share a server. */
export async function serveMcp(state: string, input: Readable = process.stdin, output: Writable = process.stdout): Promise<void> {
  const server = new McpServer(state);
  const pending = new Set<Promise<void>>();
  for await (const line of createInterface({ input, crlfDelay: Number.POSITIVE_INFINITY })) {
    if (!line.trim()) continue;
    let msg: Request;
    try {
      msg = JSON.parse(line) as Request;
    } catch {
      output.write(`${JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } })}\n`);
      continue;
    }
    const work = server.handle(msg).then((answer) => {
      if (answer) output.write(`${JSON.stringify(answer)}\n`);
    });
    pending.add(work);
    void work.finally(() => pending.delete(work));
  }
  await Promise.all(pending);
  await server.close();
}
