import type { AutoFrequency, BackupSource, IncludeCategory } from "./backup-rules.ts";

/** Answer of GET /api/registry. Shared by the server and the page (import type only). */
export interface RegistryStatus {
  ok: boolean;
  /** One plain sentence. */
  message: string;
  /** When ok is false: one line per problem. */
  problems: string[];
  /** When ok is true: warnings and "folder not found" lines. */
  notices: string[];
  projectCount: number;
  /** True when the project list is valid or the file does not exist yet: "Find projects" may add to it (#96). */
  canAdd: boolean;
}

export type RunKind = "url" | "command" | "none";
export interface ProjectSummary {
  id: string;
  name: string;
  repo: string;
  runKind: RunKind;
  folderFound: boolean;
}
/** Answer of GET /api/projects. */
export interface ProjectList extends RegistryStatus {
  projects: ProjectSummary[];
}
/** Answer of GET /api/projects/:id (200 only; an unknown id is a 404 text). */
export type ProjectAnswer =
  | { ok: true; project: ProjectSummary; run: RunDetail }
  | { ok: false; message: string; problems: string[] };

/** What the page may know about how a project runs (#47). A command never leaves the server. */
export type RunDetail = { kind: "url"; url: string } | { kind: "command" } | { kind: "none" };
export type LinkFailure =
  | "offline"
  | "timeout"
  | "host-not-found"
  | "refused"
  | "certificate"
  | "network"
  | "http-error"
  | "redirect-scheme"
  | "redirect-loop"
  | "too-many-redirects"
  | "redirect-local"
  | "bad-redirect";
/** Result of the one read-only request to a project's registered address (ADR 0011). */
export type LinkCheck = { state: "answers" } | { state: "failed"; reason: LinkFailure; status: number | null };
/** Answer of GET /api/projects/:id/run/link-check (an unknown id or a project without a link is a 404 text). */
export type LinkCheckAnswer =
  | { ok: true; check: LinkCheck }
  /** code "no-run": the project has no way to run set (#96). */
  | { ok: false; message: string; problems: string[]; code?: "no-run" };

export type GithubErrorCode =
  | "gh-missing"
  | "not-logged-in"
  | "offline"
  | "repo-not-found"
  | "rate-limited"
  | "bad-output"
  | "missing-scope"
  | "failed";
/** Body of a 502, 503 or 504 from a GitHub read. */
export interface GithubError {
  ok: false;
  code: GithubErrorCode;
  message: string;
}
export interface IssueItem {
  number: number;
  title: string;
  labels: string[];
  milestone: string | null;
  /** "ghost" when GitHub returns no author (deleted account). */
  author: string;
  createdAt: string;
  updatedAt: string;
  url: string;
}
/** Answer of GET /api/projects/:id/issues (200). Failures are GithubError with 502, 503 or 504. */
export type IssuesAnswer =
  | { ok: true; issues: IssueItem[]; hasMore: boolean }
  | { ok: false; message: string; problems: string[] };

/** A label or milestone list read from the project's repository (no GitHub ids; those stay on the server). */
export interface IssueOptions {
  types: string[];
  lanes: string[];
  /** The remaining labels (no type:, lane: or never-set ones), sorted. */
  labels: string[];
  milestones: { number: number; title: string }[];
}
/** One linked board as the page may see it: no id, only what the owner chooses from (#64). */
export interface BoardOption {
  number: number;
  title: string;
  /** The options of the board's single-select "Priority" field; null = no usable Priority field. */
  priority: { options: string[]; more: boolean } | null;
  /** What happens to Status: set to Backlog by Headquarters, no Backlog option, or left to the board's own workflow. */
  status: "backlog" | "no-backlog" | "board-sets-status";
}
export type BoardsPart =
  | { state: "ok"; more: boolean; boards: BoardOption[] }
  | { state: "unavailable"; code: GithubErrorCode; message: string };
