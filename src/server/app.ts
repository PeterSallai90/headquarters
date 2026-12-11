import { type ErrorHandler, Hono, type MiddlewareHandler, type NotFoundHandler } from "hono";
import { secureHeaders } from "hono/secure-headers";
import type {
  AnswerAnswer,
  DecisionIssueAnswer,
  DecisionProject,
  DecisionsAnswer,
  IssueOptionsAnswer,
  IssuesAnswer,
  NewIssueAnswer,
  PullDetailAnswer,
  PullsAnswer,
  RecentDecision,
  WaitingDecision,
} from "../shared/api.ts";
import { PRODUCTION_CSP } from "./csp.ts";
import { type Answered, answerDecision, isAnswerable, readDecisionIssue } from "./github/answer-decision.ts";
import { type Created, createIssue } from "./github/create-issue.ts";
import { readDecisions } from "./github/decisions.ts";
import { WRITE_FAILURES } from "./github/failures.ts";
import type { GhRunner } from "./github/gh.ts";
import { readIssueOptions, toOptionsAnswer } from "./github/issue-options.ts";
import { listOpenIssues } from "./github/issues.ts";
import { listPulls, readPull } from "./github/pulls.ts";
import { hostOriginGuard } from "./guard.ts";
import { toProjectAnswer, toProjectList } from "./projects.ts";
import { isProjectId, type Registry, toStatus } from "./registry.ts";
import { createConfirmationStore } from "./writes/confirmations.ts";
import { parseAnswerRequest, parseNewIssueRequest, writeRoute } from "./writes/request.ts";
import type { WriteLog } from "./writes/write-log.ts";

export const notFoundHandler: NotFoundHandler = (c) => c.text("Not found", 404);

export const errorHandler: ErrorHandler = (err, c) => {
  console.error(`Request failed: ${err.message}`);
  return c.text("Internal error", 500);
};

const ISSUE_NUMBER = /^[1-9][0-9]{0,8}$/;
const hasControl = (s: string): boolean => [...s].some((ch) => ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127);

