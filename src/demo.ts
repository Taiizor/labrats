import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join, normalize, sep } from "node:path";
import { DEMO_DIR, DEMO_FIXED_DIR } from "./paths.ts";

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

/**
 * Serve the deliberately flawed demo shop on 127.0.0.1 (or, with `fixed`, the same shop with every trap
 * fixed). Resolves to its URL.
 */
export function serveDemo(port = 4173, host = "127.0.0.1", opts: { fixed?: boolean } = {}): Promise<string> {
  const root = opts.fixed ? DEMO_FIXED_DIR : DEMO_DIR;
  const vendor = vendorBundle();
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://demo");
    if (url.pathname === "/api/order" && req.method === "POST") {
      req.resume();
      res.writeHead(200, { "content-type": "application/json" });
      res.end('{"ok":true}');
      return;
    }
    if (url.pathname === "/whoami") {
      // For trying logins: `labrats auth save` / --storage-state. Signed in when the demo cookie is set.
      const user = /(?:^|;\s*)demo_user=([^;]+)/.exec(req.headers.cookie ?? "")?.[1];
      res.writeHead(200, { "content-type": TYPES[".html"]! });
      res.end(
        `<!doctype html><title>Account</title><h1>${user ? `Signed in as ${decodeURIComponent(user).replace(/[<>&"]/g, "")}` : "Please sign in"}</h1>` +
          (user ? "" : `<form method="post" action="/login"><label>Name <input name="name"></label><button>Sign in</button></form>`),
      );
      return;
    }
    if (url.pathname === "/login" && req.method === "POST") {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        const name = new URLSearchParams(body).get("name") || "guest";
        res.writeHead(303, { location: "/whoami", "set-cookie": `demo_user=${encodeURIComponent(name)}; Path=/; HttpOnly; SameSite=Lax` });
        res.end();
      });
      return;
    }
    if (url.pathname === "/vendor.js") {
      res.writeHead(200, { "content-type": TYPES[".js"]!, "cache-control": "no-store" });
      res.end(vendor);
      return;
    }
    const rel = normalize(url.pathname === "/" ? "/index.html" : url.pathname).replace(/^([/\\])+/, "");
    const file = join(root, rel);
    if (!file.startsWith(root + sep) || !existsSync(file)) {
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