export interface EpicOption {
  number: number;
  title: string;
}
export type EpicsPart =
  | { state: "ok"; epics: EpicOption[]; more: boolean }
  | { state: "unavailable"; code: GithubErrorCode; message: string };
/** Answer of GET /api/projects/:id/epics?q= */
export type EpicSearchAnswer =
  | { ok: true; epics: EpicOption[]; more: boolean }
  | GithubError
  | { ok: false; code: "invalid"; message: string };
/** Answer of GET /api/projects/:id/issue-options (200). Failures are GithubError with 502, 503 or 504. */
export type IssueOptionsOk = {
  ok: true;
  repo: string;
  issuesEnabled: boolean;
  boards: BoardsPart;
  epics: EpicsPart;
} & IssueOptions;
export type IssueOptionsAnswer = IssueOptionsOk | { ok: false; message: string; problems: string[] };

/** Body of POST /api/projects/:id/issues (exactly these eleven keys). */
export interface NewIssueRequest {
  /** UUID v4 made by the page when the owner reaches the confirmation screen. */
  confirmationId: string;
  title: string;
  body: string;
  type: string;
  /** A lane: label name, or "" for no lane. */
  lane: string;
  /** Other label names ([] for none). */
  labels: string[];
  /** Milestone number, or null for none. */
  milestone: number | null;
  /** Number of a linked board, or null for no board step. */
  board: number | null;
  /** Name of an option of the board's Priority field, or null. Needs a board. */
  priority: string | null;
  /** Number of an open type:epic issue to link the new issue under, or null. */
  parent: number | null;
  /** null on the first send; the issue number when only the missing steps are retried. */
  issue: number | null;
}
/** The result of one step after the issue exists. */
export type StepResult =
  | { state: "done" }
  /** Board step only: the issue was already on the board (the board added it itself). */
  | { state: "already" }
  | { state: "skipped" }
  | { state: "not-tried" }
  | { state: "failed"; code: WriteErrorCode; message: string };
export interface NewIssueSteps {
  board: StepResult;
  status: StepResult;
  priority: StepResult;
  parent: StepResult;
}
export type WriteErrorCode =
  | GithubErrorCode
  | "invalid"
  | "forbidden"
  | "choice-gone"
  | "missing-labels"
  | "issues-disabled"
  | "in-progress"
  | "mismatch"
  | "unknown-outcome"
  | "log-failed"
  | "already-answered"
  | "not-answered"
  | "not-created";
/** Answer of POST /api/projects/:id/issues. Failures carry an HTTP status of 400, 409, 500, 502, 503 or 504. */
export type NewIssueAnswer =
  | { ok: true; number: number; url: string; repeated: boolean; logged: boolean; steps: NewIssueSteps }
  | { ok: false; code: WriteErrorCode; message: string; options?: IssueOptionsOk };

/** Answer of GET /api/projects/:id/decisions/:n (the review read of #43). Failures are GithubError. */
export type DecisionIssueAnswer =
  | { ok: true; repo: string; number: number; url: string; title: string | null; answerable: boolean }
  | GithubError;

/** Body of POST /api/projects/:id/decisions/:n/answer (exactly these three keys). */
export interface AnswerRequest {
  /** UUID v4 made by the page when the owner reaches the confirmation screen. */
  confirmationId: string;
  /** "answer" posts the comment and removes the label; "label" only repeats the label removal. */
  step: "answer" | "label";
  text: string;
}
/** posted: true means the comment is on GitHub but the label is still there. */
export type AnswerAnswer =
  | { ok: true; number: number; url: string; commentUrl: string; repeated: boolean; logged: boolean }
  | { ok: false; code: WriteErrorCode; message: string; posted: boolean; commentUrl?: string; logged?: boolean };

