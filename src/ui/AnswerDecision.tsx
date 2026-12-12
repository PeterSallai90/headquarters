import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AnswerAnswer, AnswerRequest, DecisionIssueAnswer, WaitingDecision } from "../shared/api.ts";
import { answerProblem } from "../shared/issue-rules.ts";
import { applyAnswer, CUSTOM_VALUE, currentChoices, parseQuestions, type Question } from "../shared/questions.ts";
import { newId } from "./confirmation-id.ts";
import { safeGithubUrl } from "./github-url.ts";

type Phase = "form" | "checking" | "review" | "sending" | "closed" | "done" | "error" | "partial";
interface Review {
  repo: string;
  title: string | null;
}
interface Done {
  url: string;
  logged: boolean;
}

const READ_ERROR = "Could not read the issue from GitHub. Nothing was sent.";
const NETWORK_ERROR =
  "Headquarters did not answer. The answer may have been posted; Try again checks GitHub first and never posts it twice.";
const REFUSED = "The request was not accepted, so nothing was sent.";
const LABEL_FAILED = "Your answer was posted, but the label could not be removed.";
// After these the text must change first (or the decision is gone), so only Back makes sense.
const NO_RETRY = new Set(["invalid", "mismatch", "already-answered"]);

interface QuestionViewProps {
  q: Question;
  selected: string | undefined;
  onChoose: (n: number, value: string) => void;
  onCustom: (n: number) => void;
}

function CustomButton({
  n,
  selected,
  onCustom,
}: {
  n: number;
  selected: string | undefined;
  onCustom: (n: number) => void;
}) {
  return (
    <button
      type="button"
      aria-label={`Question ${n}, custom`}
      aria-pressed={selected === "custom"}
      onClick={() => onCustom(n)}
    >
      Custom
    </button>
  );
}

// Memoized so a click re-renders only the question whose choice changed.
const QuestionView = memo(function QuestionView({ q, selected, onChoose, onCustom }: QuestionViewProps) {
  return (
    <div>
      {q.intro !== undefined && (
        <>
          <p style={{ whiteSpace: "pre-wrap" }}>{q.intro}</p>
          <p>
            <strong>Question {q.number}</strong>
          </p>
        </>
      )}
      <p style={{ whiteSpace: "pre-wrap" }}>
        {q.intro === undefined ? `${q.number}. ` : ""}
        {q.text}
      </p>
      {q.options.map((o) => (
        <p key={o.letter} style={{ margin: "2px 0", whiteSpace: "pre-wrap" }}>
          {o.letter}) {o.text}
          {o.recommended && !/\(recommended\)/i.test(o.text) ? " (recommended)" : ""}
        </p>
      ))}
      <p>
        {q.options.map((o) => (
          <button
            key={o.letter}
            type="button"
            aria-label={`Question ${q.number}, option ${o.letter}${o.recommended ? ", recommended" : ""}`}
            aria-pressed={selected === o.letter}
            style={{ fontWeight: o.recommended ? "bold" : "normal", marginRight: 4 }}
            onClick={() => onChoose(q.number, o.letter)}
          >
            {o.letter}
          </button>
        ))}
        <CustomButton n={q.number} selected={selected} onCustom={onCustom} />
      </p>
      {q.why && <p style={{ whiteSpace: "pre-wrap" }}>Why: {q.why}</p>}
    </div>
  );
});

