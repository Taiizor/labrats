import { join, relative } from "node:path";
import {
  actionCostMs,
  addressKey,
  applySight,
  applyTypos,
  budgetState,
  checkAction,
  checkGoto,
  collectText,
  controlLabel,
  eyesOf,
  INTERACTIVE_ROLES,
  isAction,
  mergeFakeControls,
  normalizeSnapshot,
  missesTarget,
  missPoint,
  readingCostMs,
  freshReadingChars,
  GLANCE_MS,
  type ActionName,
  type Rendered,
  renderSnapshot,
  sameBox,
  type Sight,
  type SNode,
  SMALL_TARGET_PX,
  VOICE_GRID_MS,
  type VoiceClick,
  voiceClick,
} from "./constraints.ts";
import type { Driver, DriverPage, FocusInfo } from "./driver/types.ts";
import { navigationAllowed } from "./driver/types.ts";
import { effectiveInput, type Persona, resolveDevice } from "./persona.ts";
import { sessionDir } from "./paths.ts";
import {
  describeCheck,
  type FindingKind,
  type Outcome,
  type RunMeta,
  sameTask,
  type SessionMeta,
  type Severity,
  type SuccessCheck,
  successShown,
  type TargetInfo,
  TraceWriter,
} from "./trace.ts";
import { eventRng, formatDuration, shortId, UserError } from "./util.ts";

const TYPING_DELAY = { slow: 120, normal: 40, fast: 0 } as const;
const SLOW_LOAD_MS = 5000;
/** Waits a person notices; the rat is told about them. */
const NOTICEABLE_WAIT_MS = 1500;
const REF_RE = /^(?:f\d+)?[ec]\d+$/;
const MAX_CONTRAST_FINDINGS_PER_PAGE = 5;

export interface StartOptions {
  run: RunMeta;
  persona: Persona;
  task?: string;
  /** Path or URL to start at, relative to the run URL. */
  path?: string;
  seed?: string;
  /** False when the mind playing the rat gets no screenshots: icons are then told by their names. Default true. */
  images?: boolean;
  /** Overrides the run's success check, which only applies to the run's own task. */
  success?: SuccessCheck;
  state: string;
}

export class Session {
  readonly id: string;
  readonly meta: SessionMeta;
  /** How often this persona typed each text or aimed at each target, for `dice`. */
  private readonly tries = new Map<string, number>();
  private readonly trace: TraceWriter;
  private readonly started = Date.now();
  private shots = 0;
  private lastShot: string | undefined;
  private last: Rendered | undefined;
  /** What could be seen at the latest look; undefined for a screen-reader user. */
  private sight: Sight | undefined;
  private readonly seen = new Set<string>();
  private readonly tabHistory: string[] = [];
  /** Focus cycling in a small loop; `escapeTried` once the rat pressed Escape during the loop. */
  private cycle: { dialog: boolean; escapeTried: boolean } | undefined;
  /** Per focused element: does anything change on screen when it gets focus? */
  private readonly focusSeen = new Map<string, boolean>();
  /** The persona clock, in ms. Budgets use this, not the wall clock. */
  private personaMs = 0;
  /** The last key pressed, to tell "focus left the page" from "focus was never in it". */
  private lastKey: string | undefined;
  /** What the page threw focus away from on the last key press (`onfocus="blur()"`), if it did. */
  private focusThrown: string | undefined;
  /** Lines this persona has already read: a second look costs a glance, not a re-read. */
  private readonly readLines = new Set<string>();
  /** Addresses this persona has met (pages it was on, links it perceived): what `goto` may reach. */
  private readonly knownUrls = new Set<string>();
  private ended = false;
  private queue: Promise<unknown> = Promise.resolve();

  private constructor(
    private readonly page: DriverPage,
    readonly persona: Persona,
    readonly run: RunMeta,
    readonly dir: string,
    meta: SessionMeta,
    private readonly images: boolean,
    /** labrats' own check that the task is done. The rat is never told about it. */
    private readonly check: SuccessCheck | undefined,
  ) {
    this.id = meta.id;
    this.meta = meta;
    this.trace = new TraceWriter(dir);
  }

