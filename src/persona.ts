import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";
import { z } from "zod";
import { BUILTIN_PERSONAS_DIR, stateDir } from "./paths.ts";
import { UserError } from "./util.ts";

export const ColorVision = z.enum(["normal", "protanopia", "deuteranopia", "tritanopia", "achromatopsia"]);
export const Network = z.enum(["fast", "4g", "3g", "slow-3g"]);

export const PersonaSchema = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]*$/, "id must be lowercase letters, digits and dashes"),
  name: z.string().min(1),
  emoji: z.string().default("🐀"),
  bio: z.string().min(1),
  /** How the persona approaches a task. Shapes the role-play instructions only. */
  style: z.enum(["cautious", "impatient", "explorer", "skimmer", "methodical"]).default("methodical"),
  /** Behaviour notes the agent playing this persona must follow. */
  traits: z.array(z.string()).default([]),
  /** Types web addresses into the browser bar. Without it, `goto` only reaches addresses the persona has met. */
  types_urls: z.boolean().default(false),
  senses: z
    .object({
      /** `screen`: sees the page (screenshot + visible elements). `screen-reader`: hears the accessibility tree only. */
      vision: z.enum(["screen", "screen-reader"]).default("screen"),
      color_vision: ColorVision.default("normal"),
      /** Browser zoom factor (2 = 200%). Shrinks the CSS viewport the way real zoom does. */
      zoom: z.number().min(1).max(4).default(1),
      /** Gaussian blur in CSS px applied to the page, for low-vision personas. */
      blur: z.number().min(0).max(4).default(0),
    })
    .prefault({}),
  motor: z
    .object({
      /** `voice`: speech recognition (Dragon, Voice Control, Voice Access): says what it sees, "click Add to cart". */
      input: z.enum(["mouse", "touch", "keyboard", "voice"]).default("mouse"),
      typing: z.enum(["slow", "normal", "fast"]).default("normal"),
      /** Probability per typed character of hitting a neighbouring key. */
      typo_rate: z.number().min(0).max(0.5).default(0),
      /** Probability of missing a small (< 24px) target when clicking or tapping it. */
      tremor: z.number().min(0).max(1).default(0),
    })
    .prefault({}),
  device: z
    .object({
      type: z.enum(["desktop", "tablet", "mobile"]).default("desktop"),
      viewport: z.object({ width: z.number().int().min(200), height: z.number().int().min(200) }).optional(),
      network: Network.default("fast"),
      /** CPU slowdown factor (4 = four times slower). */
      cpu: z.number().min(1).max(20).default(1),
    })
    .prefault({}),
  budget: z
    .object({
      max_steps: z.number().int().min(1).max(500).default(30),
      max_minutes: z.number().min(1).max(240).default(15),
      /** Characters of page text the persona reads per look. Unset means everything. */
      reading_chars: z.number().int().min(200).optional(),
    })
    .prefault({}),
  locale: z.string().default("en-US"),
});

export type Persona = z.infer<typeof PersonaSchema>;

export function parsePersona(source: string, origin: string): Persona {
  let data: unknown;
  try {
    data = parseYaml(source);
  } catch (err) {
    throw new UserError(`${origin}: invalid YAML: ${(err as Error).message}`);
  }
  const result = PersonaSchema.safeParse(data);
  if (!result.success) {
    const issues = result.error.issues.map((i) => `  - ${i.path.join(".") || "(root)"}: ${i.message}`).join("\n");
    throw new UserError(`${origin}: invalid persona:\n${issues}`);
  }
  return result.data;
}

function loadDir(dir: string): Persona[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith(".yaml") || f.endsWith(".yml"))
    .sort()
    .map((f) => parsePersona(readFileSync(join(dir, f), "utf8"), join(dir, f)));
}

export function projectPersonasDir(state = stateDir()): string {
  return join(state, "personas");
}

/** Built-in personas, overridden by project personas with the same id. */
export function loadPersonas(state = stateDir()): Map<string, Persona & { source: "builtin" | "project" }> {
  const map = new Map<string, Persona & { source: "builtin" | "project" }>();
  for (const p of loadDir(BUILTIN_PERSONAS_DIR)) map.set(p.id, { ...p, source: "builtin" });
  for (const p of loadDir(projectPersonasDir(state))) map.set(p.id, { ...p, source: "project" });
  return map;
}

export function getPersona(id: string, state = stateDir()): Persona {
  const all = loadPersonas(state);
  const p = all.get(id);
  if (!p) {
    throw new UserError(`Unknown persona "${id}". Known: ${[...all.keys()].join(", ")}`);
  }
  return p;
}

export interface ResolvedDevice {
  viewport: { width: number; height: number };
  deviceScaleFactor: number;
  isMobile: boolean;
  hasTouch: boolean;
  /** Window size before zoom, for display. */
  window: { width: number; height: number };
}

const BASE_VIEWPORTS = {
  desktop: { width: 1280, height: 800 },
  tablet: { width: 820, height: 1180 },
  mobile: { width: 390, height: 844 },
} as const;

/** Browser zoom keeps the window size and divides the CSS viewport by the zoom factor. */
export function resolveDevice(p: Persona): ResolvedDevice {
  const window = p.device.viewport ?? BASE_VIEWPORTS[p.device.type];
  const zoom = p.senses.zoom;
  const isMobile = p.device.type !== "desktop";
  return {
    window,
    viewport: { width: Math.round(window.width / zoom), height: Math.round(window.height / zoom) },
    deviceScaleFactor: (isMobile ? 2 : 1) * zoom,
    isMobile,
    hasTouch: p.motor.input === "touch" || isMobile,
  };
}

/** Screen-reader users navigate with the keyboard, whatever the YAML says. */
export function effectiveInput(p: Persona): "mouse" | "touch" | "keyboard" | "voice" {
  return p.senses.vision === "screen-reader" ? "keyboard" : p.motor.input;
}

/** The role-play brief handed to the agent that plays this persona. */
export function personaBrief(p: Persona): string {
  const d = resolveDevice(p);
  const lines = [
    `You are ${p.name}. ${p.bio}`,
    `Style: ${p.style}.`,
    ...p.traits.map((t) => `- ${t}`),
    `Device: ${p.device.type} (${d.window.width}x${d.window.height}${p.senses.zoom > 1 ? `, zoom ${Math.round(p.senses.zoom * 100)}%` : ""}), network: ${p.device.network}.`,
    effectiveInput(p) === "voice"
      ? 'You use: voice control. You say what you see ("click Add to cart", "press Tab") and dictate text; you never touch a mouse or keyboard.'
      : `You use: ${effectiveInput(p)}${p.senses.vision === "screen-reader" ? " with a screen reader (you cannot see the screen)" : ""}.`,
    ...(p.types_urls ? [] : ["You do not type web addresses: you get around with what is on the page."]),
    `Patience: about ${p.budget.max_steps} actions or ${p.budget.max_minutes} minutes, then you give up.`,
  ];
  return lines.join("\n");
}
