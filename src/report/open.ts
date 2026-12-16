import { spawn } from "node:child_process";

/** Open a file in the default app, best effort. */
export function openFile(path: string): void {
  const [cmd, args] =
    process.platform === "darwin"
      ? ["open", [path]]
      : process.platform === "win32"
        ? // Not `cmd /c start`: cmd would read characters such as & in the path as commands.
          ["explorer.exe", [path]]
        : ["xdg-open", [path]];
  try {
    const child = spawn(cmd, args, { stdio: "ignore", detached: true });
    // A missing opener (no xdg-open on a server) is reported as an event, not thrown.
    child.on("error", () => undefined);
    child.unref();
  } catch {
    // Headless machine: the path is printed anyway.
  }
}