  static async start(driver: Driver, opts: StartOptions): Promise<{ session: Session; text: string }> {
    const { run, persona } = opts;
    const task = opts.task ?? run.task;
    if (!task) throw new UserError("Give the persona a task: --task \"Buy a teapot\" (or set one on the run).");
    const id = `${persona.id}-${shortId()}`;
    const dir = sessionDir(run.id, id, opts.state);
    const url = opts.path ? new URL(opts.path, run.url).toString() : run.url;
    if (!navigationAllowed(run, url)) throw new UserError(`${url} is not on this run's allowlist.`);
    const device = resolveDevice(persona);
    const seed = opts.seed ?? `${persona.id}:${task}`;
    const meta: SessionMeta = {
      id,
      runId: run.id,
      persona: persona.id,
      personaName: persona.name,
      emoji: persona.emoji,
      task,
      url,
      seed,
      startedAt: new Date().toISOString(),
      steps: 0,
      viewport: device.viewport,
      vision: persona.senses.vision,
      input: effectiveInput(persona),
    };
    const page = await driver.newPage(persona, run, dir);
    const check = opts.success ?? (!run.task || sameTask(task, run.task) ? run.success : undefined);
    const session = new Session(page, persona, run, dir, meta, opts.images !== false, check);
    session.knownUrls.add(addressKey(url));
    session.trace.writeMeta(meta);
    session.trace.write({ type: "start", t: 0, persona: persona.id, task, url, seed, viewport: device.viewport });
    try {
      await page.goto(url);
    } catch (err) {
      await session.finish("error", `could not open ${url}: ${(err as Error).message.split("\n")[0]}`);
      if (err instanceof UserError) throw err; // it says why
      throw new UserError(`Could not open ${url}. Is the app running?`);
    }
    const waited = await page.settle();
    session.personaMs += waited;
    if (waited >= SLOW_LOAD_MS) {
      session.finding("slow-load", "medium", `The first page took ${formatDuration(waited)} to settle on ${persona.device.network}.`);
    }
    const text = await session.observe();
    if (check && session.meta.verified) {
      const reason = `The success check (${describeCheck(check)}) already holds on the first page, so it cannot tell who made it.`;
      session.meta.verified = undefined;
      await session.finish("error", reason);
      throw new UserError(`${reason} Pick something only the finished task shows.`);
    }
    const wait = waited >= NOTICEABLE_WAIT_MS ? `\nThe page took ${formatDuration(waited)} to appear.` : "";
    return { session, text: `${session.header("Session started")}${wait}\n${text}` };
  }

  /** The seeded randomness for typing `what` or aiming at it; doing it again rolls anew. */
  private dice(kind: "type" | "aim", what: string): () => number {
    const key = `${kind}|${what}`;
    const nth = (this.tries.get(key) ?? 0) + 1;
    this.tries.set(key, nth);
    return eventRng(this.meta.seed, kind, what, nth);
  }

