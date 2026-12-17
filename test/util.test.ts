import { describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { safeFileName, uniqueFileName, writePrivateFile } from "../src/util.ts";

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

describe("writePrivateFile", () => {
  test("a secret file is readable by its owner only, also one an older version left open", () => {
    const dir = mkdtempSync(join(tmpdir(), "labrats-private-"));
    const file = join(dir, "daemon.json");
    writeFileSync(file, "old token");
    expect(writePrivateFile(file, "new token")).toBe(true);
    expect(readFileSync(file, "utf8")).toBe("new token");
    if (process.platform !== "win32") {
      expect(statSync(file).mode & 0o777).toBe(0o600);
      return;
    }
    // Windows: the access list in SDDL (not localised): protected from inheritance, one entry, the current user.
    const tool = (name: string) => join(process.env.SystemRoot ?? "C:\\Windows", "System32", `${name}.exe`);
    const sid = /"(S-1-[0-9-]+)"/.exec(execFileSync(tool("whoami"), ["/user", "/fo", "csv", "/nh"], { encoding: "utf8" }))?.[1];
    const saved = join(dir, "acl.txt");
    execFileSync(tool("icacls"), [file, "/save", saved], { stdio: "ignore" });
    const sddl = readFileSync(saved, "utf16le");
    expect(sddl).toMatch(/D:P/);
    expect(sddl.match(/\(A;[^)]*\)/g)).toEqual([`(A;;FA;;;${sid})`]);
  });
});
