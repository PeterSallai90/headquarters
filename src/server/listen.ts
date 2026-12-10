import type http from "node:http";
import type { AddressInfo } from "node:net";
import { createAdaptorServer } from "@hono/node-server";
import type { Hono } from "hono";
import { HOST } from "./config.ts";
import { StartupError } from "./errors.ts";

export function listen(app: Hono, port: number): Promise<{ server: http.Server; port: number }> {
  return new Promise((resolve, reject) => {
    const server = createAdaptorServer({ fetch: app.fetch }) as http.Server;
    server.once("error", (err: NodeJS.ErrnoException) => {
      if (err.code === "EADDRINUSE") {
        reject(
          new StartupError(
            `Port ${port} is already in use. Stop the other program or start with another port, e.g. HQ_PORT=${port + 1}.`,
          ),
        );
      } else if (err.code === "EACCES") {
        reject(new StartupError(`Port ${port} is not allowed. Start with another port, e.g. HQ_PORT=5181.`));
      } else {
        reject(err);
      }
    });
    server.listen({ host: HOST, port, exclusive: true }, () => {
      resolve({ server, port: (server.address() as AddressInfo).port });
    });
  });
}