export default function AnswerDecision({ item, onClose }: { item: WaitingDecision; onClose: () => void }) {
  const [text, setText] = useState("");
  const [phase, setPhase] = useState<Phase>("form");
  const [problem, setProblem] = useState<string | null>(null);
  const [review, setReview] = useState<Review | null>(null);
  const [done, setDone] = useState<Done | null>(null);
  const [error, setError] = useState<{ message: string; retry: boolean } | null>(null);
  const [more, setMore] = useState(false);
  const confirmation = useRef<{ id: string; key: string } | null>(null);
  const sending = useRef(false);
  // Once the comment is on GitHub, every further send is the label step; the comment is never posted again.
  const posted = useRef(false);
  const alive = useRef(true);
  const checkToken = useRef(0);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const path = `/api/projects/${encodeURIComponent(item.projectId)}/decisions/${item.number}`;
  const parsed = useMemo(
    () => (item.question === null ? [] : parseQuestions(item.question + item.questionRest)),
    [item.question, item.questionRest],
  );
  const count = Math.max(1, parsed.length);
  const choices = currentChoices(text);
  const area = useRef<HTMLTextAreaElement>(null);
  const cursorAtEnd = useRef<number | null>(null);

  useEffect(() => {
    const pos = cursorAtEnd.current;
    if (pos === null || !area.current) return;
    cursorAtEnd.current = null;
    area.current.focus();
    area.current.setSelectionRange(pos, pos);
  });

  const textRef = useRef(text);
  textRef.current = text;
  const choose = useCallback((n: number, value: string) => setText((t) => applyAnswer(t, n, value, count)), [count]);
  const custom = useCallback(
    (n: number) => {
      const next = applyAnswer(textRef.current, n, CUSTOM_VALUE, count);
      setText(next);
      const lines = next.split("\n");
      let pos = 0;
      for (const l of lines) {
        if (/^\d{1,3}\./.test(l) && Number.parseInt(l, 10) === n) break;
        pos += l.length + 1;
      }
      const line = lines.find((l) => /^\d{1,3}\./.test(l) && Number.parseInt(l, 10) === n) ?? "";
      cursorAtEnd.current = pos + line.length;
    },
    [count],
  );
  const customButton = (n: number) => <CustomButton n={n} selected={choices.get(n)} onCustom={custom} />;
  const unanswered = Array.from({ length: count }, (_, i) => i + 1).filter((n) => !choices.has(n));

  async function check() {
    const found = answerProblem(text);
    if (found) {
      setProblem(text.length > 60_000 ? `${found} It has ${text.length.toLocaleString("en-US")}.` : found);
      return;
    }
    setProblem(null);
    // The id is kept while the text is unchanged, so Back and Try again keep "one comment per confirmation".
    if (confirmation.current?.key !== text) {
      confirmation.current = { id: newId(), key: text };
      posted.current = false;
    }
    const token = ++checkToken.current;
    setPhase("checking");
    let answer: DecisionIssueAnswer | undefined;
    try {
      const res = await fetch(path, { cache: "no-store" });
      answer = (await res.json()) as DecisionIssueAnswer;
    } catch {
      answer = undefined;
    }
    if (!alive.current || token !== checkToken.current) return;
    if (answer?.ok === true && typeof answer.repo === "string") {
      setReview({ repo: answer.repo, title: answer.title });
      setPhase(answer.answerable ? "review" : "closed");
    } else {
      setProblem(answer && answer.ok === false && typeof answer.message === "string" ? answer.message : READ_ERROR);
      setPhase("form");
    }
  }

  async function send(step: AnswerRequest["step"]) {
    if (sending.current || !confirmation.current) return;
    sending.current = true;
    setPhase("sending");
    const request: AnswerRequest = { confirmationId: confirmation.current.id, step, text };
    const fail = (message: string, retry: boolean) => {
      if (posted.current) {
        setError({ message, retry: true });
        setPhase("partial");
      } else {
        setError({ message, retry });
        setPhase("error");
      }
    };
    try {
      const res = await fetch(`${path}/answer`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(request),
      });
      let answer: AnswerAnswer | undefined;
      try {
        answer = (await res.json()) as AnswerAnswer;
      } catch {
        answer = undefined;
      }
      if (!alive.current) return;
      if (answer?.ok === true) {
        posted.current = false;
        setDone({ url: answer.url, logged: answer.logged !== false });
        setPhase("done");
      } else if (answer && answer.ok === false && typeof answer.message === "string") {
        if (answer.posted === true) posted.current = true;
        const message = posted.current && answer.posted !== true ? `${LABEL_FAILED} ${answer.message}` : answer.message;
        fail(message, !NO_RETRY.has(String(answer.code)));
        if (answer.logged === false)
          setError((e) => (e ? { ...e, message: `${e.message} (Also: the local log could not be written.)` } : e));
      } else if (posted.current) {
        fail(`${LABEL_FAILED} Headquarters did not answer.`, true);
      } else {
        // Without a readable answer, a 4xx means the request was turned away; anything else is unclear.
        fail(res.status >= 400 && res.status < 500 ? REFUSED : NETWORK_ERROR, res.status >= 500);
      }
    } catch {
      if (alive.current) fail(posted.current ? `${LABEL_FAILED} Headquarters did not answer.` : NETWORK_ERROR, true);
    } finally {
      sending.current = false;
    }
  }

  const question =
    item.question === null ? (
      <div>
        <p>No question found, open the issue</p>
        <p>{customButton(1)}</p>
      </div>
    ) : parsed.length === 0 ? (
      <div>
        <p style={{ whiteSpace: "pre-wrap" }}>
          {item.question}
          {more ? item.questionRest : ""}
        </p>
        {item.questionRest !== "" && !more && (
          <button type="button" onClick={() => setMore(true)}>
            Show more
          </button>
        )}
        <p>{customButton(1)}</p>
      </div>
    ) : (
      <div>
        {parsed.map((q) => (
          <QuestionView key={q.number} q={q} selected={choices.get(q.number)} onChoose={choose} onCustom={custom} />
        ))}
      </div>
    );

  if (phase === "done" && done) {
    const href = safeGithubUrl(done.url);
    return (
      <div>
        <p>Answer sent to #{item.number}</p>
        {href && (
          <p>
            <a href={href} target="_blank" rel="noopener noreferrer">
              Open the issue on GitHub
            </a>
          </p>
        )}
        {!done.logged && <p role="alert">The answer was sent, but the local log could not be written.</p>}
        <button type="button" onClick={onClose}>
          Back to decisions
        </button>
      </div>
    );
  }

  if (phase === "partial" && error) {
    return (
      <div>
        <p role="alert">{error.message}</p>
        <button type="button" onClick={() => send("label")}>
          Try removing the label again
        </button>{" "}
        <button type="button" onClick={onClose}>
          Back to decisions
        </button>
      </div>
    );
  }

  if (phase === "error" && error) {
    return (
      <div>
        <p role="alert">{error.message}</p>
        {error.retry && (
          <button type="button" onClick={() => send("answer")}>
            Try again
          </button>
        )}{" "}
        <button type="button" onClick={() => setPhase("form")}>
          Back
        </button>
      </div>
    );
  }

  if (phase === "closed") {
    return (
      <div>
        <p role="alert">This decision is already answered or closed</p>
        <button type="button" onClick={() => setPhase("form")}>
          Back
        </button>{" "}
        <button type="button" onClick={onClose}>
          Cancel
        </button>
      </div>
    );
  }

  if ((phase === "review" || phase === "sending") && review) {
    const busy = phase === "sending";
    return (
      <div>
        <p>Project: {item.projectName}</p>
        <p>Repository: {review.repo}</p>
        <p>
          Issue: #{item.number} {review.title ?? item.title}
        </p>
        <p>This answer will be posted as one comment:</p>
        {parsed.length > 0 && unanswered.length > 0 && <p>Not answered: {unanswered.join(", ")}</p>}
        <pre style={{ whiteSpace: "pre-wrap", maxHeight: "60vh", overflow: "auto" }}>{text}</pre>
        <p>The label needs:decision will be removed</p>
        <button type="button" disabled={busy} onClick={() => send(posted.current ? "label" : "answer")}>
          Send answer
        </button>{" "}
        <button type="button" disabled={busy} onClick={() => setPhase("form")}>
          Back
        </button>{" "}
        <button type="button" disabled={busy} onClick={onClose}>
          Cancel
        </button>
        {busy && <p>Sending...</p>}
      </div>
    );
  }

  const checking = phase === "checking";
  return (
    <div>
      <p>{item.projectName}</p>
      <h4>
        #{item.number} {item.title}
      </h4>
      {question}
      <label>
        Your answer
        <br />
        <textarea ref={area} rows={8} cols={70} value={text} onChange={(e) => setText(e.target.value)} />
      </label>
      {problem && <p role="alert">{problem}</p>}
      <p>
        <button type="button" disabled={checking} onClick={check}>
          Review
        </button>{" "}
        <button type="button" onClick={onClose}>
          Cancel
        </button>
      </p>
      {checking && <p>Checking the issue on GitHub...</p>}
    </div>
  );
}
