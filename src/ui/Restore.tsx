import { useCallback, useEffect, useState } from "react";
import type { RestoreStatus } from "../shared/api.ts";
import { formatBytes, formatLocalTime } from "../shared/format.ts";
import RestoreReviewScreen from "./RestoreReview.tsx";
import { Link, useSearch } from "./router.tsx";

type Load = { state: "loading" } | { state: "failed" } | { state: "done"; status: RestoreStatus };

const START_ERRORS: Record<string, string> = {
  "run-active": "A backup or a restore is running. Try again when it has finished.",
  "not-found": "That backup was not found.",
};

export default function Restore() {
  // The project the page was opened for (?project=<id>); the server ignores it.
  const wanted = new URLSearchParams(useSearch()).get("project");
  const [load, setLoad] = useState<Load>({ state: "loading" });
  const [reviewId, setReviewId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);

  const refresh = useCallback(async (signal?: AbortSignal) => {
    try {
      const res = await fetch("/api/restore", { signal, cache: "no-store" });
      const status = (await res.json()) as RestoreStatus;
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
      if (s?.active) setReviewId(s.active);
    });
    return () => controller.abort();
  }, [refresh]);

  const review = async (project: string, backupId: string, folder: "manual" | "auto") => {
    setError(null);
    setStarting(true);
    try {
      const res = await fetch("/api/restore/reviews", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ project, backupId, folder }),
      });
      const body = (await res.json()) as { reviewId?: string; code?: string };
      if (res.status === 202 && typeof body.reviewId === "string") setReviewId(body.reviewId);
      else setError(START_ERRORS[body.code ?? ""] ?? "The review could not be started.");
    } catch {
      setError("The review could not be started.");
    } finally {
      setStarting(false);
    }
  };

  if (reviewId !== null) {
    return (
      <RestoreReviewScreen
        id={reviewId}
        onClose={() => {
          setReviewId(null);
          void refresh();
        }}
      />
    );
  }
  if (load.state === "loading") return <p>Loading...</p>;
  if (load.state === "failed") return <p>The backups could not be loaded.</p>;
  const { folder, autoFolder } = load.status;
  const projects = load.status.projects.filter((p) => wanted === null || p.id === wanted);
  const listed = folder.problem === null || autoFolder?.problem === null;
  const sortedBackups = (backups: RestoreStatus["projects"][number]["backups"]) => {
    const time = (b: { createdAt: string | null }) =>
      b.createdAt === null ? Number.NEGATIVE_INFINITY : Date.parse(b.createdAt);
    return [...backups].sort((a, b) => Number(a.damaged) - Number(b.damaged) || time(b) - time(a));
  };
  return (
    <section>
      <h2>Restore files from a backup</h2>
      <p>
        A restore writes back only the files that git ignores (for example .env files or local settings). You see every
        file first and choose what is written. Files that are in git are never written by Headquarters.
      </p>
      {folder.problem === "not-set" && (autoFolder?.problem ?? "not-set") === "not-set" && (
        <p>
          No backup folder chosen. Choose one in <Link to="/settings">Settings</Link>.
        </p>
      )}
      {folder.problem === "missing" && <p>The backup folder cannot be found.</p>}
      {autoFolder?.problem === "missing" && <p>The automatic backup folder cannot be found.</p>}
      {error && <p role="alert">{error}</p>}
      {listed &&
        projects.map((p) => (
          <div key={p.id}>
            <h3>{p.name}</h3>
            {p.backups.length === 0 && <p>No backups found for {p.name}.</p>}
            <ul>
              {sortedBackups(p.backups).map((b) => (
                <li key={`${b.folder}-${b.backupId}`}>
                  {b.damaged ? (
                    <span>Backup {b.backupId}: damaged, it cannot be restored.</span>
                  ) : (
                    <>
                      <span>
                        {b.createdAt ? formatLocalTime(b.createdAt) : b.backupId}{" "}
                        {b.folder === "auto" ? "(automatic)" : "(manual)"}: {b.files} files, {formatBytes(b.bytes)};{" "}
                        {b.restorable} can be restored
                      </span>{" "}
                      <button type="button" disabled={starting} onClick={() => void review(p.id, b.backupId, b.folder)}>
                        Review
                      </button>
                    </>
                  )}
                </li>
              ))}
            </ul>
          </div>
        ))}
      {wanted !== null && (
        <p>
          <Link to="/restore">All projects</Link>
        </p>
      )}
    </section>
  );
}
