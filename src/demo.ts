import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join, normalize } from "node:path";
import { DEMO_DIR } from "./paths.ts";

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
};

/** ~1.2 MB of render-blocking "vendor" code: harmless on Wi-Fi, painful on slow 3G. */
function vendorBundle(): string {
  const filler = `/* ${"x".repeat(1000)} */\n`;
  return `${filler.repeat(1200)}window.__vendorLoaded = true;\n`;
}

/** Serve the deliberately flawed demo shop on 127.0.0.1. Resolves to its URL. */
export function serveDemo(port = 4173, host = "127.0.0.1"): Promise<string> {
  const vendor = vendorBundle();
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://demo");
    if (url.pathname === "/api/order" && req.method === "POST") {
      req.resume();
      res.writeHead(200, { "content-type": "application/json" });
      res.end('{"ok":true}');
      return;
    }
    if (url.pathname === "/vendor.js") {
      res.writeHead(200, { "content-type": TYPES[".js"]!, "cache-control": "no-store" });
      res.end(vendor);
      return;
    }
    const rel = normalize(url.pathname === "/" ? "/index.html" : url.pathname).replace(/^([/\\])+/, "");
    const file = join(DEMO_DIR, rel);
    if (!file.startsWith(DEMO_DIR) || !existsSync(file)) {
      res.writeHead(404, { "content-type": "text/plain" });
      res.end("not found");
      return;
    }
    res.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream", "cache-control": "no-store" });
    res.end(readFileSync(file));
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      const addr = server.address();
      const actual = addr && typeof addr !== "string" ? addr.port : port;
      resolve(`http://${host === "0.0.0.0" ? "localhost" : host}:${actual}`);
    });
  });
}
