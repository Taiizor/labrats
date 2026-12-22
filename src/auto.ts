import Anthropic from "@anthropic-ai/sdk";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ACTIONS } from "./constraints.ts";
import { PlaywrightDriver } from "./driver/playwright.ts";
import { getPersona, personaBrief, type Persona } from "./persona.ts";
import { runDir } from "./paths.ts";
import { Session } from "./session.ts";
import { createRun, type RunMeta, type SuccessCheck } from "./trace.ts";
import { UserError } from "./util.ts";

/**
 * `labrats auto`: each rat is played by Claude through the Claude API, one conversation per rat, driving
 * an in-process session (no daemon). For CI and for runs larger than an interactive agent should do.
 */

export const DEFAULT_MODEL = "claude-opus-5-5";
export const DEFAULT_PERSONAS = ["grandma", "screen-reader", "keyboard-only", "impatient-teen"];
const MAX_NUDGES = 2;

const TLS_INSPECTED = /SELF_SIGNED_CERT|UNABLE_TO_GET_ISSUER_CERT|UNABLE_TO_VERIFY_LEAF_SIGNATURE|CERT_UNTRUSTED/;

/** The reason a rat ends with when the Claude API fails, with the way out when HTTPS is being inspected. */
export function apiErrorReason(message: string, status?: number): string {
  const reason = `Claude API error${status ? ` ${status}` : ""}: ${message}`;
  if (!TLS_INSPECTED.test(message)) return reason;
  return (
    `${reason}. Something on this machine (antivirus web protection or a company proxy) inspects HTTPS with its own ` +
    "certificate. Run with NODE_USE_SYSTEM_CA=1 so the certificates your system trusts are used, or point " +
    "NODE_EXTRA_CA_CERTS at that certificate."
  );
}

/**
 * Before any browser starts: a free call (the model's details) that fails at once when there are no
 * credentials, they are refused, or the API cannot be reached; every rat would fail the same way. Any other
 * answer (a proxy without the Models API, say) is left to the run itself.
 */
export async function checkCredentials(client: { models: Pick<Anthropic["models"], "retrieve"> }, model: string): Promise<void> {
  try {
    await client.models.retrieve(model, {}, { maxRetries: 1, timeout: 30_000 });
  } catch (err) {
    if (err instanceof Anthropic.CredentialsError) {
      throw new UserError("labrats auto needs Claude API credentials: run `ant auth login`, or set ANTHROPIC_API_KEY.");
    }
    if (err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.PermissionDeniedError) {
      throw new UserError(`The Claude API turned the credentials down (${err.status}: ${err.message}). Check ANTHROPIC_API_KEY, or run \`ant auth login\` again.`);
    }
    if (err instanceof Anthropic.APIConnectionError) throw new UserError(apiErrorReason(err.message));
    if (err instanceof Anthropic.APIError) return;
    // Not even a request went out: the client's set-up (a profile, a config file) is broken.
    throw new UserError(`Could not set up the Claude API client: ${(err as Error).message}`);
  }
}

export interface AutoOptions {
  url: string;
  task: string;
  personas: string[];
  model: string;
  effort: "low" | "medium" | "high" | "xhigh" | "max";
  parallel: number;
  /** Times each persona plays the task; later rounds get their own seed. Default 1. */
  repeat?: number;
  images: boolean;
  state: string;
  name?: string;
  storageState?: string;
  /** What labrats has to see before a rat's success counts. The rats are not told. */
  success?: SuccessCheck;
  allowHosts?: string[];
  allowSubmit?: boolean;
  /** For tests: a preconfigured client (e.g. pointed at a mock server). */
  client?: Anthropic;
  log?: (line: string) => void;
}

export interface Usage {
  requests: number;
  input_tokens: number;
  output_tokens: number;
  cache_creation_input_tokens: number;
  cache_read_input_tokens: number;
}

export interface RatResult {
  persona: string;
  /** 1 for the first time this persona played the task, 2 for the second (`--repeat`)... */
  round: number;
  sessionId?: string;
  outcome: string;
  reason: string;
  usage: Usage;
}

export interface AutoResult {
  run: RunMeta;
  rats: RatResult[];
  usage: Usage;
}

const emptyUsage = (): Usage => ({ requests: 0, input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 });

function addUsage(total: Usage, u: Anthropic.Beta.BetaUsage): void {
  total.requests++;
  total.input_tokens += u.input_tokens ?? 0;
  total.output_tokens += u.output_tokens ?? 0;
  total.cache_creation_input_tokens += u.cache_creation_input_tokens ?? 0;
  total.cache_read_input_tokens += u.cache_read_input_tokens ?? 0;
}

const nullable = (type: "string" | "boolean", description: string) => ({ type: [type, "null"], description });

