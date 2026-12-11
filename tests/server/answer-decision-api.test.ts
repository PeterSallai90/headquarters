// #43 AC2-AC13: POST /api/projects/:id/decisions/:n/answer and GET review. Fake gh only, no network.
// Run: node --test tests/server/answer-decision-api.test.ts
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { Context } from "hono";
import { createApp } from "../../src/server/app.ts";
import {
  ANSWER_PATH,
  addedJson,
  answerGh,
  COMMENT_URL,
  count,
  issueJson,
  kindOf,
  lookupComments,
  ND,
  removedJson,
  req,
  review,
  send,
  vars,
} from "../helpers/answer.ts";
import { done } from "../helpers/gh.ts";
import {
  bodyOf,
  deferred,
  gqlErr,
  H,
  make,
  memoryLog,
  ORIGIN,
  REPO,
  registry,
  SENTINEL,
  tick,
  tmpBase,
} from "../helpers/write-app.ts";

const TEXT = "Option B\n\nGo with B, but keep A's naming.";

// ---------- AC2: validation ----------
test("AC2 empty, whitespace-only and over-limit answers give 400 and no gh call", async () => {
  for (const text of ["", "  \n\t ", "x".repeat(60_001)]) {
    const gh = answerGh();
    const res = await send(make(gh).app, req({ text }));
    assert.equal(res.status, 400);
    assert.equal(gh.log.length, 0);
  }
});
test("AC2 the text is never cut: 60,000 characters arrive whole", async () => {
  const text = "y".repeat(60_000);
  const gh = answerGh();
  const res = await send(make(gh).app, req({ text }));
  assert.equal(res.status, 200);
  const add = gh.log.find((c) => kindOf(c) === "add");
  assert.equal(vars(add as never).body, text);
});

// ---------- AC3: review read ----------
test("AC3 review: open with needs:decision is answerable; repo, url and title come from registry and GitHub", async () => {
  const gh = answerGh();
  const res = await review(make(gh).app);
  assert.equal(res.status, 200);
  const j = await bodyOf(res);
  assert.equal(j.ok, true);
  assert.equal(j.answerable, true);
  assert.equal(j.repo, REPO);
  assert.equal(j.number, 12);
  assert.equal(j.title, "Pick a colour");
  assert.equal(j.url, `https://github.com/${REPO}/issues/12`);
  assert.equal(gh.log.filter((c) => c.input !== undefined && kindOf(c) !== "read").length, 0);
});
test("AC3 review: closed, label gone or no issue is not answerable", async () => {
  for (const read of [
    issueJson({ state: "CLOSED" }),
    issueJson({ labels: [{ id: "x", name: "type:bug" }] }),
    issueJson({ none: true }),
  ]) {
    const j = await bodyOf(await review(make(answerGh({ read: () => done(read) })).app));
    assert.equal(j.answerable, false);
  }
});
test("AC3 review: the label match is case-insensitive", async () => {
  const j = await bodyOf(
    await review(
      make(answerGh({ read: () => done(issueJson({ labels: [{ id: "L", name: "Needs:Decision" }] })) })).app,
    ),
  );
  assert.equal(j.answerable, true);
});
test("AC3 review: bad issue numbers are 404, unknown project is 404, no gh call", async () => {
  for (const p of [
    "/api/projects/story/decisions/0",
    "/api/projects/story/decisions/abc",
    "/api/projects/story/decisions/1234567890",
    "/api/projects/nope/decisions/12",
  ]) {
    const gh = answerGh();
    assert.equal((await review(make(gh).app, p)).status, 404, p);
    assert.equal(gh.log.length, 0);
  }
});
test("AC3 review GitHub failure maps to the usual read errors", async () => {
  const j = await bodyOf(await review(make(answerGh({ read: () => ({ kind: "missing" }) })).app));
  assert.equal(j.ok, false);
  assert.equal(j.code, "gh-missing");
});

