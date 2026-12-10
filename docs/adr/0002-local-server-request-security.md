# ADR 0002: Local server request security

- Status: Proposed (accepted when the owner approves the pull request of issue #3; `docs/adr/**`
  is owner-gated)
- Date: 2026-12-10
- Issue: #3
- Elaborates: ADR 0001, section "Security". It changes nothing in it; it fixes the exact rules so
  every later route follows the same ones.

## Context

Headquarters runs an HTTP server on the owner's PC. Later it reads registered project folders and
opens branches and pull requests in other repositories (D4), so its routes will be able to change
things. A server on localhost is still reachable from any web page the owner opens in a browser:

- Cross-site requests: a foreign page can send simple GET and form POST requests to
  `http://127.0.0.1:<port>` without any CORS permission (CSRF).
- DNS rebinding: a foreign domain can resolve to `127.0.0.1`; the browser then treats our server as
  that domain (same-origin), and the request carries `Host: evil.example:<port>`.
- Framing: a foreign page can embed our page and trick clicks (clickjacking).

## Options

| Option | For | Against |
|---|---|---|
| A. Bind to `127.0.0.1` only | No network exposure. | No protection against the three browser attacks above. |
| B. A plus a request guard: `Host` allowlist, same-origin `Origin`, no state change on GET, JSON-only writes, secure response headers | Blocks DNS rebinding, CSRF and framing with a few lines of code and no dependency (Hono's built-in `secureHeaders`). | Non-browser programs of the same OS user can still call the server (true for any local app). |
| C. B plus a per-launch secret token (URL or cookie), as Jupyter does | Also blocks other local programs and other OS users. | One more moving part in every request and in the UI start flow; the PC has one user. |

## Decision

**B.** The rules, for the production server and the development server alike:

1. **Bind**: the listen address is the constant `127.0.0.1`. No environment variable, flag or
   config changes it; only the port is configurable (`HQ_PORT`).
2. **Host**: every request needs `Host` equal (case-insensitive) to `127.0.0.1:<port>` or
   `localhost:<port>`, with `<port>` the actual listening port. Anything else, including no port,
   a trailing dot or `[::1]`, gets 403.
3. **Origin**: a request without `Origin` is allowed (navigation, `curl`). A request with `Origin`
   is allowed only when it equals `http://` + the request's own `Host` (same origin). `Origin:
   null` and any other value get 403. This holds for every method.
4. **403 and errors**: plain short bodies ("Forbidden", "Not found", "Internal error"); never a
   stack trace, a file path or the rejected header value.
5. **GET and HEAD never change state.** Every route that writes (files, git, GitHub) uses POST,
   PUT, PATCH or DELETE and accepts only `Content-Type: application/json`, so HTML forms (which
   cannot send JSON) cannot trigger it.
6. **Response headers**: Hono's built-in `secureHeaders()` on every response (it sends
   `X-Frame-Options: SAMEORIGIN`, `X-Content-Type-Options: nosniff`, `Referrer-Policy:
   no-referrer` and related headers). A Content-Security-Policy is added for the production UI when
   the first screen with untrusted text arrives; Vite's development client needs inline scripts.
7. **Development server**: Vite runs in middleware mode inside the same Node server, behind the
   same guard; its HMR WebSocket uses the same server and keeps Vite's own host and origin checks
   (`server.allowedHosts` is never set to `true`). Vite's file server denies `config/local/**` and
   `data/**` besides its defaults.
8. **Static files** are served only from `dist/ui`, through `@hono/node-server`'s `serveStatic`,
   which rejects `.`/`..` segments, backslashes, double slashes and percent-encoded paths; tests
   cover traversal with raw request paths.

The guard is one pure function (`isAllowedRequest(host, origin, port)`) used as the first Hono
middleware, so it is tested without a socket.

## Consequences

- Every new route inherits the guard; a route that changes state on GET or accepts form bodies is a
  review finding.
- Option C stays open: it is reconsidered in the technical plan of the first issue that adds a
  route writing to another project, and needs the owner (security model trigger) if adopted.
- A CSP for production is a follow-up, due with the first screen that shows text from GitHub or
  another project.
- The drift check compares `src/server/guard.ts`, `src/server/app.ts` and `vite.config.ts` with
  this ADR.
