// The one writer of config/local/projects.json (ADR 0003 addendum for #96). It only appends new project objects after
// the owner confirmed them; the bytes of the existing entries are kept as they are. One write at a time, the file is
// read again inside the chain, an invalid file is never written, and the write is atomic.
import fs from "node:fs";
import path from "node:path";
import { isDeepStrictEqual, promisify } from "node:util";
import { writeFileAtomic } from "./atomic-file.ts";
import { REGISTRY_LABEL } from "./config.ts";
import { isInside } from "./project-path.ts";
import { freeProjectId, type Project, parseRegistry, type Registry } from "./registry.ts";

export type AppendResult =
  | { ok: true; added: Project[]; skipped: { entry: Project; note: string }[] }
  | { ok: false; code: "registry-invalid" | "write-failed" | "internal"; message: string };

export interface RegistryWriter {
  /** Appends the entries that are not in the file yet. Never rejects. */
  append(entries: Project[]): Promise<AppendResult>;
}
export interface RegistryWriterOptions {
  /** Tests only: replaces fs.promises.rename. */
  fs?: { rename?: (from: string, to: string) => Promise<void> };
}

const MAX_BYTES = 1024 * 1024;
const realpath = promisify(fs.realpath.native);
const FIX = `Fix ${REGISTRY_LABEL} first`;
const invalid = (): AppendResult => ({ ok: false, code: "registry-invalid", message: FIX });

async function realOrResolved(folder: string): Promise<string> {
  try {
    return await realpath(folder);
  } catch {
    return path.resolve(folder);
  }
}
const sameFolder = (a: string, b: string) => isInside(a, b) && isInside(b, a);

/** The entry as written: fields in the documented order, `run` left out when there is none. */
function normalize(p: Project): Project {
  const base = { id: p.id, name: p.name, folder: p.folder, repo: p.repo, defaultBranch: p.defaultBranch };
  if (p.run === undefined) return { ...base, translations: p.translations };
  const run = "url" in p.run ? { url: p.run.url } : { command: [...p.run.command], opens: p.run.opens };
  return { ...base, run, translations: p.translations };
}

/** Two-space indentation, `nl` between lines; the run object on one line, as in config/projects.example.json. */
function format(p: Project, nl: string): string {
  const j = (v: unknown) => JSON.stringify(v);
  const fields = [
    `"id": ${j(p.id)}`,
    `"name": ${j(p.name)}`,
    `"folder": ${j(p.folder)}`,
    `"repo": ${j(p.repo)}`,
    `"defaultBranch": ${j(p.defaultBranch)}`,
  ];
  if (p.run !== undefined) {
    fields.push(
      "url" in p.run
        ? `"run": { "url": ${j(p.run.url)} }`
        : `"run": { "command": [${p.run.command.map(j).join(", ")}], "opens": ${j(p.run.opens)} }`,
    );
  }
  fields.push(`"translations": ${j(p.translations)}`);
  return ["  {", ...fields.map((f, i) => `    ${f}${i < fields.length - 1 ? "," : ""}`), "  }"].join(nl);
}

export function createRegistryWriter(
  file: string,
  registry: Registry,
  opts: RegistryWriterOptions = {},
): RegistryWriter {
  let chain: Promise<unknown> = Promise.resolve();

  async function run(entries: Project[]): Promise<AppendResult> {
    // 1. The file as it is now (inside the chain): missing is fine, anything else must be a valid list.
    let text: string | null = null;
    try {
      const bytes = await fs.promises.readFile(file);
      if (bytes.length > MAX_BYTES) return invalid();
      text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") return invalid();
    }
    let old: Project[] = [];
    if (text !== null) {
      const parsed = parseRegistry(text);
      if (!parsed.ok) return invalid();
      old = parsed.projects;
    }

    // 2. Which of the entries are new: not the same real folder or repo as anything in the file or the batch,
    //    and the folder is still a folder (not a link). An id that is taken gets the next free suffix.
    const folders = await Promise.all(old.map((p) => realOrResolved(p.folder)));
    const repos = new Set(old.map((p) => p.repo.toLowerCase()));
    const taken = new Set(old.map((p) => p.id));
    const added: Project[] = [];
    const skipped: { entry: Project; note: string }[] = [];
    for (const entry of entries) {
      const real = await realOrResolved(entry.folder);
      if (folders.some((f) => sameFolder(f, real)) || repos.has(entry.repo.toLowerCase())) {
        skipped.push({ entry, note: "Already registered" });
        continue;
      }
      try {
        const st = await fs.promises.lstat(entry.folder);
        if (!st.isDirectory() || st.isSymbolicLink()) throw new Error("not a folder");
      } catch {
        skipped.push({ entry, note: "Folder no longer found" });
        continue;
      }
      const id = freeProjectId(entry.id, taken);
      taken.add(id);
      folders.push(real);
      repos.add(entry.repo.toLowerCase());
      added.push(normalize({ ...entry, id }));
    }
    if (added.length === 0) return { ok: true, added, skipped };

    // 3. The new text: the old text up to the end of its last entry (or the opening bracket), unchanged.
    const nl = text?.includes("\r\n") ? "\r\n" : "\n";
    const objects = added.map((p) => format(p, nl)).join(`,${nl}`);
    let next: string;
    let keep = "";
    if (text === null) {
      next = `[${nl}${objects}${nl}]${nl}`;
    } else {
      const close = text.lastIndexOf("]");
      let cut = close;
      while (cut > 0 && " \t\r\n".includes(text[cut - 1] as string)) cut--;
      keep = text.slice(0, cut);
      next = `${keep}${old.length > 0 ? "," : ""}${nl}${objects}${nl}${text.slice(close)}`;
    }

    // 4. Verify before writing: it must be valid, hold exactly the old entries and then the new ones.
    const check = parseRegistry(next);
    const internal = (): AppendResult => ({
      ok: false,
      code: "internal",
      message: "The project list could not be updated safely. Nothing was changed.",
    });
    if (!check.ok || !next.startsWith(keep) || Buffer.byteLength(next) > MAX_BYTES) return internal();
    if (!isDeepStrictEqual(check.projects, [...old, ...added])) return internal();

    // 5. Atomic write, then the registry shows the new projects without a restart.
    try {
      await writeFileAtomic(file, next, opts.fs?.rename ? { rename: opts.fs.rename } : {});
    } catch {
      console.error("Saving the project list failed");
      return { ok: false, code: "write-failed", message: "The project list could not be saved. Nothing was changed." };
    }
    await registry.reload();
    console.log(`Project list: ${added.length} added`);
    return { ok: true, added, skipped };
  }

  return {
    append(entries) {
      const result = chain.then(() => run(entries));
      chain = result.catch(() => {});
      return result.catch(
        (): AppendResult => ({
          ok: false,
          code: "internal",
          message: "The project list could not be updated safely. Nothing was changed.",
        }),
      );
    },
  };
}
