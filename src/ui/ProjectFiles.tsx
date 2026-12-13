import { Fragment, useEffect, useState } from "react";
import type { FileNote, FilesAnswer } from "../shared/api.ts";
import { filesHref, showingText } from "../shared/files.ts";
import { formatBytes, formatDateTime } from "../shared/format.ts";
import { Link, navigate, useSearch } from "./router.tsx";

type Load = { state: "loading" } | { state: "failed" } | { state: "missing" } | { state: "done"; answer: FilesAnswer };

const NOTE_TEXT: Record<FileNote, string> = {
  "refused-link": "Refused: points outside the project",
  unreadable: "Cannot be read",
  "not-available": "Not available",
};
const MISSING = "The folder of this project was not found. Check the project list.";

export default function ProjectFiles({ id }: { id: string }) {
  const search = useSearch();
  const [load, setLoad] = useState<Load>({ state: "loading" });

  useEffect(() => {
    const controller = new AbortController();
    setLoad({ state: "loading" });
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
  }, [id, search]);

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
            {a.rows.map((r) => (
              <tr key={r.name}>
                <td>
                  {r.opens ? <Link to={href([...a.path, r.name])}>{r.name}</Link> : r.name}
                  {r.note !== null && <span style={{ color: "#666" }}> {NOTE_TEXT[r.note]}</span>}
                </td>
                <td>{r.type}</td>
                <td>{r.size === null ? "-" : formatBytes(r.size)}</td>
                <td>{r.modified === null ? "-" : formatDateTime(r.modified)}</td>
              </tr>
            ))}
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
