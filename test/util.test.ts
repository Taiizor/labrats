import { describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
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
  const tool = (name: string) => join(process.env.SystemRoot ?? "C:\\Windows", "System32", `${name}.exe`);

  /** Windows: the file's access list in SDDL, which is not localised. */
  const aclOf = (file: string, dir: string) => {
    const saved = join(dir, `${Math.random().toString(36).slice(2)}.acl`);
    execFileSync(tool("icacls"), [file, "/save", saved], { stdio: "ignore" });
    const sddl = readFileSync(saved, "utf16le");
    return { sddl, aces: [...sddl.matchAll(/\(A;([^;]*);([^;]*);;;([^)]*)\)/g)].map((m) => ({ flags: m[1] ?? "", rights: m[2] ?? "", who: m[3] ?? "" })) };
  };

  test("a secret file is readable by its owner only, also one an older version left open", () => {
    const dir = mkdtempSync(join(tmpdir(), "labrats-private-"));
    const cases = [dir];
    if (process.platform === "win32") {
      const sid = /"(S-1-[0-9-]+)"/.exec(execFileSync(tool("whoami"), ["/user", "/fo", "csv", "/nh"], { encoding: "utf8" }))?.[1];
      // A folder that lets every signed-in user read what is in it, as outside the user profile.
      const shared = join(dir, "shared");
      mkdirSync(shared);
      execFileSync(tool("icacls"), [shared, "/grant", "*S-1-5-11:(OI)(CI)R"], { stdio: "ignore" });
      // A folder that passes nothing down: a new file then gets the creator's defaults (SYSTEM,
      // Administrators, the user), as on GitHub's runners.
      const bare = join(dir, "bare");
      mkdirSync(bare);
      execFileSync(tool("icacls"), [bare, "/inheritance:r", "/grant:r", `*${sid}:F`], { stdio: "ignore" });
      cases.push(shared, bare);
      for (const folder of cases) {
        const file = join(folder, "daemon.json");
        writeFileSync(file, "old token");
        expect(writePrivateFile(file, "new token")).toBe(true);
        expect(readFileSync(file, "utf8")).toBe("new token");
        const { sddl, aces } = aclOf(file, dir);
        expect(sddl).toMatch(/D:P/); // nothing inherited from the folder
        // The built-in Administrator account (RID 500), the user on GitHub's runners, is written "LA".
        const me = (who: string) => who === sid || (who === "LA" && sid!.endsWith("-500"));
        expect(aces.some((a) => me(a.who) && a.rights === "FA")).toBe(true);
        // Nobody else but SYSTEM and Administrators, who can open any file anyway.
        expect(aces.filter((a) => !me(a.who) && a.who !== "SY" && a.who !== "BA")).toEqual([]);
      }
      return;
    }
    const file = join(dir, "daemon.json");
    writeFileSync(file, "old token", { mode: 0o644 });
    expect(writePrivateFile(file, "new token")).toBe(true);
    expect(readFileSync(file, "utf8")).toBe("new token");
    expect(statSync(file).mode & 0o777).toBe(0o600);
  });
});
