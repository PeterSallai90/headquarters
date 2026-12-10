import { type ErrorHandler, Hono, type MiddlewareHandler, type NotFoundHandler } from "hono";
import { secureHeaders } from "hono/secure-headers";
import { hostOriginGuard } from "./guard.ts";
import { type Registry, toStatus } from "./registry.ts";

export const notFoundHandler: NotFoundHandler = (c) => c.text("Not found", 404);

export const errorHandler: ErrorHandler = (err, c) => {
  console.error(`Request failed: ${err.message}`);
  return c.text("Internal error", 500);
};

export function createApp(opts: { port: () => number; ui: MiddlewareHandler; registry: Registry }): Hono {
  const app = new Hono();
  app.use("*", secureHeaders()); // first, so 403 and error responses carry the headers too
  app.use("*", hostOriginGuard(opts.port));
  // Reading the list again on each request is how a fixed file shows up on reload (no watcher).
  app.get("/api/registry", async (c) => {
    c.header("Cache-Control", "no-store");
    return c.json(toStatus(await opts.registry.reload()));
  });
  app.use("*", opts.ui);
  app.notFound(notFoundHandler);
  app.onError(errorHandler);
  return app;
}
