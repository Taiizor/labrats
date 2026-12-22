import { describe, expect, test } from "bun:test";
import { describeCheck, sameTask, successCheck, successShown, urlMatches } from "../src/trace.ts";

describe("success check", () => {
  test("an address fits with * for anything; a query or a hash matters only when the pattern has one", () => {
    expect(urlMatches("/orders/*", "https://shop.test/orders/17?ref=mail")).toBe(true);
    expect(urlMatches("/thanks", "https://shop.test/thanks?session=abc#top")).toBe(true);
    expect(urlMatches("/thanks", "https://shop.test/thanks/more")).toBe(false);
    expect(urlMatches("/#/thanks", "http://127.0.0.1:4173/#/thanks")).toBe(true);
    expect(urlMatches("/#/thanks", "http://127.0.0.1:4173/#/checkout")).toBe(false);
    expect(urlMatches("/done?ok=1", "https://shop.test/done?ok=0")).toBe(false);
    expect(urlMatches("https://pay.test/*", "https://shop.test/thanks")).toBe(false);
    expect(urlMatches("*/orders/*", "https://shop.test/orders/17")).toBe(true);
    expect(urlMatches("/a.b", "https://shop.test/aXb")).toBe(false); // only * is special
  });

  test("text counts in any case and spacing; with an address, both must hold at once", () => {
    expect(successShown({ text: "thank you" }, "https://shop.test/", "Thank\n you, Elif!")).toBe(true);
    const both = { url: "/orders/*", text: "Thank you" };
    expect(successShown(both, "https://shop.test/orders/1", "Your order")).toBe(false);
    expect(successShown(both, "https://shop.test/", "Thank you")).toBe(false);
    expect(successShown(both, "https://shop.test/orders/1", "Thank you")).toBe(true);
    expect(describeCheck(both)).toBe('the address /orders/* with the text "Thank you"');
  });

  test("a task an agent retyped is still the same task", () => {
    // Seen in a real run: "Task: Buy the blue teapot. This is a test app." reached labrats with its full stop.
    expect(sameTask("Buy the blue teapot", ' "buy the  blue teapot." ')).toBe(true);
    expect(sameTask("Buy the blue teapot", "Buy the red teapot")).toBe(false);
  });

  test("a check that could never hold is refused", () => {
    expect(successCheck(undefined, undefined)).toBeUndefined();
    expect(() => successCheck("thanks", undefined)).toThrow("--success-url takes a path or an address");
    expect(() => successCheck("C:/Program Files/Git/thanks", undefined)).toThrow("Git Bash");
    expect(() => successCheck(undefined, "  ")).toThrow("--success-text");
  });
});