export type PullState = "open" | "draft" | "merged";
export type ChecksState = "passing" | "failing" | "pending" | "none";
export type ReviewState = "approved" | "changes-requested" | "review-required" | "none";
export interface PullItem {
  number: number;
  title: string;
  headBranch: string;
  /** "ghost" when GitHub returns no author. */
  author: string;
  state: PullState;
  createdAt: string;
  updatedAt: string;
  mergedAt: string | null;
  labels: string[];
  checks: ChecksState;
  review: ReviewState;
  url: string;
}
/** Answer of GET /api/projects/:id/pulls (200). Failures are GithubError with 502, 503 or 504. */
export interface PullsAnswer {
  ok: true;
  pulls: PullItem[];
  hasMore: boolean;
}
export interface PullCheck {
  name: string;
  result: "passing" | "failing" | "pending";
  url: string;
}
export interface PullDetailItem extends PullItem {
  body: string;
  /** True when the description was cut at 50,000 characters. */
  truncated: boolean;
  baseBranch: string;
  changedFiles: number;
  additions: number;
  deletions: number;
  checkRuns: PullCheck[];
}
/** Answer of GET /api/projects/:id/pulls/:number (200). A missing pull request is a 404 text. */
export interface PullDetailAnswer {
  ok: true;
  pull: PullDetailItem;
}

/** Answer of GET /api/decisions (200 always). Failures are per project, in `projects`. */
export interface WaitingDecision {
  projectId: string;
  projectName: string;
  number: number;
  title: string;
  createdAt: string;
  updatedAt: string;
  url: string;
  /** Total comments on the issue. */
  comments: number;
  /** First 1,500 characters of the question, or null when no comment looks like one. */
  question: string | null;
  /** The text after those 1,500 characters (capped), shown with "Show more". */
  questionRest: string;
}
export interface RecentDecision {
  projectId: string;
  projectName: string;
  number: number;
  title: string;
  line: string;
  date: string;
  url: string;
}
export type DecisionProject =
  | { id: string; name: string; ok: true; waitingCount: number; waitingHasMore: boolean; recentCount: number }
  | { id: string; name: string; ok: false; code: GithubErrorCode; message: string };
export type DecisionsAnswer =
  | { ok: true; waiting: WaitingDecision[]; recent: RecentDecision[]; projects: DecisionProject[] }
  | { ok: false; message: string; problems: string[] };

/** Answer of GET /api/settings. Only the backup folder path may reach the page (ADR 0007). */
export interface SettingsAnswer {
  backupFolder: string | null;
  problem: string | null;
  warnings: string[];
  notice: string | null;
  /** True on hosts where the native folder window is available (Windows). */
  folderDialog: boolean;
  /** The automatic backup section (#68). */
  autoBackup: AutoBackupAnswer;
  /** The editor program path (#92, ADR 0010); shown on the Settings page only. */
  editor: string | null;
  /** Where "Find projects" looks (#96, ADR 0007 rules 24 to 27); shown on the Settings page only. */
  projectsFolder: ProjectsFolderAnswer;
}
/** The projects folder: the saved one or the default (the folder that holds Headquarters' own folder). */
export interface ProjectsFolderAnswer {
  path: string;
  isDefault: boolean;
  found: boolean;
}
/** Body of POST /api/settings/projects-folder (exactly this key; null returns to the default). */
export interface SaveProjectsFolderRequest {
  path: string | null;
}
export type SaveProjectsFolderAnswer =
  | { ok: true; projectsFolder: ProjectsFolderAnswer }
  | { ok: false; code: string; message: string };
/** The automatic backup settings as the page sees them (#68). The folder is the automatic backup folder (D11). */
export interface AutoBackupAnswer {
  enabled: boolean;
  frequency: AutoFrequency;
  folder: string | null;
  keep: number;
  problem: string | null;
  warnings: string[];
}
/** Body of POST /api/settings/auto-backup (exactly these four keys). */
export interface SaveAutoBackupRequest {
  enabled: boolean;
  frequency: AutoFrequency;
  folder: string | null;
  keep: number;
}
export type SaveAutoBackupAnswer =
  | { ok: true; autoBackup: AutoBackupAnswer; warnings: string[] }
  | { ok: false; code: string; message: string };
