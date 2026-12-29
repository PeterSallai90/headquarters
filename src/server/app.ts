import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { type Context, type ErrorHandler, Hono, type MiddlewareHandler, type NotFoundHandler } from "hono";
import { secureHeaders } from "hono/secure-headers";
import type {
  AddAnswer,
  AnswerAnswer,
  AutoBackupAnswer,
  DecisionIssueAnswer,
  DecisionProject,
  DecisionsAnswer,
  EditorCode,
  EditorDialogAnswer,
  EpicSearchAnswer,
  EpicsPart,
  FilesAnswer,
  FolderDialogAnswer,
  FolderScanAnswer,
  FoldersAnswer,
  IssueOptionsAnswer,
  IssuesAnswer,
  LinkCheckAnswer,
  MessageTextAnswer,
  MessageThreadAnswer,
  MessageThreadsAnswer,
  NewIssueAnswer,
  OpenAnswer,
  OpenCode,
  ProjectsFolderAnswer,
  ProjectVersionAnswer,
  PullDetailAnswer,
  PullsAnswer,
  RecentDecision,
  RunAnswer,
  SaveAutoBackupAnswer,
  SaveEditorAnswer,
  SaveFolderAnswer,
  SaveProjectsFolderAnswer,
  ScanAnswer,
  SettingsAnswer,
  StartRunAnswer,
  WaitingDecision,
} from "../shared/api.ts";
import { isAutoFrequency, isAutoKeep } from "../shared/backup-rules.ts";
import { MAX_OPEN_PATH } from "../shared/open-rules.ts";
import { checkBackupFolder, folderContext, parseBrowsePath, parseFolderInput } from "./backup/folder-check.ts";
import type { BackupService } from "./backup/service.ts";
import { ROOT, SETTINGS_FILE } from "./config.ts";
import { PRODUCTION_CSP } from "./csp.ts";
import { checkProjectsFolder, resolveProjectsFolder } from "./discover/projects-folder.ts";
import type { DiscoverService } from "./discover/service.ts";
import { createEditorLauncher, type EditorLauncher } from "./editor-launcher.ts";
import { checkEditorProgram, type EditorContext } from "./editor-program.ts";
import { createFolderDialog, type FolderDialog } from "./folder-dialog.ts";
import { listDrives, listFolders, parentOf } from "./folders.ts";
import { type Answered, answerDecision, isAnswerable, readDecisionIssue } from "./github/answer-decision.ts";
import { readBoards, toBoardsPart } from "./github/boards.ts";
import { type Created, createIssue } from "./github/create-issue.ts";
import { readDecisions } from "./github/decisions.ts";
import { readEpics, searchEpics } from "./github/epics.ts";
import { WRITE_FAILURES } from "./github/failures.ts";
import type { GhRunner } from "./github/gh.ts";
import { readIssueOptions, toOptionsAnswer } from "./github/issue-options.ts";
import { listOpenIssues } from "./github/issues.ts";
import { listPulls, readPull } from "./github/pulls.ts";
import { hostOriginGuard } from "./guard.ts";
import type { MessagesService } from "./messages/service.ts";
import { MESSAGE_ID } from "./messages/store-read.ts";
import { parseThreadCursor } from "./messages/threads.ts";
import { openInEditor } from "./open-editor.ts";
import { openProjectItem } from "./open-item.ts";
import { createLauncher, type Launcher } from "./open-launcher.ts";
import { listProjectFolder } from "./project-files.ts";
import { isInside } from "./project-path.ts";
import { toProjectAnswer, toProjectList } from "./projects.ts";
import { isProjectId, type Registry, toStatus } from "./registry.ts";
import { MARKERS, type RestoreService } from "./restore/service.ts";
import { createLinkChecker, type LinkChecker } from "./run/link-cache.ts";
import { checkLink } from "./run/link-check.ts";
import { createRunManager, type RunManager } from "./run/manager.ts";
import { projectRunStatus, startProjectRun, stopProjectRun } from "./run/project-run.ts";
import { createSettingsStore, type Settings, type SettingsStore } from "./settings.ts";
import { createVersionService } from "./version/service.ts";
import { readVersion } from "./version.ts";
import { createConfirmationStore } from "./writes/confirmations.ts";
import { parseAnswerRequest, parseNewIssueRequest, writeRoute } from "./writes/request.ts";
import type { WriteLog } from "./writes/write-log.ts";

export const notFoundHandler: NotFoundHandler = (c) => c.text("Not found", 404);

export const errorHandler: ErrorHandler = (err, c) => {
  console.error(`Request failed: ${err.message}`);
  return c.text("Internal error", 500);
};

const realpath = promisify(fs.realpath.native);
const ISSUE_NUMBER = /^[1-9][0-9]{0,8}$/;
const hasControl = (s: string): boolean => [...s].some((ch) => ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127);