export const TOOLS: Anthropic.Beta.BetaTool[] = [
  {
    name: "act",
    description:
      "Do one thing on the page, as the persona. The result shows what you perceive next. Refs are only valid from your latest look.",
    strict: true,
    input_schema: {
      type: "object",
      properties: {
        action: { type: "string", enum: [...ACTIONS], description: "activate is for screen-reader users only." },
        ref: nullable("string", "Element ref from your latest look (e12, c3, f1e4); null when the action needs none."),
        value: nullable(
          "string",
          "Text to type, key to press (Tab, Enter, Shift+Tab, Escape), option to select, which way to scroll (down, up, left, right; with a ref: that area only), ms to wait, or a URL for goto. Null otherwise.",
        ),
        replace: nullable("boolean", "For type: select what is already in the field first, to fix it in one go."),
        thought: { type: "string", description: "What you think right now, first person, in the persona's voice, at most two sentences." },
      },
      required: ["action", "ref", "value", "replace", "thought"],
      additionalProperties: false,
    },
  },
  {
    name: "observe",
    description: "Look at the page again without doing anything.",
    strict: true,
    input_schema: { type: "object", properties: {}, required: [], additionalProperties: false },
  },
  {
    name: "end",
    description:
      "Finish the session. success only if you saw the task actually completed; gave_up when the persona would stop; stuck when there is no way forward for them.",
    strict: true,
    input_schema: {
      type: "object",
      properties: {
        outcome: { type: "string", enum: ["success", "gave_up", "stuck"] },
        reason: { type: "string", description: "Why, in the persona's voice, one or two sentences." },
      },
      required: ["outcome", "reason"],
      additionalProperties: false,
    },
  },
];

export function systemPrompt(p: Persona, task: string): string {
  return `You are taking part in a usability test of a web app, as the person described below. You only know what the tools show you: no source code, no developer tools, no guessed URLs. Your knowledge, patience, vocabulary and habits are the persona's, not yours.

Use \`act\` to do one thing at a time, \`observe\` to look again, and \`end\` when you are done. "Not possible for you" in a result means the persona's body cannot do it; do not look for a workaround the persona would not find. A missed click or a typo is real: notice it as a person would.

Write \`thought\` in the persona's voice: what you expect, what you notice, what bothers you. These words go into the report as quotes. End with success only if you saw the task completed; give up when the persona would.

<persona>
${personaBrief(p)}
</persona>

<task>${task}</task>`;
}

interface ActInput {
  action: string;
  ref: string | null;
  value: string | null;
  replace: boolean | null;
  thought: string;
}

function isActInput(x: unknown): x is ActInput {
  const o = x as Record<string, unknown>;
  return !!o && typeof o.action === "string" && typeof o.thought === "string";
}

async function perceived(session: Session, text: string, images: boolean): Promise<Anthropic.Beta.BetaToolResultBlockParam["content"]> {
  const blocks: Array<Anthropic.Beta.BetaTextBlockParam | Anthropic.Beta.BetaImageBlockParam> = [{ type: "text", text }];
  const shot = session.lastScreenshot;
  if (images && shot && existsSync(shot)) {
    blocks.push({ type: "image", source: { type: "base64", media_type: "image/png", data: readFileSync(shot).toString("base64") } });
  }
  return blocks;
}