// ---------- AC5: the flow ----------
test("AC5 order is read, then ADD_COMMENT, then REMOVE_LABELS; comment byte-equal; success shape", async () => {
  const gh = answerGh();
  const res = await send(make(gh).app, req({ text: TEXT }));
  assert.equal(res.status, 200);
  assert.deepEqual(gh.log.map(kindOf), ["read", "add", "remove"]);
  const add = gh.log[1];
  assert.equal(vars(add as never).body, TEXT);
  assert.equal(vars(add as never).subjectId, "I_issue12");
  const j = await bodyOf(res);
  assert.equal(j.ok, true);
  assert.equal(j.number, 12);
  assert.equal(j.url, `https://github.com/${REPO}/issues/12`);
  assert.equal(j.commentUrl, COMMENT_URL);
  assert.equal(j.repeated, false);
  assert.equal(j.logged, true);
});
test("AC5 a foreign comment url falls back to the issue url", async () => {
  const gh = answerGh({ add: () => done(addedJson("https://evil.example/x")) });
  const j = await bodyOf(await send(make(gh).app, req()));
  assert.equal(j.commentUrl, `https://github.com/${REPO}/issues/12`);
});
test("AC5 other content types give 415 and no gh call", async () => {
  const gh = answerGh();
  const res = await send(make(gh).app, "x", { "Content-Type": "text/plain" });
  assert.equal(res.status, 415);
  assert.equal(gh.log.length, 0);
});
test("AC5 GET and HEAD on the answer path change nothing", async () => {
  const gh = answerGh();
  const { app } = make(gh);
  for (const method of ["GET", "HEAD"]) {
    const res = await app.request(ANSWER_PATH, { method, headers: H });
    assert.equal(res.status, 404);
  }
  assert.equal(gh.log.length, 0);
});
test("AC5 an issue without needs:decision or closed gives 400 already-answered and no mutation", async () => {
  for (const read of [issueJson({ labels: [] }), issueJson({ state: "CLOSED" }), issueJson({ none: true })]) {
    const gh = answerGh({ read: () => done(read) });
    const res = await send(make(gh).app, req());
    assert.equal(res.status, 400);
    const j = await bodyOf(res);
    assert.equal(j.code, "already-answered");
    assert.match(String(j.message), /already answered or closed/);
    assert.equal(count(gh, "add") + count(gh, "remove"), 0);
  }
});
test("AC5 the repo comes from the registry: a repo field in the body is refused", async () => {
  const gh = answerGh();
  const res = await send(make(gh).app, req({ repo: "evil/other" }));
  assert.equal(res.status, 400);
  assert.equal(gh.log.length, 0);
});

// ---------- AC6: nothing else can be written ----------
test("AC6 extra keys give 400 and the runner records zero calls", async () => {
  const extras: Record<string, unknown>[] = [
    { label: "type:bug" },
    { labels: ["owner-approved"] },
    { labelIds: ["LA_ow"] },
    { action: "close" },
    { state: "CLOSED" },
    { close: true },
    { milestone: 1 },
    { text: TEXT, note: "owner-approved" },
  ];
  for (const e of extras) {
    const gh = answerGh();
    const res = await send(make(gh).app, req(e));
    assert.equal(res.status, 400, JSON.stringify(e));
    assert.equal(gh.log.length, 0);
  }
});
test("AC6 only the id of needs:decision is removed, never owner-approved or other labels", async () => {
  const gh = answerGh();
  await send(make(gh).app, req());
  const rm = gh.log.find((c) => kindOf(c) === "remove");
  assert.deepEqual(vars(rm as never), { labelableId: "I_issue12", labelIds: [ND.id] });
  for (const c of gh.log)
    assert.doesNotMatch(c.input ?? "", /addLabels|closeIssue|deleteIssueComment|updateIssueComment/);
});

