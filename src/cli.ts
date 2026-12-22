#!/usr/bin/env node
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { call, callIfRunning } from "./client.ts";
import { runDaemon, VERSION } from "./daemon.ts";
import { loadPersonas, personaBrief, projectPersonasDir, resolveDevice, effectiveInput } from "./persona.ts";
import { BUILTIN_PERSONAS_DIR, stateDir } from "./paths.ts";
import { createRun, currentRunId, ensureStateGitignore, listRuns, listSessions, readRun, successCheck } from "./trace.ts";
import { flagString, parseArgs, UserError } from "./util.ts";

const HELP = `labrats ${VERSION} — synthetic users with real limits

Lab rats are personas (a screen-reader user, an impatient teen on a phone, a grandmother at 200% zoom,
someone on slow 3G...) that use your web app in a real browser. labrats enforces each persona's limits:
the screen-reader rat only hears the accessibility tree, the keyboard rat cannot click, the impatient rat
gives up after 12 actions. You (or your coding agent) play the rat; labrats is its body and its recorder.

Quick start
  labrats demo [--fixed]                         serve a deliberately confusing shop on :4173
                                                 (--fixed: the same shop with every trap fixed)
  labrats run start --url http://localhost:4173 --task "Buy a teapot"
  labrats session start --persona grandma        prints a session id and what the rat sees
  labrats act <sid> click e12 --thought "That looks like the cart"
  labrats end <sid> --outcome gave_up --reason "I could not find the checkout"
  labrats report --open

Runs
  run start --url <url> [--task <t>] [--allow-host a,b] [--allow-submit] [--headed] [--video] [--name <id>]
            [--driver playwright|browser-mcp] [--storage-state <file>]
            [--success-url "/orders/*"] [--success-text "Thank you"]
            With a success check, a rat's "success" counts only once labrats saw that address or text (both,
            if both are given) by itself. The rats are not told about it.
  run list | run current

Sessions (one per rat)
  session start --persona <id> [--task <t>] [--path </route>] [--seed <s>] [--run <id>]
                [--success-url <u>] [--success-text <t>]   for a task other than the run's
  observe <sid>                     look again (refs are only valid from your latest look)
  act <sid> <action> [ref] [args] --thought "<what the rat thinks, in its own words>"
      click <ref> · tap <ref> · type [ref] <text> [--replace] · press <key> · select <ref> <option> · check <ref>
      hover <ref> · scroll [ref] down|up|left|right [pixels] · back · goto <url> · wait [ms] · activate <ref> (screen reader)
      goto reaches addresses the rat has seen (links, pages it was on) unless the persona types URLs.
      --replace selects what is already in the field first (Ctrl+A), e.g. to fix a typo in one action.
      One action at a time: wait for each result before the next \`act\`.
  note <sid> --thought "..."        think aloud without acting
  end <sid> --outcome success|gave_up|stuck --reason "..."
  status                            live sessions

Results
  report [run] [--open] [--no-gif] [--single-file]   HTML + Markdown + findings.json in .labrats/runs/<run>/report/
                                    --single-file also writes one HTML file with every image inside
  compare <before> [after] [--fail-on-regression]
                                    which rats now make it, which issues were resolved or are new. Each side
                                    is a run id or a report folder / findings.json (e.g. a CI artifact).
                                    --fail-on-regression exits 1 when clearly fewer rats make it, or when
                                    labrats measured a new high-severity barrier

Logins
  auth save --url <login url> [--out <file>]   log in by hand in a visible browser; saves .labrats/auth/default.json
  run start ... --storage-state .labrats/auth/default.json   every rat starts logged in

Without an agent (CI): Claude plays every rat through the Claude API
  auto --url <url> --task <t> [--personas grandma,screen-reader,...] [--model claude-opus-5-5]
       [--effort low|medium|high|xhigh|max] [--parallel 3] [--repeat <n>] [--no-images] [--fail-under <percent>]
       [--success-url "/orders/*"] [--success-text "Thank you"]
       [--storage-state <file>] [--allow-host a,b] [--allow-submit] [--no-gif] [--single-file]
       --repeat plays each persona n times (n times the tokens), for a success rate rather than one try.
       Credentials: ANTHROPIC_API_KEY, or \`ant auth login\` on your own machine.

Personas & setup
  personas [list|show <id>|brief <id>]   built-in rats plus your own in .labrats/personas/*.yaml
  init                                   add an example persona to .labrats/personas/
  skills install [--target all|claude|agents|codex|cursor|gemini|opencode|copilot|<dir>] [--global]
                                         default "all": .claude/skills (Claude Code) and .agents/skills
                                         (Codex, Cursor, Gemini CLI, OpenCode, Copilot...). For Claude Code
                                         also the labrats-rat agent, which has the rat's tools and no others
  mcp                                    those tools as an MCP server (stdio); agents start it by themselves
  install-browser [--with-deps]          download the Chromium build that matches labrats (Linux: --with-deps)
  doctor [--browser-mcp]                 check Node, browser, ffmpeg, skills (and the browser-mcp bridge)
  daemon stop

Options: --json (machine-readable output), LABRATS_HOME (state dir, default ./.labrats),
LABRATS_CHROMIUM (browser binary). Docs: https://github.com/Taiizor/labrats
`;