/** Answer of POST /api/settings/folder-dialog. folder null = the owner cancelled. */
export type FolderDialogAnswer =
  | { ok: true; folder: string | null }
  | {
      ok: false;
      code: "invalid" | "busy" | "not-supported" | "timeout" | "failed" | "path-refused";
      message: string;
    };
/** Body of POST /api/settings/backup-folder (exactly this key). */
export interface SaveFolderRequest {
  folder: string;
}
export type SaveFolderAnswer =
  | { ok: true; backupFolder: string; warnings: string[] }
  | { ok: false; code: string; message: string };
/** Answer of GET /api/folders. A refused path is 400 with ok false and a message. */
export type FoldersAnswer =
  | {
      ok: true;
      path: string | null;
      parent: string | null;
      drives: { path: string; available: boolean }[];
      folders: string[];
      truncated: boolean;
    }
  | { ok: false; message: string; path?: string; parent?: string | null };

// ---- Backup (#63, ADR 0007) ----
export type { BackupSource, IncludeCategory };

export type SkipReason = "locked" | "no-permission" | "gone" | "link" | "name-not-allowed" | "special-file" | "changed";
export type BackupErrorCode =
  | "folder-not-found"
  | "not-a-repo"
  | "git-missing"
  | "git-failed"
  | "too-many-files"
  | "backup-folder-unreachable"
  | "backup-folder-not-allowed"
  | "disk-full"
  | "write-failed"
  | "exists";
export interface GroupTotal {
  files: number;
  bytes: number;
}
/** Answer of GET /api/backup. */
export interface BackupStatus {
  folder: { set: boolean; problem: string | null };
  /** The id of the run that is going on, so a reloaded page can attach to it again. */
  activeRun: string | null;
  /** Who holds the lock of the run that is going on (#68). */
  activeKind: "manual" | "auto" | null;
  auto: {
    enabled: boolean;
    /** One sentence without a path, when the automatic backup folder cannot be used. */
    problem: string | null;
    /** When the next automatic backup is due (ISO time), or null when it is off or cannot run. */
    nextCheck: string | null;
  };
  projects: {
    id: string;
    name: string;
    lastBackup: string | null;
    backups: number;
    problem: string | null;
    lastAutoBackup: string | null;
    autoBackups: number;
    /** The reason sentence only; the page adds "Last automatic backup failed: ". Never a path. */
    autoFailure: string | null;
  }[];
}
/** Answer of GET /api/backup/projects/:id/preview (200 either way). */
export type BackupPreview =
  | {
      ok: true;
      ignored: { entries: { path: string; files: number; bytes: number }[] } & GroupTotal;
      alwaysIncluded: {
        categories: {
          category: IncludeCategory;
          label: string;
          files: number;
          bytes: number;
          tracked: number;
          untracked: number;
        }[];
        /** At most 500 file paths for an expandable list. */
        paths: string[];
      } & GroupTotal;
      /** At most 200 entries each; the counts are the full numbers. */
      excluded: { path: string; rule: string; reason: string }[];
      excludedCount: number;
      skipped: { path: string; reason: SkipReason }[];
      skippedCount: number;
      totals: GroupTotal;
    }
  | { ok: false; code: BackupErrorCode; message: string };
export type BackupRunState = "scanning" | "confirm" | "copying" | "done" | "cancelled";
export interface BackupProjectProgress {
  id: string;
  name: string;
  state: "waiting" | "scanning" | "copying" | "done" | "nothing" | "failed" | "cancelled";
  filesTotal: number;
  filesDone: number;
  bytesTotal: number;
  bytesDone: number;
  result: {
    backupId: string;
    folder: string;
    files: number;
    bytes: number;
    groups: { ignored: GroupTotal; alwaysIncluded: GroupTotal };
    skipped: { path: string; reason: SkipReason }[];
    skippedCount: number;
  } | null;
  error: { code: BackupErrorCode; message: string } | null;
  /** The oldest backup, when more than 5 exist: the page asks whether to remove it. */
  prune: { backupId: string; createdAt: string } | null;
  notice: string | null;
}
export interface BackupRun {
  runId: string;
  kind: "manual" | "auto";
  state: BackupRunState;
  /** Set while state is "confirm". */
  large: GroupTotal | null;
  projects: BackupProjectProgress[];
}
/** Answer of POST /api/backup/runs (202) and of the refusals (400, 409). */
export type StartRunAnswer = { ok: true; runId: string } | { ok: false; code: string; message: string };