// ---------- AC7: partial failure ----------
test("AC7 comment ok, label fails: partial; then step label succeeds with one comment overall", async () => {
  let fail = true;
  const gh = answerGh({ remove: () => (fail ? gqlErr("RATE_LIMITED") : done(removedJson())) });
  const { app } = make(gh);
  const body = req();
  const first = await send(app, body);
  const j = await bodyOf(first);
  assert.equal(j.ok, false);
  assert.equal(j.posted, true);
  assert.match(String(j.message), /Your answer was posted, but the label could not be removed/);
  assert.doesNotMatch(JSON.stringify(j), /SENTINEL|ghp_|C:\\/);
  assert.equal(count(gh, "add"), 1);
  fail = false;
  const retry = await send(app, { ...body, step: "label" });
  assert.equal(retry.status, 200);
  assert.equal((await bodyOf(retry)).ok, true);
  assert.equal(count(gh, "add"), 1);
  assert.equal(count(gh, "remove"), 2);
});
test("AC7 posting the same partial request again replays without gh", async () => {
  const gh = answerGh({ remove: () => gqlErr("RATE_LIMITED") });
  const { app } = make(gh);
  const body = req();
  await send(app, body);
  const n = gh.log.length;
  const again = await send(app, body);
  assert.equal((await bodyOf(again)).posted, true);
  assert.equal(gh.log.length, n);
});
test("AC7 comment fails: the label is not touched", async () => {
  const gh = answerGh({ add: () => gqlErr("FORBIDDEN") });
  const res = await send(make(gh).app, req());
  assert.equal((await bodyOf(res)).ok, false);
  assert.equal(count(gh, "remove"), 0);
});
test("AC7 step label after a restart: the comment is found by look-up, then the label is removed", async () => {
  const gh = answerGh({ lookup: () => done(lookupComments([{ body: TEXT }])) });
  const res = await send(make(gh).app, req({ step: "label", text: TEXT }));
  assert.equal(res.status, 200);
  assert.equal(count(gh, "add"), 0);
  assert.equal(count(gh, "remove"), 1);
});
test("AC7 step label after a restart with no such comment: 409 not-answered and no mutation", async () => {
  const gh = answerGh({ lookup: () => done(lookupComments([{ body: "something else" }])) });
  const res = await send(make(gh).app, req({ step: "label" }));
  assert.equal(res.status, 409);
  assert.equal((await bodyOf(res)).code, "not-answered");
  assert.equal(count(gh, "add") + count(gh, "remove"), 0);
});
test("AC7 step label never posts a comment", async () => {
  for (const lookup of [lookupComments([]), lookupComments([{ body: TEXT }])]) {
    const gh = answerGh({ lookup: () => done(lookup) });
    await send(make(gh).app, req({ step: "label", text: TEXT }));
    assert.equal(count(gh, "add"), 0);
  }
});
test("AC7 step label when the label is already gone counts as removed", async () => {
  const gh = answerGh({
    read: () => done(issueJson({ labels: [] })),
    lookup: () => done(lookupComments([{ body: TEXT }])),
  });
  const res = await send(make(gh).app, req({ step: "label", text: TEXT }));
  assert.equal(res.status, 200);
  assert.equal(count(gh, "remove"), 0);
});

// ---------- AC8: one comment per confirmation ----------
test("AC8 a same-tick double POST gives one comment and 409 in-progress", async () => {
  const d = deferred();
  const gh = answerGh({ add: () => d.promise });
  const { app } = make(gh);
  const body = req();
  const a = send(app, body);
  const b = send(app, body);
  assert.equal((await b).status, 409);
  assert.equal((await bodyOf(await b)).code === undefined, false);
  d.release(done(addedJson()));
  assert.equal((await a).status, 200);
  assert.equal(count(gh, "add"), 1);
});
test("AC8 a POST after success replays with no gh call", async () => {
  const gh = answerGh();
  const { app } = make(gh);
  const body = req();
  await send(app, body);
  const n = gh.log.length;
  const again = await send(app, body);
  assert.equal(again.status, 200);
  const j = await bodyOf(again);
  assert.equal(j.repeated, true);
  assert.equal(gh.log.length, n);
});
test("AC8 the same id with another text is a mismatch (409) and sends nothing", async () => {
  const gh = answerGh();
  const { app } = make(gh);
  const body = req();
  await send(app, body);
  const n = gh.log.length;
  const res = await send(app, { ...body, text: "different" });
  assert.equal(res.status, 409);
  assert.equal(gh.log.length, n);
});
test("AC8 timeout on ADD_COMMENT, then Try again finds the comment: no second comment", async () => {
  let looked = false;
  const gh = answerGh({
    add: () => ({ kind: "timeout" }),
    lookup: () => {
      looked = true;
      return done(lookupComments([{ body: TEXT }]));
    },
  });
  const { app } = make(gh);
  const body = req({ text: TEXT });
  const first = await send(app, body);
  assert.equal(first.status, 504);
  assert.equal(count(gh, "remove"), 0);
  const second = await send(app, body);
  assert.equal(second.status, 200);
  assert.equal(looked, true);
  assert.equal(count(gh, "add"), 1);
  assert.equal(count(gh, "remove"), 1);
});

