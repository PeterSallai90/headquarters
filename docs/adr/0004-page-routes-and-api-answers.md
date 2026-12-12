# ADR 0004: Page routes and API answers

- Status: Accepted (owner approved PR #49, 2026-12-11)
  Rule 8 has a narrow exception in ADR 0007 (backup folder and folder browser).
- Date: 2026-12-11
- Issue: #37
- Elaborates: ADR 0001 (stack), ADR 0002 (request guard) and ADR 0003 (registry). It changes
  nothing in them; it fixes how pages get their own addresses and how API routes answer, so the
  screens of M1 and later (#38 to #48) follow one pattern.

## Context

Issue #37 adds the first screens with their own address: the project list at `/` and a project
home at `/projects/<id>` that must survive a direct link and a browser reload. The server so far
answers `/` (the page), `/api/registry` and built assets; every other path gets the shared plain
404. Later screens (issues, pull requests, decisions, files, run) add more pages and more API
routes, all fed from the registry and later from GitHub and project files.

## Options

Page addresses:

| Option | For | Against |
|---|---|---|
| A. A router library (react-router, wouter) | Well known, nested routes. | A runtime dependency (escalation trigger) for two or three flat routes. |
| B. Hash addresses (`/#/projects/x`) | No server change. | Not the address the requirements ask for; hash links are harder to share and test. |
| C. History API with a small in-house router; the server serves the page for an explicit list of page paths | No dependency; real addresses; unknown paths still get the shared 404. | A few lines of our own code to test. |

Server fallback for page paths: a catch-all (every unknown GET returns the page) hides real 404s
and turns typos in API or asset paths into a 200 page; an explicit list keeps them 404.

## Decision

**C, with an explicit list of page paths.**

### Pages

1. Page paths are listed in one place, `src/server/pages.ts` (`isPagePath(path)`), used by the
   production UI middleware and by the dev (Vite) handler. Today: `/` and `/projects/<segment>`,
   where the segment is 1 to 100 of `A-Z a-z 0-9 _ -` (no dot, no `%`, no further `/`). Any other
   path keeps the shared 404. A new screen adds its pattern there.
2. For a page path the server returns `index.html` and nothing else; it never looks the id up.
   Whether the project exists is the page's question (via the API).
3. The UI routes with `history.pushState` and `popstate` in `src/ui/router.tsx` (pure
   `matchRoute(pathname)`, `usePath()`, `navigate(to)`, `Link`). Links are real `<a href>`
   elements so a new tab, a copied link and a reload behave like a click.
4. `src/ui/index.html` refers to its script with a root path (`/main.tsx`), so the page also
   loads under `/projects/<id>`.

### API answers

5. API routes live under `/api/`, answer JSON and set `Cache-Control: no-store`. Read routes are
   GET only and never write (ADR 0002 rule 5); any other method (POST, PUT, PATCH, DELETE ...) on
   `/api/projects` and `/api/projects/*` gets the same plain 404 as an unknown item (rule 7);
   every route reads the registry again (ADR 0003 rule 4) so a reload shows the latest file.
6. A registry that is missing or invalid is not an HTTP error: the answer is 200 with
   `ok: false`, the one plain sentence and the same problem lines as `/api/registry`.
7. An unknown item (for example a project id that is not registered, or not even a valid id) is
   404 with a short `text/plain` body that names no path and does not echo the request.
8. Answers to the browser are built field by field by mapping functions in `src/server/`, with
   their types in `src/shared/api.ts`. A field reaches the browser only when a screen needs it.
   Local paths (project folders, the registry file) never do; run commands and run urls do not
   until a screen that starts a project needs them and its plan says so.
9. Text from the registry, other projects and GitHub is rendered as React text, never as HTML;
   external links are built only from validated values (for example `https://github.com/` plus
   a repo that passed the registry check).

## Consequences

- No new dependency; the router is small enough to test with Vitest and jsdom.
- A page path that is not on the list is a 404 from the server even if the UI could draw it;
  adding a screen means adding its pattern and a server test for it.
- An unknown id gets a 200 page from the server and then a "not found" screen from the API's 404;
  the server's 404 is kept for paths that are not pages at all.
- The drift check compares `src/server/pages.ts`, the API routes in `src/server/app.ts` and
  `src/shared/api.ts` with this ADR.
