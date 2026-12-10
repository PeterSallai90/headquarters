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
