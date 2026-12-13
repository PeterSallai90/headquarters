import { Fragment, useEffect, useRef, useState } from "react";
import type { FileNote, FileRow, FilesAnswer, OpenAnswer } from "../shared/api.ts";
import { filesHref, showingText } from "../shared/files.ts";
import { formatBytes, formatDateTime } from "../shared/format.ts";
import { openableName } from "../shared/open-rules.ts";
import { Link, navigate, useSearch } from "./router.tsx";

type Load = { state: "loading" } | { state: "failed" } | { state: "missing" } | { state: "done"; answer: FilesAnswer };

const NOTE_TEXT: Record<FileNote, string> = {
  "refused-link": "Refused: points outside the project",
  unreadable: "Cannot be read",
  "not-available": "Not available",
};
const NO_OPEN = "This type cannot be opened from here.";
const OPEN_FAILED = "The item could not be opened.";
/** Folders, links to folders and files of an allowed type, unless the row carries a note. */
const canOpen = (r: FileRow): boolean => r.note === null && (r.type === "Folder" || r.opens || openableName(r.name));
type OpenState = { pending: boolean; message: string | null; missing: boolean; settingsLink?: boolean };
const EDITOR_DONE = "Opened in the editor.";
const EDITOR_FAILED = "The editor could not be started. Check it in Settings.";
const MISSING = "The folder of this project was not found. Check the project list.";

