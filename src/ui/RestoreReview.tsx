import { useEffect, useState } from "react";
import type {
  RestoreApplyBody,
  RestoreFailure,
  RestoreFileRow,
  RestoreFilesAnswer,
  RestoreMarker,
  RestoreReview,
} from "../shared/api.ts";
import { formatBytes } from "../shared/format.ts";

const PAGE = 500;
const POLL_MS = 700;

const GROUPS: { marker: RestoreMarker; title: string; hint: string | null }[] = [
  {
    marker: "overwrite",
    title: "Will overwrite",
    hint: "These files exist in the project and differ. Tick the ones to replace.",
  },
  { marker: "new", title: "New", hint: "These files are missing in the project. Untick the ones to leave out." },
  { marker: "refused", title: "Refused", hint: "These are never written." },
  { marker: "unreadable", title: "Unreadable in backup", hint: "The copy in the backup is missing or damaged." },
  { marker: "identical", title: "Identical", hint: "Already the same in the project; nothing to do." },
  {
    marker: "in-git",
    title: "In git",
    hint: "In git: restore with git (git checkout or clone). Headquarters does not write these.",
  },
  {
    marker: "not-in-git",
    title: "Not in git",
    hint: "Not in git: copy by hand from the backup. Headquarters does not write these.",
  },
];

const FAILURE_TEXT: Record<RestoreFailure, string> = {
  "changed-since-review": "the file in the project changed after the review",
  "now-exists": "a file with this name appeared after the review",
  "not-ignored": "git no longer ignores this file",
  link: "the path goes through a link",
  "backup-file-changed": "the copy in the backup changed",
  "no-permission": "no permission to write it",
  "disk-full": "the disk is full",
  locked: "another program is using the file",
  "write-failed": "it could not be written",
};
const APPLY_ERRORS: Record<string, string> = {
  "review-changed": "The backup or the project changed since the review. Review again.",
  expired: "This review is out of date. Review again.",
  "review-used": "This review was already used.",
  "not-ready": "This review is not ready to be restored. Review again.",
  "run-active": "A backup or a restore is running. Try again when it has finished.",
};

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

