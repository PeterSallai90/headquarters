# ADR 0001: Tech stack

- Status: Accepted
- Date: 2026-12-10
- Issue: #2
- Decided by: the owner, 2026-12-10 (issue #2, decision comment), on the options in the issue's
  technical plan.

## Context

Headquarters is a local web app (D2): a Node + TypeScript server and a browser UI on the owner's
PC. It reads registered project folders, talks to GitHub and opens change pull requests in other
repositories (D4). The heaviest screens are interactive editors: the story graph (M2), the
side-by-side translation editor (M3) and AI statistics with charts (M4, D6). It is built by an AI
agent team (D5, D7, D8), so a stack the models write reliably saves review rounds and tokens.

Fixed before this ADR and confirmed here:

- TypeScript with `strict: true` (CLAUDE.md).
- The server listens on localhost only (D2, CLAUDE.md).
- Edits to a target project go to a new branch and a pull request in that project; its own
  CLAUDE.md and checks apply (CLAUDE.md, D4).

Guiding rule: few, well-known dependencies; every dependency must earn its place.

## Owner decision

On 2026-12-10 the owner accepted all recommendations of the technical plan on issue #2, in the
owner's words: "After reading the issue body, I accept all the recommendations. But if somewhere
introducing a new tool makes the workflow better, more flexible, secure, etc. then we can do it."

Principle that follows from it: a new tool or dependency may be added later when it makes the
workflow better, more flexible or more secure. Its reason goes in the issue's technical plan or in
an ADR. "Every dependency must earn its place" still applies: the reason must name what the
dependency replaces or enables, and why that is worth one more package.

## Decision

### 1. UI framework and build tool

Options:

| Option | For | Against |
|---|---|---|
| A. React 19 + Vite | Best-known UI library; largest set of ready parts (graph editors, tables, charts, test helpers); the team's models write it most reliably. | Larger bundle and more runtime code than Svelte. |
| B. Svelte 5 + Vite | Less code per screen; small compiled output. | Smaller ecosystem; Svelte 5 runes are new, so models make more mistakes; fewer test helpers. |
| C. No framework (plain TypeScript, DOM or web components) | Fewest dependencies. | The M2 and M3 editors would need hand-written state and rendering: much more code to write, test and review. |

Build tool options: Vite (dev server with hot reload, production build) or esbuild alone (one
package, but no dev server; we would hand-write what Vite gives).

**Decision: A, React + Vite.** The editors need a mature component ecosystem, and the best-known
node-graph library exists for React (see 7). Vite runs only in development and for the build; the
production server serves the built static files from `dist/ui`.

Rejected: Svelte (ecosystem and model reliability), no framework (code volume), esbuild alone (no
dev server).

### 2. Server framework

| Option | For | Against |
|---|---|---|
| A. Plain `node:http` | Zero dependencies. | Routing, JSON body limits, error mapping and static file serving written and tested by us; static serving is where path-traversal bugs live. |
| B. Hono + `@hono/node-server` | Small, well-known, TypeScript-first; both packages have no dependencies of their own; routing, body parsing, static serving and a typed client (`hono/client`) that shares API types with the UI. | Two packages; less widely known than Express or Fastify. |
| C. Fastify + `@fastify/static` | Very well-known, mature, JSON-schema validation. | About 40-50 transitive packages; plugin system larger than a single-user local tool needs. |

**Decision: B, Hono.** It removes hand-written, security-sensitive code (router, body parser,
static server) for two packages without transitive dependencies.

Rejected: plain `node:http` (more own security-sensitive code), Fastify (dependency tree size),
Express 5 (weaker TypeScript support, more transitive packages).

Not a dependency but part of the stack: git and GitHub are driven through the `git` and `gh`
CLIs with `child_process.execFile`/`spawn` and argument arrays. No Octokit, no simple-git: the
GitHub token stays inside `gh` and no package is added.

### 3. Test runner

| Option | For | Against |
|---|---|---|
| A. `node:test` only | Built in; already used (`node --test tests/ci/workflows.test.ts`) with native type stripping; mocking and coverage built in. | Node does not strip JSX, so no React component tests. |
| B. Vitest for everything | One runner; reuses the Vite config; runs TSX with jsdom. | A dependency for server and tool tests that do not need it. |
| C. `node:test` for non-UI code, Vitest + Testing Library + jsdom for UI components | Zero-dependency path for server, shared logic, tools and CI checks; component tests where needed. | Two runners (one `npm test` script runs both). |

**Decision: C.** Server, path guard, pull request flow, parsers, tools and CI checks use
`node:test`. Vitest, `@testing-library/react` and `jsdom` arrive with the app-skeleton issue, for
UI components only. End-to-end browser tests (Playwright) are not adopted now; they may be
proposed in M2 or M3 under the principle above if editor flows need them.

Rejected: `node:test` only (no component tests), Vitest for everything (extra dependency where
none is needed).

### 4. Lint tool and 5. Format tool

| Option | For | Against |
|---|---|---|
| A. ESLint (flat config) + typescript-eslint + eslint-plugin-react-hooks, Prettier for format | Best-known pair; full type-aware rules. | Four to five direct dev dependencies, large transitive tree, two configs. |
| B. Biome for lint and format | One dev dependency without transitive packages, one config, fast; Prettier-compatible formatter; React hooks rules and a floating-promise rule. | Fewer rules than typescript-eslint; type-aware rules are partial. |
| C. No linter: `tsc --noEmit` + Prettier | Minimal. | No checks for unawaited promises, hook rules or suspicious code. |

**Decision: B, Biome, for both lint and format,** plus `tsc --noEmit` with `strict: true` as the
type gate (Node's type stripping does not check types). If review later finds rules we miss,
switching to A is a config change, not a code change.

Rejected: ESLint + Prettier (five tools instead of one), no linter (too few checks).

### 6. Placement of tools/ai-stats and tools/night-guard

| Option | For | Against |
|---|---|---|
| A. Stay plain Node TypeScript scripts in `tools/`, `node:` imports only | Hooks never depend on `npm install` or a build; the night guard works even when the app is broken. | The app reuses their code across a folder boundary. |
| B. Move into the app (`src/`) | One code base. | A broken dependency or build breaks session start and the night guard. |
| C. Separate npm workspace packages | Clean boundaries. | Workspace tooling for two single-file scripts is overhead. |

**Decision: A.** Rules:

- Files in `tools/` import only `node:` modules; a test checks this.
- The app's AI statistics read the ledger (`data/ai-usage.json`) and may import exported types and
  pure functions from `tools/ai-stats/collect.ts`. The server also imports `tools/channel/store.ts`; which files may be
  imported, and how the build includes them, is in [ADR 0021](0021-reading-the-channel-store.md).
- Hooks in `.claude/settings.json`: no change.
- Tests: `tests/tools/*.test.ts` with `node:test`. `tsconfig` and Biome include `tools/`, so
  typecheck and lint cover them.

Rejected: moving into the app (hooks would depend on the app's health), workspaces (overhead).

### 7. Graph view (M2) and chart (M4) libraries: open

- Charts do not constrain the UI choice: the usual candidates (Apache ECharts, Chart.js, uPlot,
  Recharts) work with React. Open.
- The graph view constrains it only slightly: React Flow (xyflow), the best-known node-graph
  editor, exists for React and Svelte; Cytoscape.js is framework-agnostic. With React no
  candidate is excluded. Open, with the condition "React binding or framework-agnostic"; layout
  helpers (dagre, elkjs) are decided with it.
- When: the graph library in the technical plan of the first M2 issue, the chart library in the
  technical plan of the first M4 issue, in both cases before any code of that milestone. The
  milestones have no due dates yet; when they get one, that date is the latest decision date.

### 8. Node version

The issue and CLAUDE.md name Node 24; the owner's PC runs Node v26.14.0. Release lines, from the
Node.js release schedule (github.com/nodejs/Release, `schedule.json`, checked on 2026-12-10):

| Line | Active LTS from | Maintenance from | End of life |
|---|---|---|---|
| Node 24 | 2025-10-28 | 2026-10-20 | 2028-04-30 |
| Node 26 | 2026-10-28 | 2027-10-20 | 2029-04-30 |

| Option | For | Against |
|---|---|---|
| A. Keep 24 (`engines` `>=24`, `.nvmrc` 24), CI on 24 and 26 | Matches CLAUDE.md; no follow-up. | Maintenance-only line; tests run on a version the owner does not use. |
| B. Move to 26 (`engines` `>=26`, `.nvmrc` 26), CI on 26 | Active LTS, supported one year longer; same version locally, in hooks and in CI. | CLAUDE.md changes through a follow-up issue. |
| C. No pin ("current LTS") | Nothing to maintain. | Silent version jumps; not reproducible. |

**Decision: B, Node 26.** The pinned major is 26: `package.json` gets `"engines": { "node":
">=26" }`, `.nvmrc` contains `26`, and CI runs on Node 26 (the same major as the owner's PC, so
the tests run on what is used). Type stripping works without flags. CLAUDE.md still says
"Node 24"; it is changed only by follow-up issue #9, not in this pull request.

Rejected: keeping 24 (maintenance-only, not what is used), no pin (not reproducible).

### 9. Pinned versions and update policy

Package manager: **npm** (ships with Node). Rejected: pnpm (stricter and faster, but one more tool
to install and pin).

Pinning: **both** exact versions in `package.json` (`save-exact=true` in `.npmrc`) **and** a
committed `package-lock.json`; CI installs with `npm ci`. GitHub Actions are pinned to commit SHAs.

Update options: (a) Dependabot version-update pull requests, (b) a monthly update issue done by
the team with GitHub security alerts on, (c) Renovate.

**Decision: (b).** Dependabot pull requests come from `dependabot[bot]`, outside the trusted
authors in CLAUDE.md, and enabling it is a repository setting (owner only); Renovate has the same
issues.

- Who and how often: the orchestrator opens one "Dependency update" issue per month; the developer
  runs `npm outdated`, takes minor and patch updates together in one pull request and each major
  update in its own.
- Checks that must pass: `tsc --noEmit`, Biome, all tests (`node:test` and Vitest), the UI build
  and `npm audit --audit-level=high`; the code-reviewer approves as for any pull request.
- Security fixes: a high or critical advisory (GitHub alert or `npm audit`) gets its own issue at
  once and does not wait for the monthly cycle.
- Supply chain: a new release is adopted no sooner than 7 days after publication, except security
  fixes. A new dependency needs a reason in the issue's technical plan or an ADR.

## Dependencies

None are installed by this ADR; they arrive with the issues that need them. Each line says why it
earns its place.

Runtime (4):

| Package | Why it earns its place |
|---|---|
| `react` | UI library for the interactive editors; widest component ecosystem. |
| `react-dom` | Renders React in the browser; required by `react`. |
| `hono` | Router, body parsing, static serving and typed client: replaces hand-written security-sensitive server code; no dependencies of its own. |
| `@hono/node-server` | Runs Hono on Node's HTTP server; no dependencies of its own. |

Development (10):

| Package | Why it earns its place |
|---|---|
| `typescript` | `tsc --noEmit` is the strict type gate; Node's type stripping does not check types. |
| `@types/node` | Types for `node:` modules used by server, tools and tests. |
| `@types/react` | Types for React under strict mode. |
| `@types/react-dom` | Types for `react-dom` under strict mode. |
| `vite` | Dev server with hot reload and the production UI build. |
| `@vitejs/plugin-react` | JSX transform and React refresh for Vite. |
| `@biomejs/biome` | Lint and format in one tool instead of five. |
| `vitest` | Runs TSX component tests, which `node:test` cannot. |
| `@testing-library/react` | Tests components through what the user sees, not internals. |
| `jsdom` | Browser DOM for component tests under Vitest. |

Not used: `tsx`/`ts-node` (Node runs TypeScript itself), Octokit and simple-git (`gh` and `git`
CLIs instead), Express, Fastify, ESLint, Prettier.

## Security

- The server binds to `127.0.0.1` only; the Vite dev server binds to localhost too. Requests with a
  `Host` header other than `localhost` or `127.0.0.1` with the app's port, or with a foreign
  `Origin`, are rejected (DNS rebinding and cross-site requests).
- TypeScript `strict: true`. Node type stripping needs erasable syntax only: `erasableSyntaxOnly`,
  `verbatimModuleSyntax` and `.ts` import extensions; no enums, namespaces or parameter
  properties.
- Every file access is resolved (real path) and checked to lie inside a registered project root;
  static UI files are served only from `dist/ui`.
- Commands run with `execFile`/`spawn` and argument arrays, never `shell: true` or a string built
  from input.
- Only `gh` holds the GitHub token; Headquarters never reads, logs or stores it.
- Untrusted text from GitHub and other projects is rendered as text (React escapes by default;
  `dangerouslySetInnerHTML` is forbidden and a Biome rule enforces it); Markdown rendering, if
  added later, is sanitized.

## Consequences

- Every later issue builds on this stack; changing a point needs a new ADR that supersedes this
  one.
- New tools may be added under the owner's principle above, each with its reason in a technical
  plan or an ADR.
- Two test runners: one `npm test` script runs both.
- TypeScript is limited to erasable syntax (enforced by `tsc`).
- Biome may lack a rule we want later; the fallback is ESLint + Prettier (option A of 4/5).
- `tools/` stays dependency-free, so hooks keep working when the app is broken.
- Node 26 was ahead of CLAUDE.md until follow-up issue #9 was merged (done, #13).

## Follow-up issues

- #9 (done, #13): change CLAUDE.md "Tech" from "Node 24" to "Node 26" and drop "(M0, not written yet)" from
  the ADR reference. Until then the paragraph still reads correctly ("the rest of the stack is
  decided in docs/adr/0001-tech-stack.md"), apart from the Node major, which this ADR settles.
- App skeleton issue: `package.json` (`engines`, scripts), `.nvmrc`, `.npmrc`, `tsconfig`, Biome
  config, Vite config and the dependencies above.
- First M2 issue: graph library. First M4 issue: chart library.
