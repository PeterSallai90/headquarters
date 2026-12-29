// #121: the list of conversations on this PC. Read only. Everything from the store is shown as text.
import { useCallback, useEffect, useRef, useState } from "react";
import type { MessageThreadRow, MessageThreadsAnswer } from "../shared/api.ts";
import { formatDateTime } from "../shared/format.ts";
import { Link } from "./router.tsx";

export const CANNOT_READ = "Messages can't be read right now.";
export const SOME_UNREADABLE = "Some messages could not be read.";
export const WRAP = { whiteSpace: "pre-wrap", overflowWrap: "anywhere" } as const;

export async function getAnswer(url: string, signal: AbortSignal): Promise<{ status: number; body: unknown }> {
  const res = await fetch(url, { signal, cache: "no-store" });
  return { status: res.status, body: res.ok ? await res.json() : null };
}

export const sessionTitle = (title: string | null): string => title ?? "Any session";

type Done = Extract<MessageThreadsAnswer, { ok: true }>;

async function fetchPage(before: string | null, signal: AbortSignal): Promise<Done | null> {
  const query = before === null ? "" : `?before=${encodeURIComponent(before)}`;
  const body = (await getAnswer(`/api/messages${query}`, signal)).body as Done | null;
  return body?.ok === true && Array.isArray(body.threads) ? body : null;
}

function Row({ row }: { row: MessageThreadRow }) {
  return (
    <li>
      <div style={WRAP}>
        <Link to={`/messages/${row.id}`}>{sessionTitle(row.title)}</Link>
        {row.account !== null && <span> account {row.account}</span>}
      </div>
      <div>{formatDateTime(row.time ?? "")}</div>
      <div style={WRAP}>{row.preview}</div>
      {row.openQuestion && <div>Waiting for your answer</div>}
      {row.openTask && <div>Not picked up yet</div>}
    </li>
  );
}

export default function Messages() {
  const [load, setLoad] = useState<Done | "loading" | "failed">("loading");
  const [olderFailed, setOlderFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const controller = useRef<AbortController | null>(null);

  const refresh = useCallback(() => {
    controller.current?.abort();
    const ctl = new AbortController();
    controller.current = ctl;
    setLoad("loading");
    setOlderFailed(false);
    setBusy(false);
    void fetchPage(null, ctl.signal)
      .catch(() => null)
      .then((page) => {
        if (!ctl.signal.aborted) setLoad(page ?? "failed");
      });
  }, []);

  useEffect(() => {
    refresh();
    return () => controller.current?.abort();
  }, [refresh]);

  const showOlder = (shown: Done, before: string) => {
    const signal = controller.current?.signal;
    if (!signal) return;
    setBusy(true);
    setOlderFailed(false);
    void fetchPage(before, signal)
      .catch(() => null)
      .then((page) => {
        if (signal.aborted) return;
        setBusy(false);
        if (!page) {
          setOlderFailed(true);
          return;
        }
        const ids = new Set(shown.threads.map((t) => t.id));
        setLoad({ ...page, threads: [...shown.threads, ...page.threads.filter((t) => !ids.has(t.id))] });
      });
  };

  let body: React.ReactNode;
  if (load === "loading") body = <p>Loading messages...</p>;
  else if (load === "failed") body = <p>{CANNOT_READ}</p>;
  else {
    const next = load.next;
    body = (
      <>
        {load.someUnreadable && <p>{SOME_UNREADABLE}</p>}
        {load.threads.length === 0 && !load.someUnreadable && (
          <>
            <p>No messages</p>
            <p>Messages appear here when a session or your phone writes one.</p>
          </>
        )}
        <ul>
          {load.threads.map((row) => (
            <Row key={row.id} row={row} />
          ))}
        </ul>
        {olderFailed && <p>{CANNOT_READ}</p>}
        {next !== null && (
          <button type="button" disabled={busy} onClick={() => showOlder(load, next)}>
            Show older
          </button>
        )}
      </>
    );
  }

  return (
    <div>
      <h2>Messages</h2>
      <p>Conversations on this PC. You can answer from your phone.</p>
      <p>
        <button type="button" onClick={refresh}>
          Refresh
        </button>
      </p>
      {body}
    </div>
  );
}
