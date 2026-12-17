import { describe, expect, test } from "bun:test";
import { effectiveInput, loadPersonas, parsePersona, resolveDevice } from "../src/persona.ts";

describe("personas", () => {
  test("all built-in personas are valid and unique", () => {
    const all = loadPersonas("/nonexistent-labrats-state");
    expect(all.size).toBeGreaterThanOrEqual(12);
    for (const p of all.values()) {
      expect(p.bio.length).toBeGreaterThan(10);
      expect(p.traits.length).toBeGreaterThan(0);
    }
  });

  test("zoom shrinks the CSS viewport like browser zoom", () => {
    const d = resolveDevice(loadPersonas("/nonexistent-labrats-state").get("low-vision")!);
    expect(d.window).toEqual({ width: 1280, height: 800 });
    expect(d.viewport).toEqual({ width: 640, height: 400 });
    expect(d.deviceScaleFactor).toBe(2);
  });

  test("screen-reader users always use the keyboard", () => {
    expect(effectiveInput(loadPersonas("/nonexistent-labrats-state").get("screen-reader")!)).toBe("keyboard");
  });

  test("the voice-control rat speaks, and only the power user types addresses", () => {
    const all = loadPersonas("/nonexistent-labrats-state");
    expect(effectiveInput(all.get("voice-control")!)).toBe("voice");
    expect([...all.values()].filter((p) => p.types_urls).map((p) => p.id)).toEqual(["power-user"]);
  });

  test("invalid personas explain what is wrong", () => {
    expect(() => parsePersona("id: Bad Id\nname: x\nbio: y", "x.yaml")).toThrow(/id must be lowercase/);
    expect(() => parsePersona("id: ok\nname: x\nbio: y\nsenses: { zoom: 9 }", "x.yaml")).toThrow(/senses.zoom/);
  });
});
