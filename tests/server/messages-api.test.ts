// #121 AC3, AC4, AC5, AC7, AC8: the Messages routes against temporary stores.
// The 2 s limit of AC5 is measured by npm run test:perf.
// The fake `readFile` of createMessagesService has the shape of node:fs/promises readFile(file).
// Run: node --test tests/server/messages-api.test.ts
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { type TestContext, test } from "node:test";
import { createApp } from "../../src/server/app.ts";
import { noGh } from "../helpers/gh.ts";
import {
  type Answer,
  ago,
  answerEvent,
  asStore,
  deletedEvent,
  HEADERS,
  HOUR,
  harness,
  message,
  PORT,
  sessionThread,
} from "../helpers/messages.ts";
import { stubRegistry } from "../helpers/registry.ts";

const ALPHA = sessionThread("alpha");
const THREAD = `/api/messages/${ALPHA}`;
const UNREADABLE = { ok: false, code: "unreadable" };

/** Everything written to the console during the test. */
function captureLog(t: TestContext): string[] {
  const lines: string[] = [];
  for (const level of ["log", "info", "warn", "error"] as const)
    t.mock.method(console, level, (...args: unknown[]) => {
      lines.push(args.map(String).join(" "));
    });
  return lines;
}
const fail = (code: string, file: string) => Object.assign(new Error(`${code}: cannot open '${file}'`), { code });

// --- AC3, AC4 ------------------------------------------------------------------------------------------

test("#121 AC3 no store file means no threads, and no folder or file is created", async () => {
  const h = harness(null);
  assert.deepEqual(await h.read("/api/messages"), { ok: true, threads: [], next: null, someUnreadable: false });
  assert.deepEqual(fs.readdirSync(h.dir), []);
  assert.equal((await h.get(THREAD)).status, 404);
});

test("#121 AC3 an empty store file means no threads", async () => {
  const h = harness([]);
  assert.deepEqual(await h.read("/api/messages"), { ok: true, threads: [], next: null, someUnreadable: false });
});

test("#121 AC4 a store that cannot be read answers 200 unreadable on all three routes and logs no path", async (t) => {
  const log = captureLog(t);
  const h = harness(null);
  fs.mkdirSync(h.file);
  for (const url of ["/api/messages", THREAD, `${THREAD}/text?message=m1`]) {
    const res = await h.get(url);
    assert.equal(res.status, 200, url);
    assert.equal(res.headers.get("cache-control"), "no-store");
    assert.deepEqual(await res.json(), UNREADABLE, url);
  }
  assert.equal(log.length, 3, log.join("\n"));
  for (const line of log) assert.match(line, /^Channel store read failed: (EISDIR|[A-Z_]{1,40})$/);
});

for (const code of ["EBUSY", "EPERM"]) {
  test(`#121 AC4 ${code} once: the file is read again and the threads are shown`, async (t) => {
    captureLog(t);
    let calls = 0;
    const content = Buffer.from(asStore([message({ text: "after retry" })]));
    const h = harness([], {
      readFile: async () => {
        if (++calls === 1) throw fail(code, "store");
        return content;
      },
    });
    const answer = await h.read("/api/messages");
    assert.equal(answer.ok, true);
    assert.equal(answer.threads[0]?.preview, "after retry");
    assert.equal(calls, 2);
  });

  test(`#121 AC4 ${code} twice: unreadable, after exactly two tries`, async (t) => {
    const log = captureLog(t);
    let calls = 0;
    const h = harness([], {
      readFile: async (file) => {
        calls++;
        throw fail(code, String(file));
      },
    });
    assert.deepEqual(await h.read("/api/messages"), UNREADABLE);
    assert.equal(calls, 2);
    assert.deepEqual(log, [`Channel store read failed: ${code}`]);
  });
}

