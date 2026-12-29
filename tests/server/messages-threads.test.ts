// #121 AC1, AC2: threads, order, marks, senders and answers of the Messages page, through the API.
// Run: node --test tests/server/messages-threads.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ago,
  answerEvent,
  anyThread,
  deletedEvent,
  HOUR,
  harness,
  message,
  sessionThread,
  takenEvent,
} from "../helpers/messages.ts";

const listOf = async (lines: string[]) => (await harness(lines).read("/api/messages")).threads;
const threadOf = async (lines: string[], id = sessionThread("alpha")) =>
  (await harness(lines).read(`/api/messages/${id}`)).messages;

test("#121 AC1 the thread list shows newest activity first", async () => {
  const rows = await listOf([
    message({ session: "old", created: ago(3 * HOUR), text: "one" }),
    message({ session: "new", created: ago(1 * HOUR), text: "two" }),
    message({ session: "middle", created: ago(2 * HOUR), text: "three" }),
  ]);
  assert.deepEqual(
    rows.map((r) => r.title),
    ["new", "middle", "old"],
  );
  assert.deepEqual(rows[0], {
    id: sessionThread("new"),
    title: "new",
    account: null,
    time: ago(1 * HOUR),
    preview: "two",
    openQuestion: false,
    openTask: false,
  });
});

test("#121 AC1 an answer alone does not move a thread", async () => {
  const rows = await listOf([
    message({ id: "q", session: "asked", created: ago(3 * HOUR), kind: "question" }),
    message({ session: "other", created: ago(2 * HOUR) }),
    answerEvent("q", "yes", "phone"),
  ]);
  assert.deepEqual(
    rows.map((r) => r.title),
    ["other", "asked"],
  );
  assert.equal(rows[1]?.time, ago(3 * HOUR));
});

test("#121 one thread per session name, compared as the CLI does; title and account of the newest", async () => {
  const rows = await listOf([
    message({ session: "  My   Session ", account: "C", created: ago(3 * HOUR) }),
    message({ session: "my session (C)", account: "P", created: ago(2 * HOUR) }),
    message({ session: "MY SESSION", account: null, created: ago(1 * HOUR), text: "newest" }),
  ]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.id, sessionThread("my session"));
  assert.equal(rows[0]?.title, "MY SESSION");
  assert.equal(rows[0]?.account, "P", "the newest message that has an account");
  assert.equal(rows[0]?.preview, "newest");
});

test("#121 messages without a session form one thread per account, titled by no name", async () => {
  const rows = await listOf([
    message({ session: "", account: "C", created: ago(1 * HOUR) }),
    message({ session: "", account: "C", created: ago(2 * HOUR) }),
    message({ session: "", account: "P", created: ago(3 * HOUR) }),
    message({ session: "", account: "L", created: ago(4 * HOUR) }),
    message({ session: "", account: null, created: ago(5 * HOUR) }),
    message({ session: "", account: "X", created: ago(6 * HOUR) }),
  ]);
  assert.deepEqual(
    rows.map((r) => [r.id, r.title, r.account]),
    [
      [anyThread("C"), null, "C"],
      [anyThread("P"), null, "P"],
      [anyThread("L"), null, "L"],
      [anyThread(), null, null],
    ],
  );
});

test("#121 deleted messages are not shown and a thread with only deleted ones does not appear", async () => {
  const lines = [
    message({ id: "keep", session: "alpha", text: "stays", created: ago(2 * HOUR) }),
    message({ id: "gone", session: "alpha", text: "removed text", created: ago(1 * HOUR) }),
    message({ id: "only", session: "beta" }),
    deletedEvent("gone"),
    deletedEvent("only"),
  ];
  const h = harness(lines);
  const list = await h.read("/api/messages");
  assert.deepEqual(
    list.threads.map((r) => [r.title, r.preview, r.time]),
    [["alpha", "stays", ago(2 * HOUR)]],
  );
  assert.deepEqual(
    (await h.read(`/api/messages/${sessionThread("alpha")}`)).messages.map((m) => m.id),
    ["keep"],
  );
  assert.equal((await h.get(`/api/messages/${sessionThread("beta")}`)).status, 404);
});

test("#121 AC1 an open question marks the thread; an answered one does not", async () => {
  const rows = await listOf([
    message({ session: "open", kind: "question", created: ago(48 * HOUR) }),
    message({ id: "done", session: "done", kind: "question", created: ago(49 * HOUR) }),
    answerEvent("done", "yes", "phone"),
    message({ session: "note", kind: "notice", created: ago(50 * HOUR) }),
  ]);
  assert.deepEqual(
    rows.map((r) => [r.title, r.openQuestion, r.openTask]),
    [
      ["open", true, false],
      ["done", false, false],
      ["note", false, false],
    ],
  );
});

test("#121 AC1 an open task at most 24 hours old marks the list, an older one does not (D30)", async () => {
  const task = (session: string, created: string) => message({ session, kind: "task", from: "phone", created });
  const rows = await listOf([
    task("fresh", ago(HOUR)),
    task("exactly", ago(24 * HOUR)),
    task("too old", ago(24 * HOUR + 1)),
    task("no time", "not a date"),
    message({ id: "t", session: "taken", kind: "task", from: "phone" }),
    takenEvent("t"),
  ]);
  const marks = Object.fromEntries(rows.map((r) => [r.title, r.openTask]));
  assert.deepEqual(marks, { fresh: true, exactly: true, "too old": false, "no time": false, taken: false });
  assert.equal(rows.find((r) => r.title === "no time")?.time, null);
  assert.equal(rows.at(-1)?.title, "no time", "an invalid time counts as oldest");
});