// ---- Restore (#67, ADR 0008) ----
export type RestoreMarker = "new" | "overwrite" | "identical" | "refused" | "unreadable" | "in-git" | "not-in-git";
export type RestoreRefusal = "bad-path" | "duplicate" | "not-ignored" | "link" | "not-a-file" | "unreadable-in-project";
export type RestoreFailure =
  | "changed-since-review"
  | "now-exists"
  | "not-ignored"
  | "link"
  | "backup-file-changed"
  | "no-permission"
  | "disk-full"
  | "locked"
  | "write-failed";
export type RestoreBlockCode =
  | "clone-first"
  | "damaged"
  | "folder-not-set"
  | "folder-missing"
  | "git-missing"
  | "git-failed"
  | "failed";

/** GET /api/restore */
export interface RestoreStatus {
  folder: { set: boolean; problem: "not-set" | "missing" | null; path: string | null };
  /** The automatic backup folder (#68), same shape as `folder`. */
  autoFolder: { set: boolean; problem: "not-set" | "missing" | null; path: string | null };
  /** The id of the review that is being made or written, if any. */
  active: string | null;
  projects: {
    id: string;
    name: string;
    backups: {
      backupId: string;
      createdAt: string | null;
      kind: "manual" | "auto" | null;
      files: number;
      bytes: number;
      /** Files of the backup that Headquarters may write back (source "ignored"). */
      restorable: number;
      damaged: boolean;
      /** Which backup folder holds it. */
      folder: "manual" | "auto";
    }[];
  }[];
}

/** GET /api/restore/reviews/:id */
export interface RestoreReview {
  reviewId: string;
  project: string;
  backupId: string;
  folder: "manual" | "auto";
  state: "reviewing" | "ready" | "blocked" | "writing" | "done" | "expired";
  blocked: { code: RestoreBlockCode; message: string } | null;
  progress: { done: number; total: number; bytesDone: number; bytesTotal: number } | null;
  summary: Record<RestoreMarker, number> & { newBytes: number; overwriteBytes: number };
  /** The "files" folder of the backup, for the in-git and not-in-git groups (D11 allows showing it). */
  backupFilesFolder: string | null;
  result: {
    written: number;
    overwritten: number;
    skipped: number;
    failed: number;
    failures: { path: string; reason: RestoreFailure }[];
    logNotice: string | null;
  } | null;
}

/** GET /api/restore/reviews/:id/files?group=&offset=&limit= */
export interface RestoreFileRow {
  /** Index of the entry in the manifest; fixed for the whole review. */
  i: number;
  path: string;
  size: number;
  marker: RestoreMarker;
  reason: string | null;
}
export interface RestoreFilesAnswer {
  rows: RestoreFileRow[];
  total: number;
}

/** POST /api/restore/reviews answers 202 with { reviewId }, or { ok: false, code } with 400, 404 or 409. */
export interface RestoreApplyBody {
  /** Entries (indices) with marker "overwrite" that the owner ticked. */
  overwrite: number[];
  /** Entries with marker "new" that the owner unticked. */
  skipNew: number[];
  /** The counts the button text shows: new files and overwritten files that will be written. */
  expect: { new: number; overwrite: number };
}

