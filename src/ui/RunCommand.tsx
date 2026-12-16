import { memo, useCallback, useEffect, useRef, useState } from "react";
import type { RunAnswer, RunLine, RunStatus } from "../shared/api.ts";
import { commandText, localAddress, stateText } from "../shared/run-text.ts";

const POLL_MS = 1000;
const ACTIVE = ["starting", "running", "stopping"];
/** After a run ends the page keeps polling this long, to pick up the last output and a leftover notice. */
const GRACE_POLL_MS = 3000;

async function readAnswer(res: Response): Promise<RunAnswer | null> {
  try {
    const body = (await res.json()) as RunAnswer;
    return typeof body === "object" && body !== null && typeof body.ok === "boolean" ? body : null;
  } catch {
    return null;
  }
}

/** The output as text, one line after the other. It is redrawn only when a new line arrived. */
const Output = memo(
  function Output({ lines }: { lines: RunLine[]; runId: string | null }) {
    return (
      <pre>
        {lines.map((l) => (
          <span key={l.seq}>{`${l.text}${l.cut ? " [cut]" : ""}\n`}</span>
        ))}
      </pre>
    );
  },
  (a, b) => a.runId === b.runId && a.lines.at(-1)?.seq === b.lines.at(-1)?.seq && a.lines.length === b.lines.length,
);

/** Start, stop, state, last output lines and the "Open" link of a command project (#48, ADR 0012). */
export default function RunCommand({ projectId }: { projectId: string }) {
  const [status, setStatus] = useState<RunStatus | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Counts the owner's actions: a polling answer that began before an action is stale and is dropped.
  const epoch = useRef(0);
  const sending = useRef(false);
  const base = `/api/projects/${encodeURIComponent(projectId)}/run`;

  useEffect(() => {
    const controller = new AbortController();
    fetch(base, { signal: controller.signal, cache: "no-store" })
      .then(async (res) => {
        const body = await readAnswer(res);
        if (controller.signal.aborted) return;
        if (body?.ok === true) setStatus(body);
        else setMessage(body?.message ?? "The state of the command could not be read.");
      })
      .catch(() => {
        if (!controller.signal.aborted) setMessage("The state of the command could not be read.");
      });
    return () => controller.abort();
  }, [base]);

  const active = status !== null && ACTIVE.includes(status.state);
  // Becomes true when the page sees a run go from active to ended; it stays unpolled if it opened already ended.
  const [lingering, setLingering] = useState(false);
  const wasActive = useRef(false);
  useEffect(() => {
    if (active) {
      wasActive.current = true;
      setLingering(false);
      return;
    }
    if (!wasActive.current) return;
    wasActive.current = false;
    setLingering(true);
    const timer = setTimeout(() => setLingering(false), GRACE_POLL_MS);
    return () => clearTimeout(timer);
  }, [active]);
  const polling = active || lingering;
  useEffect(() => {
    if (!polling) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = async () => {
      const started = epoch.current;
      try {
        const res = await fetch(base, { signal: controller.signal, cache: "no-store" });
        const body = await readAnswer(res);
        if (!controller.signal.aborted && started === epoch.current && body?.ok === true) setStatus(body);
      } catch {
        // The next tick tries again.
      }
      if (!controller.signal.aborted) timer = setTimeout(tick, POLL_MS);
    };
    timer = setTimeout(tick, POLL_MS);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [polling, base]);

  const send = useCallback(
    async (action: "start" | "stop") => {
      if (sending.current) return;
      sending.current = true;
      epoch.current += 1;
      setBusy(true);
      setMessage(null);
      try {
        const res = await fetch(`${base}/${action}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: "{}",
        });
        const body = await readAnswer(res);
        if (body?.ok === true) setStatus(body);
        else setMessage(body?.message ?? "The request could not be completed.");
      } catch {
        setMessage("Headquarters could not be reached.");
      } finally {
        epoch.current += 1;
        sending.current = false;
        setBusy(false);
      }
    },
    [base],
  );

  if (status === null) return message === null ? null : <p>{message}</p>;
  const address = status.address?.answers === true ? localAddress(status.address.url) : null;
  const running = status.state === "starting" || status.state === "running";
  return (
    <div>
      <p>{`Runs: ${commandText(status.command)}`}</p>
      <p>{stateText(status)}</p>
      {status.leftover && <p>Some programs this command started may still be running.</p>}
      {message !== null && <p>{message}</p>}
      <p>
        {status.state === "stopped" || status.state === "failed" ? (
          <button type="button" disabled={busy} onClick={() => send("start")}>
            Start
          </button>
        ) : (
          <button type="button" disabled={busy || !running} onClick={() => send("stop")}>
            Stop
          </button>
        )}
      </p>
      {ACTIVE.includes(status.state) && status.opens !== "window" && (
        <p>
          {address !== null ? (
            <a href={address} target="_blank" rel="noopener noreferrer">
              Open
            </a>
          ) : (
            <>
              <button type="button" disabled>
                Open
              </button>{" "}
              <span>Waiting for the address</span>
            </>
          )}
        </p>
      )}
      {status.opens !== "window" && status.addressNote === "none-yet" && (
        <p>No local address found yet; see the output</p>
      )}
      <Output lines={status.lines} runId={status.runId} />
    </div>
  );
}
