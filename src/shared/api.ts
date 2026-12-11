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
export type ProjectAnswer = { ok: true; project: ProjectSummary } | { ok: false; message: string; problems: string[] };

export type GithubErrorCode =
  | "gh-missing"
  | "not-logged-in"
  | "offline"
  | "repo-not-found"
  | "rate-limited"
  | "bad-output"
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
