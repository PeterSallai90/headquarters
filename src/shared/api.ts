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