  /** Serialise calls per session: parallel CLI calls for the same rat must not interleave. */
  private exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.queue.then(fn, fn);
    this.queue = next.catch(() => undefined);
    return next;
  }

  private elapsed(): number {
    return Date.now() - this.started;
  }

  private header(title: string): string {
    const p = this.persona;
    return [
      `[labrats] ${title}: ${this.id}`,
      `${p.emoji} ${p.name} (${p.id}) · task: ${this.meta.task}`,
    ].join("\n");
  }

  private status(): string {
    const p = this.persona;
    const d = resolveDevice(p);
    const parts = [
      `step ${this.meta.steps}/${p.budget.max_steps}`,
      `${formatDuration(this.personaMs)}/${p.budget.max_minutes}m (persona time)`,
      p.senses.vision === "screen-reader" ? "screen reader" : `screen ${d.viewport.width}x${d.viewport.height}`,
      `input: ${effectiveInput(p)}`,
    ];
    return parts.join(" · ");
  }

  private target(node: SNode | undefined, ref?: string): TargetInfo | undefined {
    if (!node) return ref ? { ref } : undefined;
    return { ref: node.ref ?? ref, role: node.role, name: node.name || collectText(node) || undefined, box: node.box };
  }

  private finding(kind: FindingKind, severity: Severity, message: string, target?: TargetInfo, dedupeKey?: string): void {
    const key = `${kind}|${dedupeKey ?? message}`;
    if (this.seen.has(key)) return;
    this.seen.add(key);
    this.trace.write({
      type: "finding",
      t: this.elapsed(),
      step: this.meta.steps,
      kind,
      severity,
      message,
      url: this.page.url(),
      target,
      shot: this.lastShot,
    });
  }

  private pathKey(): string {
    try {
      const u = new URL(this.page.url());
      return `${u.pathname}${u.hash}`;
    } catch {
      return this.page.url();
    }
  }

  private collectPageEvents(): void {
    for (const e of this.page.drainErrors()) {
      this.finding(e.kind, e.kind === "page-error" ? "medium" : "low", e.message, undefined, `${this.pathKey()}|${e.message}`);
    }
    for (const b of this.page.drainBlocked()) {
      this.trace.write({ type: "note", t: this.elapsed(), step: this.meta.steps, thought: `[labrats] blocked: ${b}` });
    }
  }

  observe(): Promise<string> {
    return this.exclusive(() => this.observeInner());
  }

  private async observeInner(): Promise<string> {
    if (this.ended) throw new UserError(`Session ${this.id} has ended.`);
    const p = this.persona;
    const sr = p.senses.vision === "screen-reader";
    const keyboard = effectiveInput(p) === "keyboard";
    const focus = keyboard ? await this.page.focusInfo() : null;
    // A sighted keyboard user only knows where focus is if the page draws it. A screen reader announces it.
    const focusVisible = sr || !focus || (await this.focusVisible(focus)).visible;
    const nodes = normalizeSnapshot(await this.page.snapshot());
    this.checkSuccess(nodes);
    mergeFakeControls(nodes, await this.page.fakeControls());
    // A sighted persona's text says what is on the screen, not what is in the code; a screen reader's leaves out
    // what the page hides from it.
    const measured = await this.page.sight(sr ? null : eyesOf(p));
    if (measured) applySight(nodes, measured);
    this.sight = sr ? undefined : (measured ?? undefined);
    const rendered = renderSnapshot(nodes, {
      mode: sr ? "screen-reader" : "screen",
      viewport: resolveDevice(p).viewport,
      readingChars: p.budget.reading_chars,
      alreadyRead: this.readLines,
      showFocus: focusVisible,
      sight: this.sight,
      pictures: this.images,
      pointer: !keyboard,
    });
    this.last = rendered;
    this.personaMs += readingCostMs(p, freshReadingChars(rendered.text, this.readLines)) + GLANCE_MS;
    this.knownUrls.add(addressKey(this.page.url()));
    for (const n of rendered.refs.values()) {
      if (n.role !== "link" || typeof n.url !== "string") continue;
      try {
        this.knownUrls.add(addressKey(new URL(n.url, this.page.url()).href));
      } catch {
        // Not an address (javascript:, malformed): nothing to remember.
      }
    }

    let shotRel: string | undefined;
    if (!sr) {
      this.shots++;
      const file = join(this.dir, "shots", `${String(this.shots).padStart(4, "0")}.png`);
      await this.page.screenshot(file);
      shotRel = relative(this.dir, file);
      this.lastShot = shotRel;
    }

    for (const n of rendered.unlabeled) {
      const label = controlLabel(n);
      this.finding(
        "unlabeled-control",
        sr ? "high" : "medium",
        label
          ? `A ${n.role} is only labelled "${label}", which does not say what it does${sr ? ` (the screen reader announces "${n.role}, ${label}")` : ""}.`
          : `A ${n.role} has no text or accessible name${sr ? ` (the screen reader only says "${n.role}")` : n.role === "button" || n.role === "link" ? " (icon only)" : ""}.`,
        this.target(n),
        `${n.role}|${label}|${Math.round(n.box?.x ?? 0)},${Math.round(n.box?.y ?? 0)}`,
      );
    }
    if (keyboard) {
      for (const n of rendered.fakeControls) {
        const name = collectText(n);
        const label = name ? `"${name}"` : "A clickable element";
        const sure = n.handler === true;
        this.finding(
          "not-a-control",
          sure ? "high" : "medium",
          sure
            ? `${label} has a click handler but is not a button or link: it never gets keyboard focus, so keyboard users cannot use it${sr ? ", and a screen reader only says \"clickable\"" : ""}.`
            : `${label} looks clickable (pointer cursor) but is not a button or link. If it does something on click, keyboard users cannot reach it.`,
          this.target(n),
          `${name}|${Math.round(n.box?.width ?? 0)}x${Math.round(n.box?.height ?? 0)}`,
        );
      }
    }
    if (!sr) {
      const low = (await this.page.contrastIssues()).sort((a, b) => a.ratio - b.ratio).slice(0, MAX_CONTRAST_FINDINGS_PER_PAGE);
      const weakEyes = p.senses.zoom > 1 || p.senses.blur > 0;
      for (const c of low) {
        this.finding(
          "low-contrast",
          c.ratio < 3 || weakEyes ? "high" : "medium",
          `${c.placeholder ? "Placeholder" : "Text"} "${c.text}" has a contrast of ${c.ratio}:1 (${c.fg} on ${c.bg}); WCAG AA needs ${c.required}:1.`,
          { name: c.text, box: c.box },
          `${c.text}|${c.fg}|${c.bg}`,
        );
      }
    }
    this.collectPageEvents();

    const title = await this.page.title();
    this.trace.write({
      type: "observe",
      t: this.elapsed(),
      pt: this.personaMs,
      step: this.meta.steps,
      url: this.page.url(),
      title,
      shot: shotRel,
      truncated: rendered.truncated,
    });

    const lines = [
      `${this.status()}`,
      `page: ${title ? `"${title}" ` : ""}${this.page.url()}`,
    ];
    if (keyboard) {
      const where = !focus
        ? this.focusThrown
          ? `(focus landed on ${this.focusThrown}, and the page took it away at once: nothing has focus now)`
          : this.lastKey === "Tab" || this.lastKey === "Shift+Tab"
          ? "(focus went past the end of the page, into the browser's own controls — press Tab again to come back in)"
          : "(nothing has focus — press Tab to move into the page)"
        : focusVisible
          ? this.describeFocus(focus)
          : "somewhere on the page, but you can't see where: nothing is highlighted";
      lines.push(`keyboard focus: ${where}`);
    }
    lines.push(sr ? "--- what your screen reader announces ---" : "--- what you can see ---", rendered.text);
    if (shotRel) {
      lines.push(`screenshot (what you see): ${join(this.dir, shotRel)}`);
    }
    return lines.join("\n");
  }

  /** Look for what shows that the task is done. Once seen, it stays seen: a rat may browse on. */
  private checkSuccess(nodes: SNode[]): void {
    if (!this.check || this.meta.verified) return;
    const words: string[] = [];
    const read = (n: SNode): void => {
      words.push(n.name ?? "", n.text ?? "");
      for (const c of n.children ?? []) read(c);
    };
    for (const n of nodes) read(n);
    this.meta.verified = successShown(this.check, this.page.url(), words.join(" "));
    if (this.meta.verified) {
      this.trace.write({ type: "note", t: this.elapsed(), step: this.meta.steps, thought: `[labrats] the task is done: ${describeCheck(this.check)} was there` });
    }
  }

  private acting = false;

  /** One action at a time, like a person: a second `act` while the first is running is refused. */
  async act(action: string, args: string[], thought: string, opts: { replace?: boolean } = {}): Promise<string> {
    if (this.acting) {
      throw new UserError("You are still doing your previous action. Wait for its result before acting again.");
    }
    this.acting = true;
    try {
      return await this.exclusive(() => this.actInner(action, args, thought, opts));
    } finally {
      this.acting = false;
    }
  }

  private async actInner(actionRaw: string, args: string[], thought: string, opts: { replace?: boolean } = {}): Promise<string> {
    if (this.ended) throw new UserError(`Session ${this.id} has ended.`);
    if (!isAction(actionRaw)) {
      throw new UserError(`Unknown action "${actionRaw}". Actions: click, tap, type, press, select, check, hover, scroll, back, goto, wait, activate.`);
    }
    const p = this.persona;
    const before = budgetState(p, this.meta.steps, this.personaMs);
    if (before.exhausted) {
      await this.finish("gave_up", before.reason ?? "ran out of patience");
      return `${this.header("Session ended")}\nYou ${before.reason}. The session is over (outcome: gave_up).`;
    }

    const ref = args[0] && REF_RE.test(args[0]) ? args[0] : undefined;
    const rest = ref ? args.slice(1) : args;
    let node: SNode | undefined;
    if (ref) {
      node = this.last?.refs.get(ref);
      if (!node) {
        return `Ref ${ref} is not something you can see right now (it may be off-screen, gone, or beyond what you read). Run \`labrats observe ${this.id}\` and use a ref from that.`;
      }
    }

    const check = checkAction(p, actionRaw, node, ref !== undefined);
    const urlBefore = this.page.url();
    const deny = (reason: string): string => {
      this.trace.write({
        type: "act",
        t: this.elapsed(),
        step: this.meta.steps,
        action: actionRaw,
        args,
        thought,
        target: this.target(node, ref),
        result: "denied",
        message: reason,
        shot: this.lastShot,
        urlBefore,
        urlAfter: urlBefore,
      });
      this.trace.writeMeta(this.meta);
      return `Not possible for you: ${reason}`;
    };
    if (!check.ok) {
      if (check.finding !== undefined) {
        this.meta.steps++;
        this.finding("not-a-control", "high", `"${node ? collectText(node) : ref}" looks clickable but is not a button or link, so a screen reader cannot activate it.`, this.target(node, ref), `${this.pathKey()}|${ref}`);
      }
      return deny(check.reason);
    }
    if (check.action === "goto" && rest[0]) {
      let address: string | undefined;
      try {
        address = new URL(rest[0], this.page.url()).toString();
      } catch {
        address = undefined; // not a URL: `goto` itself says so below
      }
      const g = address ? checkGoto(p, address, this.knownUrls) : undefined;
      if (g && !g.ok) return deny(g.reason);
    }

    const action: ActionName = check.action;
    const voice = effectiveInput(p) === "voice";
    /** Persona time on top of the action's own cost, such as a voice user's detour through the mouse grid. */
    let extraMs = 0;
    const shot = this.lastShot;
    let result: "ok" | "error" | "missed" | "blocked" = "ok";
    let message = "";
    let typed: string | undefined;
    this.lastKey = undefined;
    this.focusThrown = undefined;

    try {
      switch (action) {
        case "click":
        case "tap": {
          if (!ref) throw new UserError(`\`${action}\` needs a ref, e.g. \`${action} e12\`.`);
          if (voice && node) {
            const spoken = voiceClick(node, (await this.page.visibleText?.(ref)) ?? null);
            if (spoken && !spoken.ok) {
              extraMs += VOICE_GRID_MS;
              message = this.voiceFallback(spoken, node, ref);
            }
          }
          // By its name, not its role: a fake button that became a real one is still the same target.
          const rng = this.dice("aim", node ? controlLabel(node) : ref);
          if (node?.box && missesTarget(node.box, p.motor.tremor, rng)) {
            const pt = missPoint(node.box, rng);
            await this.page.clickAt(pt.x, pt.y);
            result = "missed";
            message = `${message ? `${message} ` : ""}Your ${action} landed next to it: the target is only ${Math.round(node.box.width)}×${Math.round(node.box.height)} px.`;
            this.finding(
              "small-target",
              "medium",
              `"${collectText(node) || node.role}" is ${Math.round(node.box.width)}×${Math.round(node.box.height)} px, below the ${SMALL_TARGET_PX}px minimum; an unsteady hand missed it.`,
              this.target(node),
              `${this.pathKey()}|${ref}`,
            );
          } else if (action === "tap") {
            await this.page.tap(ref);
          } else {
            await this.page.click(ref);
          }
          break;
        }
        case "hover":
          if (!ref) throw new UserError("`hover` needs a ref.");
          if (voice) {
            extraMs += VOICE_GRID_MS;
            message = `Pointing at something by voice takes the mouse grid ("mouse grid, 7, 3, move mouse"): ${VOICE_GRID_MS / 1000} seconds of extra commands.`;
          }
          await this.page.hover(ref);
          if (node?.sight?.tooltip) message = `${message ? `${message} ` : ""}A tooltip says "${node.sight.tooltip}".`;
          break;
        case "type": {
          const text = rest.join(" ");
          if (!text) throw new UserError("`type` needs text, e.g. `type e5 blue teapot`.");
          // Retyping a field on purpose (--replace) is done slowly and carefully: half the slips.
          const t = applyTypos(text, opts.replace ? p.motor.typo_rate / 2 : p.motor.typo_rate, this.dice("type", text));
          typed = t.typed;
          if (p.senses.vision === "screen-reader" && ref) {
            if (!(await this.page.focus(ref))) {
              result = "error";
              message = "You can't get into that field with the keyboard.";
              this.finding("not-focusable", "high", `The field "${collectText(node!) || ref}" cannot receive keyboard focus.`, this.target(node, ref), `${this.pathKey()}|${ref}`);
              break;
            }
            await this.page.type(undefined, t.typed, TYPING_DELAY[p.motor.typing], opts.replace);
          } else {
            await this.page.type(ref, t.typed, TYPING_DELAY[p.motor.typing], opts.replace);
          }
          // Say what the field shows, typo or not: noticing a slip is up to the persona, as for a real person.
          message = `The field now shows "${t.typed}".`;
          break;
        }
        case "press": {
          const key = rest[0];
          if (ref) {
            // `press e71 Space` would press Space wherever focus is, not on e71.
            throw new UserError(
              "`press` takes only a key and acts where keyboard focus is (e.g. `press Space`); it cannot aim at a ref. " +
                "Move focus with Tab first, or use `check <ref>` for a checkbox, `click`/`tap` or (screen reader) `activate <ref>`.",
            );
          }
          if (!key) throw new UserError("`press` needs a key, e.g. `press Tab`, `press Enter`, `press Shift+Tab`.");
          await this.page.press(key);
          this.lastKey = key;
          if (key === "Tab" || key === "Shift+Tab" || key === "Escape") await this.trackFocus(key);
          break;
        }
        case "select": {
          if (!ref || rest.length === 0) throw new UserError("`select` needs a ref and an option, e.g. `select e7 Large`.");
          await this.page.select(ref, rest.join(" "));
          break;
        }
        case "check":
          if (!ref) throw new UserError("`check` needs a ref.");
          await this.page.check(ref);
          break;
        case "scroll": {
          // "down 300" may arrive as one value.
          const [way, distance] = rest.join(" ").trim().split(/\s+/);
          const dir = (way || "down").toLowerCase();
          if (dir !== "down" && dir !== "up" && dir !== "left" && dir !== "right") {
            throw new UserError("`scroll` takes `down`, `up`, `left` or `right`, and optionally pixels: `scroll down 300`.");
          }
          const px = distance !== undefined ? Number(distance) : NaN;
          if (distance !== undefined && !(px > 0)) throw new UserError("`scroll down <pixels>` needs a positive number of pixels.");
          const sideways = dir === "left" || dir === "right";
          if (effectiveInput(p) === "keyboard") await this.page.press({ down: "PageDown", up: "PageUp", left: "ArrowLeft", right: "ArrowRight" }[dir]);
          else {
            // One area of the page: most of its own size, so a little of what was there stays in sight.
            const vp = resolveDevice(p).viewport;
            const size = sideways ? Math.min(node?.box?.width ?? vp.width, vp.width) : Math.min(node?.box?.height ?? vp.height, vp.height);
            const by = (dir === "down" || dir === "right" ? 1 : -1) * Math.round(px > 0 ? px : size * 0.8);
            await this.page.scroll(sideways ? by : 0, sideways ? 0 : by, ref);
          }
          break;
        }
        case "back":
          await this.page.back();
          break;
        case "goto": {
          const target = rest[0];
          if (!target) throw new UserError("`goto` needs a URL or path.");
          const url = new URL(target, this.page.url()).toString();
          if (!navigationAllowed(this.run, url)) throw new UserError(`${url} is outside this run's allowlist.`);
          await this.page.goto(url);
          break;
        }
        case "wait": {
          const ms = Math.min(Math.max(Number(rest[0] ?? 2000) || 2000, 100), 15_000);
          await this.page.wait(ms);
          break;
        }
        case "activate": {
          if (!ref || !node) throw new UserError("`activate` needs the ref of a control from your latest look, e.g. `activate e12`.");
          if (node.handler === true && !INTERACTIVE_ROLES.has(node.role)) {
            // Screen readers fire the element's click when you press Enter on "clickable" (no hit-testing).
            await this.page.dispatchClick(ref);
            message = "Your screen reader only said \"clickable\"; pressing Enter on it clicked it. Nothing told you what kind of control it was.";
            break;
          }
          if (!(await this.page.focus(ref))) {
            result = "error";
            message = "Your screen reader finds it, but it never gets keyboard focus, so pressing Enter does nothing.";
            this.finding("not-focusable", "high", `"${collectText(node) || node.role}" is exposed as a ${node.role} but cannot receive keyboard focus.`, this.target(node), `${this.pathKey()}|${ref}`);
            break;
          }
          const space = node.role === "checkbox" || node.role === "radio" || node.role === "switch";
          await this.page.press(space ? "Space" : "Enter");
          break;
        }
      }
    } catch (err) {
      if (err instanceof UserError) throw err;
      const msg = (err as Error).message;
      if (/intercepts pointer events/.test(msg)) {
        result = "blocked";
        message = "Something is covering it; your click hit something else.";
        this.finding("blocked-by-overlay", "high", `"${node ? collectText(node) || node.role : ref}" is covered by another element and cannot be clicked.`, this.target(node, ref), `${this.pathKey()}|${ref}`);
      } else if (/Timeout/i.test(msg)) {
        result = "error";
        message = "Nothing happened: it did not respond.";
      } else {
        result = "error";
        message = msg.split("\n")[0] ?? "It did not work.";
      }
    }

    this.meta.steps++;
    const waited = await this.page.settle();
    const said: string[] = [];
    // A person feels the wait: say so when the page took a while to respond.
    if (waited >= NOTICEABLE_WAIT_MS) said.push(`You waited ${formatDuration(waited)} for the page.`);
    const downloads = (await this.page.drainDownloads?.()) ?? [];
    const downloaded = downloads.filter((d) => !d.pending);
    const downloading = downloads.filter((d) => d.pending);
    if (downloaded.length) {
      said.push(`Your browser downloaded ${downloaded.map((d) => `"${d.name}"${d.path ? ` (saved as ${d.path}; open it only if the persona would)` : ""}`).join(", ")}.`);
      for (const d of downloaded) this.trace.write({ type: "note", t: this.elapsed(), step: this.meta.steps, thought: `[labrats] downloaded: ${d.name}` });
    }
    if (downloading.length) said.push(`Your browser is still downloading ${downloading.map((d) => `"${d.name}"`).join(", ")}.`);
    if (said.length) message = [message, ...said].filter(Boolean).join(" ");
    const waitedOnPurpose = action === "wait" ? Math.min(Math.max(Number(rest[0] ?? 2000) || 2000, 100), 15_000) : 0;
    this.personaMs += actionCostMs(p, action, typed?.length ?? 0, waitedOnPurpose) + waited + extraMs;
    if (waited >= SLOW_LOAD_MS) {
      this.finding("slow-load", "medium", `The page took ${formatDuration(waited)} to settle after "${action}" on ${p.device.network}.`, undefined, this.pathKey());
    }
    this.trace.write({
      type: "act",
      t: this.elapsed(),
      pt: this.personaMs,
      step: this.meta.steps,
      action,
      args,
      thought,
      target: this.target(node, ref),
      result,
      message: message || undefined,
      shot,
      urlBefore,
      urlAfter: this.page.url(),
      typed,
    });
    this.meta.personaMs = this.personaMs;
    this.trace.writeMeta(this.meta);

    const after = budgetState(p, this.meta.steps, this.personaMs);
    const resultLine = `result: ${result}${message ? ` — ${message}` : ""}`;
    const observation = await this.observeInner();
    if (after.exhausted) {
      return `${resultLine}\n${observation}\n\n⚠ This was your last action: you ${after.reason}. Describe how you feel, then end with \`labrats end ${this.id} --outcome gave_up --reason "..."\` (or success if you made it).`;
    }
    return `${resultLine}\n${observation}`;
  }

  /** A spoken click that found nothing: say why, record the barrier, and fall back to the mouse grid. */
  private voiceFallback(v: Extract<VoiceClick, { ok: false }>, node: SNode, ref: string): string {
    const grid = `You fell back to the mouse grid ("mouse grid, 7, 3, click"): ${VOICE_GRID_MS / 1000} seconds of extra commands.`;
    if (v.why === "no-words") return `There are no words on it to say. ${grid}`;
    const target = { ...this.target(node, ref), name: v.said };
    if (v.why === "not-a-control") {
      this.finding("not-a-control", "high", `"${v.said}" looks like a button but is not one, so voice control cannot click it by name.`, target, `${this.pathKey()}|${ref}`);
      return `You said "click ${v.said}", but voice software only knows real buttons and links, and this is not one. ${grid}`;
    }
    this.finding(
      "label-not-in-name",
      "high",
      `"${v.said}" is named "${node.name ?? ""}" in the code, so saying "click ${v.said}" does nothing (WCAG 2.5.3 Label in Name).`,
      target,
      `${this.pathKey()}|${ref}`,
    );
    return `You said "click ${v.said}", but nothing on the page answers to those words. ${grid}`;
  }

  /** The focused element as this persona gets it: by the words on it, or for a screen reader by its name. */
  private describeFocus(f: FocusInfo): string {
    const seen = this.sight?.controls.find((c) => sameBox(c.box, f.box));
    if (!seen) return f.description;
    const words = (seen.label || seen.placeholder || seen.value || "").slice(0, 60);
    const where = `${Math.round(f.box.x + f.box.width / 2)},${Math.round(f.box.y + f.box.height / 2)}`;
    return words ? `${f.tag} "${words}"` : `${f.tag} (no words on it that you can read, at ${where})`;
  }

  /** Whether a sighted user can see where focus is: pixels when the driver can compare, else styles. */
  private async focusVisible(f: FocusInfo): Promise<{ visible: boolean; measured: boolean }> {
    const known = this.focusSeen.get(f.key);
    if (known !== undefined) return { visible: known, measured: true };
    const changed = this.page.focusChangesPixels ? await this.page.focusChangesPixels() : null;
    if (changed === null) return { visible: f.indicatorVisible, measured: false };
    this.focusSeen.set(f.key, changed);
    return { visible: changed, measured: true };
  }

  private async trackFocus(key: string): Promise<void> {
    if (key === "Escape") {
      if (this.cycle) this.cycle.escapeTried = true;
      return;
    }
    const f = await this.page.focusInfo();
    if (!f) {
      const lost = await this.page.focusThrownAway?.();
      if (lost) {
        const thrown = lost.description;
        this.focusThrown = this.persona.senses.vision === "screen-reader" ? thrown : lost.words;
        this.finding(
          "focus-lost",
          "high",
          `${thrown} throws keyboard focus away as soon as it gets it, so keyboard users can neither see nor use it.`,
          { name: thrown },
          `${this.pathKey()}|${thrown}`,
        );
      }
      return;
    }
    const v = await this.focusVisible(f);
    if (!v.visible) {
      this.finding(
        "focus-invisible",
        "medium",
        v.measured
          ? `Nothing on screen changes when ${f.description} gets keyboard focus.`
          : `Keyboard focus on ${f.description} has no outline or shadow.`,
        undefined,
        `${this.pathKey()}|${f.key}`,
      );
    }
    this.tabHistory.push(f.key);
    if (this.tabHistory.length > 12) this.tabHistory.shift();
    const recent = this.tabHistory.slice(-8);
    const loop = new Set(recent).size;
    // A loop is only a trap if the page has more to offer than the loop, and (in a dialog) Escape fails.
    const cycling = recent.length === 8 && loop <= 3 && loop < f.tabbables;
    if (!cycling) {
      this.cycle = undefined;
      return;
    }
    if (!f.inDialog) {
      this.finding("keyboard-trap", "high", `Tab keeps cycling between ${loop} element(s) (around ${f.description}); keyboard users cannot get out.`, undefined, this.pathKey());
    } else if (this.cycle?.escapeTried) {
      this.finding("keyboard-trap", "high", `Focus is held inside a dialog (around ${f.description}) and Escape does not close it.`, undefined, this.pathKey());
    }
    this.cycle = { dialog: f.inDialog, escapeTried: this.cycle?.escapeTried ?? false };
  }

  note(thought: string): Promise<string> {
    return this.exclusive(async () => {
      if (this.ended) throw new UserError(`Session ${this.id} has ended.`);
      this.trace.write({ type: "note", t: this.elapsed(), step: this.meta.steps, thought });
      return "noted";
    });
  }

  end(outcome: Outcome, reason: string): Promise<string> {
    return this.exclusive(async () => {
      if (this.ended) return `Session ${this.id} had already ended.`;
      // The page may have moved on since the last look.
      if (this.check && !this.meta.verified) this.checkSuccess(normalizeSnapshot(await this.page.snapshot()));
      await this.finish(outcome, reason);
      const found = this.seen.size;
      const mistaken = this.meta.claimed ? `labrats checked: the task was not done (${describeCheck(this.check!)} never appeared), so this does not count as success.\n` : "";
      return (
        `${this.header("Session ended")}\noutcome: ${this.meta.outcome} after ${this.meta.steps} actions, ${formatDuration(this.personaMs)} of persona time.\n${mistaken}` +
        `labrats' own checks (contrast, labels, fake buttons, focus, small targets, errors…) found ${found} issue${found === 1 ? "" : "s"} for this rat. ` +
        `Your thoughts and your reason are kept separately and become the report's quotes. When every rat is done: labrats report`
      );
    });
  }

  get isEnded(): boolean {
    return this.ended;
  }

  /** Absolute path of the screenshot from the latest look, for drivers of the rat's mind that can see images. */
  get lastScreenshot(): string | undefined {
    return this.lastShot ? join(this.dir, this.lastShot) : undefined;
  }

  private async finish(said: Outcome, reason: string): Promise<void> {
    this.ended = true;
    let outcome = said;
    if (this.check && said === "success" && !this.meta.verified) {
      // It believes it is done, and leaves. For a real person that is worse than giving up: nobody comes back.
      outcome = "stuck";
      this.meta.claimed = said;
      this.finding("false-success", "high", `Thought the task was done, but it was not: ${describeCheck(this.check)} never appeared.`);
    }
    if (outcome !== "success" && this.last) {
      this.trace.write({ type: "note", t: this.elapsed(), step: this.meta.steps, thought: `[labrats] last page: ${this.page.url()}` });
    }
    this.collectPageEvents();
    this.trace.write({ type: "end", t: this.elapsed(), pt: this.personaMs, step: this.meta.steps, outcome, reason });
    this.meta.personaMs = this.personaMs;
    this.meta.outcome = outcome;
    this.meta.reason = reason;
    this.meta.endedAt = new Date().toISOString();
    this.trace.writeMeta(this.meta);
    await this.page.close(this.run.video ? join(this.dir, "video.webm") : undefined);
  }
}
