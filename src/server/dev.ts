import { readFile } from "node:fs/promises";
import type http from "node:http";
import { join } from "node:path";
import type { HttpBindings } from "@hono/node-server";
import { RESPONSE_ALREADY_SENT } from "@hono/node-server/utils/response";
import { Hono, type MiddlewareHandler } from "hono";
import { secureHeaders } from "hono/secure-headers";
import { createServer } from "vite";
import { ROOT, UI_SRC } from "./config.ts";
import { isPagePath } from "./pages.ts";

// @hono/node-server sends a "cached" Response through a path that ignores the already-sent marker and
// writes the head again (ERR_HTTP_HEADERS_SENT). Reading .url drops that cache, so the marker is honoured.
void RESPONSE_ALREADY_SENT.url;

/**
 * Vite in middleware mode: serves the UI with hot reload. The home page is served here (appType "custom"),
 * because Vite's own "mpa" mode answers unknown paths with an empty 404; ours must reach the shared 404 handler.
 */
export async function createDevUi(
  server: http.Server,
): Promise<{ handler: MiddlewareHandler; close(): Promise<void> }> {
  const vite = await createServer({
    configFile: join(ROOT, "vite.config.ts"),
    appType: "custom",
    server: { middlewareMode: true, ws: { server } },
  });
  // Vite writes its files straight to the socket, past Hono; give them the same security headers.
  const probe = await new Hono()
    .use("*", secureHeaders())
    .get("/", (c) => c.text(""))
    .request("/");
  const handler: MiddlewareHandler<{ Bindings: HttpBindings }> = async (c, next) => {
    if (c.req.method === "GET" && (isPagePath(c.req.path) || c.req.path === "/index.html")) {
      const raw = await readFile(join(UI_SRC, "index.html"), "utf8");
      return c.html(await vite.transformIndexHtml("/", raw));
    }
    const { incoming, outgoing } = c.env;
    for (const [name, value] of probe.headers) {
      if (name !== "content-type") outgoing.setHeader(name, value);
    }
    const handled = await new Promise<boolean>((resolve, reject) => {
      outgoing.once("finish", () => resolve(true));
      vite.middlewares(incoming, outgoing, (err?: unknown) => (err ? reject(err) : resolve(false)));
    });
    if (handled) return RESPONSE_ALREADY_SENT;
    await next();
  };
  return { handler: handler as MiddlewareHandler, close: () => vite.close() };
}
