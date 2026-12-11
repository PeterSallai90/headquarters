import { useCallback, useEffect, useRef, useState } from "react";
import type { DecisionProject, DecisionsAnswer, RecentDecision, WaitingDecision } from "../shared/api.ts";
import AnswerDecision from "./AnswerDecision.tsx";

type Load =
  | { state: "loading" }
  | { state: "error"; message: string }
  | { state: "list-error"; message: string; problems: string[] }
  | { state: "done"; waiting: WaitingDecision[]; recent: RecentDecision[]; projects: DecisionProject[] };

const GENERIC = "Could not load decisions.";
const DAY_MS = 86_400_000;

function waitingText(createdAt: string): string {
  const days = Math.max(0, Math.floor((Date.now() - new Date(createdAt).getTime()) / DAY_MS));
  return `waiting ${days} ${days === 1 ? "day" : "days"}`;
}

function Item({ w, canAnswer, onAnswer }: { w: WaitingDecision; canAnswer: boolean; onAnswer: () => void }) {
  const [more, setMore] = useState(false);
  return (
    <li>
      <div>{w.projectName}</div>
      <h4>
        #{w.number} {w.title}
      </h4>
      <div>{waitingText(w.createdAt)}</div>
      {w.question === null ? (
        <p>No question found, open the issue</p>
      ) : (
        <div>
          <p style={{ whiteSpace: "pre-wrap" }}>
            {w.question}
            {more ? w.questionRest : ""}
          </p>
          {w.questionRest !== "" && !more && (
            <button type="button" onClick={() => setMore(true)}>
              Show more
            </button>
          )}
        </div>
      )}
      <button type="button" disabled={!canAnswer} onClick={onAnswer}>
        Answer
      </button>{" "}
      {!canAnswer && <span>This project has no GitHub repo registered</span>}{" "}
      <a href={w.url} target="_blank" rel="noopener noreferrer">
        Open on GitHub
      </a>
    </li>
  );
}

export default function Decisions() {
  const [load, setLoad] = useState<Load>({ state: "loading" });
  const [answering, setAnswering] = useState<WaitingDecision | null>(null);
  const controller = useRef<AbortController | null>(null);

  const fetchAll = useCallback(() => {
    controller.current?.abort();
    const ctl = new AbortController();
    controller.current = ctl;
    setLoad({ state: "loading" });
    fetch("/api/decisions", { signal: ctl.signal, cache: "no-store" })
      .then(async (res) => {
        const body = (await res.json()) as DecisionsAnswer;
        if (ctl.signal.aborted) return;
        if (!body.ok) {
          if (typeof body.message === "string" && Array.isArray(body.problems)) {
            setLoad({ state: "list-error", message: body.message, problems: body.problems });
          } else setLoad({ state: "error", message: GENERIC });
          return;
        }
        if (!res.ok || !Array.isArray(body.waiting) || !Array.isArray(body.recent) || !Array.isArray(body.projects)) {
          setLoad({ state: "error", message: GENERIC });
          return;
        }
        setLoad({ state: "done", waiting: body.waiting, recent: body.recent, projects: body.projects });
      })
      .catch(() => {
        if (!ctl.signal.aborted) setLoad({ state: "error", message: GENERIC });
      });
  }, []);

  useEffect(() => {
    fetchAll();
    return () => controller.current?.abort();
  }, [fetchAll]);

  let body: React.ReactNode;
  if (load.state === "loading") body = <p>Loading decisions...</p>;
  else if (load.state === "error") {
    body = (
      <div>
        <p>{load.message}</p>
        <button type="button" onClick={fetchAll}>
          Try again
        </button>
      </div>
    );
  } else if (load.state === "list-error") {
    body = (
      <div>
        <p>{load.message}</p>
        <ul>
          {load.problems.map((line, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: a static list of text lines
            <li key={i}>{line}</li>
          ))}
        </ul>
      </div>
    );
  } else if (load.projects.length === 0) {
    body = <p>Add your projects to the local project list file, then reload this page.</p>;
  } else {
    const failed = load.projects.filter((p): p is Extract<DecisionProject, { ok: false }> => !p.ok);
    const good = load.projects.filter((p): p is Extract<DecisionProject, { ok: true }> => p.ok);
    body = (
      <div>
        {failed.length > 0 && (
          <ul>
            {failed.map((p) => (
              <li key={p.id}>
                {p.name}: {p.message}
              </li>
            ))}
          </ul>
        )}
        {good.length === 0 && load.waiting.length === 0 ? (
          <button type="button" onClick={fetchAll}>
            Try again
          </button>
        ) : (
          <>
            <section>
              <h3>Waiting for you</h3>
              {good
                .filter((p) => p.waitingHasMore)
                .map((p) => (
                  <p key={p.id}>{p.name}: Showing the first 100</p>
                ))}
              {load.waiting.length === 0 ? (
                failed.length === 0 && <p>Nothing is waiting for you</p>
              ) : (
                <ul>
                  {load.waiting.map((w) => (
                    <Item
                      key={`${w.projectId}#${w.number}`}
                      w={w}
                      canAnswer={good.some((p) => p.id === w.projectId)}
                      onAnswer={() => setAnswering(w)}
                    />
                  ))}
                </ul>
              )}
            </section>
            <section>
              <h3>Recent BA decisions</h3>
              {load.recent.length > 0 && (
                <ul>
                  {load.recent.map((r) => (
                    <li key={r.url}>
                      <div>{r.projectName}</div>
                      <div>
                        #{r.number} {r.title}
                      </div>
                      <div>{r.line}</div>
                      <div>{r.date.slice(0, 10)}</div>
                      <a href={r.url} target="_blank" rel="noopener noreferrer">
                        Open on GitHub
                      </a>
                    </li>
                  ))}
                </ul>
              )}
              {good
                .filter((p) => p.recentCount === 0)
                .map((p) => (
                  <p key={p.id}>{p.name}: No recent BA decisions</p>
                ))}
            </section>
          </>
        )}
      </div>
    );
  }

  if (answering) {
    return (
      <div>
        <h2>Answer a decision</h2>
        <AnswerDecision
          item={answering}
          onClose={() => {
            setAnswering(null);
            fetchAll();
          }}
        />
      </div>
    );
  }

  return (
    <div>
      <h2>Decisions</h2>
      <p>
        <button type="button" onClick={fetchAll}>
          Refresh
        </button>
      </p>
      {body}
    </div>
  );
}
