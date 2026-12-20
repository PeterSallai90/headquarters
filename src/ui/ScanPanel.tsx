import { useState } from "react";
import type { AddAnswer, FolderScanAnswer, ScanAnswer, ScanRow } from "../shared/api.ts";
import FolderBrowser from "./FolderBrowser.tsx";
import { Link, navigate } from "./router.tsx";

type Review = Extract<ScanAnswer, { ok: true }>;
type Added = Extract<AddAnswer, { ok: true }>;
type View =
  | { state: "idle" }
  | { state: "scanning" }
  | { state: "review"; review: Review; ticked: Set<string> }
  | { state: "adding"; review: Review; ticked: Set<string> }
  | { state: "added"; result: Added };

const NO_RUN = /no way to run set/i;
const GROUPS = [
  { group: "addable", title: "Can be added" },
  { group: "registered", title: "Already registered" },
  { group: "refused", title: "Cannot be added" },
] as const;

function RowView({ row, ticked, onToggle }: { row: ScanRow; ticked: boolean; onToggle: () => void }) {
  const wrap = { overflowWrap: "anywhere" as const };
  if (row.group !== "addable") {
    return (
      <li style={wrap}>
        <strong>{row.name ?? row.folderName}</strong> <span>(folder {row.folderName})</span>{" "}
        {row.reasonText && <span>{row.reasonText}</span>}
        {row.note && <span> {row.note}</span>}
      </li>
    );
  }
  return (
    <li style={wrap}>
      <label>
        <input
          type="checkbox"
          checked={ticked}
          onChange={onToggle}
          aria-label={`Add ${row.name ?? row.folderName}`}
        />{" "}
      </label>
      <strong>{row.name}</strong> <span>{row.repo}</span> <span>Stack: {row.stack}</span>{" "}
      <span>{row.aiTeam ? "AI team: yes" : "AI team: no"}</span>{" "}
      {row.run ? (
        <>
          <span>Run: {row.run.words.join(" ")}</span> <span>opens {row.run.opens}</span>
        </>
      ) : (
        <span>no way to run set</span>
      )}{" "}
      <span>Translations: {row.translations}</span> <span>Folder: {row.folderName}</span>
      {row.note && !NO_RUN.test(row.note) && <span> {row.note}</span>}
    </li>
  );
}

/**
 * "Find projects" and the review it leads to (#100). Nothing starts a scan until the owner clicks. The rows come from
 * the server (never an absolute path) and are shown as plain text only.
 */
