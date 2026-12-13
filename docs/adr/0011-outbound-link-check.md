# ADR 0011: Outbound link check of a registered address

- Status: Proposed in the pull request of #47; accepted with it. The owner decided the redirect
  rule (Q1 b on #47, security model trigger).
- Date: 2026-12-13
- Issue: #47
- Elaborates: ADR 0002 (request guard), ADR 0003 (registry, `run.url`), ADR 0004 rule 8 (which
  fields reach the page). First HTTP request that the server itself sends to the internet; GitHub
  goes through `gh` (ADR 0005) and stays unchanged.

## Context

The project home shows a link to the project's current version (`run: { "url": ... }`) and, as an
advice, whether that address answers. The browser cannot check this itself: `connect-src 'self'`
(ADR 0005 CSP) and CORS forbid it, and a hidden request from the page would leak the Headquarters
origin. So the server sends one read-only request. That request starts at an address the owner
wrote, but the remote site controls the answer: it can redirect anywhere (another scheme, a loop,
a device in the home network or a service on this PC), stall, or send a large body. The check must
send nothing about the owner, must not run often, and must not leak addresses into logs.

## Options

HTTP client:

| Option | For | Against |
|---|---|---|
| A. Built-in `fetch`, `redirect: "follow"` | One line. | Follows up to 20 redirects to any http(s) address; no per-hop rule; no hook on the connected address. |
| B. Built-in `fetch`, `redirect: "manual"`, hops by hand | Per-hop scheme, count and loop rules. | No hook on the address actually connected (Node's bundled undici dispatcher is not public without a dependency), so a host name that resolves to a local address cannot be refused reliably. |
| C. `node:http` / `node:https` per hop, `agent: false`, own `lookup` hook | Per-hop rules, exact headers, the resolved address is checked at connect time, no dependency. | About 150 lines of our own code to test. |
| D. A client library (got, axios) | Redirect options built in. | A runtime dependency (escalation trigger) that still needs the same rules. |

Redirect targets (owner question Q1 on #47; the owner chose b):

| Option | For | Against |
|---|---|---|
| a. Any http(s) address, at most 3 hops | Simplest. | A hijacked or expired site could make the server send a GET to the router, a NAS or a local service (blind request forgery). |
| b. Any http(s) address, at most 3 hops, but a hop that leaves the registered origin may not reach a loopback, private, link-local or other non-public address | Blocks request forgery into the PC and the home network; GitHub Pages, http to https and custom domains still work; a local dev address the owner registers still works within its own origin. | Address rules to keep correct (IPv4, IPv6, mapped addresses). |
| c. Only hops within the registered origin (same scheme, host, port) | Strictest. | An http to https upgrade or a custom domain redirect shows "did not answer" although the link works. |

## Decision

**Client C. Redirect targets b (chosen by the owner, Q1 on #47).**

1. **One module.** `src/server/run/link-check.ts` is the only file under `src/server` that sends
   outbound HTTP (a value import of `node:http` or `node:https`, or a call of `fetch`); a repo test
   enforces it. Type-only imports elsewhere stay allowed.
2. **Target.** Only the `run.url` of the registered project, read again from the registry on each
   request (ADR 0003 rule 4). The route takes a project id and nothing else; no address, header or
   option from the request reaches the check.
3. **Request.** `GET`, built from the URL's protocol, host name, port, path and query only: user
   name, password and fragment are never sent. Headers are exactly `User-Agent:
   Headquarters-link-check`, `Accept: */*` and `Connection: close` (plus `Host`); never `Cookie`,
   `Authorization`, `Referer` or a body. `agent: false` (no pooled connection, no proxy). TLS
   certificate checks stay on; `rejectUnauthorized` is never set.
4. **Response.** Only the status code and, for a redirect, the `Location` header are used; the
   body is never read (the response is destroyed at once). No header, status text or body text
   reaches the page or the log.
5. **Redirects.** 301, 302, 303, 307 and 308 are followed with `GET`, at most 3; any other status
   ends the check. Each `Location` is resolved against the current address and then:
   a. not `http:` or `https:` gives `redirect-scheme`; missing or not a valid address gives
      `bad-redirect`;
   b. an address already visited (without fragment) gives `redirect-loop`; a fourth redirect gives
      `too-many-redirects`;
   c. (Q1 b) when its origin differs from the registered origin, the connected address must be
      public: an IP literal is checked before the request; a host name is checked in the `lookup`
      hook, where every resolved address must pass (so a name cannot be re-pointed between check
      and connect). Not public: IPv4 `0/8`, `10/8`, `100.64/10`, `127/8`, `169.254/16`,
      `172.16/12`, `192.0.0/24`, `192.168/16`, `198.18/15`, `224/3` (224.0.0.0 and above); IPv6 `::/96` (`::`, `::1` and
      IPv4-compatible forms), `fc00::/7`, `fe80::/10`, `ff00::/8`, and the IPv4-mapped
      (`::ffff:0:0/96`) and NAT64 (`64:ff9b::/96`) forms of the IPv4 list. One
      `net.BlockList` holds the list. Gives `redirect-local`.
   The registered address itself is not limited (the owner wrote it; a local dev address is fine).
   A `lookup` function given to `checkLink` (tests) applies to every hop, the first one included;
   for a hop that leaves the registered origin it is wrapped by the address rule.
6. **Time.** One 5-second deadline for the whole check, all hops included; on expiry the socket is
   destroyed and the result is `timeout`.
7. **Rate limit.** At most one outbound check per project and address per 30 seconds, counted from
   the start of the check. The result, success or failure, is kept in memory for that window;
   requests during a running check share it; older entries are dropped. Nothing is written to disk.
8. **Results are codes.** The server answers `answers` or `failed` with a reason code and, for an
   HTTP error, the status number; the page builds the sentence. A connection-level failure while
   the PC has no non-internal, non-link-local network address is reported as `offline`.
9. **Log.** A failed outbound check writes one line, `Link check failed: <project id> <reason>`
   plus the status number when there is one. Never the address, host, query, IP address or an
   error message. A success and a cached answer write nothing.
10. **Route.** `GET /api/projects/:id/run/link-check`, behind the ADR 0002 guard and the
    same-origin `Sec-Fetch-Site` check, so another web page cannot make the server send requests.
11. **The address on the page.** By ADR 0004 rule 8 the run url reaches the page only in
    `GET /api/projects/:id` as `run: { kind: "url", url }`, never in the project list. Commands
    still never reach the page (#48 decides its own fields). The page builds a link only from an
    `http:` or `https:` address, opens it with `target="_blank" rel="noopener noreferrer"` and
    shows the address as text.

## Consequences

- No new dependency. The remote site sees the PC's public IP address and the generic user agent,
  at most twice a minute per project, and only while the owner opens that project's home; the same
  site sees more when the owner clicks the link.
- A site behind a login answers 401 or 403 and is shown as "did not answer (error 403)"; the link
  still works in the browser, which the sentence says.
- Rule 5c covers only redirects that leave the registered site; a registered domain that points
  its own name at a local address is still checked.
- A network that needs an HTTP proxy shows "did not answer"; accepted (advisory only).
- Option b keeps a blind GET to a public address possible through a hijacked site; that is what
  the owner's browser does on a click as well.
- The drift check compares `src/server/run/`, the run routes in `src/server/app.ts`,
  `src/shared/run-rules.ts` and the run types in `src/shared/api.ts` with this ADR.