function Group({
  reviewId,
  marker,
  title,
  hint,
  total,
  skipNew,
  picked,
  toggle,
  backupFilesFolder,
}: {
  reviewId: string;
  marker: RestoreMarker;
  title: string;
  hint: string | null;
  total: number;
  skipNew: Set<number>;
  picked: Set<number>;
  toggle: (marker: RestoreMarker, i: number) => void;
  backupFilesFolder: string | null;
}) {
  const [rows, setRows] = useState<RestoreFileRow[]>([]);
  const [count, setCount] = useState(total);
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(false);

  const more = async (offset: number, signal?: AbortSignal) => {
    setLoading(true);
    try {
      const res = await fetch(
        `/api/restore/reviews/${encodeURIComponent(reviewId)}/files?group=${marker}&offset=${offset}&limit=${PAGE}`,
        { signal, cache: "no-store" },
      );
      const answer = (await res.json()) as RestoreFilesAnswer;
      if (!Array.isArray(answer.rows)) throw new Error("bad answer");
      setRows((prev) => (offset === 0 ? answer.rows : [...prev, ...answer.rows]));
      setCount(answer.total);
      setFailed(false);
    } catch {
      if (!signal?.aborted) setFailed(true);
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  };

  // biome-ignore lint/correctness/useExhaustiveDependencies: loads the first page once per review and group
  useEffect(() => {
    const controller = new AbortController();
    void more(0, controller.signal);
    return () => controller.abort();
  }, [reviewId, marker]);

  const ticks = marker === "new" || marker === "overwrite";
  return (
    <section>
      <h4>
        {title} ({total})
      </h4>
      {hint && <p>{hint}</p>}
      {marker === "not-in-git" && backupFilesFolder && (
        <p>
          The files of the backup are in <code>{backupFilesFolder}</code>
        </p>
      )}
      <ul>
        {rows.map((r) => (
          <li key={r.i}>
            {ticks ? (
              <label>
                <input
                  type="checkbox"
                  checked={marker === "new" ? !skipNew.has(r.i) : picked.has(r.i)}
                  onChange={() => toggle(marker, r.i)}
                />{" "}
                <span>{r.path}</span>
              </label>
            ) : (
              <span>{r.path}</span>
            )}{" "}
            <span>{formatBytes(r.size)}</span>
            {(marker === "refused" || marker === "unreadable") && r.reason && <span> ({r.reason})</span>}
          </li>
        ))}
      </ul>
      {failed && <p>The list of files could not be loaded.</p>}
      {rows.length < count && (
        <button type="button" disabled={loading} onClick={() => void more(rows.length)}>
          Show more
        </button>
      )}
    </section>
  );
}

export default function RestoreReviewScreen({ id, onClose }: { id: string; onClose: () => void }) {
  const [review, setReview] = useState<RestoreReview | null>(null);
  const [failed, setFailed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [applying, setApplying] = useState(false);
  const [skipNew, setSkipNew] = useState<Set<number>>(new Set());
  const [picked, setPicked] = useState<Set<number>>(new Set());

  // Polling is on while the page waits for something that changes by itself (also right after the apply request).
  const needsPoll = review === null || review.state === "reviewing" || review.state === "writing";
  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      try {
        const res = await fetch(`/api/restore/reviews/${encodeURIComponent(id)}`, {
          signal: controller.signal,
          cache: "no-store",
        });
        if (!res.ok) throw new Error("not found");
        const next = (await res.json()) as RestoreReview;
        setReview(next);
        setFailed(false);
        if (next.state === "reviewing" || next.state === "writing") timer = setTimeout(poll, POLL_MS);
      } catch {
        if (!controller.signal.aborted) setFailed(true);
      }
    };
    if (needsPoll) void poll();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [id, needsPoll]);

  const toggle = (marker: RestoreMarker, i: number) => {
    const flip = (prev: Set<number>) => {
      const next = new Set(prev);
      if (next.has(i)) next.delete(i);
      else next.add(i);
      return next;
    };
    if (marker === "new") setSkipNew(flip);
    else setPicked(flip);
  };

  if (failed && review === null) {
    return (
      <div>
        <p>The review could not be loaded.</p>
        <button type="button" onClick={onClose}>
          Back
        </button>
      </div>
    );
  }
  if (review === null) return <p>Loading...</p>;
  const back = (
    <button type="button" onClick={onClose}>
      Back
    </button>
  );
  if (review.state === "reviewing") {
    const p = review.progress;
    return (
      <div>
        <p>Looking at the files{p ? `: ${p.done} of ${p.total}` : "..."}</p>
        {p && <progress max={Math.max(p.total, 1)} value={p.done} />}
        {back}
      </div>
    );
  }
  if (review.state === "blocked" && review.blocked) {
    return (
      <div>
        <p>{review.blocked.message}</p>
        {back}
      </div>
    );
  }
  if (review.state === "expired") {
    return (
      <div>
        <p>This review is out of date. Review again.</p>
        {back}
      </div>
    );
  }
  if (review.state === "writing") {
    const p = review.progress;
    return (
      <div>
        <p>Writing files{p ? `: ${p.done} of ${p.total}` : "..."} Please wait.</p>
        {p && <progress max={Math.max(p.total, 1)} value={p.done} />}
      </div>
    );
  }
  if (review.state === "done" && review.result) {
    const r = review.result;
    return (
      <div>
        <h3>Restore finished</h3>
        <p>
          {plural(r.written, "new file", "new files")} written, {plural(r.overwritten, "file", "files")} overwritten,{" "}
          {r.skipped} skipped, {r.failed} failed.
        </p>
        {r.failures.length > 0 && (
          <ul>
            {r.failures.map((f) => (
              <li key={f.path}>
                <span>{f.path}</span> <span>{FAILURE_TEXT[f.reason] ?? f.reason}</span>
              </li>
            ))}
          </ul>
        )}
        {r.failed > r.failures.length && (
          <p>
            {plural(r.failed - r.failures.length, "more failed file is", "more failed files are")} in the local restore
            log.
          </p>
        )}
        {r.failed > 0 && <p>To try the failed files again, review the backup again.</p>}
        <p>{r.logNotice ?? "This restore is recorded in the local restore log."}</p>
        {back}
      </div>
    );
  }

  const s = review.summary;
  const newCount = Math.max(s.new - skipNew.size, 0);
  const overwriteCount = picked.size;
  const apply = async () => {
    setError(null);
    setApplying(true);
    const body: RestoreApplyBody = {
      overwrite: [...picked].sort((a, b) => a - b),
      skipNew: [...skipNew].sort((a, b) => a - b),
      expect: { new: newCount, overwrite: overwriteCount },
    };
    try {
      const res = await fetch(`/api/restore/reviews/${encodeURIComponent(id)}/apply`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (res.status === 202) {
        setReview({ ...review, state: "writing", progress: null });
        return;
      }
      const answer = (await res.json().catch(() => ({}))) as { code?: string };
      setError(APPLY_ERRORS[answer.code ?? ""] ?? "The restore could not be started. Nothing was written.");
    } catch {
      setError("The restore could not be started. Nothing was written.");
    } finally {
      setApplying(false);
    }
  };
  return (
    <div>
      <h3>Review before restoring</h3>
      <p>
        Nothing has been written yet. {plural(s.new, "new file", "new files")}, {plural(s.overwrite, "file", "files")}{" "}
        that would be overwritten, {s.identical} identical, {s.refused} refused, {s.unreadable} unreadable in the
        backup.
      </p>
      {GROUPS.filter((g) => s[g.marker] > 0).map((g) => (
        <Group
          key={g.marker}
          reviewId={review.reviewId}
          marker={g.marker}
          title={g.title}
          hint={g.hint}
          total={s[g.marker]}
          skipNew={skipNew}
          picked={picked}
          toggle={toggle}
          backupFilesFolder={review.backupFilesFolder}
        />
      ))}
      {error && <p role="alert">{error}</p>}
      <p>
        <button type="button" disabled={applying || newCount + overwriteCount === 0} onClick={() => void apply()}>
          Write {plural(newCount, "new file", "new files")} and overwrite {plural(overwriteCount, "file", "files")}
        </button>{" "}
        <button type="button" onClick={onClose}>
          Cancel
        </button>
      </p>
    </div>
  );
}
