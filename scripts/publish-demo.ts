// A run's report → docs/demo/<name>, the sample reports of the README and the project page.
// Usage: bun scripts/publish-demo.ts <run> <before|after>   (needs ffmpeg, and `labrats report <run>` first)
//
// The report links to screenshots in the run's folder. Here each one it uses is stored next to it, as WebP.
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runDir } from "../src/paths.ts";

const [run, name] = process.argv.slice(2);
if (!run || !name || !/^[a-z-]+$/.test(name)) throw new Error("Usage: bun scripts/publish-demo.ts <run> <before|after>");
const report = join(runDir(run), "report");
const out = join(import.meta.dir, "../docs/demo", name);
if (!existsSync(join(report, "index.html"))) throw new Error(`No report in ${report}: run \`labrats report ${run}\` first.`);
rmSync(out, { recursive: true, force: true });
mkdirSync(join(out, "shots"), { recursive: true });
cpSync(join(report, "replays"), join(out, "replays"), { recursive: true, filter: (f) => !f.endsWith(".txt") });

const done = new Map<string, string>();
const html = readFileSync(join(report, "index.html"), "utf8").replace(/"\.\.\/sessions\/([\w-]+)\/shots\/(\d+)\.png"/g, (_, session: string, n: string) => {
  const file = `shots/${session}-${n}.webp`;
  if (!done.has(file)) {
    execFileSync("ffmpeg", ["-v", "error", "-y", "-i", join(runDir(run), "sessions", session, "shots", `${n}.png`), "-c:v", "libwebp", "-quality", "80", join(out, file)]);
    done.set(file, session);
  }
  return `"${file}"`;
});
const left = html.match(/\.\.\/sessions[^"]*|[A-Z]:\\\\?Users[^"<]*|\/home\/[^"<]*/);
if (left) throw new Error(`The page still points at this machine: ${left[0]}`);
writeFileSync(join(out, "index.html"), html);
console.log(`docs/demo/${name}: ${done.size} screenshots`);