test("#121 AC4 another error is not tried again; a code of the wrong form is logged as UNKNOWN", async (t) => {
  const log = captureLog(t);
  for (const [code, logged] of [
    ["EACCES", "EACCES"],
    ["weird code with/path", "UNKNOWN"],
  ] as const) {
    let calls = 0;
    const h = harness([], {
      readFile: async (file) => {
        calls++;
        throw fail(code, String(file));
      },
    });
    const res = await h.get("/api/messages");
    assert.equal(res.status, 200);
    const body = await res.text();
    assert.deepEqual(JSON.parse(body), UNREADABLE);
    assert.equal(calls, 1, code);
    assert.equal(log.at(-1), `Channel store read failed: ${logged}`);
  }
  assert.equal(log.length, 2);
});

test("#121 AC4 an unreadable line is skipped and reported as one yes/no value", async (t) => {
  const log = captureLog(t);
  const h = harness([message({ text: "good" }), '{"broken private text', message({ text: "also good" })]);
  const list = await h.read("/api/messages");
  assert.equal(list.someUnreadable, true);
  assert.equal(list.threads.length, 1);
  const thread = await h.read(THREAD);
  assert.equal(thread.someUnreadable, true);
  assert.deepEqual(
    thread.messages.map((m) => m.text),
    ["good", "also good"],
  );
  assert.doesNotMatch(log.join("\n"), /private text|good/);
});

test("#121 AC4 only unreadable lines: no threads, but someUnreadable", async () => {
  const answer = await harness(["nonsense", "more nonsense"]).read("/api/messages");
  assert.deepEqual(answer, { ok: true, threads: [], next: null, someUnreadable: true });
});

const WRONG: [string, Record<string, unknown>][] = [
  ["id with other characters", { id: "bad id!" }],
  ["id too long", { id: "x".repeat(65) }],
  ["session not text", { session: 5 }],
  ["session null", { session: null }],
  ["text not text", { text: { a: 1 } }],
  ["from not text", { from: 7 }],
  ["created not text", { created: 123 }],
  ["choices not a list", { choices: "yes" }],
  ["choice not text", { choices: [1] }],
];
for (const [name, fields] of WRONG) {
  test(`#121 AC4 a message with a wrong field type is left out, the page works: ${name}`, async () => {
    const h = harness([message({ text: "good" }), message({ kind: "task", ...fields })]);
    const list = await h.read("/api/messages");
    assert.equal(list.ok, true);
    assert.equal(list.someUnreadable, true);
    assert.deepEqual(
      list.threads.map((r) => r.preview),
      ["good"],
    );
    assert.equal((await h.read(THREAD)).messages.length, 1);
  });
}

test("#121 AC4 an unfinished last line is ignored and not reported", async () => {
  const h = harness([message({ text: "done" })]);
  fs.appendFileSync(h.file, message({ text: "half written" }).slice(0, 30));
  const answer = await h.read("/api/messages");
  assert.equal(answer.someUnreadable, false);
  assert.deepEqual(
    answer.threads.map((r) => r.preview),
    ["done"],
  );
});

test("#121 the store is read again for each request", async () => {
  const h = harness([message({ text: "first" })]);
  assert.equal((await h.read("/api/messages")).threads[0]?.preview, "first");
  fs.appendFileSync(h.file, `${message({ text: "second", created: ago(0) })}\n`);
  assert.equal((await h.read("/api/messages")).threads[0]?.preview, "second");
});

// --- AC5: paging and cuts ------------------------------------------------------------------------------

const KB = "x".repeat(1000);
const pad = (n: number) => String(n).padStart(5, "0");

/** 4,880 messages in the thread "alpha" and 120 threads with one older message each: 5,000 of about 1 KB. */
function large(): string[] {
  const lines = Array.from({ length: 4880 }, (_, i) =>
    message({ id: `a${pad(i)}`, text: KB, created: ago((5000 - i) * 1000) }),
  );
  for (let i = 0; i < 120; i++)
    lines.push(message({ id: `t${i}`, session: `s${i}`, text: KB, created: ago(10 * HOUR + i * 1000) }));
  return lines;
}

