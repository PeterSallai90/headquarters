import { type ErrorHandler, Hono, type MiddlewareHandler, type NotFoundHandler } from "hono";
import { secureHeaders } from "hono/secure-headers";
import type { IssuesAnswer } from "../shared/api.ts";
import { PRODUCTION_CSP } from "./csp.ts";
import type { GhRunner } from "./github/gh.ts";
import { listOpenIssues } from "./github/issues.ts";
import { hostOriginGuard } from "./guard.ts";
import { toProjectAnswer, toProjectList } from "./projects.ts";
import { isProjectId, type Registry, toStatus } from "./registry.ts";

export const notFoundHandler: NotFoundHandler = (c) => c.text("Not found", 404);

export const errorHandler: ErrorHandler = (err, c) => {
  console.error(`Request failed: ${err.message}`);
  return c.text("Internal error", 500);
};

const hasControl = (s: string): boolean => [...s].some((ch) => ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127);

export function createApp(opts: {
  port: () => number;
  ui: MiddlewareHandler;
  registry: Registry;
  gh: GhRunner;
  csp?: boolean;
}): Hono {
  const app = new Hono();
  app.use("*", opts.csp ? secureHeaders({ contentSecurityPolicy: PRODUCTION_CSP }) : secureHeaders()); // first, so 403 and error responses carry the headers too
  app.use("*", hostOriginGuard(opts.port));
  // Reading the list again on each request is how a fixed file shows up on reload (no watcher).
  app.get("/api/registry", async (c) => {
    c.header("Cache-Control", "no-store");
    return c.json(toStatus(await opts.registry.reload()));
  });
  app.get("/api/projects", async (c) => {
    c.header("Cache-Control", "no-store");
    return c.json(toProjectList(await opts.registry.reload()));
  });
  app.get("/api/projects/:id", async (c) => {
    c.header("Cache-Control", "no-store");
    const id = c.req.param("id");
    if (!isProjectId(id)) return c.text("Project not found", 404);
    const answer = toProjectAnswer(await opts.registry.reload(), id);
    return answer ? c.json(answer) : c.text("Project not found", 404);
  });
  app.get("/api/projects/:id/issues", async (c) => {
    c.header("Cache-Control", "no-store");
    const id = c.req.param("id");
    if (!isProjectId(id)) return c.text("Project not found", 404);
    const label = c.req.query("label") ?? "";
    if (label.length > 50 || hasControl(label)) return c.text("Invalid label", 400);
    const state = await opts.registry.reload();
    if (!state.ok) {
      const st = toStatus(state);
      return c.json<IssuesAnswer>({ ok: false, message: st.message, problems: st.problems });
    }
    const project = state.projects.find((x) => x.id === id);
    if (!project) return c.text("Project not found", 404);
    const result = await listOpenIssues(opts.gh, project.repo, label || undefined);
    if (!result.ok) {
      const f = result.failure;
      console.warn(`GitHub read failed: ${f.code}`);
      return c.json({ ok: false, code: f.code, message: f.message }, f.status);
    }
    return c.json<IssuesAnswer>({ ok: true, issues: result.issues, hasMore: result.hasMore });
  });
  // Reads only: any other method on these routes ends in the shared 404, not in the page.
  app.all("/api/projects", notFoundHandler);
  app.all("/api/projects/*", notFoundHandler);
  app.use("*", opts.ui);
  app.notFound(notFoundHandler);
  app.onError(errorHandler);
  return app;
}
