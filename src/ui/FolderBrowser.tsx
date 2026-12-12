import { useEffect, useRef, useState } from "react";
import type { FoldersAnswer } from "../shared/api.ts";

type View = { state: "loading" } | { state: "failed" } | { state: "done"; answer: FoldersAnswer; asked: string | null };

const join = (dir: string, name: string) =>
  `${dir}${dir.endsWith("\\") || dir.endsWith("/") ? "" : dir.includes("\\") ? "\\" : "/"}${name}`;

export default function FolderBrowser({
  onUse,
  onClose,
  busy,
}: {
  onUse: (folder: string) => void;
  onClose: () => void;
  busy: boolean;
}) {
  const [target, setTarget] = useState<string | null>(null);
  const [view, setView] = useState<View>({ state: "loading" });
  const lastGood = useRef<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    setView({ state: "loading" });
    const query = target === null ? "" : `?path=${encodeURIComponent(target)}`;
    fetch(`/api/folders${query}`, { signal: controller.signal, cache: "no-store" })
      .then((res) => res.json() as Promise<FoldersAnswer>)
      .then((answer) => {
        if (answer.ok) lastGood.current = target;
        setView({ state: "done", answer, asked: target });
      })
      .catch(() => {
        if (!controller.signal.aborted) setView({ state: "failed" });
      });
    return () => controller.abort();
  }, [target]);

  const close = (
    <button type="button" onClick={onClose}>
      Cancel
    </button>
  );
  if (view.state === "loading") {
    return (
      <div>
        <p>Looking at the folders...</p>
        {close}
      </div>
    );
  }
  if (view.state === "failed") {
    return (
      <div>
        <p>The folders could not be listed.</p>
        {close}
      </div>
    );
  }
  const a = view.answer;
  if (!a.ok) {
    const parent = a.parent;
    return (
      <div>
        {a.path && <p>{a.path}</p>}
        <p>{a.message}</p>
        {a.path !== undefined ? (
          <button type="button" onClick={() => setTarget(parent ?? null)}>
            Up
          </button>
        ) : (
          <button type="button" onClick={() => setTarget(lastGood.current)}>
            Back
          </button>
        )}{" "}
        {close}
      </div>
    );
  }
  return (
    <div>
      {a.path !== null && <p>{a.path}</p>}
      {a.path !== null && (
        <p>
          <button type="button" onClick={() => setTarget(a.parent)}>
            Up
          </button>{" "}
          <button type="button" disabled={busy} onClick={() => onUse(a.path as string)}>
            Use this folder
          </button>
        </p>
      )}
      {a.path === null && (
        <ul>
          {a.drives.map((d) => (
            <li key={d.path}>
              {d.available ? (
                <button type="button" onClick={() => setTarget(d.path)}>
                  {d.path}
                </button>
              ) : (
                <span>
                  <span>{d.path}</span> (unavailable)
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
      {a.path !== null && (
        <ul>
          {a.folders.map((name) => (
            <li key={name}>
              <button type="button" onClick={() => setTarget(join(a.path as string, name))}>
                {name}
              </button>
            </li>
          ))}
        </ul>
      )}
      {a.truncated && <p>Only the first folders are shown (list shortened).</p>}
      {close}
    </div>
  );
}
