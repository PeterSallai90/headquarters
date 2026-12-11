import { useCallback, useEffect, useId, useRef, useState } from "react";
import type { IssueOptionsAnswer, IssueOptionsOk, NewIssueAnswer, NewIssueRequest } from "../shared/api.ts";
import { bodyProblem, isOtherLabel, titleProblem } from "../shared/issue-rules.ts";
import { safeGithubUrl } from "./github-url.ts";

type Phase = "form" | "review" | "sending" | "done" | "error";
type Options = { state: "loading" } | { state: "error"; message: string } | { state: "ready"; data: IssueOptionsOk };
interface Fields {
  /** Names of the chosen other labels. */
  labels: string[];
  title: string;
  body: string;
  type: string;
  lane: string;
  /** Milestone number as text; "" is none. */
  milestone: string;
}
interface Done {
  number: number;
  repeated: boolean;
  logged: boolean;
}

const EMPTY: Fields = { title: "", body: "", type: "", lane: "", labels: [], milestone: "" };
const OPTIONS_ERROR = "Could not load the labels and milestones from GitHub.";
const NETWORK_ERROR =
  "Headquarters did not answer. The issue may have been created; Try again checks GitHub first and never creates it twice.";
const REFUSED = "The request was not accepted, so nothing was created.";
// After these the text must change first, so only Back makes sense.
const NO_RETRY = new Set(["invalid", "mismatch", "choice-gone", "missing-labels", "issues-disabled"]);

