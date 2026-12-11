import { existsSync } from "node:fs";
import { join } from "node:path";
import { serveStatic } from "@hono/node-server/serve-static";
import type { MiddlewareHandler } from "hono";
import { StartupError } from "./errors.ts";

/** Serves the built UI. serveStatic rejects "..", backslashes, "//" and any "%" in the path. */
export function productionUi(uiRoot: string): MiddlewareHandler {
  return serveStatic({ root: uiRoot });
}

export function assertBuilt(uiRoot: string): void {
  if (!existsSync(join(uiRoot, "index.html"))) {
    throw new StartupError("dist/ui not found: run npm run build first.");
  }
}
