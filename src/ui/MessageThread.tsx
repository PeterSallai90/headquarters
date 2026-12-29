// #121: one conversation, oldest message first. Read only. Everything from the store is shown as text.
import { useCallback, useEffect, useRef, useState } from "react";
import type { ChannelMessage, MessageTextAnswer, MessageThreadAnswer } from "../shared/api.ts";
import { formatDateTime } from "../shared/format.ts";
import { CANNOT_READ, getAnswer, SOME_UNREADABLE, sessionTitle, WRAP } from "./Messages.tsx";
import { Link } from "./router.tsx";

const SENDER: Record<ChannelMessage["sender"], string> = {
  "you-phone": "You (phone)",
  "you-voice": "You (voice)",
  session: "Session",
  automated: "Automated message",
};
const ANSWERED: Record<"phone" | "voice" | "pc", string> = {
  phone: "Answered from the phone",
  voice: "Answered by voice",
  pc: "Answered on the PC",
};
const MARK: Record<NonNullable<ChannelMessage["mark"]>, string> = {
  "waiting-answer": "Waiting for your answer",
  "not-picked-up": "Not picked up yet",
  "too-old": "Too old to be picked up",
};

type Done = Extract<MessageThreadAnswer, { ok: true }>;
type Load = Done | "loading" | "failed" | "gone";

async function fetchPage(id: string, before: string | null, signal: AbortSignal): Promise<Load> {
  const query = before === null ? "" : `?before=${encodeURIComponent(before)}`;
  const { status, body } = await getAnswer(`/api/messages/${id}${query}`, signal);
  if (status === 404) return "gone";
  const page = body as Done | null;
  return page?.ok === true && Array.isArray(page.messages) && page.thread ? page : "failed";
}

type MessageProps = { message: ChannelMessage; failed: boolean; onShowAll: () => void };

function Message({ message, failed, onShowAll }: MessageProps) {
  return (
    <li style={{ marginBottom: "1rem" }}>
      <div>
        <strong>{SENDER[message.sender]}</strong> <span>{formatDateTime(message.time ?? "")}</span>
      </div>
      <div style={WRAP}>{message.text}</div>
      {message.choices.length > 0 && (
        <ul>
          {message.choices.map((choice, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: a static list of text lines, equal ones allowed
            <li key={i} style={WRAP}>
              {choice}
            </li>
          ))}
        </ul>
      )}
      {message.answer && (
        <>
          <div>{ANSWERED[message.answer.by]}</div>
          <div style={WRAP}>{message.answer.text}</div>
        </>
      )}
      {message.mark && <div>{MARK[message.mark]}</div>}
      {message.cut && (
        <button type="button" onClick={onShowAll}>
          Show all
        </button>
      )}
      {failed && <p>{CANNOT_READ}</p>}
    </li>
  );
}

export default function MessageThread({ id }: { id: string }) {
  const [load, setLoad] = useState<Load>("loading");
  // where the last failed "Show older" (null) or "Show all" (the message's id) is said
  const [failedAt, setFailedAt] = useState<{ messageId: string | null } | null>(null);
  const [busy, setBusy] = useState(false);
  const controller = useRef<AbortController | null>(null);

  const refresh = useCallback(() => {
    controller.current?.abort();
    const ctl = new AbortController();
    controller.current = ctl;
    setLoad("loading");
    setFailedAt(null);
    setBusy(false);
    void fetchPage(id, null, ctl.signal)
      .catch((): Load => "failed")
      .then((page) => {
        if (!ctl.signal.aborted) setLoad(page);
      });
  }, [id]);

  useEffect(() => {
    refresh();
    return () => controller.current?.abort();
  }, [refresh]);

  const showOlder = (before: string) => {
    const signal = controller.current?.signal;
    if (!signal) return;
    setBusy(true);
    setFailedAt(null);
    void fetchPage(id, before, signal)
      .catch((): Load => "failed")
      .then((page) => {
        if (signal.aborted) return;
        setBusy(false);
        if (page === "gone") setLoad(page);
        else if (typeof page === "string") setFailedAt({ messageId: null });
        else {
          // `reset`: the message the page started from is gone, so what is shown is replaced
          setLoad((shown) => {
            if (page.reset || typeof shown === "string") return page;
            const ids = new Set(shown.messages.map((m) => m.id));
            return { ...page, messages: [...page.messages.filter((m) => !ids.has(m.id)), ...shown.messages] };
          });
        }
      });
  };

  const showAll = (messageId: string) => {
    const signal = controller.current?.signal;
    if (!signal) return;
    setFailedAt(null);
    void getAnswer(`/api/messages/${id}/text?message=${encodeURIComponent(messageId)}`, signal)
      .then(({ status, body }) => (status === 404 ? "gone" : (body as MessageTextAnswer | null)))
      .catch(() => null)
      .then((full) => {
        if (signal.aborted) return;
        // the message or the whole conversation is no longer there: the first page tells which
        if (full === "gone") {
          refresh();
          return;
        }
        if (full?.ok !== true || typeof full.text !== "string" || !Array.isArray(full.choices)) {
          setFailedAt({ messageId });
          return;
        }
        setLoad((shown) => {
          if (typeof shown === "string") return shown;
          const messages = shown.messages.map((m) =>
            m.id === messageId
              ? {
                  ...m,
                  text: full.text,
                  choices: full.choices,
                  answer: m.answer && { ...m.answer, text: full.answer ?? m.answer.text },
                  cut: false,
                }
              : m,
          );
          return { ...shown, messages };
        });
      });
  };

  const back = (
    <p>
      <Link to="/messages">Back to all conversations</Link>
    </p>
  );
  if (load === "gone") {
    return (
      <div>
        <p>This conversation no longer exists.</p>
        {back}
      </div>
    );
  }

  let body: React.ReactNode;
  if (load === "loading") body = <p>Loading messages...</p>;
  else if (load === "failed") body = <p>{CANNOT_READ}</p>;
  else {
    const older = load.older;
    body = (
      <>
        {load.someUnreadable && <p>{SOME_UNREADABLE}</p>}
        {older !== null && (
          <button type="button" disabled={busy} onClick={() => showOlder(older)}>
            Show older
          </button>
        )}
        {failedAt?.messageId === null && <p>{CANNOT_READ}</p>}
        <ul>
          {load.messages.map((m) => (
            <Message key={m.id} message={m} failed={failedAt?.messageId === m.id} onShowAll={() => showAll(m.id)} />
          ))}
        </ul>
      </>
    );
  }

  return (
    <div>
      {back}
      {typeof load !== "string" && (
        <>
          <h2 style={WRAP}>{sessionTitle(load.thread.title)}</h2>
          {load.thread.account !== null && <p>account {load.thread.account}</p>}
        </>
      )}
      <p>
        <button type="button" onClick={refresh}>
          Refresh
        </button>
      </p>
      {body}
    </div>
  );
}
