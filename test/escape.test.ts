import { describe, expect, test } from "bun:test";
import { jsString } from "../src/driver/browser-mcp.ts";
import { mdCell } from "../src/report/build.ts";

describe("escaping", () => {
  test("jsString is a JavaScript string literal that cannot end the surrounding code", () => {
    const value = '[data-x="a</script>\u2028/b\\"]';
    const literal = jsString(value);
    expect(literal).not.toMatch(/[<>/\u2028\u2029]/);
    expect(new Function(`return ${literal};`)()).toBe(value);
  });

  test("mdCell keeps a Markdown table cell in one piece", () => {
    expect(mdCell("a | b")).toBe("a \\| b");
    expect(mdCell("already \\| escaped")).toBe("already \\\\\\| escaped");
    expect(mdCell("two\nlines")).toBe("two lines");
  });
});