function newId(): string {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = ((b[6] ?? 0) & 0x0f) | 0x40;
  b[8] = ((b[8] ?? 0) & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

export default function NewIssue({
  projectId,
  repo,
  onClose,
  onCreated,
}: {
  projectId: string;
  repo: string;
  onClose: () => void;
  onCreated: () => void;
}) {
  const uid = useId();
  const [options, setOptions] = useState<Options>({ state: "loading" });
  const [phase, setPhase] = useState<Phase>("form");
  const [f, setF] = useState<Fields>(EMPTY);
  const [problems, setProblems] = useState<string[]>([]);
  const [error, setError] = useState<{ message: string; retry: boolean }>({ message: "", retry: false });
  const [done, setDone] = useState<Done | null>(null);
  // One confirmation id per content: the same text keeps its id, so Try again can never make a second issue.
  const confirmation = useRef<{ id: string; key: string } | null>(null);
  const sending = useRef(false);
  const loadCtl = useRef<AbortController | null>(null);

  const loadOptions = useCallback(() => {
    loadCtl.current?.abort();
    const ctl = new AbortController();
    loadCtl.current = ctl;
    setOptions({ state: "loading" });
    fetch(`/api/projects/${encodeURIComponent(projectId)}/issue-options`, { signal: ctl.signal, cache: "no-store" })
      .then(async (res) => {
        const body = (await res.json()) as IssueOptionsAnswer | { ok: false; message?: string };
        if (ctl.signal.aborted) return;
        if (res.ok && body.ok) return setOptions({ state: "ready", data: body });
        const message = !body.ok && typeof body.message === "string" ? body.message : OPTIONS_ERROR;
        setOptions({ state: "error", message });
      })
      .catch(() => {
        if (!ctl.signal.aborted) setOptions({ state: "error", message: OPTIONS_ERROR });
      });
  }, [projectId]);

  useEffect(() => {
    loadOptions();
    return () => loadCtl.current?.abort();
  }, [loadOptions]);

  const set = (k: Exclude<keyof Fields, "labels">) => (e: { target: { value: string } }) =>
    setF((old) => ({ ...old, [k]: e.target.value }));
  const closeBtn = (
    <button type="button" onClick={onClose}>
      Close
    </button>
  );

  if (options.state === "loading") return <p>Loading labels and milestones...</p>;
  if (options.state === "error") {
    return (
      <div>
        <p>{options.message}</p>
        <button type="button" onClick={loadOptions}>
          Try again
        </button>{" "}
        {closeBtn}
      </div>
    );
  }
  const lists = options.data;
  if (!lists.issuesEnabled) {
    return (
      <div>
        <p>Issues are turned off in this repository.</p>
        {closeBtn}
      </div>
    );
  }
  if (lists.types.length === 0) {
    return (
      <div>
        <p>This repository has no type:… labels. Add them on GitHub first; Headquarters does not create labels.</p>
        {closeBtn}
      </div>
    );
  }

  const offered = lists.labels.filter(isOtherLabel);
  const milestoneNumber = f.milestone === "" ? null : Number(f.milestone);
  const milestoneTitle =
    milestoneNumber === null ? "none" : (lists.milestones.find((m) => m.number === milestoneNumber)?.title ?? "none");

  function review(e: { preventDefault: () => void }) {
    e.preventDefault();
    const found = [titleProblem(f.title), bodyProblem(f.body), f.type === "" ? "Choose a type." : null].filter(
      (p): p is string => p !== null,
    );
    setProblems(found);
    if (found.length > 0) return;
    const key = JSON.stringify([f.title, f.body, f.type, f.lane, [...f.labels].sort(), f.milestone]);
    if (confirmation.current?.key !== key) confirmation.current = { id: newId(), key };
    setPhase("review");
  }

  async function send() {
    if (sending.current || !confirmation.current) return;
    sending.current = true;
    setPhase("sending");
    const request: NewIssueRequest = {
      confirmationId: confirmation.current.id,
      title: f.title,
      body: f.body,
      type: f.type,
      lane: f.lane,
      labels: f.labels,
      milestone: milestoneNumber,
    };
    const fail = (message: string, retry: boolean) => {
      setError({ message, retry });
      setPhase("error");
    };
    try {
      const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}/issues`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(request),
      });
      let answer: NewIssueAnswer | undefined;
      try {
        answer = (await res.json()) as NewIssueAnswer;
      } catch {
        answer = undefined;
      }
      if (answer?.ok === true && Number.isInteger(answer.number)) {
        setDone({ number: answer.number, repeated: answer.repeated === true, logged: answer.logged !== false });
        setF(EMPTY);
        confirmation.current = null;
        setPhase("done");
        onCreated();
      } else if (answer && answer.ok === false && typeof answer.message === "string") {
        const code = "code" in answer ? String(answer.code) : "";
        if (code === "choice-gone" && answer.options?.ok === true) {
          const fresh = answer.options;
          setOptions({ state: "ready", data: fresh });
          setF((old) => ({
            ...old,
            type: fresh.types.includes(old.type) ? old.type : "",
            lane: fresh.lanes.includes(old.lane) ? old.lane : "",
            labels: old.labels.filter((l) => fresh.labels.includes(l)),
            milestone: fresh.milestones.some((m) => String(m.number) === old.milestone) ? old.milestone : "",
          }));
        }
        fail(answer.message, !NO_RETRY.has(code));
      } else {
        // Without a readable answer, a 4xx means the request was turned away; anything else is unclear.
        fail(res.status >= 400 && res.status < 500 ? REFUSED : NETWORK_ERROR, res.status >= 500);
      }
    } catch {
      fail(NETWORK_ERROR, true);
    } finally {
      sending.current = false;
    }
  }

  function again() {
    setF(EMPTY);
    setProblems([]);
    setDone(null);
    setPhase("form");
    loadOptions();
  }

  if (phase === "done" && done) {
    const href = safeGithubUrl(`https://github.com/${repo}/issues/${done.number}`);
    return (
      <div>
        <p>Issue #{done.number} created</p>
        {done.repeated && <p>GitHub already had this issue from an earlier try, so no second one was made.</p>}
        {href && (
          <p>
            <a href={href} target="_blank" rel="noopener noreferrer">
              Open on GitHub
            </a>
          </p>
        )}
        {!done.logged && <p>The issue was created, but the local log of writes could not be updated.</p>}
        <button type="button" onClick={again}>
          New issue
        </button>{" "}
        {closeBtn}
      </div>
    );
  }

  if (phase === "error") {
    return (
      <div>
        <p role="alert">{error.message}</p>
        <button type="button" onClick={() => setPhase("form")}>
          Back
        </button>
        {error.retry && (
          <>
            {" "}
            <button type="button" onClick={() => void send()}>
              Try again
            </button>
          </>
        )}
      </div>
    );
  }

  if (phase === "review" || phase === "sending") {
    const busy = phase === "sending";
    return (
      <div>
        <h4>Check before sending</h4>
        <p>Nothing is sent until you click Create issue.</p>
        <dl>
          <dt>Repository</dt>
          <dd>{repo}</dd>
          <dt>Title</dt>
          <dd>{f.title}</dd>
          <dt>Description</dt>
          <dd>
            <pre style={{ maxHeight: "20em", overflow: "auto", whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
              {f.body}
            </pre>
          </dd>
          <dt>Labels</dt>
          <dd>{[f.type, ...(f.lane === "" ? [] : [f.lane]), ...f.labels].join(", ")}</dd>
          <dt>Milestone</dt>
          <dd>{milestoneTitle}</dd>
        </dl>
        <button type="button" disabled={busy} onClick={() => setPhase("form")}>
          Back
        </button>{" "}
        <button type="button" disabled={busy} onClick={() => void send()}>
          {busy ? "Sending..." : "Create issue"}
        </button>
      </div>
    );
  }

  return (
    <form onSubmit={review} noValidate>
      <h4>New issue</h4>
      <p>
        <label htmlFor={`${uid}-title`}>Title</label>{" "}
        <input id={`${uid}-title`} value={f.title} onChange={set("title")} />
      </p>
      <p>
        <label htmlFor={`${uid}-body`}>Description</label>
        <br />
        <textarea id={`${uid}-body`} rows={8} cols={60} value={f.body} onChange={set("body")} />
      </p>
      <p>
        <label htmlFor={`${uid}-type`}>Type</label>{" "}
        <select id={`${uid}-type`} value={f.type} onChange={set("type")}>
          <option value="">Choose a type</option>
          {lists.types.map((t) => (
            <option key={t} value={t}>
              {t}
            </option>
          ))}
        </select>
      </p>
      {lists.lanes.length > 0 && (
        <p>
          <label htmlFor={`${uid}-lane`}>Lane</label>{" "}
          <select id={`${uid}-lane`} value={f.lane} onChange={set("lane")}>
            <option value="">No lane</option>
            {lists.lanes.map((l) => (
              <option key={l} value={l}>
                {l}
              </option>
            ))}
          </select>
        </p>
      )}
      {offered.length > 0 && (
        <p>
          <label htmlFor={`${uid}-labels`}>Other labels (optional)</label>
          <br />
          <select
            id={`${uid}-labels`}
            multiple
            size={Math.min(offered.length, 6)}
            value={f.labels}
            onChange={(e) => {
              const chosen = Array.from(e.target.selectedOptions, (o) => o.value);
              setF((old) => ({ ...old, labels: chosen }));
            }}
          >
            {offered.map((l) => (
              <option key={l} value={l}>
                {l}
              </option>
            ))}
          </select>
        </p>
      )}
      <p>
        <label htmlFor={`${uid}-milestone`}>Milestone</label>{" "}
        <select id={`${uid}-milestone`} value={f.milestone} onChange={set("milestone")}>
          <option value="">none</option>
          {lists.milestones.map((m) => (
            <option key={m.number} value={String(m.number)}>
              {m.title}
            </option>
          ))}
        </select>
      </p>
      {problems.length > 0 && (
        <ul role="alert">
          {problems.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      )}
      <button type="submit">Review</button> {closeBtn}
    </form>
  );
}
