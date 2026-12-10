import type http from "node:http";
import { join } from "node:path";
import type { HttpBindings } from "@hono/node-server";
import { RESPONSE_ALREADY_SENT } from "@hono/node-server/utils/response";
import type { MiddlewareHandler } from "hono";
import { createServer } from "vite";
import { ROOT } from "./config.ts";

/** Vite in middleware mode: serves the UI with hot reload; unknown paths fall through to our 404. */
export async function createDevUi(
  server: http.Server,
): Promise<{ handler: MiddlewareHandler; close(): Promise<void> }> {
  const vite = await createServer({
    configFile: join(ROOT, "vite.config.ts"),
    appType: "mpa",
    server: { middlewareMode: true, hmr: { server } },
  });
  const handler: MiddlewareHandler<{ Bindings: HttpBindings }> = async (c, next) => {
    const { incoming, outgoing } = c.env;
    const handled = await new Promise<boolean>((resolve, reject) => {
      outgoing.once("finish", () => resolve(true));
      vite.middlewares(incoming, outgoing, (err?: unknown) => (err ? reject(err) : resolve(false)));
    });
    if (handled) return RESPONSE_ALREADY_SENT;
    await next();
  };
  return { handler: handler as MiddlewareHandler, close: () => vite.close() };
}