const BOOLEAN_FLAGS = new Set([
  "json",
  "open",
  "headed",
  "video",
  "allow-submit",
  "no-gif",
  "global",
  "help",
  "version",
  "replace",
  "browser-mcp",
  "single-file",
  "with-deps",
  "no-images",
  "fixed",
  "fail-on-regression",
]);

function out(json: boolean, text: string, data?: unknown): void {
  if (json) process.stdout.write(`${JSON.stringify(data ?? { text })}\n`);
  else process.stdout.write(`${text}\n`);
}

function requireArg(v: string | undefined, usage: string): string {
  if (!v) throw new UserError(`Usage: labrats ${usage}`);
  return v;
}

async function main(argv: string[]): Promise<void> {
  const { positional, flags } = parseArgs(argv, BOOLEAN_FLAGS);
  const json = flags.json === true;
  const state = stateDir();
  const [cmd, sub, ...rest] = positional;

  if (flags.version === true || cmd === "version") {
    out(json, VERSION, { version: VERSION });
    return;
  }
  if (!cmd || cmd === "help" || flags.help) {
    process.stdout.write(HELP);
    return;
  }

  switch (cmd) {
    case "__daemon":
      await runDaemon(state);
      return;

    case "demo": {
      const { serveDemo } = await import("./demo.ts");
      const port = Number(flagString(flags, "port") ?? 4173);
      const fixed = flags.fixed === true;
      const url = await serveDemo(port, "127.0.0.1", { fixed });
      out(
        json,
        `${fixed ? "Fixed demo shop (every trap fixed)" : "Demo shop"} running at ${url} (Ctrl+C to stop).\nTry: labrats run start --url ${url} --task "Buy the blue teapot"`,
        { url, fixed },
      );
      return;
    }

    case "run": {
      if (sub === "start") {
        const run = createRun({
          url: requireArg(flagString(flags, "url"), "run start --url <url>"),
          task: flagString(flags, "task"),
          allowHosts: flagString(flags, "allow-host")?.split(",").map((s) => s.trim()).filter(Boolean),
          allowSubmit: flags["allow-submit"] === true,
          headed: flags.headed === true,
          video: flags.video === true,
          driver: (flagString(flags, "driver") as "playwright" | "browser-mcp" | undefined) ?? "playwright",
          storageState: flagString(flags, "storage-state"),
          success: successCheck(flagString(flags, "success-url"), flagString(flags, "success-text")),
          name: flagString(flags, "name"),
          state,
        });
        out(json, `run ${run.id} → ${run.url}${run.task ? ` · task: ${run.task}` : ""}\nNext: labrats session start --persona <id>   (labrats personas list)`, run);
        return;
      }
      if (sub === "list") {
        const runs = listRuns(state);
        out(json, runs.map((r) => `${r.id}  ${r.url}  ${r.task ?? ""}  (${listSessions(r.id, state).length} sessions)`).join("\n") || "No runs yet.", runs);
        return;
      }
      if (sub === "current") {
        const id = currentRunId(state);
        out(json, id, readRun(id, state));
        return;
      }
      throw new UserError("Usage: labrats run start|list|current");
    }

    case "session": {
      if (sub !== "start") throw new UserError("Usage: labrats session start --persona <id>");
      const runId = flagString(flags, "run") ?? currentRunId(state);
      const res = await call<{ sessionId: string; text: string }>(state, "session.start", {
        runId,
        persona: requireArg(flagString(flags, "persona"), "session start --persona <id>"),
        task: flagString(flags, "task"),
        path: flagString(flags, "path"),
        seed: flagString(flags, "seed"),
        success: successCheck(flagString(flags, "success-url"), flagString(flags, "success-text")),
      });
      out(json, res.text, res);
      return;
    }
    case "start": // shorthand for `session start`
      return main(["session", "start", ...argv.slice(1)]);

    case "observe": {
      const res = await call<{ text: string }>(state, "session.observe", { sessionId: requireArg(sub, "observe <sid>") });
      out(json, res.text, res);
      return;
    }

    case "act": {
      const sessionId = requireArg(sub, "act <sid> <action> [ref] [args] --thought \"...\"");
      const [action, ...args] = rest;
      const thought = flagString(flags, "thought") ?? "";
      const res = await call<{ text: string }>(state, "session.act", {
        sessionId,
        action: requireArg(action, "act <sid> <action> [ref] [args]"),
        args,
        thought,
        replace: flags.replace === true,
      });
      out(json, thought ? res.text : `${res.text}\n(tip: add --thought "..." so the report can show what the rat was thinking)`, res);
      return;
    }

    case "note": {
      const res = await call<{ text: string }>(state, "session.note", {
        sessionId: requireArg(sub, "note <sid> --thought \"...\""),
        thought: requireArg(flagString(flags, "thought"), "note <sid> --thought \"...\""),
      });
      out(json, res.text, res);
      return;
    }

    case "end": {
      const res = await call<{ text: string }>(state, "session.end", {
        sessionId: requireArg(sub, "end <sid> --outcome success|gave_up|stuck --reason \"...\""),
        outcome: requireArg(flagString(flags, "outcome"), "end <sid> --outcome success|gave_up|stuck"),
        reason: flagString(flags, "reason") ?? "",
      });
      out(json, res.text, res);
      return;
    }

    case "status": {
      const res = await callIfRunning<{ sessions: { id: string; persona: string; steps: number; task: string }[] }>(state, "status");
      const sessions = res?.sessions ?? [];
      out(json, sessions.length ? sessions.map((s) => `${s.id}  step ${s.steps}  ${s.task}`).join("\n") : "No live sessions.", { sessions });
      return;
    }

    case "report": {
      const { buildReport } = await import("./report/build.ts");
      const runId = sub ?? flagString(flags, "run") ?? currentRunId(state);
      const result = await buildReport(runId, state, { gif: flags["no-gif"] !== true, singleFile: flags["single-file"] === true });
      out(json, result.summary, result);
      if (flags.open === true) {
        const { openFile } = await import("./report/open.ts");
        openFile(result.html);
      }
      return;
    }

    case "compare": {
      const { compareRuns } = await import("./report/compare.ts");
      const before = requireArg(sub, "compare <before> [after] [--fail-on-regression]");
      const after = rest[0] ?? currentRunId(state);
      const c = compareRuns(before, after, state);
      out(json, `${c.markdown}\nSaved to ${c.path}`, c);
      if (flags["fail-on-regression"] === true && c.regressions.length) {
        process.stderr.write(`labrats: ${c.regressions.length} regression${c.regressions.length === 1 ? "" : "s"}:\n${c.regressions.map((r) => `  ${r}`).join("\n")}\n`);
        process.exitCode = 1;
      }
      return;
    }

    case "personas": {
      const all = loadPersonas(state);
      if (!sub || sub === "list") {
        const idWidth = Math.max(...[...all.values()].map((p) => p.id.length)) + 1;
        const nameWidth = Math.max(...[...all.values()].map((p) => p.name.length)) + 1;
        const rows = [...all.values()].map((p) => {
          const d = resolveDevice(p);
          const limits = [
            p.senses.vision === "screen-reader" ? "screen reader" : null,
            effectiveInput(p) !== "mouse" ? effectiveInput(p) : null,
            p.senses.zoom > 1 ? `zoom ${Math.round(p.senses.zoom * 100)}%` : null,
            p.senses.color_vision !== "normal" ? p.senses.color_vision : null,
            p.device.network !== "fast" ? p.device.network : null,
            p.motor.tremor > 0 ? "unsteady hand" : null,
            p.motor.typo_rate > 0 ? "typos" : null,
            p.budget.max_steps <= 12 ? `${p.budget.max_steps} actions max` : null,
          ].filter(Boolean);
          return `${p.emoji} ${p.id.padEnd(idWidth)} ${p.name.padEnd(nameWidth)} ${p.device.type} ${d.window.width}x${d.window.height}${limits.length ? ` · ${limits.join(", ")}` : ""}${p.source === "project" ? "  [project]" : ""}`;
        });
        out(json, rows.join("\n"), [...all.values()]);
        return;
      }
      const id = requireArg(rest[0], `personas ${sub} <id>`);
      const p = all.get(id);
      if (!p) throw new UserError(`Unknown persona "${id}".`);
      if (sub === "brief") out(json, personaBrief(p), { brief: personaBrief(p) });
      else out(json, JSON.stringify(p, null, 2), p);
      return;
    }

    case "init": {
      const dir = projectPersonasDir(state);
      mkdirSync(dir, { recursive: true });
      const target = join(dir, "my-customer.yaml");
      // Created only if missing, in one step ("wx") rather than check-then-write. readFileSync rather than
      // cpSync: Yarn's Plug'n'Play patches it to read from the package's zip archive.
      try {
        writeFileSync(target, readFileSync(join(BUILTIN_PERSONAS_DIR, "skeptical-buyer.yaml")), { flag: "wx" });
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
      }
      ensureStateGitignore(state);
      out(json, `Added ${target}. Edit it (change the id!) to describe one of your real customers.`, { path: target });
      return;
    }

    case "skills": {
      const { installSkills, SKILL_TARGETS } = await import("./skills.ts");
      if (sub !== "install") throw new UserError(`Usage: labrats skills install [--target ${SKILL_TARGETS.join("|")}|<dir>] [--global]`);
      const dests = installSkills(flagString(flags, "target") ?? "all", flags.global === true);
      out(json, `Installed the labrats skills${dests.some((d) => d.endsWith(".md")) ? " and the labrats-rat agent" : ""} into:\n${dests.map((d) => `  ${d}`).join("\n")}`, { paths: dests });
      return;
    }

    case "auth": {
      if (sub !== "save") throw new UserError("Usage: labrats auth save --url <login url> [--out <file>]");
      const { saveAuth } = await import("./auth.ts");
      const file = await saveAuth(requireArg(flagString(flags, "url"), "auth save --url <login url>"), state, flagString(flags, "out"));
      out(json, `Saved the logged-in session to ${file}.\nIt contains session cookies: keep it out of git (labrats ignores .labrats/auth/).\nUse it: labrats run start --url <url> --storage-state ${file}`, { path: file });
      return;
    }

    case "mcp": {
      const { serveMcp } = await import("./mcp.ts");
      await serveMcp(state);
      return;
    }

    case "auto": {
      const { DEFAULT_MODEL, DEFAULT_PERSONAS, runAuto } = await import("./auto.ts");
      const { buildReport } = await import("./report/build.ts");
      const effort = (flagString(flags, "effort") ?? "medium") as "low" | "medium" | "high" | "xhigh" | "max";
      if (!["low", "medium", "high", "xhigh", "max"].includes(effort)) throw new UserError("--effort must be low, medium, high, xhigh or max.");
      const success = successCheck(flagString(flags, "success-url"), flagString(flags, "success-text"));
      const failUnder = flagString(flags, "fail-under");
      if (failUnder !== undefined && !success) {
        process.stderr.write("labrats: --fail-under goes by the rats' own word that they made it. Add --success-url or --success-text and labrats checks it.\n");
      }
      const result = await runAuto({
        url: requireArg(flagString(flags, "url"), "auto --url <url> --task <task>"),
        task: requireArg(flagString(flags, "task"), "auto --url <url> --task <task>"),
        personas: (flagString(flags, "personas") ?? DEFAULT_PERSONAS.join(",")).split(",").map((s) => s.trim()).filter(Boolean),
        model: flagString(flags, "model") ?? DEFAULT_MODEL,
        effort,
        parallel: Number(flagString(flags, "parallel") ?? 3) || 3,
        repeat: Number(flagString(flags, "repeat") ?? 1),
        images: flags["no-images"] !== true,
        name: flagString(flags, "name"),
        storageState: flagString(flags, "storage-state"),
        success,
        allowHosts: flagString(flags, "allow-host")?.split(",").map((s) => s.trim()).filter(Boolean),
        allowSubmit: flags["allow-submit"] === true,
        state,
        log: json ? undefined : (line) => process.stderr.write(`${line}\n`),
      });
      const report = await buildReport(result.run.id, state, { gif: flags["no-gif"] !== true, singleFile: flags["single-file"] === true });
      const u = result.usage;
      const made = result.rats.filter((r) => r.outcome === "success").length;
      const tokens = `tokens: ${u.input_tokens} input, ${u.cache_read_input_tokens} cache read, ${u.cache_creation_input_tokens} cache write, ${u.output_tokens} output (${u.requests} requests)`;
      out(json, `${report.summary}\n${tokens}`, { ...result, report });
      if (result.rats.length > 0 && result.rats.every((r) => r.outcome === "error")) {
        process.stderr.write(`labrats: every rat ended in an error, so nothing was tested. The first: ${result.rats[0]!.reason}\n`);
        process.exitCode = 1;
      }
      if (failUnder !== undefined) {
        const pct = (made / Math.max(result.rats.length, 1)) * 100;
        if (pct < Number(failUnder)) {
          process.stderr.write(`labrats: ${pct.toFixed(0)}% of rats made it, below --fail-under ${failUnder}%\n`);
          process.exitCode = 1;
        }
      }
      return;
    }

    case "install-browser": {
      const { installBrowser } = await import("./driver/playwright.ts");
      const code = installBrowser(flags["with-deps"] === true);
      if (code !== 0) throw new UserError("The browser download failed. You can also set LABRATS_CHROMIUM to an installed Chrome/Chromium.");
      out(json, "Chromium is installed for labrats.");
      return;
    }

    case "doctor": {
      const { formatChecks, runDoctor } = await import("./doctor.ts");
      const checks = await runDoctor({ browserMcp: flags["browser-mcp"] === true });
      out(json, formatChecks(checks), { checks });
      if (checks.some((c) => c.ok === false)) process.exitCode = 1;
      return;
    }

    case "daemon": {
      if (sub !== "stop") throw new UserError("Usage: labrats daemon stop");
      const { stopDaemon } = await import("./client.ts");
      const stopped = await stopDaemon(state);
      out(json, stopped ? "Daemon stopped; live sessions were marked abandoned." : "No daemon running.", { stopped });
      return;
    }

    default:
      throw new UserError(`Unknown command "${cmd}". Run \`labrats help\`.`);
  }
}

main(process.argv.slice(2)).catch((err: unknown) => {
  if (err instanceof UserError) {
    process.stderr.write(`labrats: ${err.message}\n`);
    process.exit(2);
  }
  process.stderr.write(`labrats: ${(err as Error).stack ?? String(err)}\n`);
  process.exit(1);
});