/** Play one persona to the end. Never throws for model or page trouble: the session ends with a reason. */
async function playRat(
  client: Anthropic,
  driver: PlaywrightDriver,
  run: RunMeta,
  persona: Persona,
  opts: AutoOptions,
  round: number,
): Promise<RatResult> {
  const usage = emptyUsage();
  const log = opts.log ?? (() => undefined);
  const label = round > 1 ? `${persona.id} #${round}` : persona.id;
  // The first round keeps the seed a single run uses, so runs with and without --repeat line up in
  // `compare`; later rounds get their own, so their typos and missed clicks differ too.
  const seed = round > 1 ? `${persona.id}:${opts.task}#${round}` : undefined;
  let session: Session;
  let startText: string;
  try {
    const started = await Session.start(driver, { run, persona, task: opts.task, seed, images: opts.images, state: opts.state });
    session = started.session;
    startText = started.text;
  } catch (err) {
    return { persona: persona.id, round, outcome: "error", reason: (err as Error).message, usage };
  }

  const messages: Anthropic.Beta.BetaMessageParam[] = [
    {
      role: "user",
      content: (await perceived(session, `You arrive at the app. This is what you perceive:\n\n${startText}`, opts.images)) as Anthropic.Beta.BetaContentBlockParam[],
    },
  ];
  const system = systemPrompt(persona, opts.task);
  const maxTurns = persona.budget.max_steps * 2 + 10;
  let nudges = 0;
  let outcome: { outcome: string; reason: string } | undefined;

  const finish = async (o: "success" | "gave_up" | "stuck" | "error", reason: string) => {
    if (!session.isEnded) await session.end(o, reason);
    outcome = { outcome: session.meta.outcome ?? o, reason: session.meta.reason ?? reason };
  };

  try {
    for (let turn = 0; turn < maxTurns && !outcome; turn++) {
      const response = await client.beta.messages.create({
        model: opts.model,
        max_tokens: 16000,
        system,
        tools: TOOLS,
        messages,
        output_config: { effort: opts.effort },
        cache_control: { type: "ephemeral" },
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
      });
      addUsage(usage, response.usage);

      if (response.stop_reason === "refusal") {
        await finish("error", `The model declined to continue (${response.stop_details?.category ?? "no category"}).`);
        break;
      }
      // Keep the whole assistant turn, thinking blocks included: history stays append-only.
      messages.push({ role: "assistant", content: response.content });

      const calls = response.content.filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === "tool_use");
      if (calls.length === 0) {
        if (response.stop_reason === "max_tokens" || nudges >= MAX_NUDGES) {
          await finish("error", "The model stopped without ending the session.");
          break;
        }
        nudges++;
        messages.push({ role: "user", content: "Stay in the test: use act, observe or end." });
        continue;
      }

      const results: Anthropic.Beta.BetaToolResultBlockParam[] = [];
      for (const call of calls) {
        if (outcome || session.isEnded) {
          results.push({ type: "tool_result", tool_use_id: call.id, content: "The session is over.", is_error: true });
          continue;
        }
        try {
          if (call.name === "end") {
            const input = call.input as { outcome?: string; reason?: string };
            const o = input.outcome === "success" || input.outcome === "gave_up" || input.outcome === "stuck" ? input.outcome : "stuck";
            await finish(o, typeof input.reason === "string" ? input.reason : "");
            log(`${persona.emoji} ${label}: ${session.meta.outcome}${session.meta.claimed ? ` (said ${session.meta.claimed}, but the success check never held)` : ""}`);
            results.push({ type: "tool_result", tool_use_id: call.id, content: "Session ended." });
          } else if (call.name === "observe") {
            results.push({ type: "tool_result", tool_use_id: call.id, content: await perceived(session, await session.observe(), opts.images) });
          } else if (call.name === "act" && isActInput(call.input)) {
            const a = call.input;
            const args = [a.ref, a.value].filter((x): x is string => typeof x === "string" && x.length > 0);
            const text = await session.act(a.action, args, a.thought, { replace: a.replace === true });
            log(`${persona.emoji} ${label}: ${a.action}${a.ref ? ` ${a.ref}` : ""} — ${a.thought}`);
            if (session.isEnded) {
              outcome = { outcome: session.meta.outcome ?? "gave_up", reason: session.meta.reason ?? "" };
              results.push({ type: "tool_result", tool_use_id: call.id, content: text });
            } else {
              results.push({ type: "tool_result", tool_use_id: call.id, content: await perceived(session, text, opts.images) });
            }
          } else {
            results.push({ type: "tool_result", tool_use_id: call.id, content: `Unknown or malformed tool call: ${call.name}.`, is_error: true });
          }
        } catch (err) {
          results.push({ type: "tool_result", tool_use_id: call.id, content: (err as Error).message, is_error: true });
        }
      }
      // All results of one assistant turn go back in a single user message.
      messages.push({ role: "user", content: results });
    }
    if (!outcome) await finish("error", "The run hit its turn limit before the rat finished.");
  } catch (err) {
    const message =
      err instanceof Anthropic.APIError ? apiErrorReason(err.message, err.status) : `Unexpected error: ${(err as Error).message}`;
    await finish("error", message).catch(() => undefined);
  }

  writeFileSync(join(session.dir, "usage.json"), `${JSON.stringify({ model: opts.model, effort: opts.effort, ...usage }, null, 2)}\n`);
  return { persona: persona.id, round, sessionId: session.id, outcome: outcome?.outcome ?? "error", reason: outcome?.reason ?? "", usage };
}

export async function runAuto(opts: AutoOptions): Promise<AutoResult> {
  if (opts.personas.length === 0) throw new UserError("Name at least one persona.");
  const repeat = opts.repeat ?? 1;
  if (!Number.isInteger(repeat) || repeat < 1 || repeat > 20) throw new UserError("--repeat must be a whole number from 1 to 20.");
  const personas = opts.personas.map((id) => getPersona(id, opts.state));
  const client = opts.client ?? new Anthropic({ maxRetries: 4 });
  await checkCredentials(client, opts.model);
  const run = createRun({
    url: opts.url,
    task: opts.task,
    name: opts.name,
    storageState: opts.storageState,
    success: opts.success,
    allowHosts: opts.allowHosts,
    allowSubmit: opts.allowSubmit,
    state: opts.state,
  });
  const driver = new PlaywrightDriver();
  const results: RatResult[] = [];
  // Round by round, so the first rats to finish already cover every persona.
  const queue = Array.from({ length: repeat }, (_, i) => personas.map((persona) => ({ persona, round: i + 1 }))).flat();
  try {
    const workers = Array.from({ length: Math.max(1, Math.min(opts.parallel, queue.length)) }, async () => {
      for (let job = queue.shift(); job; job = queue.shift()) {
        results.push(await playRat(client, driver, run, job.persona, opts, job.round));
      }
    });
    await Promise.all(workers);
  } finally {
    await driver.shutdown();
  }
  const usage = emptyUsage();
  for (const r of results) {
    for (const k of Object.keys(usage) as (keyof Usage)[]) usage[k] += r.usage[k];
  }
  writeFileSync(
    join(runDir(run.id, opts.state), "auto.json"),
    `${JSON.stringify({ model: opts.model, effort: opts.effort, rats: results, usage }, null, 2)}\n`,
  );
  return { run, rats: results, usage };
}