// #45: the Files page (library browser), read-only.
export type FileTypeWord = "Folder" | "Image" | "Text" | "Other" | "Link";
export type FileNote = "refused-link" | "unreadable" | "not-available";
export interface FileRow {
  /** The entry name as read; shown as text only. */
  name: string;
  type: FileTypeWord;
  note: FileNote | null;
  /** True when the name is a link that opens this folder. */
  opens: boolean;
  /** Bytes; null for folders, links to folders and rows that were not read. */
  size: number | null;
  /** ISO 8601 (UTC); null when not read. */
  modified: string | null;
}
export type FilesAnswer =
  | {
      ok: true;
      project: { id: string; name: string };
      /** Clean segments below the project folder; [] is the top folder. */
      path: string[];
      hidden: boolean;
      total: number;
      page: number;
      pageCount: number;
      pageSize: number;
      rows: FileRow[];
    }
  | { ok: false; kind: "registry"; message: string; problems: string[] }
  | { ok: false; kind: "refused" | "not-found" | "unreadable"; message: string };

// #46: open a file or folder of a project in the PC's default app (ADR 0009).
export interface OpenRequest {
  /** Relative to the project folder, "/"-separated, as in the files route. */
  path: string;
}
export type OpenCode =
  | "invalid"
  | "too-long"
  | "registry"
  | "folder-missing"
  | "refused"
  | "type-refused"
  | "missing"
  | "busy"
  | "no-app"
  | "cancelled"
  | "failed"
  | "not-supported"
  | "not-a-file"
  | "no-editor"
  | "editor-failed";
export type OpenAnswer = { ok: true; name: string } | { ok: false; code: OpenCode; message: string };

/** #92: saving the editor program. Body of POST /api/settings/editor is exactly { path }. */
export type EditorCode =
  | "invalid"
  | "not-absolute"
  | "not-found"
  | "not-exe"
  | "refused-program"
  | "inside-folder"
  | "failed";
export type SaveEditorAnswer = { ok: true; editor: string } | { ok: false; code: EditorCode; message: string };
/** POST /api/settings/editor-dialog (body {}): the path is untrusted text until it is saved. */
export type EditorDialogAnswer =
  | { ok: true; path: string | null }
  | {
      ok: false;
      code: "invalid" | "busy" | "not-supported" | "timeout" | "failed" | "path-refused";
      message: string;
    };

/** #48 (ADR 0012): starting and stopping a project's command. */
export type RunState = "stopped" | "starting" | "running" | "stopping" | "failed";
export type RunFailCode =
  | "registry"
  | "not-command"
  | "no-run"
  | "folder-missing"
  | "not-found"
  | "no-permission"
  | "batch-file"
  | "npm-missing"
  | "start-timeout"
  | "busy"
  | "invalid"
  | "failed";
export interface RunLine {
  seq: number;
  stream: "out" | "err";
  text: string;
  cut: boolean;
}
export interface RunStatus {
  ok: true;
  /** The words of the command, for "Runs: ...". */
  command: string[];
  /** "window": the program opens its own window, so the page shows no Open link. */
  opens: RunOpens;
  state: RunState;
  runId: string | null;
  failure: { code: RunFailCode; message: string } | null;
  exit: { code: number | null; signal: string | null; byStop: boolean; forced: boolean } | null;
  leftover: boolean;
  /** At most 200 lines. */
  lines: RunLine[];
  droppedLines: number;
  /** Always http://localhost or http://127.0.0.1 with a port. */
  address: { url: string; answers: boolean } | null;
  /** Set 60 seconds after the start when the output named no local address. */
  addressNote: "none-yet" | null;
}
export type RunOpens = "web" | "window";
export type RunAnswer = RunStatus | { ok: false; code: RunFailCode; message: string; problems?: string[] };

/** #99: what the owner sees per project: released, in development (GitHub develop) and on this PC (local checkout). */
export interface VersionAnswer {
  /** unknown = GitHub not reachable */
  released: { state: "tag"; tag: string } | { state: "none" } | { state: "unknown" };
  development: { state: "version"; version: string } | { state: "absent"; problem?: string };
  local:
    | { state: "version"; version: string; branch: string | null; problem?: string }
    | { state: "unknown"; problem: string };
}
export type ProjectVersionAnswer =
  | { ok: true; version: VersionAnswer }
  | { ok: false; message: string; problems: string[] };

