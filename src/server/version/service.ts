// #99: combines the GitHub read and the local read. GitHub results are cached (5 minutes, 30 seconds after a
// failure), the local read for 3 seconds, so a pull shows after a reload. Concurrent calls share one promise.
import type { VersionAnswer } from "../../shared/api.ts";
import { createGhRunner, type GhRunner } from "../github/gh.ts";
import { readRemoteVersion } from "../github/versions.ts";
import type { Registry } from "../registry.ts";
import { readLocalVersion } from "./local-version.ts";

export interface VersionService {
  /** undefined: the registry is not usable or the id is unknown. */
  read(projectId: string): Promise<VersionAnswer | undefined>;
}

const OK_MS = 5 * 60_000;
const FAIL_MS = 30_000;
const LOCAL_MS = 3_000;

type Remote = { released: VersionAnswer["released"]; development: VersionAnswer["development"] };
interface Entry<T> {
  at: number;
  ttl: number;
  value: Promise<T>;
}

export function createVersionService(opts: {
  registry: Registry;
  gh: GhRunner;
  git?: GhRunner;
  now?: () => number;
}): VersionService {
  const now = opts.now ?? Date.now;
  const git = opts.git ?? createGhRunner({ command: "git" });
  const remotes = new Map<string, Entry<Remote>>();
  const locals = new Map<string, Entry<VersionAnswer["local"]>>();

  function cached<T>(map: Map<string, Entry<T>>, key: string, load: () => Promise<{ value: T; ttl: number }>) {
    const hit = map.get(key);
    if (hit && now() - hit.at < hit.ttl) return hit.value;
    const entry: Entry<T> = { at: now(), ttl: Number.POSITIVE_INFINITY, value: undefined as never };
    entry.value = load().then(({ value, ttl }) => {
      entry.ttl = ttl;
      return value;
    });
    entry.value.catch(() => {
      if (map.get(key) === entry) map.delete(key);
    });
    map.set(key, entry);
    return entry.value;
  }

  return {
    async read(projectId) {
      const state = opts.registry.state();
      if (!state.ok) return undefined;
      const project = state.projects.find((p) => p.id === projectId);
      if (!project) return undefined;
      const remote = cached(remotes, `${project.id}|${project.repo}|${project.defaultBranch}`, async () => {
        const r = await readRemoteVersion(opts.gh, project.repo, project.defaultBranch);
        if (r.ok) return { value: { released: r.released, development: r.development }, ttl: OK_MS };
        console.warn(`Version read failed (${r.failure.code})`);
        const value: Remote = { released: { state: "unknown" }, development: { state: "absent" } };
        return { value, ttl: FAIL_MS };
      });
      const local = cached(locals, project.id, async () => ({
        value: await readLocalVersion(opts.registry, git, project.id),
        ttl: LOCAL_MS,
      }));
      const [r, l] = await Promise.all([remote, local]);
      return { released: r.released, development: r.development, local: l };
    },
  };
}
