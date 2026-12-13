import { useCallback, useEffect, useId, useRef, useState } from "react";
import type {
  IssueOptionsAnswer,
  IssueOptionsOk,
  NewIssueAnswer,
  NewIssueRequest,
  NewIssueSteps,
} from "../shared/api.ts";
import { bodyProblem, isOtherLabel, titleProblem } from "../shared/issue-rules.ts";
import BoardFields, { chosenBoard, clampBoardFields, plannedLines } from "./BoardFields.tsx";
import { newId } from "./confirmation-id.ts";
import { safeGithubUrl } from "./github-url.ts";
import ParentField, { clampParent, parentLine, parentNumber } from "./ParentField.tsx";
import StepLines, { needsRetry } from "./StepLines.tsx";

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
  /** Board number as text; "" means the first linked board. */
  board: string;
  /** Name of the chosen Priority option; "" is none. */
  priority: string;
  /** Number of the chosen parent epic as text; "" is none. */
  parent: string;
  /** Its title, kept for the confirmation line while the list is filtered. */
  parentTitle: string;
}
interface Done {
  number: number;
  repeated: boolean;
  logged: boolean;
  steps: NewIssueSteps | undefined;
  /** What was sent, so "Retry missing steps" sends the same content again. */
  request: NewIssueRequest;
}

const EMPTY: Fields = {
  title: "",
  body: "",
  type: "",
  lane: "",
  labels: [],
  milestone: "",
  board: "",
  priority: "",
  parent: "",
  parentTitle: "",
};
const RETRY_ERROR = "The missing steps could not be repeated. Try again in a moment.";
const OPTIONS_ERROR = "Could not load the labels and milestones from GitHub.";
const NETWORK_ERROR =
  "Headquarters did not answer. The issue may have been created; Try again checks GitHub first and never creates it twice.";
const REFUSED = "The request was not accepted, so nothing was created.";
// After these the text must change first, so only Back makes sense.
const NO_RETRY = new Set(["invalid", "mismatch", "choice-gone", "missing-labels", "issues-disabled"]);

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
  const [retrying, setRetrying] = useState(false);
  const [retryError, setRetryError] = useState("");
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

  const set =
    (k: Exclude<keyof Fields, "labels" | "board" | "priority" | "parent" | "parentTitle">) =>
    (e: { target: { value: string } }) =>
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
  const board = chosenBoard(lists.boards, f.board);
  const priority = board?.priority?.options.includes(f.priority) ? f.priority : "";
  const parentNo = parentNumber(lists.epics, f.parent);
  const milestoneTitle =
    milestoneNumber === null ? "none" : (lists.milestones.find((m) => m.number === milestoneNumber)?.title ?? "none");

  function review(e: { preventDefault: () => void }) {
    e.preventDefault();
    const found = [titleProblem(f.title), bodyProblem(f.body), f.type === "" ? "Choose a type." : null].filter(
      (p): p is string => p !== null,
    );
    setProblems(found);
    if (found.length > 0) return;
    const key = JSON.stringify([
      f.title,
      f.body,
      f.type,
      f.lane,
      [...f.labels].sort(),
      f.milestone,
      board?.number ?? null,
      priority,
      parentNo,
    ]);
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
      board: board?.number ?? null,
      priority: board && priority !== "" ? priority : null,
      parent: parentNo,
      issue: null,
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
        setDone({
          number: answer.number,
          repeated: answer.repeated === true,
          logged: answer.logged !== false,
          steps: answer.steps,
          request,
        });
        setRetryError("");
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
            ...clampBoardFields(fresh.boards, old.board, old.priority),
            parent: clampParent(fresh.epics, old.parent),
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

  /** Sends the same confirmation again with the issue number: only the missing steps run, no second issue. */
  async function retrySteps() {
    if (sending.current || !done) return;
    sending.current = true;
    setRetrying(true);
    setRetryError("");
    try {
      const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}/issues`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...done.request, issue: done.number }),
      });
      const answer = (await res.json().catch(() => undefined)) as NewIssueAnswer | undefined;
      if (answer?.ok === true && answer.number === done.number && answer.steps) {
        const steps = answer.steps;
        setDone((old) => (old ? { ...old, steps, logged: answer.logged !== false } : old));
      } else {
        setRetryError(
          answer && answer.ok === false && typeof answer.message === "string" ? answer.message : RETRY_ERROR,
        );
      }
    } catch {
      setRetryError(RETRY_ERROR);
    } finally {
      sending.current = false;
      setRetrying(false);
    }
  }

  function again() {
    setF(EMPTY);
    setProblems([]);
    setDone(null);
    setRetryError("");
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
        {done.steps && <StepLines steps={done.steps} />}
        {retryError && <p role="alert">{retryError}</p>}
        {needsRetry(done.steps) && (
          <p>
            <button type="button" disabled={retrying} onClick={() => void retrySteps()}>
              {retrying ? "Retrying..." : "Retry missing steps"}
            </button>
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
          <dt>Board and steps</dt>
          <dd>
            <ul>
              {plannedLines(lists.boards, f.board, priority).map((line) => (
                <li key={line}>{line}</li>
              ))}
              <li>{parentLine(lists.epics, f.parent, f.parentTitle)}</li>
            </ul>
          </dd>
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
      <BoardFields
        uid={uid}
        boards={lists.boards}
        board={f.board}
        priority={priority}
        onBoard={(value) => setF((old) => ({ ...old, board: value, priority: "" }))}
        onPriority={(value) => setF((old) => ({ ...old, priority: value }))}
      />
      <ParentField
        uid={uid}
        projectId={projectId}
        epics={lists.epics}
        parent={f.parent}
        parentTitle={f.parentTitle}
        onParent={(value, title) => setF((old) => ({ ...old, parent: value, parentTitle: title }))}
      />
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