// ---------- AC9: log ----------
test("AC9 start and end lines carry action, step, comment and label results; no text, no title", async () => {
  const { app, log } = make(answerGh());
  const secret = "SECRET-ANSWER-TEXT";
  await send(app, req({ text: secret }));
  assert.deepEqual(
    log.entries.map((e) => e.phase),
    ["start", "end"],
  );
  const end = log.entries[1] as Record<string, unknown>;
  assert.equal(end.action, "answer-decision");
  assert.equal(end.issue, 12);
  assert.equal(end.step, "answer");
  assert.equal(end.result, "sent");
  assert.equal(end.comment, "posted");
  assert.equal(end.label, "removed");
  assert.doesNotMatch(JSON.stringify(log.entries), /SECRET-ANSWER-TEXT|Pick a colour/);
});
test("AC9 partial failure is logged as partly-sent with the label failure code", async () => {
  const { app, log } = make(answerGh({ remove: () => gqlErr("RATE_LIMITED") }));
  await send(app, req());
  const end = log.entries[1] as Record<string, unknown>;
  assert.equal(end.result, "partly-sent");
  assert.equal(end.comment, "posted");
  assert.notEqual(end.label, "removed");
});
test("AC9 failed comment is logged as failed, label not-tried", async () => {
  const { app, log } = make(answerGh({ add: () => gqlErr("FORBIDDEN") }));
  await send(app, req());
  const end = log.entries[1] as Record<string, unknown>;
  assert.equal(end.result, "failed");
  assert.equal(end.label, "not-tried");
});
test("AC9 a start-line failure sends nothing (500)", async () => {
  const gh = answerGh();
  const res = await send(make(gh, { log: memoryLog("start") }).app, req());
  assert.equal(res.status, 500);
  assert.equal(gh.log.length, 0);
});
test("AC9 an end-line failure still shows the true GitHub result with logged:false", async () => {
  const gh = answerGh();
  const res = await send(make(gh, { log: memoryLog("end") }).app, req());
  assert.equal(res.status, 200);
  const j = await bodyOf(res);
  assert.equal(j.ok, true);
  assert.equal(j.logged, false);
});
test("AC9 the real log file never holds the answer text", async () => {
  const file = path.join(tmpBase, `answer-log-${Math.random().toString(36).slice(2)}.jsonl`);
  const { createWriteLog } = await import("../../src/server/writes/write-log.ts");
  const app = createApp({
    port: () => 5193,
    ui: async (c: Context) => c.html("x"),
    registry: registry(),
    gh: answerGh(),
    writeLog: createWriteLog(file),
  } as never);
  await send(app, req({ text: "FILE-SECRET-TEXT" }));
  const text = fs.readFileSync(file, "utf8");
  assert.equal(text.trimEnd().split("\n").length, 2);
  assert.doesNotMatch(text, /FILE-SECRET-TEXT/);
});