export default function ScanPanel({ onShowList }: { onShowList?: () => void }) {
  const [view, setView] = useState<View>({ state: "idle" });
  const [message, setMessage] = useState<string | null>(null);
  const [code, setCode] = useState<string | null>(null);
  const [hint, setHint] = useState<string | null>(null);
  const [reading, setReading] = useState(false);
  const [browsing, setBrowsing] = useState(false);

  /** Sends one request and shows its answer; "not-supported" opens the in-page folder browser (#97). */
  async function ask(url: string, body: string, failure: string, folder: boolean) {
    setView({ state: "scanning" });
    setReading(folder);
    setMessage(null);
    setCode(null);
    setHint(null);
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body,
      });
      const answer = (await res.json()) as FolderScanAnswer;
      if (answer.ok && "cancelled" in answer) {
        setView({ state: "idle" });
        return;
      }
      if (answer.ok) {
        const ticked = new Set(answer.rows.filter((r) => r.group === "addable" && r.ticked).map((r) => r.rowId));
        setView({ state: "review", review: answer, ticked });
        return;
      }
      if (answer.code === "not-supported" && url.endsWith("/folder-dialog")) {
        setBrowsing(true);
      } else {
        setCode(answer.code);
        setMessage(answer.message);
        if ("hint" in answer && answer.hint) setHint(answer.hint);
      }
    } catch {
      setMessage(failure);
    }
    setView({ state: "idle" });
  }

  const find = () =>
    ask("/api/discover/scan", "{}", "Could not look for projects. Check that Headquarters is still running.", false);
  const addFolder = () =>
    ask(
      "/api/discover/folder-dialog",
      "{}",
      "Could not read the folder. Check that Headquarters is still running.",
      true,
    );
  const pickedFolder = (folder: string) => {
    setBrowsing(false);
    return ask(
      "/api/discover/folder",
      JSON.stringify({ path: folder }),
      "Could not read the folder. Check that Headquarters is still running.",
      true,
    );
  };

  async function add(review: Review, ticked: Set<string>) {
    setView({ state: "adding", review, ticked });
    setMessage(null);
    setCode(null);
    const rowIds = review.rows.filter((r) => ticked.has(r.rowId)).map((r) => r.rowId);
    try {
      const res = await fetch("/api/discover/add", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reviewId: review.reviewId, rowIds }),
      });
      const answer = (await res.json()) as AddAnswer;
      if (answer.ok) {
        setView({ state: "added", result: answer });
        return;
      }
      setMessage(answer.message);
      if (answer.code === "review-expired") {
        setCode(answer.code);
        setView({ state: "idle" });
        return;
      }
    } catch {
      setMessage("The projects could not be added. Check that Headquarters is still running.");
    }
    setView({ state: "review", review, ticked });
  }

  function toggle(id: string) {
    setView((prev) => {
      if (prev.state !== "review") return prev;
      const ticked = new Set(prev.ticked);
      if (!ticked.delete(id)) ticked.add(id);
      return { ...prev, ticked };
    });
  }

  const showList = (e: { preventDefault: () => void }) => {
    e.preventDefault();
    if (onShowList) onShowList();
    else navigate("/");
  };

  const busyNow = view.state === "scanning" || view.state === "adding";
  return (
    <div>
      <button type="button" disabled={busyNow} onClick={find}>
        Find projects
      </button>{" "}
      <button type="button" disabled={busyNow} onClick={addFolder}>
        Add a project folder...
      </button>
      {browsing && <FolderBrowser onUse={pickedFolder} onClose={() => setBrowsing(false)} busy={busyNow} />}
      {view.state === "scanning" && <p>{reading ? "Reading the folder..." : "Looking in your projects folder..."}</p>}
      {code === "folder-not-found" ? (
        <p>
          Projects folder not found. <Link to="/settings">Choose it in Settings</Link>
        </p>
      ) : code === "registry-invalid" && view.state === "idle" ? (
        <p>Fix config/local/projects.json first</p>
      ) : (
        message && <p>{message}</p>
      )}
      {hint && <p>{hint}</p>}
      {(view.state === "review" || view.state === "adding") && (
        <ReviewView
          review={view.review}
          ticked={view.ticked}
          busy={view.state === "adding"}
          onToggle={toggle}
          onAdd={() => add(view.review, view.ticked)}
        />
      )}
      {view.state === "added" && (
        <div>
          <p>
            {view.result.added.length} {view.result.added.length === 1 ? "project" : "projects"} added
          </p>
          <ul>
            {view.result.added.map((a) => (
              <li key={a.id}>{a.name}</li>
            ))}
          </ul>
          {view.result.skipped.length > 0 && (
            <>
              <p>Not added:</p>
              <ul>
                {view.result.skipped.map((s, i) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: a static list of text lines
                  <li key={i} style={{ overflowWrap: "anywhere" }}>
                    {s.name}: {s.note}
                  </li>
                ))}
              </ul>
            </>
          )}
          <a href="/" onClick={showList}>
            Go to the project list
          </a>
        </div>
      )}
    </div>
  );
}

function ReviewView({
  review,
  ticked,
  busy,
  onToggle,
  onAdd,
}: {
  review: Review;
  ticked: Set<string>;
  busy: boolean;
  onToggle: (id: string) => void;
  onAdd: () => void;
}) {
  const count = review.rows.filter((r) => r.group === "addable" && ticked.has(r.rowId)).length;
  const hasAddable = review.rows.some((r) => r.group === "addable");
  return (
    <div>
      {!hasAddable && <p>No projects found in this folder</p>}
      {review.truncated && <p>The folder holds more entries than were looked at: showing the first 200.</p>}
      {review.notEntered > 0 && <p>{review.notEntered} more not looked at.</p>}
      {GROUPS.map(({ group, title }) => {
        const rows = review.rows.filter((r) => r.group === group);
        if (rows.length === 0) return null;
        return (
          <section key={group}>
            <h3>{title}</h3>
            <ul style={{ maxHeight: "30em", overflowY: "auto" }}>
              {rows.map((r) => (
                <RowView key={r.rowId} row={r} ticked={ticked.has(r.rowId)} onToggle={() => onToggle(r.rowId)} />
              ))}
            </ul>
          </section>
        );
      })}
      {hasAddable && (
        <button type="button" disabled={busy || count === 0} onClick={onAdd}>
          Add selected ({count})
        </button>
      )}
    </div>
  );
}
