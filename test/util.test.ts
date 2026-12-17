import { describe, expect, test } from "bun:test";
import { safeFileName, uniqueFileName } from "../src/util.ts";

describe("download file names", () => {
  test("safeFileName keeps a site's file name inside the downloads folder, on every OS", () => {
    expect(safeFileName("logo-dark.svg")).toBe("logo-dark.svg");
    expect(safeFileName("../../etc/passwd")).toBe(".._.._etc_passwd");
    expect(safeFileName("..\\boot.ini")).toBe(".._boot.ini");
    expect(safeFileName('a<b>:c"d|e?f*.txt')).toBe("a_b__c_d_e_f_.txt");
    expect(safeFileName("tab\there.txt")).toBe("tab_here.txt");
    expect(safeFileName("report. ")).toBe("report");
    expect(safeFileName("..")).toBe("download");
    expect(safeFileName("")).toBe("download");
    expect(safeFileName("CON.txt")).toBe("_CON.txt");
    expect(safeFileName("console.txt")).toBe("console.txt");
  });

  test("uniqueFileName numbers a name that is taken, as a browser does", () => {
    const taken = new Set(["logo.svg", "logo (1).svg", "README", ".env"]);
    const isTaken = (n: string) => taken.has(n);
    expect(uniqueFileName("new.svg", isTaken)).toBe("new.svg");
    expect(uniqueFileName("logo.svg", isTaken)).toBe("logo (2).svg");
    expect(uniqueFileName("README", isTaken)).toBe("README (1)");
    expect(uniqueFileName(".env", isTaken)).toBe(".env (1)");
  });
});