// ---- Project discovery (#96, ADR 0013) ----
export type ScanGroup = "addable" | "registered" | "refused";
export type ScanRefusal = "not-git" | "no-github-remote" | "bad-id" | "unreadable";
export type ProjectStack = "godot" | "node" | "unknown";
/** One examined folder. The folder name is one segment, never a path; nothing here is an absolute path. */
export interface ScanRow {
  /** Opaque, valid only with its review id. */
  rowId: string;
  folderName: string;
  group: ScanGroup;
  /** Group "refused" only. */
  reason?: ScanRefusal;
  /** Plain words for the reason, for example "No GitHub remote". */
  reasonText?: string;
  /** For example "same repo as Cozy Aquarium", "registered as Cozy Aquarium", "no way to run set". */
  note?: string;
  /** The default tick: addable and not a duplicate. */
  ticked: boolean;
  name?: string;
  id?: string;
  repo?: string;
  defaultBranch?: string;
  stack?: ProjectStack;
  aiTeam?: boolean;
  /** null = no way to run set. */
  run?: { words: string[]; opens: RunOpens } | null;
  translations?: "po" | "json-ink" | "none";
}
export type ScanAnswer =
  | { ok: true; reviewId: string; rows: ScanRow[]; examined: number; truncated: boolean; notEntered: number }
  | {
      ok: false;
      code: "folder-not-found" | "registry-invalid" | "not-a-project" | "bad-path" | "unreadable" | "invalid";
      message: string;
      hint?: string;
    };
/** Answer of POST /api/discover/folder-dialog (#97): a review, "cancelled", or a refusal. */
export type FolderScanAnswer =
  | ScanAnswer
  | { ok: true; cancelled: true }
  | { ok: false; code: "busy" | "timeout" | "failed" | "not-supported"; message: string };
/** Body of POST /api/discover/add (exactly these two keys). */
export interface AddRequest {
  reviewId: string;
  rowIds: string[];
}
export type AddAnswer =
  | { ok: true; added: { name: string; id: string }[]; skipped: { name: string; note: string }[] }
  | {
      ok: false;
      code: "registry-invalid" | "review-expired" | "write-failed" | "internal" | "invalid";
      message: string;
    };

/** #121 Messages (ADR 0021). Read only; the channel store file itself never reaches the page. */
export type MessageAccount = "C" | "P" | "L";
export interface MessageThreadHead {
  /** 32 hex characters. */
  id: string;
  /** null: "Any session". */
  title: string | null;
  account: MessageAccount | null;
}
export interface MessageThreadRow extends MessageThreadHead {
  /** ISO; null when invalid. */
  time: string | null;
  /** One line, at most 200 characters. */
  preview: string;
  openQuestion: boolean;
  openTask: boolean;
}
export interface ChannelMessage {
  id: string;
  sender: "you-phone" | "you-voice" | "session" | "automated";
  time: string | null;
  text: string;
  choices: string[];
  answer: { text: string; by: "phone" | "voice" | "pc" } | null;
  /** The text, a choice or the answer was cut: "Show all". */
  cut: boolean;
  mark: "waiting-answer" | "not-picked-up" | "too-old" | null;
}
export type MessagesUnreadable = { ok: false; code: "unreadable" };
/** Answer of GET /api/messages. */
export type MessageThreadsAnswer =
  | { ok: true; threads: MessageThreadRow[]; next: string | null; someUnreadable: boolean }
  | MessagesUnreadable;
/** Answer of GET /api/messages/:thread. */
export type MessageThreadAnswer =
  | {
      ok: true;
      thread: MessageThreadHead;
      messages: ChannelMessage[];
      older: string | null;
      reset: boolean;
      someUnreadable: boolean;
    }
  | MessagesUnreadable;
/** Answer of GET /api/messages/:thread/text?message=<id>. */
export type MessageTextAnswer =
  | { ok: true; text: string; choices: string[]; answer: string | null }
  | MessagesUnreadable;
