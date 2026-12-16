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
    spawn(cmd, args, { stdio: "ignore", detached: true }).unref();
  } catch {
    // Headless machine: the path is printed anyway.
  }
}
