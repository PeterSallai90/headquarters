// #47 / ADR 0011: the one read-only request the server sends to the internet. The only file under
// src/server that imports node:http or node:https. It never rejects and never reads a response body.
import http from "node:http";
import https from "node:https";
import net from "node:net";
import type { LinkCheck, LinkFailure } from "../../shared/api.ts";
import { webAddress } from "../../shared/run-rules.ts";
import { guardedLookup, hasNetwork, isPublicAddress } from "./address-rules.ts";

export interface LinkCheckDeps {
  /** One deadline for the whole check, all redirects included. Default 5000. */
  timeoutMs?: number;
  /** Name lookup; tests map names to 127.0.0.1. It is used for every hop, the first one included. */
  lookup?: net.LookupFunction;
  /** Which resolved addresses a redirect that leaves the registered site may reach. */
  isPublic?: (ip: string) => boolean;
  /** True when the PC has a network address; a connection failure without one is "offline". */
  hasNetwork?: () => boolean;
}

const MAX_REDIRECTS = 3;
const FOLLOWED = new Set([301, 302, 303, 307, 308]);

class Failure extends Error {
  readonly reason: LinkFailure;
  readonly status: number | null;
  constructor(reason: LinkFailure, status: number | null = null) {
    super(reason);
    this.reason = reason;
    this.status = status;
  }
}

const withoutFragment = (u: URL): string => {
  const c = new URL(u.href);
  c.hash = "";
  return c.href;
};
const bareHost = (u: URL): string => (u.hostname.startsWith("[") ? u.hostname.slice(1, -1) : u.hostname);

function codeOf(err: unknown): string {
  const e = err as { code?: unknown; errors?: { code?: unknown }[] } | null;
  const code = e?.code ?? e?.errors?.[0]?.code;
  return typeof code === "string" ? code : "";
}

function reasonOf(code: string): LinkFailure {
  if (code === "ENOTFOUND" || code === "EAI_AGAIN") return "host-not-found";
  if (code === "ECONNREFUSED") return "refused";
  if (code === "HQ_NOT_PUBLIC") return "redirect-local";
  if (/^(CERT_|ERR_TLS_|ERR_SSL_|UNABLE_TO_)/.test(code)) return "certificate";
  if (code === "DEPTH_ZERO_SELF_SIGNED_CERT" || code === "SELF_SIGNED_CERT_IN_CHAIN") return "certificate";
  return "network";
}

type Hop = { status: number; location: string | undefined };

/** Check one address. Never rejects. */
export async function checkLink(url: string, deps: LinkCheckDeps = {}): Promise<LinkCheck> {
  const isPublic = deps.isPublic ?? isPublicAddress;
  const online = deps.hasNetwork ?? hasNetwork;
  let timedOut = false;
  const now: { req: http.ClientRequest | null } = { req: null }; // the request of the hop in progress
  let timer: NodeJS.Timeout | undefined;

  function hop(target: URL, restricted: boolean): Promise<Hop> {
    return new Promise<Hop>((resolve, reject) => {
      if (timedOut) return reject(new Failure("timeout"));
      const host = bareHost(target);
      // An IP address skips the lookup hook, so it is checked here.
      if (restricted && net.isIP(host) !== 0 && !isPublic(host)) return reject(new Failure("redirect-local"));
      const lookup = restricted ? guardedLookup(isPublic, deps.lookup) : deps.lookup;
      const tls = target.protocol === "https:";
      // Built from protocol, host, port, path and query only: no user name, password or fragment.
      const req = (tls ? https : http).request(
        {
          hostname: host,
          port: target.port === "" ? (tls ? 443 : 80) : Number(target.port),
          path: `${target.pathname}${target.search}`,
          method: "GET",
          headers: { "User-Agent": "Headquarters-link-check", Accept: "*/*", Connection: "close" },
          agent: false,
          ...(lookup ? { lookup } : {}),
        },
        (res) => {
          const location = res.headers.location;
          const status = res.statusCode ?? 0;
          res.destroy(); // the body is never read
          resolve({ status, location: typeof location === "string" ? location : undefined });
        },
      );
      now.req = req;
      req.on("error", reject);
      req.end();
    });
  }

  async function run(): Promise<LinkCheck> {
    const start = new URL(url);
    if (webAddress(start.href) === null) throw new Failure("network");
    const visited = new Set([withoutFragment(start)]);
    let current = start;
    for (let redirects = 0; ; ) {
      const { status, location } = await hop(current, current.origin !== start.origin);
      if (!FOLLOWED.has(status)) {
        return status >= 400 ? { state: "failed", reason: "http-error", status } : { state: "answers" };
      }
      if (location === undefined) throw new Failure("bad-redirect");
      let next: URL;
      try {
        next = new URL(location, current);
      } catch {
        throw new Failure("bad-redirect");
      }
      if (webAddress(next.href) === null) throw new Failure("redirect-scheme");
      if (visited.has(withoutFragment(next))) throw new Failure("redirect-loop");
      if (redirects === MAX_REDIRECTS) throw new Failure("too-many-redirects");
      redirects += 1;
      visited.add(withoutFragment(next));
      current = next;
    }
  }

  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      timedOut = true;
      now.req?.destroy();
      reject(new Failure("timeout"));
    }, deps.timeoutMs ?? 5000);
  });
  try {
    return await Promise.race([run(), deadline]);
  } catch (err) {
    let reason: LinkFailure;
    let status: number | null = null;
    if (timedOut) reason = "timeout";
    else if (err instanceof Failure) {
      reason = err.reason;
      status = err.status;
    } else reason = reasonOf(codeOf(err));
    if ((reason === "host-not-found" || reason === "refused" || reason === "network") && !online()) {
      reason = "offline";
    }
    return { state: "failed", reason, status };
  } finally {
    clearTimeout(timer);
    now.req?.destroy();
  }
}
