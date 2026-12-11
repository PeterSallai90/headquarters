import { existsSync } from "node:fs";
import { join } from "node:path";
import { serveStatic } from "@hono/node-server/serve-static";
import type { MiddlewareHandler } from "hono";
import { StartupError } from "./errors.ts";
import { isPagePath } from "./pages.ts";

/** Serves the built UI. serveStatic rejects "..", backslashes, "//" and any "%" in the path. */
export function productionUi(uiRoot: string): MiddlewareHandler {
  const assets = serveStatic({ root: uiRoot });
  const page = serveStatic({ root: uiRoot, path: "index.html" });
  return async (c, next) => {
    const m = c.req.method;
    if ((m === "GET" || m === "HEAD") && isPagePath(c.req.path)) return page(c, next);
    return assets(c, next);
  };
}

export function assertBuilt(uiRoot: string): void {
  if (!existsSync(join(uiRoot, "index.html"))) {
    throw new StartupError("dist/ui not found: run npm run build first.");
  }
}