// ---------- AC10: plain-words errors ----------
async function fail(hooks: Parameters<typeof answerGh>[0], status: number, code: string) {
  const gh = answerGh(hooks);
  const res = await send(make(gh).app, req());
  assert.equal(res.status, status, code);
  const j = await bodyOf(res);
  assert.equal(j.ok, false);
  assert.equal(j.code, code);
  assert.doesNotMatch(JSON.stringify(j), /SENTINEL|ghp_|C:\\|at Object|\.js:\d/);
  return gh;
}
test("AC10 gh not installed", async () => {
  const gh = await fail({ read: () => ({ kind: "missing" }) }, 503, "gh-missing");
  assert.equal(count(gh, "add"), 0);
});
test("AC10 not logged in", async () => {
  await fail({ read: () => done("", `${SENTINEL} gh auth login`, 4) }, 503, "not-logged-in");
});
test("AC10 offline before connecting", async () => {
  const gh = await fail(
    { read: () => done("", `${SENTINEL} dial tcp: lookup api.github.com: no such host`, 1) },
    504,
    "offline",
  );
  assert.equal(count(gh, "add"), 0);
});
test("AC10 repo not found", async () => {
  await fail({ read: () => gqlErr("NOT_FOUND") }, 502, "repo-not-found");
});
test("AC10 no permission on the comment", async () => {
  const gh = await fail({ add: () => gqlErr("FORBIDDEN") }, 502, "forbidden");
  assert.equal(count(gh, "remove"), 0);
});
test("AC10 rate limit on the read", async () => {
  await fail({ read: () => gqlErr("RATE_LIMITED") }, 503, "rate-limited");
});
test("AC10 timeout on the comment is unknown-outcome (504), label untouched", async () => {
  const gh = await fail({ add: () => ({ kind: "timeout" }) }, 504, "unknown-outcome");
  assert.equal(count(gh, "remove"), 0);
});
test("AC10 closed or label gone at send time is already-answered", async () => {
  await fail({ read: () => done(issueJson({ state: "CLOSED" })) }, 400, "already-answered");
});

// ---------- AC11: registry ----------
test("AC11 a missing project folder does not block answering", async () => {
  const gh = answerGh();
  const res = await send(make(gh, { reg: registry(false) }).app, req());
  assert.equal(res.status, 200);
  assert.equal(count(gh, "add"), 1);
});
test("AC11 an unknown project id gives 404 and no gh call", async () => {
  const gh = answerGh();
  const res = await send(make(gh).app, req(), {}, "/api/projects/nope/decisions/12/answer");
  assert.equal(res.status, 404);
  assert.equal(gh.log.length, 0);
});
test("AC11 a bad issue number gives 404", async () => {
  const gh = answerGh();
  for (const n of ["0", "x", "01", "1234567890"]) {
    const res = await send(make(gh).app, req(), {}, `/api/projects/story/decisions/${n}/answer`);
    assert.equal(res.status, 404, n);
  }
  assert.equal(gh.log.length, 0);
});

// ---------- AC12: large and hostile text ----------
test("AC12 a 5,000-line text with markdown, mentions and shell characters reaches stdin unchanged", async () => {
  let text = '@someone `$(rm -rf /)` "; && | %PATH% **md** [l](u)\n';
  while (text.length < 59_990) text += `line ${text.length} @user \`x\`\n`;
  text = text.slice(0, 59_990);
  const gh = answerGh();
  const res = await send(make(gh).app, req({ text }));
  assert.equal(res.status, 200);
  for (const c of gh.log) assert.deepEqual(c.args.slice(0, 2), ["api", "graphql"]);
  const add = gh.log.find((c) => kindOf(c) === "add");
  assert.deepEqual(add?.args, ["api", "graphql", "--input", "-"]);
  assert.equal(vars(add as never).body, text);
  assert.equal(gh.log.filter((c) => c.args.join(" ").includes("rm -rf")).length, 0);
});

// ---------- AC13: origin ----------
test("AC13 a foreign or missing Origin gives 403 and zero gh calls", async () => {
  const gh = answerGh();
  const { app } = make(gh);
  const foreign = await app.request(ANSWER_PATH, {
    method: "POST",
    headers: { ...H, Origin: "http://evil.example", "Content-Type": "application/json" },
    body: JSON.stringify(req()),
  });
  assert.equal(foreign.status, 403);
  const none = await app.request(ANSWER_PATH, {
    method: "POST",
    headers: { ...H, "Content-Type": "application/json" },
    body: JSON.stringify(req()),
  });
  assert.equal(none.status, 403);
  const badHost = await app.request(ANSWER_PATH, {
    method: "POST",
    headers: { Host: "evil.example", Origin: ORIGIN, "Content-Type": "application/json" },
    body: JSON.stringify(req()),
  });
  assert.notEqual(badHost.status, 200);
  assert.equal(gh.log.length, 0);
});
test("AC13 a body over 512 KiB gives 413 and no gh call", async () => {
  const gh = answerGh();
  const res = await send(make(gh).app, JSON.stringify({ ...req(), text: "x".repeat(600_000) }));
  assert.equal(res.status, 413);
  assert.equal(gh.log.length, 0);
});
