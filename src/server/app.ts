import { type ErrorHandler, Hono, type MiddlewareHandler, type NotFoundHandler } from "hono";
import { secureHeaders } from "hono/secure-headers";
import { hostOriginGuard } from "./guard.ts";

export const notFoundHandler: NotFoundHandler = (c) => c.text("Not found", 404);

export const errorHandler: ErrorHandler = (err, c) => {
  console.error(`Request failed: ${err.message}`);
  return c.text("Internal error", 500);
};

export function createApp(opts: { port: () => number; ui: MiddlewareHandler }): Hono {
  const app = new Hono();
  app.use("*", secureHeaders()); // first, so 403 and error responses carry the headers too
  app.use("*", hostOriginGuard(opts.port));
  // API routes come here (none yet).
  app.use("*", opts.ui);
  app.notFound(notFoundHandler);
  app.onError(errorHandler);
  return app;
}