export default function ProjectFiles({ id }: { id: string }) {
  const search = useSearch();
  const [load, setLoad] = useState<Load>({ state: "loading" });
  const [reloads, setReloads] = useState(0);
  const [opening, setOpening] = useState<Record<string, OpenState>>({});
  const busy = useRef(new Set<string>());
  const [editing, setEditing] = useState<Record<string, OpenState>>({});
  const editBusy = useRef(new Set<string>());
  const generation = useRef(0);

  // biome-ignore lint/correctness/useExhaustiveDependencies: reloads re-runs the load after a missing file
  useEffect(() => {
    const controller = new AbortController();
    setLoad({ state: "loading" });
    setOpening({});
    setEditing({});
    busy.current.clear();
    editBusy.current.clear();
    generation.current += 1; // answers to earlier open requests are ignored
    // The query goes to the server unchanged; only the server checks it.
    const from = new URLSearchParams(search);
    const to = new URLSearchParams();
    for (const key of ["path", "page", "hidden"]) {
      const v = from.get(key);
      if (v !== null) to.set(key, v);
    }
    const q = to.toString();
    fetch(`/api/projects/${encodeURIComponent(id)}/files${q === "" ? "" : `?${q}`}`, {
      signal: controller.signal,
      cache: "no-store",
    })
      .then(async (res) => {
        if (res.status === 404) {
          if (!controller.signal.aborted) setLoad({ state: "missing" });
          return;
        }
        const body = (await res.json()) as FilesAnswer;
        if (!controller.signal.aborted) setLoad({ state: "done", answer: body });
      })
      .catch(() => {
        if (!controller.signal.aborted) setLoad({ state: "failed" });
      });
    return () => controller.abort();
  }, [id, search, reloads]);

  function openItem(dir: string[], name: string) {
    const key = [...dir, name].join("/");
    const run = generation.current;
    if (busy.current.has(key)) return; // a double click sends one request
    busy.current.add(key);
    const set = (o: OpenState) => {
      if (run === generation.current) setOpening((m) => ({ ...m, [key]: o }));
    };
    set({ pending: true, message: null, missing: false });
    fetch(`/api/projects/${encodeURIComponent(id)}/open`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path: [...dir, name].join("/") }),
    })
      .then(async (res) => {
        const type = res.headers.get("content-type") ?? "";
        if (!/json/i.test(type)) {
          return set({
            pending: false,
            message: res.status === 404 ? "Project not found." : OPEN_FAILED,
            missing: false,
          });
        }
        const body = (await res.json()) as OpenAnswer;
        if (body.ok === true) return set({ pending: false, message: `Opened ${body.name}.`, missing: false });
        set({ pending: false, message: body.message, missing: body.code === "missing" });
      })
      .catch(() => set({ pending: false, message: OPEN_FAILED, missing: false }))
      .finally(() => {
        if (run === generation.current) busy.current.delete(key);
      });
  }

  function openInEditor(dir: string[], name: string) {
    const key = [...dir, name].join("/");
    const run = generation.current;
    if (editBusy.current.has(key)) return;
    editBusy.current.add(key);
    const set = (o: OpenState) => {
      if (run === generation.current) setEditing((m) => ({ ...m, [key]: o }));
    };
    set({ pending: true, message: null, missing: false });
    fetch(`/api/projects/${encodeURIComponent(id)}/open-editor`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path: key }),
    })
      .then(async (res) => {
        if (!/json/i.test(res.headers.get("content-type") ?? "")) {
          return set({
            pending: false,
            message: res.status === 404 ? "Project not found." : EDITOR_FAILED,
            missing: false,
          });
        }
        const body = (await res.json()) as OpenAnswer;
        if (body.ok === true) return set({ pending: false, message: EDITOR_DONE, missing: false });
        set({
          pending: false,
          message: body.message,
          missing: body.code === "missing",
          settingsLink: body.code === "no-editor",
        });
      })
      .catch(() => set({ pending: false, message: EDITOR_FAILED, missing: false }))
      .finally(() => {
        if (run === generation.current) editBusy.current.delete(key);
      });
  }

  const home = <Link to={`/projects/${encodeURIComponent(id)}`}>Back to the project</Link>;
  const top = <Link to={filesHref(id, { path: [], page: 1, hidden: false })}>Back to the top folder</Link>;
  if (load.state === "loading") return null;
  if (load.state === "failed") {
    return (
      <div>
        <div>Could not load the files.</div>
        {home}
      </div>
    );
  }
  if (load.state === "missing" || (load.answer.ok === false && load.answer.kind === "registry")) {
    return (
      <div>
        <div>{MISSING}</div>
        {home}
      </div>
    );
  }
  const a = load.answer;
  if (!a.ok) {
    return (
      <div>
        <div>{a.message}</div>
        {a.kind === "unreadable" ? home : top}
      </div>
    );
  }

  const href = (path: string[], page = 1) => filesHref(id, { path, page, hidden: a.hidden });
  const first = (a.page - 1) * a.pageSize + 1;
  const last = Math.min(a.page * a.pageSize, a.total);
  return (
    <div>
      <h2>Files</h2>
      <p>
        <Link to={href([])}>{a.project.name}</Link>
        {a.path.map((seg, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: segments can repeat; the position is the identity
          <Fragment key={i}>
            {" / "}
            <Link to={href(a.path.slice(0, i + 1))}>{seg}</Link>
          </Fragment>
        ))}
      </p>
      {a.path.length > 0 && (
        <p>
          <Link to={href(a.path.slice(0, -1))}>Up one folder</Link>
        </p>
      )}
      <p>
        <label>
          <input
            type="checkbox"
            checked={a.hidden}
            onChange={() => navigate(filesHref(id, { path: a.path, page: 1, hidden: !a.hidden }))}
          />{" "}
          Show hidden entries
        </label>
      </p>
      {a.total === 0 ? (
        <p>This folder is empty.</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th>Name</th>
              <th>Type</th>
              <th>Size</th>
              <th>Last changed</th>
            </tr>
          </thead>
          <tbody>
            {a.rows.map((r) => {
              const rowKey = [...a.path, r.name].join("/");
              return (
                <tr key={r.name}>
                  <td>
                    {r.opens ? <Link to={href([...a.path, r.name])}>{r.name}</Link> : r.name}
                    {r.note !== null && <span style={{ color: "#666" }}> {NOTE_TEXT[r.note]}</span>}
                    {canOpen(r) ? (
                      <input
                        style={{ marginLeft: "0.5em" }}
                        type="button"
                        value="Open"
                        disabled={opening[rowKey]?.pending === true}
                        onClick={() => openItem(a.path, r.name)}
                      />
                    ) : (
                      r.note === null && <span style={{ color: "#666", marginLeft: "0.5em" }}>{NO_OPEN}</span>
                    )}
                    {r.note === null && r.type !== "Folder" && r.type !== "Link" && (
                      <input
                        style={{ marginLeft: "0.5em" }}
                        type="button"
                        value="Open in editor"
                        disabled={editing[rowKey]?.pending === true}
                        onClick={() => openInEditor(a.path, r.name)}
                      />
                    )}
                    {opening[rowKey]?.message != null && <span> {opening[rowKey]?.message}</span>}
                    {editing[rowKey]?.message != null && <span> {editing[rowKey]?.message}</span>}
                    {editing[rowKey]?.settingsLink === true && (
                      <span>
                        {" "}
                        <Link to="/settings">Open Settings</Link>
                      </span>
                    )}
                    {opening[rowKey]?.missing === true && (
                      <>
                        {" "}
                        <button type="button" onClick={() => setReloads((n) => n + 1)}>
                          Reload the list
                        </button>
                      </>
                    )}
                  </td>
                  <td>{r.type}</td>
                  <td>{r.size === null ? "-" : formatBytes(r.size)}</td>
                  <td>{r.modified === null ? "-" : formatDateTime(r.modified)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      {a.pageCount > 1 && (
        <p>
          <span>{showingText(first, last, a.total)}</span>{" "}
          {a.page > 1 && <Link to={href(a.path, a.page - 1)}>Previous</Link>}{" "}
          {a.page < a.pageCount && <Link to={href(a.path, a.page + 1)}>Next</Link>}
        </p>
      )}
      {home}
    </div>
  );
}