test("#121 AC5 5,000 messages: 50 threads a page, every thread once, newest first", async () => {
  const h = harness(large());
  const sizes: number[] = [];
  const titles: (string | null)[] = [];
  let url = "/api/messages";
  for (;;) {
    const answer = await h.read(url);
    sizes.push(answer.threads.length);
    titles.push(...answer.threads.map((r) => r.title));
    if (answer.next === null) break;
    const last = answer.threads.at(-1);
    assert.equal(answer.next, `${Date.parse(last?.time ?? "")}.${last?.id}`);
    url = `/api/messages?before=${answer.next}`;
    assert.ok(sizes.length < 10, "paging does not end");
  }
  assert.deepEqual(sizes, [50, 50, 21]);
  assert.deepEqual(titles, ["alpha", ...Array.from({ length: 120 }, (_, i) => `s${i}`)]);
});

test("#121 AC5 5,000 messages: 50 messages a page, oldest to newest, no gap and no repeat", async () => {
  const h = harness(large());
  let ids: string[] = [];
  let url = THREAD;
  let pages = 0;
  for (;;) {
    const answer = await h.read(url);
    assert.equal(answer.reset, false);
    ids = [...answer.messages.map((m) => m.id), ...ids];
    pages++;
    if (answer.older === null) break;
    assert.equal(answer.messages.length, 50);
    assert.equal(answer.older, answer.messages[0]?.id);
    url = `${THREAD}?before=${answer.older}`;
    assert.ok(pages < 200, "paging does not end");
  }
  assert.equal(pages, 98);
  assert.deepEqual(
    ids,
    Array.from({ length: 4880 }, (_, i) => `a${pad(i)}`),
  );
});

test("#121 AC5 exactly 50 threads or messages: no next page", async () => {
  const threads = harness(Array.from({ length: 50 }, (_, i) => message({ session: `s${i}` })));
  assert.equal((await threads.read("/api/messages")).next, null);
  const messages = await harness(Array.from({ length: 50 }, () => message())).read(THREAD);
  assert.equal(messages.messages.length, 50);
  assert.equal(messages.older, null);
});

test("#121 AC5 threads with the same time are all listed once", async () => {
  const h = harness(Array.from({ length: 120 }, (_, i) => message({ session: `s${i}` })));
  const ids: string[] = [];
  let url = "/api/messages";
  for (let page = 0; page < 3; page++) {
    const answer = await h.read(url);
    ids.push(...answer.threads.map((r) => r.id));
    url = `/api/messages?before=${answer.next}`;
  }
  assert.equal(ids.length, 120);
  assert.equal(new Set(ids).size, 120);
});

test("#121 AC5 a new message between two pages causes no repeat and no gap", async () => {
  const h = harness(Array.from({ length: 120 }, (_, i) => message({ id: `m-${i}`, created: ago((200 - i) * 1000) })));
  const first = await h.read(THREAD);
  fs.appendFileSync(h.file, `${message({ id: "late", created: ago(0) })}\n`);
  const second = await h.read(`${THREAD}?before=${first.older}`);
  assert.deepEqual(
    second.messages.map((m) => m.id),
    Array.from({ length: 50 }, (_, i) => `m-${20 + i}`),
  );
  assert.equal(second.reset, false);

  const list = harness(
    Array.from({ length: 60 }, (_, i) => message({ session: `s${i}`, created: ago((i + 1) * 1000) })),
  );
  const page = await list.read("/api/messages");
  fs.appendFileSync(list.file, `${message({ session: "brand new", created: ago(0) })}\n`);
  const rest = await list.read(`/api/messages?before=${page.next}`);
  assert.deepEqual(
    rest.threads.map((r) => r.title),
    Array.from({ length: 10 }, (_, i) => `s${50 + i}`),
  );
});

