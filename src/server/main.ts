import type http from "node:http";
import type { MiddlewareHandler } from "hono";
import { createApp } from "./app.ts";
import { readPort, UI_DIST } from "./config.ts";
import { StartupError } from "./errors.ts";
import { listen } from "./listen.ts";
import { assertBuilt, productionUi } from "./static.ts";

async function start(): Promise<void> {
  const dev = process.argv.includes("--dev");
  const wanted = readPort(process.env);
  let port = wanted;
  let ui: MiddlewareHandler = async (_c, next) => next();
  let closeUi: () => Promise<void> = async () => {};
  if (!dev) {
    assertBuilt(UI_DIST);
    ui = productionUi(UI_DIST);
  }
  const app = createApp({ port: () => port, ui: (c, next) => ui(c, next) });
  // Listen first, so a failed listen exits before Vite starts any watchers.
  const listening = await listen(app, wanted);
  port = listening.port;
  const server: http.Server = listening.server;
  if (dev) {
    const { createDevUi } = await import("./dev.ts");
    const devUi = await createDevUi(server);
    ui = devUi.handler;
    closeUi = devUi.close;
  }
  console.log(`Headquarters is running at http://127.0.0.1:${port} (Ctrl+C to stop)`);
  const stop = () => {
    closeUi()
      .catch(() => {})
      .finally(() => {
        server.close(() => process.exit(0));
        server.closeAllConnections();
      });
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
}

start().catch((err: unknown) => {
  if (err instanceof StartupError) console.error(err.message);
  else console.error(`Headquarters could not start: ${err instanceof Error ? err.message : String(err)}`);
  process.exitCode = 1;
});