export function createApp(opts: {
  port: () => number;
  ui: MiddlewareHandler;
  registry: Registry;
  gh: GhRunner;
  /** Where write attempts are logged. Without it the write route refuses to send anything. */
  writeLog?: WriteLog;
  /** The clock; tests only. */
  now?: () => Date;
  csp?: boolean;
}): Hono {
  const app = new Hono();
  const confirmations = createConfirmationStore<Created>();
  // Kept apart from the store of the new-issue route: an id of one can never be an id of the other.
  const answers = createConfirmationStore<Answered>();
  const writeGuard = writeRoute();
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
  app.get("/api/decisions", async (c) => {
    c.header("Cache-Control", "no-store");
    const state = await opts.registry.reload();
    if (!state.ok) {
      const st = toStatus(state);
      return c.json<DecisionsAnswer>({ ok: false, message: st.message, problems: st.problems });
    }
    const now = (opts.now ?? (() => new Date()))();
    const results = await Promise.all(state.projects.map((p) => readDecisions(opts.gh, p.repo, now)));
    const waiting: WaitingDecision[] = [];
    const recent: RecentDecision[] = [];
    const projects: DecisionProject[] = [];
    state.projects.forEach((p, i) => {
      const r = results[i];
      if (!r) return;
      if (!r.ok) {
        console.warn(`GitHub read failed: ${r.failure.code}`);
        projects.push({ id: p.id, name: p.name, ok: false, code: r.failure.code, message: r.failure.message });
        return;
      }
      const who = { projectId: p.id, projectName: p.name };
      for (const w of r.waiting) waiting.push({ ...who, ...w });
      for (const x of r.recent) recent.push({ ...who, ...x });
      projects.push({
        id: p.id,
        name: p.name,
        ok: true,
        waitingCount: r.waitingCount,
        waitingHasMore: r.waitingHasMore,
        recentCount: r.recent.length,
      });
    });
    waiting.sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0));
    recent.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
    return c.json<DecisionsAnswer>({ ok: true, waiting, recent, projects });
  });
  app.get("/api/projects/:id/pulls", async (c) => {
    c.header("Cache-Control", "no-store");
    const id = c.req.param("id");
    if (!isProjectId(id)) return c.text("Project not found", 404);
    const state = await opts.registry.reload();
    if (!state.ok) {
      const st = toStatus(state);
      return c.json({ ok: false, message: st.message, problems: st.problems });
    }
    const project = state.projects.find((x) => x.id === id);
    if (!project) return c.text("Project not found", 404);
    const result = await listPulls(opts.gh, project.repo);
    if (!result.ok) {
      const f = result.failure;
      console.warn(`GitHub read failed: ${f.code}`);
      return c.json({ ok: false, code: f.code, message: f.message }, f.status);
    }
    return c.json<PullsAnswer>({ ok: true, pulls: result.pulls, hasMore: result.hasMore });
  });
  app.get("/api/projects/:id/pulls/:number", async (c) => {
    c.header("Cache-Control", "no-store");
    const id = c.req.param("id");
    if (!isProjectId(id)) return c.text("Project not found", 404);
    const raw = c.req.param("number");
    const number = /^[1-9][0-9]{0,8}$/.test(raw) ? Number(raw) : 0;
    if (number < 1) return c.text("Invalid pull request number", 400);
    const state = await opts.registry.reload();
    if (!state.ok) {
      const st = toStatus(state);
      return c.json({ ok: false, message: st.message, problems: st.problems });
    }
    const project = state.projects.find((x) => x.id === id);
    if (!project) return c.text("Project not found", 404);
    const result = await readPull(opts.gh, project.repo, number);
    if (!result.ok) {
      if (result.notFound) return c.text("Pull request not found", 404);
      const f = result.failure;
      console.warn(`GitHub read failed: ${f.code}`);
      return c.json({ ok: false, code: f.code, message: f.message }, f.status);
    }
    return c.json<PullDetailAnswer>({ ok: true, pull: result.pull });
  });
  app.get("/api/projects/:id/issue-options", async (c) => {
    c.header("Cache-Control", "no-store");
    const id = c.req.param("id");
    if (!isProjectId(id)) return c.text("Project not found", 404);
    const state = await opts.registry.reload();
    if (!state.ok) {
      const st = toStatus(state);
      return c.json<IssueOptionsAnswer>({ ok: false, message: st.message, problems: st.problems });
    }
    const project = state.projects.find((x) => x.id === id);
    if (!project) return c.text("Project not found", 404);
    const result = await readIssueOptions(opts.gh, project.repo);
    if (!result.ok) {
      const f = result.failure;
      console.warn(`GitHub read failed: ${f.code}`);
      return c.json({ ok: false, code: f.code, message: f.message }, f.status);
    }
    return c.json<IssueOptionsAnswer>(toOptionsAnswer(project.repo, result.options));
  });
  // The one write route of #42 (ADR 0006): the Origin, JSON and size rules run before the handler.
  app.post("/api/projects/:id/issues", writeGuard[0], writeGuard[1], writeGuard[2], async (c) => {
    c.header("Cache-Control", "no-store");
    const id = c.req.param("id");
    if (!isProjectId(id)) return c.text("Project not found", 404);
    const refuse = (message: string) => c.json<NewIssueAnswer>({ ok: false, code: "invalid", message }, 400);
    let json: unknown;
    try {
      json = await c.req.json();
    } catch {
      return refuse("The request is not valid.");
    }
    const parsed = parseNewIssueRequest(json);
    if (!parsed.ok) return refuse(parsed.message);
    const state = await opts.registry.reload();
    if (!state.ok) {
      const st = toStatus(state);
      return c.json({ ok: false, message: st.message, problems: st.problems });
    }
    const project = state.projects.find((x) => x.id === id);
    if (!project) return c.text("Project not found", 404);
    if (!opts.writeLog) {
      return c.json<NewIssueAnswer>(
        { ok: false, code: "log-failed", message: WRITE_FAILURES["log-failed"].message },
        500,
      );
    }
    const reply = await createIssue(
      { run: opts.gh, log: opts.writeLog, store: confirmations, now: opts.now ?? (() => new Date()) },
      { id: project.id, repo: project.repo },
      parsed.value,
    );
    return c.json(reply.body, reply.status);
  });
  // #43: the fresh read behind the "Review" button. It only reads.
  app.get("/api/projects/:id/decisions/:n", async (c) => {
    c.header("Cache-Control", "no-store");
    const id = c.req.param("id");
    if (!isProjectId(id)) return c.text("Project not found", 404);
    const raw = c.req.param("n");
    if (!ISSUE_NUMBER.test(raw)) return c.text("Not found", 404);
    const number = Number(raw);
    const state = await opts.registry.reload();
    if (!state.ok) {
      const st = toStatus(state);
      return c.json({ ok: false, message: st.message, problems: st.problems });
    }
    const project = state.projects.find((x) => x.id === id);
    if (!project) return c.text("Project not found", 404);
    const result = await readDecisionIssue(opts.gh, project.repo, number);
    if (!result.ok) {
      const f = result.failure;
      console.warn(`GitHub read failed: ${f.code}`);
      return c.json({ ok: false, code: f.code, message: f.message }, f.status);
    }
    return c.json<DecisionIssueAnswer>({
      ok: true,
      repo: project.repo,
      number,
      url: `https://github.com/${project.repo}/issues/${number}`,
      title: result.issue?.title ?? null,
      answerable: isAnswerable(result.issue),
    });
  });
  // #43: answers a decision (one comment, then removes needs:decision). Same request rules as the other write.
  app.post("/api/projects/:id/decisions/:n/answer", writeGuard[0], writeGuard[1], writeGuard[2], async (c) => {
    c.header("Cache-Control", "no-store");
    const id = c.req.param("id");
    if (!isProjectId(id)) return c.text("Project not found", 404);
    const raw = c.req.param("n");
    if (!ISSUE_NUMBER.test(raw)) return c.text("Not found", 404);
    const number = Number(raw);
    const refuse = (message: string) =>
      c.json<AnswerAnswer>({ ok: false, code: "invalid", message, posted: false }, 400);
    let json: unknown;
    try {
      json = await c.req.json();
    } catch {
      return refuse("The request is not valid.");
    }
    const parsed = parseAnswerRequest(json);
    if (!parsed.ok) return refuse(parsed.message);
    const state = await opts.registry.reload();
    if (!state.ok) {
      const st = toStatus(state);
      return c.json({ ok: false, message: st.message, problems: st.problems });
    }
    const project = state.projects.find((x) => x.id === id);
    if (!project) return c.text("Project not found", 404);
    if (!opts.writeLog) {
      return c.json<AnswerAnswer>(
        { ok: false, code: "log-failed", message: WRITE_FAILURES["log-failed"].message, posted: false },
        500,
      );
    }
    const reply = await answerDecision(
      { run: opts.gh, log: opts.writeLog, store: answers, now: opts.now ?? (() => new Date()) },
      { id: project.id, repo: project.repo },
      number,
      parsed.value,
    );
    return c.json(reply.body, reply.status);
  });
  // Reads only: any other method on these routes ends in the shared 404, not in the page.
  app.all("/api/decisions", notFoundHandler);
  app.all("/api/projects", notFoundHandler);
  app.all("/api/projects/*", notFoundHandler);
  app.use("*", opts.ui);
  app.notFound(notFoundHandler);
  app.onError(errorHandler);
  return app;
}