test("#121 AC5 a deleted cursor message still works; a removed one gives the newest page with reset", async () => {
  const lines = Array.from({ length: 120 }, (_, i) => message({ id: `m-${i}`, created: ago((200 - i) * 1000) }));
  const h = harness(lines);
  const first = await h.read(THREAD);
  assert.equal(first.older, "m-70");

  fs.appendFileSync(h.file, `${deletedEvent("m-70")}\n`);
  const after = await h.read(`${THREAD}?before=m-70`);
  assert.equal(after.reset, false);
  assert.equal(after.messages.at(-1)?.id, "m-69");
  assert.equal(after.messages[0]?.id, "m-20");

  fs.writeFileSync(h.file, asStore(lines.filter((_, i) => i !== 70)));
  const gone = await h.read(`${THREAD}?before=m-70`);
  assert.equal(gone.reset, true);
  assert.equal(gone.messages.length, 50);
  assert.equal(gone.messages.at(-1)?.id, "m-119");
});

test("#121 AC5 a 100 KB message is cut after 2,000 characters and given in full by Show all", async () => {
  const long = "abcdefghij".repeat(10_240);
  const h = harness([message({ id: "big", text: long })]);
  const [m] = (await h.read(THREAD)).messages;
  assert.equal(m?.text, long.slice(0, 2000));
  assert.equal(m?.cut, true);
  assert.deepEqual(await h.read(`${THREAD}/text?message=big`), { ok: true, text: long, choices: [], answer: null });
});

test("#121 AC5 long choices and answers are cut too and given in full by Show all", async () => {
  const long = "y".repeat(3000);
  const h = harness([
    message({ id: "q", kind: "question", choices: ["short", long] }),
    answerEvent("q", long, "phone"),
  ]);
  const [m] = (await h.read(THREAD)).messages;
  assert.deepEqual(m?.choices, ["short", "y".repeat(2000)]);
  assert.equal(m?.answer?.text, "y".repeat(2000));
  assert.equal(m?.cut, true);
  const full = await h.read(`${THREAD}/text?message=q`);
  assert.deepEqual(full.choices, ["short", long]);
  assert.equal(full.answer, long);
});

test("#121 AC5 2,000 characters are not cut; a cut never splits an emoji", async () => {
  const exact = "a".repeat(2000);
  const emoji = `${"a".repeat(1999)}\u{1F600}b`;
  const messages = (
    await harness([
      message({ text: exact, created: ago(2 * HOUR) }),
      message({ text: emoji, created: ago(HOUR) }),
    ]).read(THREAD)
  ).messages;
  assert.deepEqual([messages[0]?.text, messages[0]?.cut], [exact, false]);
  assert.deepEqual([messages[1]?.text, messages[1]?.cut], ["a".repeat(1999), true]);
});

test("#121 AC5 the list preview is one line of at most 200 characters, never half an emoji", async () => {
  const [row] = (await harness([message({ text: "first\r\nsecond\n\n\tthird" })]).read("/api/messages")).threads;
  assert.equal(row?.preview, "first second third");
  const [long] = (await harness([message({ text: `${"a".repeat(199)}\u{1F600}tail` })]).read("/api/messages")).threads;
  assert.ok((long?.preview.length ?? 999) <= 200);
  assert.ok(long?.preview.startsWith("a".repeat(150)));
  assert.ok(long?.preview.isWellFormed());
});

test("#121 AC5 a very long session name gives a title of one line of at most 200 characters", async () => {
  const [row] = (await harness([message({ session: `${"n".repeat(500)}\nmore` })]).read("/api/messages")).threads;
  assert.ok((row?.title?.length ?? 999) <= 200);
  assert.doesNotMatch(row?.title ?? "", /\n/);
});

// --- AC7, AC8 and the guard -------------------------------------------------------------------------------

test("#121 AC7 there is no POST, PUT, PATCH or DELETE route: plain 404", async () => {
  const h = harness([message({ id: "one" })]);
  for (const url of ["/api/messages", THREAD, `${THREAD}/text?message=one`, "/api/messages/a/b/c"])
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
      const res = await h.app.request(url, {
        method,
        headers: { ...HEADERS, Origin: `http://127.0.0.1:${PORT}`, "content-type": "application/json" },
        body: "{}",
      });
      assert.equal(res.status, 404, `${method} ${url}`);
      assert.equal(await res.text(), "Not found");
    }
});

