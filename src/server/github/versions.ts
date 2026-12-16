// #99 (ADR 0005 addendum): the released version (newest tags) and the develop version (two files) in one read.
import type { VersionAnswer } from "../../shared/api.ts";
import { highestVersionTag, parseGodotVersion, parsePackageVersion } from "../../shared/version.ts";
import { FAILURES, type GithubFailure } from "./failures.ts";
import type { GhRunner } from "./gh.ts";
import { ghGraphql } from "./graphql.ts";

export const VERSION_QUERY =
  "query($owner: String!, $name: String!, $tagPrefix: String!, $tagQuery: String!, $godot: String!, $pkg: String!) { repository(owner: $owner, name: $name) { refs(refPrefix: $tagPrefix, query: $tagQuery, first: 100, orderBy: {field: TAG_COMMIT_DATE, direction: DESC}) { nodes { name } } godot: object(expression: $godot) { ... on Blob { text byteSize isBinary isTruncated } } pkg: object(expression: $pkg) { ... on Blob { text byteSize isBinary isTruncated } } } }";

const MAX_FILE_BYTES = 1024 * 1024;

export type RemoteVersion =
  | { ok: true; released: VersionAnswer["released"]; development: VersionAnswer["development"] }
  | { ok: false; failure: GithubFailure };

const rec = (v: unknown): Record<string, unknown> | undefined =>
  typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;

/** Reads one file blob; returns undefined when the file does not exist. */
function developmentOf(
  blob: Record<string, unknown> | undefined,
  parse: (text: string) => { ok: true; version: string } | { ok: false; message: string },
  name: string,
  branch: string,
): VersionAnswer["development"] {
  const text = blob?.text;
  if (
    blob?.isBinary !== false ||
    blob.isTruncated !== false ||
    typeof blob.byteSize !== "number" ||
    blob.byteSize > MAX_FILE_BYTES ||
    typeof text !== "string"
  )
    return { state: "absent", problem: `On the ${branch} branch: ${name} cannot be read.` };
  const r = parse(text);
  return r.ok
    ? { state: "version", version: r.version }
    : { state: "absent", problem: `On the ${branch} branch: ${r.message}` };
}

export async function readRemoteVersion(gh: GhRunner, repo: string, branch: string): Promise<RemoteVersion> {
  const [owner, name] = repo.split("/");
  const r = await ghGraphql(
    gh,
    VERSION_QUERY,
    {
      owner: owner ?? "",
      name: name ?? "",
      tagPrefix: "refs/tags/",
      tagQuery: "v",
      godot: `${branch}:game/project.godot`,
      pkg: `${branch}:package.json`,
    },
    { timeoutMs: 5000, maxBytes: 2 * 1024 * 1024 },
  );
  if (!r.ok) return { ok: false, failure: r.failure };
  const repository = rec(rec(r.data)?.repository);
  const nodes = rec(repository?.refs)?.nodes;
  if (!repository || !Array.isArray(nodes)) return { ok: false, failure: FAILURES["bad-output"] };
  const names: string[] = [];
  for (const n of nodes) {
    const t = rec(n)?.name;
    if (typeof t === "string") names.push(t);
  }
  const best = highestVersionTag(names);
  const released: VersionAnswer["released"] = best === null ? { state: "none" } : { state: "tag", tag: `v${best}` };
  const godot = rec(repository.godot);
  const pkg = rec(repository.pkg);
  const development: VersionAnswer["development"] = godot
    ? developmentOf(godot, parseGodotVersion, "game/project.godot", branch)
    : pkg
      ? developmentOf(pkg, parsePackageVersion, "package.json", branch)
      : { state: "absent" };
  return { ok: true, released, development };
}