test("#121 AC1 a thread can have both marks", async () => {
  const rows = await listOf([message({ kind: "question" }), message({ kind: "task", from: "voice" })]);
  assert.deepEqual([rows[0]?.openQuestion, rows[0]?.openTask], [true, true]);
});

test("#121 AC2 the thread is oldest to newest; equal times keep the file order; an invalid time is oldest", async () => {
  const messages = await threadOf([
    message({ id: "c", created: ago(1 * HOUR) }),
    message({ id: "a", created: ago(2 * HOUR) }),
    message({ id: "b", created: ago(2 * HOUR) }),
    message({ id: "z", created: "garbage" }),
  ]);
  assert.deepEqual(
    messages.map((m) => m.id),
    ["z", "a", "b", "c"],
  );
  assert.equal(messages[0]?.time, null);
  assert.equal(messages[1]?.time, ago(2 * HOUR));
});

test("#121 AC2 senders: phone, voice, session and automated message", async () => {
  const at = (n: number) => ago((10 - n) * HOUR);
  const messages = await threadOf([
    message({ kind: "task", from: "phone", created: at(1) }),
    message({ kind: "task", from: "voice", created: at(2) }),
    message({ kind: "task", from: "machine", created: at(3) }),
    message({ kind: "question", from: "machine", created: at(4) }),
    message({ kind: "notice", from: "machine", created: at(5) }),
    message({ kind: "notice", text: "PC shuts down soon", created: at(6) }),
    // the oldest stores have no kind: from the phone it is a task
    message({ kind: undefined, v: undefined, from: "phone", created: at(7) }),
  ]);
  assert.deepEqual(
    messages.map((m) => m.sender),
    ["you-phone", "you-voice", "automated", "session", "session", "session", "you-phone"],
  );
});

test("#121 AC2 marks inside a thread: waiting, not picked up, too old, none for notices and finished ones", async () => {
  const task = (id: string, created: string) => message({ id, kind: "task", from: "phone", created });
  const messages = await threadOf([
    message({ id: "question", kind: "question", created: ago(90 * HOUR) }),
    task("old", ago(24 * HOUR + 1)),
    task("edge", ago(24 * HOUR)),
    task("done", ago(2 * HOUR)),
    takenEvent("done"),
    message({ id: "notice", kind: "notice", created: ago(HOUR) }),
  ]);
  assert.deepEqual(Object.fromEntries(messages.map((m) => [m.id, m.mark])), {
    question: "waiting-answer",
    old: "too-old",
    edge: "not-picked-up",
    done: null,
    notice: null,
  });
});

test("#121 AC2 a question shows its choices and, when answered, the answer and how it was answered", async () => {
  const question = (id: string, n: number) =>
    message({ id, kind: "question", choices: ["Yes", "No"], created: ago((10 - n) * HOUR) });
  const messages = await threadOf([
    question("open", 1),
    question("phone", 2),
    question("voice", 3),
    question("pc", 4),
    answerEvent("phone", "Yes", "phone"),
    answerEvent("voice", "No", "voice"),
    answerEvent("pc", "Later", "machine"),
  ]);
  assert.deepEqual(
    messages.map((m) => [m.choices, m.answer, m.mark]),
    [
      [["Yes", "No"], null, "waiting-answer"],
      [["Yes", "No"], { text: "Yes", by: "phone" }, null],
      [["Yes", "No"], { text: "No", by: "voice" }, null],
      [["Yes", "No"], { text: "Later", by: "pc" }, null],
    ],
  );
});

test("#121 answers are built field by field: nothing else from the store reaches the page", async () => {
  const h = harness([message({ id: "one", extra: "secret-extra", takenBy: "listener-9" })]);
  const id = sessionThread("alpha");
  const list = await h.read("/api/messages");
  const thread = await h.read(`/api/messages/${id}`);
  const full = await h.read(`/api/messages/${id}/text?message=one`);
  assert.deepEqual(Object.keys(list).sort(), ["next", "ok", "someUnreadable", "threads"]);
  assert.deepEqual(Object.keys(thread).sort(), ["messages", "ok", "older", "reset", "someUnreadable", "thread"]);
  assert.deepEqual(thread.thread, { id, title: "alpha", account: null });
  assert.deepEqual(Object.keys(thread.messages[0] ?? {}).sort(), [
    "answer",
    "choices",
    "cut",
    "id",
    "mark",
    "sender",
    "text",
    "time",
  ]);
  assert.deepEqual(full, { ok: true, text: "hello", choices: [], answer: null });
  assert.doesNotMatch(JSON.stringify([list, thread, full]), /secret-extra|listener-9|store\.jsonl/);
});

test("#121 the thread id is the same for a new server over the same store and holds no name", async () => {
  const lines = [message({ session: "Secret Project Name" })];
  const first = (await listOf(lines))[0]?.id;
  assert.equal(first, (await listOf(lines))[0]?.id);
  assert.match(first ?? "", /^[0-9a-f]{32}$/);
  assert.equal(first, sessionThread("secret project name"));
});