test("#121 AC7 the store's content and time and its folder are unchanged after using every route", async () => {
  const old = ago(30 * 24 * HOUR);
  const h = harness([
    message({ id: "old-notice", created: old }), // the CLI would clean this up; the page must not
    message({ id: "q", kind: "question" }),
    "unreadable line",
    ...Array.from({ length: 60 }, () => message()),
  ]);
  const time = new Date("2026-01-02T03:04:05Z");
  fs.utimesSync(h.file, time, time);
  const before = fs.readFileSync(h.file);
  const list = await h.read("/api/messages");
  const thread = await h.read(THREAD);
  await h.read(`/api/messages?before=${Date.parse(list.threads[0]?.time ?? "")}.${ALPHA}`);
  await h.read(`${THREAD}?before=${thread.older}`);
  await h.read(`${THREAD}/text?message=q`);
  assert.deepEqual(fs.readFileSync(h.file), before);
  assert.equal(fs.statSync(h.file).mtimeMs, time.getTime());
  assert.deepEqual(fs.readdirSync(h.dir), [path.basename(h.file)]);
});

test("#121 AC8 unknown, removed and malformed thread and message ids get the plain 404", async () => {
  const h = harness([message({ id: "one" }), message({ id: "other", session: "beta" }), message({ id: "del" })]);
  fs.appendFileSync(h.file, `${deletedEvent("del")}\n`);
  for (const url of [
    `/api/messages/${sessionThread("nobody")}`,
    "/api/messages/abc",
    "/api/messages/a.b",
    `/api/messages/${"f".repeat(200)}`,
    `/api/messages/${sessionThread("nobody")}/text?message=one`,
    `${THREAD}/text?message=nope`,
    `${THREAD}/text?message=other`,
    `${THREAD}/text?message=del`,
    `${THREAD}/text?message=${encodeURIComponent("../x")}`,
    `${THREAD}/text`,
  ]) {
    const res = await h.get(url);
    assert.equal(res.status, 404, url);
    assert.equal(await res.text(), "Not found", url);
  }
});

test("#121 a malformed cursor gets 400", async () => {
  const h = harness([message()]);
  for (const url of [
    "/api/messages?before=abc",
    "/api/messages?before=1.zz",
    `/api/messages?before=x.${ALPHA}`,
    `${THREAD}?before=${encodeURIComponent("a b")}`,
    `${THREAD}?before=${"x".repeat(65)}`,
  ]) {
    const res = await h.get(url);
    assert.equal(res.status, 400, url);
    assert.equal(await res.text(), "The request is not valid.", url);
  }
});

test("#121 every route sends no-store and refuses a cross-site request and a foreign Host", async () => {
  const h = harness([message({ id: "one" })]);
  for (const url of ["/api/messages", THREAD, `${THREAD}/text?message=one`]) {
    const res = await h.get(url);
    assert.equal(res.status, 200, url);
    assert.equal(res.headers.get("cache-control"), "no-store", url);
    assert.equal((await h.get(url, { "Sec-Fetch-Site": "cross-site" })).status, 403, url);
    assert.equal((await h.get(url, { Host: "evil.example" })).status, 403, url);
  }
});

test("#121 an app without the messages service answers 404, so no test reads the owner's store", async () => {
  const app = createApp({
    port: () => PORT,
    ui: async (c) => c.html("<h1>Headquarters</h1>"),
    registry: stubRegistry(),
    gh: noGh,
  });
  for (const url of ["/api/messages", THREAD, `${THREAD}/text?message=m1`])
    assert.equal((await app.request(url, { headers: HEADERS })).status, 404, url);
});

test("#121 AC6 the API sends Hungarian accents and emoji unchanged", async () => {
  const text = "Árvíztűrő tükörfúrógép \u{1F41F} <b>x</b>";
  const h = harness([message({ text })]);
  const answer: Answer = await h.read(THREAD);
  assert.equal(answer.messages[0]?.text, text);
});
