// #47: a local fake web server for link-check tests. 127.0.0.1 only, port 0, no real network.
import http from "node:http";
import type { AddressInfo } from "node:net";

export type Seen = { method: string; url: string; headers: http.IncomingHttpHeaders; rawHeaderNames: string[] };
export type Handler = (req: http.IncomingMessage, res: http.ServerResponse, seen: Seen) => void;
export type Site = { port: number; origin: string; seen: Seen[]; close: () => Promise<void> };

export async function fakeSite(handler: Handler): Promise<Site> {
  const seen: Seen[] = [];
  const server = http.createServer((req, res) => {
    const s: Seen = {
      method: req.method ?? "",
      url: req.url ?? "",
      headers: req.headers,
      rawHeaderNames: req.rawHeaders.filter((_, i) => i % 2 === 0).map((h) => h.toLowerCase()),
    };
    seen.push(s);
    handler(req, res, s);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as AddressInfo).port;
  return {
    port,
    origin: `http://127.0.0.1:${port}`,
    seen,
    close: () =>
      new Promise<void>((r) => {
        server.closeAllConnections();
        server.close(() => r());
      }),
  };
}

export const redirect =
  (to: string, status = 302): Handler =>
  (_req, res) => {
    res.writeHead(status, { Location: to });
    res.end();
  };