export function createApp(opts: {
  port: () => number;
  ui: MiddlewareHandler;
  registry: Registry;
  gh: GhRunner;
  /** Where write attempts are logged. Without it the write route refuses to send anything. */
  writeLog?: WriteLog;
  /** The settings file; the default is config/local/settings.json. */
  settings?: SettingsStore;
  /** Folder browser reads; tests only. */
  folders?: { listDrives: typeof listDrives; listFolders: typeof listFolders };
  /** The native folder window; tests pass a fake. */
  folderDialog?: FolderDialog;
  /** Starts the default app for an item of a project (#46); tests pass a fake. */
  launcher?: Launcher;
  /** Starts the owner's editor with one file (#92); tests pass a fake. */
  editorLauncher?: EditorLauncher;
  /** Checks the address of a project's Run link (#47, ADR 0011); tests pass a fake. */
  linkChecker?: LinkChecker;
  /** Starts and stops the commands of command projects (#48, ADR 0012); tests pass one with fake processes. */
  runs?: RunManager;
  /** The backup service (#63). Without it the backup routes answer 404. */
  backup?: BackupService;
  /** The restore service (#67). Without it the restore routes answer 404. */
  restore?: RestoreService;
  /** The project scan (#96, ADR 0013). Without it the discover routes answer 404. */
  discover?: DiscoverService;
  /** The channel messages of this PC, read only (#121, ADR 0021). Without it the message routes answer 404. */
  messages?: MessagesService;
  /** The automatic backup scheduler (#68): poked after the automatic backup settings were saved. */
  scheduler?: { poke(): unknown };
  /** True while a backup or a restore runs; the default asks the two services. */
  isRunActive?: () => boolean;
  /** The clock; tests only. */
  now?: () => Date;
  /** The wait before the board is checked again after an unclear add (#64); tests only. */
  sleep?: (ms: number) => Promise<void>;
  /** The version shown in the footer (#98); the default is read from package.json once at start. */
  version?: string;
  csp?: boolean;
}): Hono {
  const app = new Hono();
  const confirmations = createConfirmationStore<Created>();
  // Kept apart from the store of the new-issue route: an id of one can never be an id of the other.
  const answers = createConfirmationStore<Answered>();
  const writeGuard = writeRoute();
  const settings = opts.settings ?? createSettingsStore(SETTINGS_FILE);
  const folders = opts.folders ?? { listDrives, listFolders };
  const folderDialog = opts.folderDialog ?? createFolderDialog();
  const launcher = opts.launcher ?? createLauncher();
  const editorLauncher = opts.editorLauncher ?? createEditorLauncher();
  const linkChecker =
    opts.linkChecker ?? createLinkChecker({ check: (url) => checkLink(url), now: Date.now, log: console.warn });
  const runs = opts.runs ?? createRunManager();
  const backup = opts.backup;
  const restore = opts.restore;
  const isRunActive = opts.isRunActive ?? (() => (backup?.isRunActive() ?? false) || (restore?.isActive() ?? false));
  app.use("*", opts.csp ? secureHeaders({ contentSecurityPolicy: PRODUCTION_CSP }) : secureHeaders()); // first, so 403 and error responses carry the headers too
  app.use("*", hostOriginGuard(opts.port));
  // Reading the list again on each request is how a fixed file shows up on reload (no watcher).
  const version = opts.version ?? readVersion(ROOT);
  app.get("/api/version", (c) => c.json({ version }));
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
    // The boards are an extra: only the repository read decides the status of the answer.
    const [result, boards, epics] = await Promise.all([
      readIssueOptions(opts.gh, project.repo),
      readBoards(opts.gh, project.repo),
      readEpics(opts.gh, project.repo),
    ]);
    if (!result.ok) {
      const f = result.failure;
      console.warn(`GitHub read failed: ${f.code}`);
      return c.json({ ok: false, code: f.code, message: f.message }, f.status);
    }
    if (!boards.ok) console.warn(`GitHub read failed: boards ${boards.failure.code}`);
    if (!epics.ok) console.warn(`GitHub read failed: epics ${epics.failure.code}`);
    const epicsPart: EpicsPart = epics.ok
      ? { state: "ok", epics: epics.epics, more: epics.more }
      : { state: "unavailable", code: epics.failure.code, message: epics.failure.message };
    return c.json<IssueOptionsAnswer>(toOptionsAnswer(project.repo, result.options, toBoardsPart(boards), epicsPart));
  });
  // Read only (#66): open type:epic issues of the registered repository whose title matches the text.
  app.get("/api/projects/:id/epics", async (c) => {
    c.header("Cache-Control", "no-store");
    const id = c.req.param("id");
    if (!isProjectId(id)) return c.text("Project not found", 404);
    const q = (c.req.query("q") ?? "").trim();
    if (q.length < 1 || q.length > 100 || hasControl(q)) {
      return c.json<EpicSearchAnswer>(
        { ok: false, code: "invalid", message: "Type 1 to 100 characters, without control characters." },
        400,
      );
    }
    const state = await opts.registry.reload();
    if (!state.ok) return c.text("Project not found", 404);
    const project = state.projects.find((x) => x.id === id);
    if (!project) return c.text("Project not found", 404);
    const found = await searchEpics(opts.gh, project.repo, q);
    if (!found.ok) {
      const f = found.failure;
      console.warn(`GitHub read failed: epic search ${f.code}`);
      return c.json<EpicSearchAnswer>({ ok: false, code: f.code, message: f.message }, f.status);
    }
    return c.json<EpicSearchAnswer>({ ok: true, epics: found.epics, more: found.more });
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
      {
        run: opts.gh,
        log: opts.writeLog,
        store: confirmations,
        now: opts.now ?? (() => new Date()),
        sleep: opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms))),
      },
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
  // #71: the backup folder setting (ADR 0007). A GET never changes anything, so it has no write probe.
  // A website in the browser must not make this server touch the file system (UNC and drive probing).
  const sameSiteOnly: MiddlewareHandler = async (c, next) => {
    if (c.req.header("sec-fetch-site")?.toLowerCase() === "cross-site") return c.text("Forbidden", 403);
    await next();
  };
  // #121 (ADR 0021): the Messages page reads the channel store. GET only; no part of a request reaches a path.
  const messages = opts.messages;
  if (messages) {
    const THREAD_ID = /^[A-Za-z0-9_-]{1,100}$/;
    const invalid = (c: Context) => c.text("The request is not valid.", 400);
    app.get("/api/messages", sameSiteOnly, async (c) => {
      c.header("Cache-Control", "no-store");
      const raw = c.req.query("before");
      const before = raw === undefined ? null : parseThreadCursor(raw);
      if (raw !== undefined && before === null) return invalid(c);
      return c.json<MessageThreadsAnswer>(await messages.threads(before));
    });
    app.get("/api/messages/:thread", sameSiteOnly, async (c) => {
      c.header("Cache-Control", "no-store");
      const id = c.req.param("thread");
      if (!THREAD_ID.test(id)) return c.text("Not found", 404);
      const before = c.req.query("before") ?? null;
      if (before !== null && !MESSAGE_ID.test(before)) return invalid(c);
      const answer = await messages.thread(id, before);
      return answer ? c.json<MessageThreadAnswer>(answer) : c.text("Not found", 404);
    });
    app.get("/api/messages/:thread/text", sameSiteOnly, async (c) => {
      c.header("Cache-Control", "no-store");
      const id = c.req.param("thread");
      const message = c.req.query("message") ?? "";
      if (!THREAD_ID.test(id) || !MESSAGE_ID.test(message)) return c.text("Not found", 404);
      const answer = await messages.text(id, message);
      return answer ? c.json<MessageTextAnswer>(answer) : c.text("Not found", 404);
    });
  }
  app.all("/api/messages", notFoundHandler);
  app.all("/api/messages/*", notFoundHandler);
  /** The automatic backup part of GET /api/settings and of the save answer; the folder rules are the manual folder's. */
  async function autoBackupAnswer(
    stored: Settings,
    state: Awaited<ReturnType<Registry["reload"]>>,
  ): Promise<{ answer: AutoBackupAnswer; notice: string | null }> {
    const a = stored.autoBackup;
    let problem: string | null = null;
    let warnings: string[] = [];
    let notice: string | null = null;
    let shown = a.folder;
    if (a.folder !== null) {
      const r = await checkBackupFolder(a.folder, folderContext("auto", stored, state, ROOT), { probeWrite: false });
      if (r.ok) warnings = r.warnings;
      else if (r.code === "inside-project" || r.code === "contains-project") {
        problem = r.message;
        shown = null;
      } else if (r.code === "registry-invalid") notice = r.message;
      else if (r.code === "not-found" || r.code === "not-a-folder")
        problem = "The automatic backup folder cannot be reached.";
      else problem = r.message;
    }
    return {
      answer: { enabled: a.enabled, frequency: a.frequency, folder: shown, keep: a.keep, problem, warnings },
      notice,
    };
  }
  /** The projects folder as Settings shows it; the default is the folder that holds Headquarters' own folder. */
  async function projectsFolderAnswer(): Promise<ProjectsFolderAnswer> {
    if (opts.discover) return opts.discover.projectsFolder();
    const f = await resolveProjectsFolder(settings, path.dirname(ROOT));
    return { path: f.path, isDefault: f.isDefault, found: f.found };
  }
  app.get("/api/settings", sameSiteOnly, async (c) => {
    c.header("Cache-Control", "no-store");
    const stored = await settings.read();
    const state = await opts.registry.reload();
    let problem: string | null = null;
    let warnings: string[] = [];
    let notice = stored.notice;
    let shown = stored.backupFolder;
    if (stored.backupFolder !== null) {
      const r = await checkBackupFolder(stored.backupFolder, folderContext("manual", stored, state, ROOT), {
        probeWrite: false,
      });
      if (r.ok) warnings = r.warnings;
      else if (r.code === "inside-project" || r.code === "contains-project") {
        problem = r.message;
        shown = null;
      } else if (r.code === "registry-invalid") notice ??= r.message;
      else if (r.code === "not-found" || r.code === "not-a-folder") problem = "The backup folder cannot be reached.";
      else problem = r.message;
    }
    const auto = await autoBackupAnswer(stored, state);
    notice ??= auto.notice;
    return c.json<SettingsAnswer>({
      projectsFolder: await projectsFolderAnswer(),
      backupFolder: shown,
      problem,
      warnings,
      notice,
      folderDialog: folderDialog.supported,
      autoBackup: auto.answer,
      editor: stored.editor,
    });
  });
  // #73: the native folder window. Same-origin JSON POST only; nothing from the request reaches the command.
  const sameOriginOnly: MiddlewareHandler = async (c, next) => {
    const site = c.req.header("sec-fetch-site");
    if (site !== undefined && site.toLowerCase() !== "same-origin") return c.text("Forbidden", 403);
    await next();
  };
  app.post("/api/settings/folder-dialog", writeGuard[0], writeGuard[1], writeGuard[2], sameOriginOnly, async (c) => {
    c.header("Cache-Control", "no-store");
    const fail = (
      code: Exclude<FolderDialogAnswer, { ok: true }>["code"],
      message: string,
      status: 400 | 409 | 500 | 501 | 504,
    ) => c.json<FolderDialogAnswer>({ ok: false, code, message }, status);
    let json: unknown;
    try {
      json = await c.req.json();
    } catch {
      return fail("invalid", "The request is not valid.", 400);
    }
    if (typeof json !== "object" || json === null || Array.isArray(json) || Object.keys(json).length !== 0) {
      return fail("invalid", "The request is not valid.", 400);
    }
    if (!folderDialog.supported) {
      return fail("not-supported", "The Windows folder window is only available on Windows.", 501);
    }
    const outcome = await folderDialog.open();
    console.log(`Folder window: ${outcome.kind}`);
    switch (outcome.kind) {
      case "cancelled":
        return c.json<FolderDialogAnswer>({ ok: true, folder: null });
      case "busy":
        return fail(
          "busy",
          "A folder window is already open on this PC. Choose a folder there or close it first.",
          409,
        );
      case "timeout":
        return fail("timeout", "The folder window was closed after 5 minutes without a choice.", 504);
      case "failed":
        return fail(
          "failed",
          "The Windows folder window could not be opened. Type the path or use Choose folder.",
          500,
        );
      case "chosen":
        if (outcome.path.length > 1024) {
          return fail("path-refused", "That folder path is too long for Headquarters (over 1,024 characters).", 400);
        }
        if (parseFolderInput(outcome.path) === null) {
          return fail("path-refused", "That folder cannot be used. Type its path or use Choose folder.", 400);
        }
        return c.json<FolderDialogAnswer>({ ok: true, folder: outcome.path });
    }
  });
  // #92 (ADR 0010 rule 2): the folders an editor program must not be in, as typed and as resolved.
  async function editorContext(): Promise<EditorContext> {
    const stored = await settings.read();
    const state = await opts.registry.reload();
    const folders = [ROOT, stored.backupFolder, stored.autoBackup.folder].filter((f): f is string => f !== null);
    if (state.ok) for (const p of state.projects) folders.push(p.folder);
    const real = await Promise.all(folders.map((f) => realpath(f).catch(() => null)));
    return { forbiddenFolders: [...folders, ...real.filter((f): f is string => f !== null)] };
  }
  const exactBody = (json: unknown, key: string): unknown => {
    if (typeof json !== "object" || json === null || Array.isArray(json)) return undefined;
    const keys = Object.keys(json);
    return keys.length === 1 && keys[0] === key ? (json as Record<string, unknown>)[key] : undefined;
  };
  app.post("/api/settings/editor", writeGuard[0], writeGuard[1], writeGuard[2], sameOriginOnly, async (c) => {
    c.header("Cache-Control", "no-store");
    const refuse = (code: EditorCode, message: string, status: 400 | 500) =>
      c.json<SaveEditorAnswer>({ ok: false, code, message }, status);
    let json: unknown;
    try {
      json = await c.req.json();
    } catch {
      return refuse("invalid", "The request is not valid.", 400);
    }
    const text = exactBody(json, "path");
    if (typeof text !== "string") return refuse("invalid", "The request is not valid.", 400);
    const r = await checkEditorProgram(text, await editorContext());
    if (!r.ok) return refuse(r.code, r.message, r.code === "failed" ? 500 : 400);
    try {
      await settings.setEditor(r.real);
    } catch {
      console.error("Saving the settings failed");
      return refuse("failed", "The editor could not be saved.", 500);
    }
    return c.json<SaveEditorAnswer>({ ok: true, editor: r.real });
  });
  app.post("/api/settings/editor-dialog", writeGuard[0], writeGuard[1], writeGuard[2], sameOriginOnly, async (c) => {
    c.header("Cache-Control", "no-store");
    const fail = (
      code: Exclude<EditorDialogAnswer, { ok: true }>["code"],
      message: string,
      status: 400 | 409 | 500 | 501 | 504,
    ) => c.json<EditorDialogAnswer>({ ok: false, code, message }, status);
    let json: unknown;
    try {
      json = await c.req.json();
    } catch {
      return fail("invalid", "The request is not valid.", 400);
    }
    if (typeof json !== "object" || json === null || Array.isArray(json) || Object.keys(json).length !== 0) {
      return fail("invalid", "The request is not valid.", 400);
    }
    if (!folderDialog.supported) {
      return fail("not-supported", "The Windows file window is only available on Windows.", 501);
    }
    const outcome = await folderDialog.open("program");
    console.log(`Editor window: ${outcome.kind}`);
    switch (outcome.kind) {
      case "cancelled":
        return c.json<EditorDialogAnswer>({ ok: true, path: null });
      case "busy":
        return fail("busy", "A file window is already open on this PC. Choose a file there or close it first.", 409);
      case "timeout":
        return fail("timeout", "The file window was closed after 5 minutes without a choice.", 504);
      case "failed":
        return fail("failed", "The Windows file window could not be opened. Type the path instead.", 500);
      case "chosen":
        if (outcome.path.length > 1024) {
          return fail("path-refused", "That path is too long for Headquarters (over 1,024 characters).", 400);
        }
        return c.json<EditorDialogAnswer>({ ok: true, path: outcome.path });
    }
  });
  app.post("/api/settings/backup-folder", writeGuard[0], writeGuard[1], writeGuard[2], async (c) => {
    c.header("Cache-Control", "no-store");
    const refuse = (code: string, message: string, status: 400 | 409 | 500) =>
      c.json<SaveFolderAnswer>({ ok: false, code, message }, status);
    let json: unknown;
    try {
      json = await c.req.json();
    } catch {
      return refuse("invalid", "The request is not valid.", 400);
    }
    const keys = typeof json === "object" && json !== null && !Array.isArray(json) ? Object.keys(json) : [];
    const folder = (json as Record<string, unknown> | null)?.folder;
    if (keys.length !== 1 || keys[0] !== "folder" || typeof folder !== "string") {
      return refuse("invalid", "The request is not valid.", 400);
    }
    if (isRunActive()) return refuse("run-active", "A backup is running. Try again when it has finished.", 409);
    const state = await opts.registry.reload();
    const r = await checkBackupFolder(folder, folderContext("manual", await settings.read(), state, ROOT), {
      probeWrite: true,
    });
    if (!r.ok) return refuse(r.code, r.message, 400);
    try {
      await settings.setBackupFolder(r.real);
    } catch {
      console.error("Saving the settings failed");
      return refuse("save-failed", "The setting could not be saved. The old setting is kept.", 500);
    }
    return c.json<SaveFolderAnswer>({ ok: true, backupFolder: r.real, warnings: r.warnings });
  });
  // #96 (ADR 0007 rules 24 to 27): the projects folder. A full local path of an existing folder, saved as its real
  // path; null returns to the default. The answer never repeats what was typed.
  app.post("/api/settings/projects-folder", writeGuard[0], writeGuard[1], writeGuard[2], sameOriginOnly, async (c) => {
    c.header("Cache-Control", "no-store");
    const refuse = (code: string, message: string, status: 400 | 500) =>
      c.json<SaveProjectsFolderAnswer>({ ok: false, code, message }, status);
    let json: unknown;
    try {
      json = await c.req.json();
    } catch {
      return refuse("invalid", "The request is not valid.", 400);
    }
    const text = exactBody(json, "path");
    if (text !== null && typeof text !== "string") return refuse("invalid", "The request is not valid.", 400);
    let real: string | null = null;
    if (text !== null) {
      const r = await checkProjectsFolder(text);
      if (!r.ok) return refuse(r.code, r.message, 400);
      real = r.real;
    }
    try {
      await settings.setProjectsFolder(real);
    } catch {
      console.error("Saving the settings failed");
      return refuse("save-failed", "The setting could not be saved. The old setting is kept.", 500);
    }
    return c.json<SaveProjectsFolderAnswer>({ ok: true, projectsFolder: await projectsFolderAnswer() });
  });
  // #68: the automatic backup settings (ADR 0007 rule 16 and 17). Same write rules as the manual folder.
  app.post("/api/settings/auto-backup", writeGuard[0], writeGuard[1], writeGuard[2], sameOriginOnly, async (c) => {
    c.header("Cache-Control", "no-store");
    const refuse = (code: string, message: string, status: 400 | 409 | 500) =>
      c.json<SaveAutoBackupAnswer>({ ok: false, code, message }, status);
    let json: unknown;
    try {
      json = await c.req.json();
    } catch {
      return refuse("invalid", "The request is not valid.", 400);
    }
    const body =
      typeof json === "object" && json !== null && !Array.isArray(json) ? (json as Record<string, unknown>) : null;
    const keys = body ? Object.keys(body).sort() : [];
    if (
      !body ||
      keys.join() !== ["enabled", "folder", "frequency", "keep"].join() ||
      typeof body.enabled !== "boolean" ||
      (body.folder !== null && typeof body.folder !== "string")
    ) {
      return refuse("invalid", "The request is not valid.", 400);
    }
    const { enabled, frequency, keep } = body;
    const folder = body.folder as string | null;
    if (!isAutoFrequency(frequency)) return refuse("frequency", "Choose one of the listed frequencies.", 400);
    if (!isAutoKeep(keep)) return refuse("keep-range", "Enter a whole number from 1 to 99.", 400);
    if (enabled && folder === null) {
      return refuse("no-folder", "Choose a folder for the automatic backup first.", 400);
    }
    if (isRunActive()) return refuse("run-active", "A backup is running. Try again when it has finished.", 409);
    const stored = await settings.read();
    let real = folder;
    if (folder !== null && !(!enabled && folder === stored.autoBackup.folder)) {
      // Switching off with the stored folder as it is needs no check, so it works with the drive unplugged.
      const state = await opts.registry.reload();
      const r = await checkBackupFolder(folder, folderContext("auto", stored, state, ROOT), { probeWrite: true });
      if (!r.ok) return refuse(r.code, r.message, 400);
      real = r.real;
    }
    try {
      await settings.setAutoBackup({ enabled, frequency, folder: real, keep });
    } catch {
      console.error("Saving the settings failed");
      return refuse("save-failed", "The setting could not be saved. The old setting is kept.", 500);
    }
    const saved = await autoBackupAnswer(await settings.read(), await opts.registry.reload());
    void Promise.resolve(opts.scheduler?.poke()).catch(() => {});
    return c.json<SaveAutoBackupAnswer>({ ok: true, autoBackup: saved.answer, warnings: saved.answer.warnings });
  });
  // #99: released, in development and on this PC. Read only; GitHub results are cached by the service.
  const versions = createVersionService({ registry: opts.registry, gh: opts.gh });
  app.get("/api/projects/:id/version", sameSiteOnly, async (c) => {
    c.header("Cache-Control", "no-store");
    const id = c.req.param("id");
    if (!isProjectId(id)) return c.text("Project not found", 404);
    const state = await opts.registry.reload();
    if (!state.ok) {
      const st = toStatus(state);
      return c.json<ProjectVersionAnswer>({ ok: false, message: st.message, problems: st.problems });
    }
    const answer = await versions.read(id);
    return answer ? c.json<ProjectVersionAnswer>({ ok: true, version: answer }) : c.text("Project not found", 404);
  });
  // #45: read-only listing of one folder of a project. Names, sizes and dates only, never contents.
  app.get("/api/projects/:id/files", sameSiteOnly, async (c) => {
    c.header("Cache-Control", "no-store");
    try {
      const r = await listProjectFolder(opts.registry, c.req.param("id"), c.req.query("path") ?? "", {
        page: c.req.query("page"),
        hidden: c.req.query("hidden") === "1",
      });
      switch (r.kind) {
        case "ok":
          return c.json<FilesAnswer>(r.answer);
        case "registry": {
          const st = toStatus(r.state);
          return c.json<FilesAnswer>({ ok: false, kind: "registry", message: st.message, problems: st.problems });
        }
        case "project-missing":
          return c.text("Project not found", 404);
        case "refused":
          return c.json<FilesAnswer>({ ok: false, kind: "refused", message: r.message }, 400);
        case "not-found":
          return c.json<FilesAnswer>({ ok: false, kind: "not-found", message: "This folder was not found." });
        case "unreadable":
          return c.json<FilesAnswer>({ ok: false, kind: "unreadable", message: "This folder cannot be read." });
      }
    } catch (e) {
      // Never err.message: fs messages contain absolute paths.
      console.error(`Files listing failed (${(e as NodeJS.ErrnoException)?.code ?? "error"})`);
      return c.text("Internal error", 500);
    }
  });
  // #47 (ADR 0011): the one read-only request to a project's registered address. GET, same-origin only, so
  // another web page cannot make the server send requests. The address comes from the registry, not the request.
  app.get("/api/projects/:id/run/link-check", sameOriginOnly, async (c) => {
    c.header("Cache-Control", "no-store");
    const id = c.req.param("id");
    if (!isProjectId(id)) return c.text("Project not found", 404);
    const state = await opts.registry.reload();
    if (!state.ok) {
      const st = toStatus(state);
      return c.json<LinkCheckAnswer>({ ok: false, message: st.message, problems: st.problems });
    }
    const project = state.projects.find((x) => x.id === id);
    if (project && !project.run) {
      return c.json<LinkCheckAnswer>({ ok: false, code: "no-run", message: "No way to run set", problems: [] });
    }
    if (!project?.run || !("url" in project.run)) return c.text("Project not found", 404);
    return c.json<LinkCheckAnswer>({ ok: true, check: await linkChecker.get(id, project.run.url) });
  });
  // #48 (ADR 0012): start and stop a project's registered command. A GET never changes anything; the POSTs take
  // the body {} only, so the command, its arguments and its folder can never come from the page.
  const runReply = (c: Context, r: Awaited<ReturnType<typeof startProjectRun>>) =>
    r.kind === "not-found" ? c.text("Project not found", 404) : c.json<RunAnswer>(r.body, r.status);
  app.get("/api/projects/:id/run", sameSiteOnly, async (c) => {
    c.header("Cache-Control", "no-store");
    return runReply(c, await projectRunStatus(opts.registry, runs, c.req.param("id")));
  });
  for (const action of ["start", "stop"] as const) {
    app.post(
      `/api/projects/:id/run/${action}`,
      writeGuard[0],
      writeGuard[1],
      writeGuard[2],
      sameOriginOnly,
      async (c) => {
        c.header("Cache-Control", "no-store");
        let json: unknown;
        try {
          json = await c.req.json();
        } catch {
          json = undefined;
        }
        const empty =
          typeof json === "object" && json !== null && !Array.isArray(json) && Object.keys(json).length === 0;
        if (!empty) return c.json<RunAnswer>({ ok: false, code: "invalid", message: "The request is not valid." }, 400);
        const id = c.req.param("id");
        const result = action === "start" ? startProjectRun : stopProjectRun;
        return runReply(c, await result(opts.registry, runs, id));
      },
    );
  }
  // #96 (ADR 0013): "Find projects" and "Add selected". Same-origin JSON POSTs only, because they start processes and
  // write the project list. The page sends ids; no path, command or folder name ever comes from the request.
  const discover = opts.discover;
  if (discover) {
    const ROW_ID = /^r[1-9][0-9]{0,2}$/;
    app.post("/api/discover/scan", writeGuard[0], writeGuard[1], writeGuard[2], sameOriginOnly, async (c) => {
      c.header("Cache-Control", "no-store");
      let json: unknown;
      try {
        json = await c.req.json();
      } catch {
        json = undefined;
      }
      const empty = typeof json === "object" && json !== null && !Array.isArray(json) && Object.keys(json).length === 0;
      if (!empty) {
        return c.json<ScanAnswer>({ ok: false, code: "invalid", message: "The request is not valid." }, 400);
      }
      return c.json<ScanAnswer>(await discover.scan());
    });
    // #97: one folder. "folder" takes a path from the in-page browser; "folder-dialog" opens the Windows window and
    // examines the choice on the server, so the chosen path never goes to the page.
    const statusOf = (a: ScanAnswer): 200 | 400 | 500 =>
      a.ok ? 200 : a.code === "bad-path" ? 400 : a.code === "not-a-project" ? 400 : 500;
    app.post("/api/discover/folder", writeGuard[0], writeGuard[1], writeGuard[2], sameOriginOnly, async (c) => {
      c.header("Cache-Control", "no-store");
      const invalid = () =>
        c.json<ScanAnswer>({ ok: false, code: "invalid", message: "The request is not valid." }, 400);
      let json: unknown;
      try {
        json = await c.req.json();
      } catch {
        return invalid();
      }
      if (typeof json !== "object" || json === null || Array.isArray(json)) return invalid();
      const keys = Object.keys(json);
      const chosen = (json as Record<string, unknown>).path;
      if (keys.length !== 1 || keys[0] !== "path" || typeof chosen !== "string") return invalid();
      const answer = await discover.examineFolder(chosen);
      return c.json<ScanAnswer>(answer, statusOf(answer));
    });
    app.post("/api/discover/folder-dialog", writeGuard[0], writeGuard[1], writeGuard[2], sameOriginOnly, async (c) => {
      c.header("Cache-Control", "no-store");
      const fail = (code: string, message: string, st: 400 | 409 | 500 | 501 | 504) =>
        c.json({ ok: false, code, message }, st);
      let json: unknown;
      try {
        json = await c.req.json();
      } catch {
        return fail("invalid", "The request is not valid.", 400);
      }
      if (typeof json !== "object" || json === null || Array.isArray(json) || Object.keys(json).length !== 0) {
        return fail("invalid", "The request is not valid.", 400);
      }
      if (!folderDialog.supported) {
        return fail("not-supported", "The Windows folder window is only available on Windows.", 501);
      }
      const outcome = await folderDialog.open();
      console.log(`Folder window: ${outcome.kind}`);
      switch (outcome.kind) {
        case "cancelled":
          return c.json<FolderScanAnswer>({ ok: true, cancelled: true });
        case "busy":
          return fail(
            "busy",
            "A folder window is already open on this PC. Choose a folder there or close it first.",
            409,
          );
        case "timeout":
          return fail("timeout", "The folder window was closed after 5 minutes without a choice.", 504);
        case "failed":
          return fail("failed", "The Windows folder window could not be opened.", 500);
        case "chosen": {
          const answer = await discover.examineFolder(outcome.path);
          return c.json<FolderScanAnswer>(answer, statusOf(answer));
        }
      }
    });
    app.post("/api/discover/add", writeGuard[0], writeGuard[1], writeGuard[2], sameOriginOnly, async (c) => {
      c.header("Cache-Control", "no-store");
      const invalid = () =>
        c.json<AddAnswer>({ ok: false, code: "invalid", message: "The request is not valid." }, 400);
      let json: unknown;
      try {
        json = await c.req.json();
      } catch {
        return invalid();
      }
      if (typeof json !== "object" || json === null || Array.isArray(json)) return invalid();
      const body = json as Record<string, unknown>;
      const keys = Object.keys(body).sort();
      const { reviewId, rowIds } = body;
      if (keys.length !== 2 || keys[0] !== "reviewId" || keys[1] !== "rowIds") return invalid();
      if (typeof reviewId !== "string" || reviewId.length === 0 || reviewId.length > 64) return invalid();
      if (!Array.isArray(rowIds) || rowIds.length < 1 || rowIds.length > 200) return invalid();
      if (!rowIds.every((r) => typeof r === "string" && ROW_ID.test(r)) || new Set(rowIds).size !== rowIds.length) {
        return invalid();
      }
      return c.json<AddAnswer>(await discover.add(reviewId, rowIds as string[]));
    });
  }
  // #46 (ADR 0009): open a file or folder of a project in the PC's default app. Same-origin JSON POST only.
  app.post("/api/projects/:id/open", writeGuard[0], writeGuard[1], writeGuard[2], sameOriginOnly, async (c) => {
    c.header("Cache-Control", "no-store");
    const fail = (code: OpenCode, message: string, status: 400 | 404 | 409 | 500 | 501) =>
      c.json<OpenAnswer>({ ok: false, code, message }, status);
    let json: unknown;
    try {
      json = await c.req.json();
    } catch {
      return fail("invalid", "The request is not valid.", 400);
    }
    if (typeof json !== "object" || json === null || Array.isArray(json)) {
      return fail("invalid", "The request is not valid.", 400);
    }
    const keys = Object.keys(json);
    const rel = (json as Record<string, unknown>).path;
    if (keys.length !== 1 || keys[0] !== "path" || typeof rel !== "string" || rel === "") {
      return fail("invalid", "The request is not valid.", 400);
    }
    if (rel.length > MAX_OPEN_PATH) {
      return fail("too-long", "That path is too long to open (over 4,096 characters).", 400);
    }
    try {
      const r = await openProjectItem(opts.registry, launcher, c.req.param("id"), rel);
      switch (r.kind) {
        case "opened":
          return c.json<OpenAnswer>({ ok: true, name: r.name });
        case "registry":
          return c.json<OpenAnswer>({ ok: false, code: "registry", message: toStatus(r.state).message });
        case "project-missing":
          return c.text("Project not found", 404);
        case "not-supported":
          return fail("not-supported", "Opening files is only available on Windows.", 501);
        case "error":
          return fail(r.code, r.message, r.status);
      }
    } catch {
      console.error("Open failed");
      return fail("failed", "The item could not be opened.", 500);
    }
  });
  // #92 (ADR 0010): open a file of a project in the owner's editor. Same-origin JSON POST only.
  app.post("/api/projects/:id/open-editor", writeGuard[0], writeGuard[1], writeGuard[2], sameOriginOnly, async (c) => {
    c.header("Cache-Control", "no-store");
    const fail = (code: OpenCode, message: string, status: 400 | 404 | 409 | 500 | 501) =>
      c.json<OpenAnswer>({ ok: false, code, message }, status);
    let json: unknown;
    try {
      json = await c.req.json();
    } catch {
      return fail("invalid", "The request is not valid.", 400);
    }
    const rel = exactBody(json, "path");
    if (typeof rel !== "string" || rel === "") return fail("invalid", "The request is not valid.", 400);
    if (rel.length > MAX_OPEN_PATH) {
      return fail("too-long", "That path is too long to open (over 4,096 characters).", 400);
    }
    try {
      const r = await openInEditor(opts.registry, settings, editorContext, editorLauncher, c.req.param("id"), rel);
      switch (r.kind) {
        case "opened":
          return c.json<OpenAnswer>({ ok: true, name: r.name });
        case "registry":
          return c.json<OpenAnswer>({ ok: false, code: "registry", message: toStatus(r.state).message });
        case "project-missing":
          return c.text("Project not found", 404);
        case "not-supported":
          return fail("not-supported", "Opening files in the editor is only available on Windows.", 501);
        case "error":
          return fail(r.code, r.message, r.status);
      }
    } catch {
      console.error("Open in editor failed");
      return fail("failed", "The item could not be opened.", 500);
    }
  });
  // #71: names of drives and folders for the folder browser; never files.
  app.get("/api/folders", sameSiteOnly, async (c) => {
    c.header("Cache-Control", "no-store");
    const raw = c.req.query("path");
    if (raw === undefined) {
      const drives = await folders.listDrives();
      return c.json<FoldersAnswer>({ ok: true, path: null, parent: null, drives, folders: [], truncated: false });
    }
    const abs = parseBrowsePath(raw);
    if (abs === null) return c.json<FoldersAnswer>({ ok: false, message: "Enter the full path of a folder." }, 400);
    const state = await opts.registry.reload();
    if (state.ok) {
      let absReal: string | null = null;
      try {
        absReal = await fs.promises.realpath(abs);
      } catch {
        // the folder does not exist: only the typed path is compared
      }
      for (const p of state.projects) {
        let real = p.folder;
        try {
          real = await fs.promises.realpath(p.folder);
        } catch {
          // folder missing: compare the registered value
        }
        if (
          isInside(real, abs) ||
          isInside(p.folder, abs) ||
          (absReal !== null && (isInside(real, absReal) || isInside(p.folder, absReal)))
        ) {
          return c.json<FoldersAnswer>({ ok: false, message: "This folder belongs to a managed project." }, 400);
        }
      }
    }
    const parent = parentOf(abs);
    const r = await folders.listFolders(abs);
    if (!r.ok) return c.json<FoldersAnswer>({ ok: false, message: r.message, path: abs, parent });
    return c.json<FoldersAnswer>({
      ok: true,
      path: abs,
      parent,
      drives: [],
      folders: r.folders,
      truncated: r.truncated,
    });
  });
  // #63: the backup. Reads of the project files go through the service; a website must not start them.
  if (backup) {
    app.get("/api/backup", sameSiteOnly, async (c) => {
      c.header("Cache-Control", "no-store");
      return c.json(await backup.status());
    });
    app.get("/api/backup/projects/:id/preview", sameSiteOnly, async (c) => {
      c.header("Cache-Control", "no-store");
      const id = c.req.param("id");
      if (!isProjectId(id)) return c.text("Project not found", 404);
      const answer = await backup.preview(id);
      return answer ? c.json(answer) : c.text("Project not found", 404);
    });
    app.get("/api/backup/runs/:runId", sameSiteOnly, (c) => {
      c.header("Cache-Control", "no-store");
      const run = backup.getRun(c.req.param("runId"));
      return run ? c.json(run) : c.text("Not found", 404);
    });
    app.post("/api/backup/runs", writeGuard[0], writeGuard[1], writeGuard[2], sameOriginOnly, async (c) => {
      c.header("Cache-Control", "no-store");
      const invalid = () =>
        c.json<StartRunAnswer>({ ok: false, code: "invalid", message: "The request is not valid." }, 400);
      let json: unknown;
      try {
        json = await c.req.json();
      } catch {
        return invalid();
      }
      const body = json as Record<string, unknown> | null;
      const keys = typeof body === "object" && body !== null && !Array.isArray(body) ? Object.keys(body) : [];
      const ids = body?.projects;
      if (keys.length !== 1 || keys[0] !== "projects" || !Array.isArray(ids)) return invalid();
      if (ids.length < 1 || ids.length > 50 || new Set(ids).size !== ids.length) return invalid();
      if (ids.some((x) => typeof x !== "string" || !isProjectId(x))) return invalid();
      const r = await backup.start({ projects: ids as string[] });
      if (!r.ok) return c.json<StartRunAnswer>({ ok: false, code: r.code, message: r.message }, r.status);
      return c.json<StartRunAnswer>({ ok: true, runId: r.runId }, 202);
    });
    app.post(
      "/api/backup/runs/:runId/confirm",
      writeGuard[0],
      writeGuard[1],
      writeGuard[2],
      sameOriginOnly,
      async (c) => {
        c.header("Cache-Control", "no-store");
        let json: unknown;
        try {
          json = await c.req.json();
        } catch {
          return c.text("The request is not valid.", 400);
        }
        const body = json as Record<string, unknown> | null;
        const keys = typeof body === "object" && body !== null && !Array.isArray(body) ? Object.keys(body) : [];
        if (keys.length !== 1 || keys[0] !== "proceed" || typeof body?.proceed !== "boolean") {
          return c.text("The request is not valid.", 400);
        }
        const r = backup.confirm(c.req.param("runId"), body.proceed);
        if (r.ok) return c.json(r.run);
        return r.status === 404 ? c.text("Not found", 404) : c.text("The run is not waiting for an answer.", 409);
      },
    );
    app.post(
      "/api/backup/projects/:id/prune",
      writeGuard[0],
      writeGuard[1],
      writeGuard[2],
      sameOriginOnly,
      async (c) => {
        c.header("Cache-Control", "no-store");
        const id = c.req.param("id");
        if (!isProjectId(id)) return c.text("Project not found", 404);
        let json: unknown;
        try {
          json = await c.req.json();
        } catch {
          return c.json({ ok: false, code: "invalid" }, 400);
        }
        const body = json as Record<string, unknown> | null;
        const keys = typeof body === "object" && body !== null && !Array.isArray(body) ? Object.keys(body) : [];
        if (keys.length !== 1 || keys[0] !== "backupId") return c.json({ ok: false, code: "invalid" }, 400);
        const r = await backup.prune(id, body?.backupId);
        return r.ok ? c.json({ ok: true }) : c.json({ ok: false, code: r.code }, r.status);
      },
    );
  }
  // #67: restore of the gitignored files from a backup (ADR 0008). Reading starts nothing and writes nothing;
  // the one write route is the apply of a reviewed restore.
  if (restore) {
    const NO_STORE = "no-store";
    const REVIEW_ID = /^[0-9a-f-]{8,64}$/;
    const readBody = async (c: Parameters<MiddlewareHandler>[0]): Promise<unknown> => {
      try {
        return await c.req.json();
      } catch {
        return null;
      }
    };
    app.get("/api/restore", sameSiteOnly, async (c) => {
      c.header("Cache-Control", NO_STORE);
      return c.json(await restore.status());
    });
    app.post("/api/restore/reviews", writeGuard[0], writeGuard[1], writeGuard[2], sameOriginOnly, async (c) => {
      c.header("Cache-Control", NO_STORE);
      const r = await restore.startReview(await readBody(c));
      if (!r.ok) return c.json({ ok: false, code: r.code }, r.status);
      return c.json({ reviewId: r.reviewId }, 202);
    });
    app.get("/api/restore/reviews/:id", sameSiteOnly, (c) => {
      c.header("Cache-Control", NO_STORE);
      const id = c.req.param("id");
      const review = REVIEW_ID.test(id) ? restore.getReview(id) : null;
      return review ? c.json(review) : c.text("Not found", 404);
    });
    app.get("/api/restore/reviews/:id/files", sameSiteOnly, (c) => {
      c.header("Cache-Control", NO_STORE);
      const id = c.req.param("id");
      const group = c.req.query("group") ?? "";
      const offsetText = c.req.query("offset") ?? "0";
      const limitText = c.req.query("limit") ?? "500";
      const marker = MARKERS.find((m) => m === group);
      if (!marker || !/^\d{1,9}$/.test(offsetText) || !/^\d{1,4}$/.test(limitText)) {
        return c.text("The request is not valid.", 400);
      }
      const limit = Number(limitText);
      if (limit < 1 || limit > 500) return c.text("The request is not valid.", 400);
      const answer = REVIEW_ID.test(id) ? restore.files(id, marker, Number(offsetText), limit) : null;
      return answer ? c.json(answer) : c.text("Not found", 404);
    });
    app.post(
      "/api/restore/reviews/:id/apply",
      writeGuard[0],
      writeGuard[1],
      writeGuard[2],
      sameOriginOnly,
      async (c) => {
        c.header("Cache-Control", NO_STORE);
        const id = c.req.param("id");
        if (!REVIEW_ID.test(id)) return c.text("Not found", 404);
        const r = await restore.apply(id, await readBody(c));
        if (!r.ok) return c.json({ ok: false, code: r.code }, r.status);
        return c.json({ ok: true }, 202);
      },
    );
  }
  // Reads only: any other method on these routes ends in the shared 404, not in the page.
  app.all("/api/restore", notFoundHandler);
  app.all("/api/restore/*", notFoundHandler);
  app.all("/api/backup", notFoundHandler);
  app.all("/api/backup/*", notFoundHandler);
  app.all("/api/decisions", notFoundHandler);
  app.all("/api/discover", notFoundHandler);
  app.all("/api/discover/*", notFoundHandler);
  app.all("/api/settings", notFoundHandler);
  app.all("/api/settings/*", notFoundHandler);
  app.all("/api/folders", notFoundHandler);
  app.all("/api/projects", notFoundHandler);
  app.all("/api/projects/*", notFoundHandler);
  app.use("*", opts.ui);
  app.notFound(notFoundHandler);
  app.onError(errorHandler);
  return app;
}
