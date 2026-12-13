import { useCallback, useEffect, useState } from "react";
import type { BackupPreview, BackupProjectProgress, BackupRun, BackupStatus, StartRunAnswer } from "../shared/api.ts";
import { formatBytes, formatLocalTime } from "../shared/format.ts";
import { Link } from "./router.tsx";

type Load = { state: "loading" } | { state: "failed" } | { state: "done"; status: BackupStatus };
type PreviewLoad = { state: "loading" } | { state: "failed" } | { state: "done"; preview: BackupPreview };

const SKIP_TEXT: Record<string, string> = {
  locked: "in use by another program",
  "no-permission": "no permission to read it",
  gone: "no longer there",
  link: "a link (links are not followed)",
  "name-not-allowed": "its name is not allowed",
  "special-file": "not an ordinary file",
  changed: "kept changing while it was copied",
};

const STATUS_POLL_MS = 15_000;

const post = (url: string, body: unknown) =>
  fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

function Preview({ id }: { id: string }) {
  const [load, setLoad] = useState<PreviewLoad>({ state: "loading" });
  const [showFiles, setShowFiles] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    fetch(`/api/backup/projects/${encodeURIComponent(id)}/preview`, { signal: controller.signal, cache: "no-store" })
      .then((res) => res.json() as Promise<BackupPreview>)
      .then((preview) => setLoad({ state: "done", preview }))
      .catch(() => {
        if (!controller.signal.aborted) setLoad({ state: "failed" });
      });
    return () => controller.abort();
  }, [id]);
  if (load.state === "loading") return <p>Looking at the files...</p>;
  if (load.state === "failed") return <p>The list of files could not be loaded.</p>;
  const p = load.preview;
  if (!p.ok) return <p>{p.message}</p>;
  return (
    <div>
      <h4>Ignored files (not on GitHub)</h4>
      <p>
        {p.ignored.files} files, {formatBytes(p.ignored.bytes)}
      </p>
      <ul>
        {p.ignored.entries.map((e) => (
          <li key={e.path}>
            <span>{e.path}</span>{" "}
            <span>
              {e.files} files, {formatBytes(e.bytes)}
            </span>
          </li>
        ))}
      </ul>
      <h4>Always included</h4>
      <p>
        {p.alwaysIncluded.files} files, {formatBytes(p.alwaysIncluded.bytes)}, even when they are on GitHub
      </p>
      <ul>
        {p.alwaysIncluded.categories.map((c) => (
          <li key={c.category}>
            <span>{c.label}</span>{" "}
            <span>
              {c.files} files, {formatBytes(c.bytes)} ({c.tracked} saved in git, {c.untracked} new)
            </span>
          </li>
        ))}
      </ul>
      {p.alwaysIncluded.paths.length > 0 && (
        <>
          <button type="button" onClick={() => setShowFiles(!showFiles)}>
            {showFiles ? "Hide the file names" : "Show the file names"}
          </button>
          {showFiles && (
            <ul>
              {p.alwaysIncluded.paths.map((f) => (
                <li key={f}>{f}</li>
              ))}
            </ul>
          )}
        </>
      )}
      <h4>Left out</h4>
      <ul>
        {p.excluded.map((e) => (
          <li key={e.path}>
            <span>{e.path}</span> <span>{e.reason}</span>
          </li>
        ))}
      </ul>
      {(p.excludedCount ?? 0) > p.excluded.length && <p>And {p.excludedCount - p.excluded.length} more.</p>}
      {p.skipped.length > 0 && (
        <>
          <h4>Cannot be backed up</h4>
          <ul>
            {p.skipped.map((s) => (
              <li key={s.path}>
                <span>{s.path}</span> <span>{SKIP_TEXT[s.reason] ?? s.reason}</span>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

function Progress({ p, onPrune }: { p: BackupProjectProgress; onPrune: (id: string, backupId: string) => void }) {
  const r = p.result;
  const [keep, setKeep] = useState(false);
  return (
    <div>
      {(p.state === "scanning" || p.state === "waiting") && <p>Waiting...</p>}
      {p.state === "copying" && (
        <p>
          <progress max={Math.max(p.filesTotal, 1)} value={p.filesDone} /> Copying: {p.filesDone} of {p.filesTotal}{" "}
          files
        </p>
      )}
      {p.state === "nothing" && <p>Nothing to back up.</p>}
      {p.state === "cancelled" && <p>Cancelled. Nothing was copied.</p>}
      {p.state === "failed" && p.error && <p>{p.error.message}</p>}
      {p.state === "done" && r && (
        <div>
          <p>
            Backed up {r.files} files ({formatBytes(r.bytes)}) to {r.folder}
            {r.skippedCount > 0 ? `, with ${r.skippedCount} skipped ${r.skippedCount === 1 ? "file" : "files"}` : ""}.
          </p>
          <p>
            Ignored files: {r.groups.ignored.files} ({formatBytes(r.groups.ignored.bytes)}). Always included:{" "}
            {r.groups.alwaysIncluded.files} ({formatBytes(r.groups.alwaysIncluded.bytes)}).
          </p>
          {r.skipped.length > 0 && (
            <ul>
              {r.skipped.map((s) => (
                <li key={s.path}>
                  <span>{s.path}</span> <span>{SKIP_TEXT[s.reason] ?? s.reason}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      {p.prune && !keep && (
        <p>
          You now have more than 5 backups. Remove the backup of {formatLocalTime(p.prune.createdAt)}?{" "}
          <button type="button" onClick={() => p.prune && onPrune(p.id, p.prune.backupId)}>
            Yes, remove it
          </button>{" "}
          <button type="button" onClick={() => setKeep(true)}>
            No, keep it
          </button>{" "}
          <span>You will be asked again after the next backup.</span>
        </p>
      )}
      {p.notice && <p>{p.notice}</p>}
    </div>
  );
}

export default function BackupPanel() {
  const [load, setLoad] = useState<Load>({ state: "loading" });
  const [open, setOpen] = useState<string[]>([]);
  const [runId, setRunId] = useState<string | null>(null);
  const [run, setRun] = useState<BackupRun | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [folderError, setFolderError] = useState<string | null>(null);

  const refresh = useCallback(async (signal?: AbortSignal) => {
    try {
      const res = await fetch("/api/backup", { signal, cache: "no-store" });
      const status = (await res.json()) as BackupStatus;
      if (!Array.isArray(status.projects)) throw new Error("bad answer");
      setLoad({ state: "done", status });
      return status;
    } catch {
      if (!signal?.aborted) setLoad((prev) => (prev.state === "done" ? prev : { state: "failed" }));
      return null;
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void refresh(controller.signal).then((s) => {
      if (s?.activeRun) setRunId(s.activeRun);
    });
    return () => controller.abort();
  }, [refresh]);

  // A run of the scheduler can start while the page is open: look again now and then until a run is attached.
  useEffect(() => {
    if (runId !== null) return;
    const timer = setInterval(() => {
      void refresh().then((s) => {
        if (s?.activeRun) setRunId(s.activeRun);
      });
    }, STATUS_POLL_MS);
    return () => clearInterval(timer);
  }, [runId, refresh]);

  useEffect(() => {
    if (runId === null) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      try {
        const res = await fetch(`/api/backup/runs/${encodeURIComponent(runId)}`, {
          signal: controller.signal,
          cache: "no-store",
        });
        const next = (await res.json()) as BackupRun;
        if (controller.signal.aborted) return;
        setRun(next);
        if (next.state === "done" || next.state === "cancelled") {
          await refresh(controller.signal);
          // The result of an automatic run is not shown here: the home screen shows its date or its failure.
          if (next.kind === "auto" && !controller.signal.aborted) {
            setRun(null);
            setRunId(null);
          }
          return;
        }
      } catch {
        if (controller.signal.aborted) return;
        setError("Headquarters did not answer. Check that it is still running.");
        return;
      }
      timer = setTimeout(poll, 500);
    };
    void poll();
    return () => {
      controller.abort();
      if (timer) clearTimeout(timer);
    };
  }, [runId, refresh]);

  async function start(ids: string[]) {
    setStarting(true);
    setError(null);
    setFolderError(null);
    try {
      const res = await post("/api/backup/runs", { projects: ids });
      const answer = (await res.json()) as StartRunAnswer;
      if (answer.ok) {
        setRun(null);
        setRunId(answer.runId);
      } else if (answer.code === "invalid" || answer.code === "run-active" || answer.code === "auto-active") {
        setError(answer.message);
      } else setFolderError(answer.message);
    } catch {
      setError("The backup could not be started. Check that Headquarters is still running.");
    } finally {
      setStarting(false);
    }
  }

  async function confirm(proceed: boolean) {
    if (!run) return;
    setError(null);
    try {
      const res = await post(`/api/backup/runs/${encodeURIComponent(run.runId)}/confirm`, { proceed });
      if (!res.ok) setError("The backup is no longer waiting for an answer.");
    } catch {
      setError("Headquarters did not answer. Check that it is still running.");
    }
  }

  async function prune(id: string, backupId: string) {
    setError(null);
    try {
      const res = await post(`/api/backup/projects/${encodeURIComponent(id)}/prune`, { backupId });
      if (!res.ok) setError("The old backup could not be removed.");
      else
        setRun((prev) =>
          prev ? { ...prev, projects: prev.projects.map((p) => (p.id === id ? { ...p, prune: null } : p)) } : prev,
        );
      await refresh();
    } catch {
      setError("Headquarters did not answer. Check that it is still running.");
    }
  }

  if (load.state === "loading") return null;
  if (load.state === "failed") return <p>The backup status could not be loaded.</p>;
  const { status } = load;
  const running = run !== null && run.state !== "done" && run.state !== "cancelled";
  const blocked =
    !status.folder.set ||
    status.folder.problem !== null ||
    starting ||
    running ||
    (status.activeRun !== null && run === null);
  const autoRunning = running ? run?.kind === "auto" : status.activeKind === "auto";
  const toggle = (id: string) => setOpen((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  return (
    <section>
      <h2>Backups</h2>
      {!status.folder.set && (
        <p>
          No backup folder is set. <Link to="/settings">Choose one in Settings</Link> first.
        </p>
      )}
      {(status.folder.problem ?? folderError) !== null && (
        <p>
          The backup folder cannot be used: {status.folder.problem ?? folderError}{" "}
          <Link to="/settings">Open Settings</Link>
        </p>
      )}
      {!status.auto.enabled && (
        <p>
          Automatic backup is off. <Link to="/settings">Settings</Link>
        </p>
      )}
      {status.auto.enabled && status.auto.problem && (
        <p>
          Automatic backup cannot run: {status.auto.problem} <Link to="/settings">Open Settings</Link>
        </p>
      )}
      {autoRunning && <p>Automatic backup running</p>}
      <ul>
        {status.projects.map((p) => {
          const progress = run?.projects.find((x) => x.id === p.id);
          return (
            <li key={p.id}>
              <strong>{p.name}</strong>{" "}
              <span>Last backup: {p.lastBackup ? formatLocalTime(p.lastBackup) : "never"}</span>{" "}
              <span>Last automatic backup: {p.lastAutoBackup ? formatLocalTime(p.lastAutoBackup) : "never"}</span>{" "}
              <button
                type="button"
                aria-label={`Back up now, ${p.name}`}
                disabled={blocked || p.problem !== null}
                onClick={() => start([p.id])}
              >
                Back up now
              </button>{" "}
              <button type="button" aria-expanded={open.includes(p.id)} onClick={() => toggle(p.id)}>
                What is backed up
              </button>
              {p.problem && <p>{p.problem}</p>}
              {p.autoFailure && <p>Last automatic backup failed: {p.autoFailure}</p>}
              {open.includes(p.id) && <Preview id={p.id} />}
              {progress && <Progress p={progress} onPrune={prune} />}
            </li>
          );
        })}
      </ul>
      <button
        type="button"
        disabled={blocked || status.projects.length === 0}
        onClick={() => start(status.projects.map((p) => p.id))}
      >
        Back up all projects
      </button>
      {run?.state === "confirm" && run.large && (
        <div>
          <p>
            This backup is large: {run.large.files} files, {formatBytes(run.large.bytes)}. Do you want to go on?
          </p>
          <button type="button" onClick={() => confirm(true)}>
            Yes, back up
          </button>{" "}
          <button type="button" onClick={() => confirm(false)}>
            No, cancel
          </button>
        </div>
      )}
      {error && <p>{error}</p>}
    </section>
  );
}
