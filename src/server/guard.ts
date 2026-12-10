import type { MiddlewareHandler } from "hono";

/**
 * Host and Origin rule (ADR 0002). The Host must be 127.0.0.1 or localhost on the real port (stops DNS
 * rebinding). No Origin is fine; an Origin must be exactly http:// plus the Host of the same request.
 */
export function isAllowedRequest(host: string | undefined, origin: string | undefined, port: number): boolean {
  if (host === undefined) return false;
  const h = host.toLowerCase();
  if (h !== `127.0.0.1:${port}` && h !== `localhost:${port}`) return false;
  if (origin === undefined) return true;
  return origin === `http://${h}`;
}

export function hostOriginGuard(getPort: () => number): MiddlewareHandler {
  return async (c, next) => {
    if (!isAllowedRequest(c.req.header("host"), c.req.header("origin"), getPort())) {
      return c.text("Forbidden", 403);
    }
    await next();
  };
}
