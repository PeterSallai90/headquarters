// #42 AC6, AC7, AC8: no duplicate issue, write log and plain-words errors (fake gh only).
// Run: node --test tests/server/create-issue-idempotent.test.ts

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { Context } from "hono";
import { createApp } from "../../src/server/app.ts";
import { createdJson, done, type GhOutcome, isLookup, lookupJson, optionsJson, scriptedGh } from "../helpers/gh.ts";
import {
  bodyOf,
  deferred,
  type Entry,
  gqlErr,
  make,
  memoryLog,
  P,
  post,
  REPO,
  registry,
  SENTINEL,
  script,
  tick,
  tmpBase,
  valid,
} from "../helpers/write-app.ts";

// ---------- AC8: errors ----------

async function failureCase(
  hooks: Parameters<typeof script>[0],
  status: number,
  code: string,
  extra?: (j: Record<string, unknown>) => void,
) {
  const gh = script(hooks);
  const res = await post(make(gh).app, valid());
  assert.equal(res.status, status, code);
  const j = await bodyOf(res);
  assert.equal(j.ok, false);
  assert.equal(j.code, code);
  assert.doesNotMatch(JSON.stringify(j), /SENTINEL|ghp_|C:\\|at Object|\.js:\d/);
  extra?.(j);
  return gh;
}

test("AC8 gh not installed", async () => {
  const gh = await failureCase({ options: () => ({ kind: "missing" }) }, 503, "gh-missing");
  assert.equal(gh.mutations.length, 0);
});
test("AC8 not logged in", async () => {
  await failureCase({ options: () => done("", `${SENTINEL} gh auth login`, 4) }, 503, "not-logged-in");
});
test("AC8 offline before connecting (pre-read): nothing is written", async () => {
  const gh = await failureCase(
    { options: () => done("", `${SENTINEL} dial tcp: lookup api.github.com: no such host`, 1) },
    504,
    "offline",
  );
  assert.equal(gh.mutations.length, 0);
});
test("AC8 offline before connecting (mutation) is definite", async () => {
  await failureCase({ mutation: () => done("", `${SENTINEL} dial tcp: no such host`, 1) }, 504, "offline");
});
test("AC8 repo not found on the pre-read", async () => {
  await failureCase({ options: () => gqlErr("NOT_FOUND") }, 502, "repo-not-found");
});
test("AC8 no permission on the mutation", async () => {
  await failureCase({ mutation: () => gqlErr("FORBIDDEN") }, 502, "forbidden");
  await failureCase({ mutation: () => done("", `${SENTINEL} HTTP 403`, 1) }, 502, "forbidden");
});
test("AC8 rate limit on the pre-read and on the mutation", async () => {
  await failureCase({ options: () => gqlErr("RATE_LIMITED") }, 503, "rate-limited");
  await failureCase({ mutation: () => done("", `${SENTINEL} API rate limit exceeded`, 1) }, 503, "rate-limited");
});
test("AC8 another GraphQL error on the mutation is a plain failed", async () => {
  await failureCase({ mutation: () => gqlErr("VALIDATION") }, 502, "failed");
});
test("AC8 timeout on the mutation is unknown-outcome and says it may have been created", async () => {
  await failureCase({ mutation: () => ({ kind: "timeout" }) }, 504, "unknown-outcome", (j) =>
    assert.match(String(j.message), /may have been created/),
  );
});
test("AC8 the chosen label no longer exists: 409 choice-gone with fresh options, no mutation", async () => {
  const gh = await failureCase(
    { options: () => done(optionsJson({ types: ["type:feature"] })) },
    409,
    "choice-gone",
    (j) => {
      const o = j.options as Record<string, unknown>;
      assert.deepEqual(o.types, ["type:feature"]);
      assert.doesNotMatch(JSON.stringify(o), /LA_|MI_/);
    },
  );
  assert.equal(gh.mutations.length, 0);
});
test("AC8 the chosen milestone no longer exists: 409 choice-gone", async () => {
  const gh = await failureCase({ options: () => done(optionsJson({ milestones: [] })) }, 409, "choice-gone");
  assert.equal(gh.mutations.length, 0);
});
test("AC8 the mutation says NOT_FOUND: 409 choice-gone with re-read options", async () => {
  const gh = await failureCase({ mutation: () => gqlErr("NOT_FOUND") }, 409, "choice-gone", (j) =>
    assert.ok(j.options),
  );
  assert.ok(gh.reads.length >= 2);
});

// ---------- AC6: no duplicate ----------

test("AC6 two concurrent POSTs with the same id send one mutation; the second gets 409 in-progress", async () => {
  const d = deferred();
  const gh = script({ mutation: () => d.promise });
  const { app } = make(gh);
  const b = valid();
  const first = post(app, b);
  await tick();
  const r2 = await post(app, b);
  assert.equal(r2.status, 409);
  assert.equal((await bodyOf(r2)).code, "in-progress");
  d.release(done(createdJson(57)));
  assert.equal((await first).status, 200);
  assert.equal(gh.mutations.length, 1);
});

test("AC6 requests fired in the same tick (before any await) still make exactly one mutation", async () => {
  const d = deferred();
  const gh = script({ mutation: () => d.promise });
  const { app } = make(gh);
  const b = valid();
  const all = Array.from({ length: 8 }, () => post(app, b));
  await tick();
  await tick();
  d.release(done(createdJson(60)));
  const statuses = (await Promise.all(all)).map((r) => r.status).sort();
  assert.deepEqual(statuses, [200, 409, 409, 409, 409, 409, 409, 409]);
  assert.equal(gh.mutations.length, 1);
});

test("AC6 a POST after success replays the answer with repeated:true and sends no second mutation", async () => {
  const gh = script();
  const { app } = make(gh);
  const b = valid();
  const first = await bodyOf(await post(app, b));
  const again = await post(app, b);
  assert.equal(again.status, 200);
  const j = await bodyOf(again);
  assert.equal(j.number, first.number);
  assert.equal(j.repeated, true);
  assert.equal(gh.mutations.length, 1);
});

test("AC6 the same id with a changed title, body, label or milestone is 409 mismatch", async () => {
  const gh = script();
  const { app } = make(gh);
  const b = valid();
  await post(app, b);
  for (const change of [
    { title: "Other" },
    { body: "other" },
    { type: "type:chore" },
    { lane: "lane:full" },
    { milestone: null },
  ]) {
    const res = await post(app, { ...b, ...change });
    assert.equal(res.status, 409, JSON.stringify(change));
    assert.equal((await bodyOf(res)).code, "mismatch");
  }
  assert.equal(gh.mutations.length, 1);
});

test("AC6 a new confirmation id for the same content is a new, deliberate issue", async () => {
  const gh = script();
  const { app } = make(gh);
  await post(app, valid());
  await post(app, valid());
  assert.equal(gh.mutations.length, 2);
});

test("AC6 a definite failure frees the id: Try again sends the mutation again", async () => {
  let n = 0;
  const gh = script({ mutation: () => (n++ === 0 ? gqlErr("VALIDATION") : done(createdJson(58))) });
  const { app } = make(gh);
  const b = valid();
  assert.equal((await post(app, b)).status, 502);
  const retry = await post(app, b);
  assert.equal(retry.status, 200);
  assert.equal((await bodyOf(retry)).number, 58);
  assert.equal(gh.mutations.length, 2);
});

test("AC6 after a timeout the retry looks on GitHub first; a match gives the number and no second mutation", async () => {
  const b = valid({ title: "Timeout title", body: "line1\nline2" });
  const gh = script({
    mutation: () => ({ kind: "timeout" }),
    lookup: () =>
      done(
        lookupJson([
          {
            number: 90,
            title: "Timeout title",
            body: "line1\r\nline2", // CRLF is normalised
            createdAt: new Date().toISOString(),
            author: { login: "owner-login" },
          },
        ]),
      ),
  });
  const { app, log } = make(gh);
  assert.equal((await post(app, b)).status, 504);
  const retry = await post(app, b);
  assert.equal(retry.status, 200);
  const j = await bodyOf(retry);
  assert.equal(j.number, 90);
  assert.equal(j.repeated, true);
  assert.equal(j.url, `https://github.com/${REPO}/issues/90`);
  assert.equal(gh.mutations.length, 1);
  assert.ok(log.entries.some((e) => e.result === "found"));
});

test("AC6 after a timeout with no match the retry sends exactly one more mutation, then replays", async () => {
  let n = 0;
  const gh = script({ mutation: () => (n++ === 0 ? { kind: "timeout" } : done(createdJson(61))) });
  const { app } = make(gh);
  const b = valid();
  assert.equal((await post(app, b)).status, 504);
  const retry = await post(app, b);
  assert.equal(retry.status, 200);
  assert.equal((await bodyOf(retry)).number, 61);
  assert.equal(gh.mutations.length, 2);
  assert.ok(gh.log.some(isLookup));
  const third = await bodyOf(await post(app, b));
  assert.equal(third.repeated, true);
  assert.equal(gh.mutations.length, 2);
});

test("AC6 look-up ignores other authors, older issues, other titles and other bodies", async () => {
  const b = valid({ title: "Mine", body: "text" });
  const now = new Date().toISOString();
  const old = new Date(Date.now() - 3_600_000).toISOString();
  let n = 0;
  const gh = script({
    mutation: () => (n++ === 0 ? ({ kind: "timeout" } as GhOutcome) : done(createdJson(62))),
    lookup: () =>
      done(
        lookupJson([
          { number: 1, title: "Mine", body: "text", createdAt: now, author: { login: "someone-else" } },
          { number: 2, title: "Mine", body: "text", createdAt: old, author: { login: "owner-login" } },
          { number: 3, title: "Other", body: "text", createdAt: now, author: { login: "owner-login" } },
          { number: 4, title: "Mine", body: "different", createdAt: now, author: { login: "owner-login" } },
        ]),
      ),
  });
  const { app } = make(gh);
  await post(app, b);
  const retry = await bodyOf(await post(app, b));
  assert.equal(retry.number, 62);
  assert.equal(gh.mutations.length, 2);
});

test("AC6 if the look-up itself fails, nothing is written and the id stays unknown for the next try", async () => {
  let m = 0;
  let l = 0;
  const gh = script({
    mutation: () => (m++ === 0 ? { kind: "timeout" } : done(createdJson(63))),
    lookup: () => (l++ === 0 ? { kind: "timeout" } : done(lookupJson([]))),
  });
  const { app } = make(gh);
  const b = valid();
  assert.equal((await post(app, b)).status, 504);
  const second = await post(app, b);
  assert.notEqual(second.status, 200);
  assert.equal(gh.mutations.length, 1);
  const third = await post(app, b);
  assert.equal(third.status, 200);
  assert.equal(gh.mutations.length, 2);
});

test("AC6 two retries at once after an unclear outcome make at most one more mutation", async () => {
  let m = 0;
  const d = deferred();
  const gh = script({
    mutation: () => (m++ === 0 ? { kind: "timeout" } : d.promise),
  });
  const { app } = make(gh);
  const b = valid();
  await post(app, b);
  const a1 = post(app, b);
  const a2 = post(app, b);
  await tick();
  await tick();
  d.release(done(createdJson(65)));
  const statuses = (await Promise.all([a1, a2])).map((r) => r.status).sort();
  assert.deepEqual(statuses, [200, 409]);
  assert.equal(gh.mutations.length, 2);
});

test("AC6 exit 0 with an unreadable answer is unknown, not failed: the retry looks up before writing", async () => {
  let m = 0;
  const gh = script({ mutation: () => (m++ === 0 ? done("<html>oops</html>") : done(createdJson(64))) });
  const { app } = make(gh);
  const b = valid();
  const first = await post(app, b);
  assert.equal(first.status, 504);
  assert.equal((await bodyOf(first)).code, "unknown-outcome");
  await post(app, b);
  assert.ok(gh.log.some(isLookup));
});

test("AC6 connection reset after sending is unknown-outcome", async () => {
  const gh = script({ mutation: () => done("", "read tcp: connection reset by peer", 1) });
  const res = await post(make(gh).app, valid());
  assert.equal(res.status, 504);
  assert.equal((await bodyOf(res)).code, "unknown-outcome");
});

test("AC6 the confirmation store is bounded: 600 distinct ids do not break the app", async () => {
  const gh = script();
  const { app } = make(gh);
  for (let i = 0; i < 600; i++) assert.equal((await post(app, valid())).status, 200);
  assert.equal(gh.mutations.length, 600);
});

// ---------- AC7: log ----------

test("AC7 a success writes a start and an end line with the fields and never the body", async () => {
  const gh = script();
  const { app, log } = make(gh);
  const b = valid({ body: "SECRET-BODY-TEXT" });
  await post(app, b);
  assert.equal(log.entries.length, 2);
  const [s, e] = log.entries as Entry[];
  for (const x of [s, e]) {
    assert.equal(x?.project, "story");
    assert.equal(x?.repo, REPO);
    assert.equal(x?.action, "create-issue");
    assert.equal(x?.confirmationId, b.confirmationId);
    assert.equal(x?.title, b.title);
    assert.equal(typeof x?.time, "string");
  }
  assert.equal(s?.phase, "start");
  assert.equal(s?.result, null);
  assert.equal(e?.phase, "end");
  assert.equal(e?.result, "created");
  assert.equal(e?.issue, 57);
  assert.doesNotMatch(JSON.stringify(log.entries), /SECRET-BODY-TEXT/);
});

test("AC7 the start line is written before gh is called", async () => {
  const log = memoryLog();
  const gh = scriptedGh(() => {
    assert.ok(log.entries.some((e) => e.phase === "start"));
    return done(optionsJson());
  });
  await post(make(gh, { log }).app, valid());
  assert.ok(gh.log.length > 0);
});

test("AC7 failed and unknown attempts are logged with their code and no secret text", async () => {
  const cases: [Parameters<typeof script>[0], string][] = [
    [{ mutation: () => gqlErr("VALIDATION") }, "failed"],
    [{ mutation: () => ({ kind: "timeout" }) }, "unknown-outcome"],
    [{ options: () => done(optionsJson({ types: [] })) }, "missing-labels"],
  ];
  for (const [hooks, code] of cases) {
    const { app, log } = make(script(hooks));
    await post(app, valid());
    const end = log.entries.find((e) => e.phase === "end");
    assert.equal(end?.result, code);
    assert.equal(end?.issue, null);
    assert.doesNotMatch(JSON.stringify(log.entries), /SENTINEL|ghp_|C:\\/);
  }
});

test("AC7 in-progress and replayed attempts are logged too", async () => {
  const d = deferred();
  const gh = script({ mutation: () => d.promise });
  const { app, log } = make(gh);
  const b = valid();
  const first = post(app, b);
  await tick();
  await post(app, b);
  d.release(done(createdJson(70)));
  await first;
  await post(app, b);
  const results = log.entries.filter((e) => e.phase === "end").map((e) => e.result);
  assert.ok(results.includes("in-progress"));
  assert.ok(results.includes("created"));
  assert.ok(results.includes("replayed"));
});

test("AC7 a failing start line gives 500 log-failed and no gh call", async () => {
  const gh = script();
  const res = await post(make(gh, { log: memoryLog("start") }).app, valid());
  assert.equal(res.status, 500);
  assert.equal((await bodyOf(res)).code, "log-failed");
  assert.equal(gh.log.length, 0);
});

test("AC7 a failing end line still answers 200 with logged:false", async () => {
  const gh = script();
  const res = await post(make(gh, { log: memoryLog("end") }).app, valid());
  assert.equal(res.status, 200);
  const j = await bodyOf(res);
  assert.equal(j.number, 57);
  assert.equal(j.logged, false);
  assert.equal(gh.mutations.length, 1);
});

test("AC7 with the real file log: JSON lines, no body text", async () => {
  const { createWriteLog } = await import("../../src/server/writes/write-log.ts");
  const file = path.join(tmpBase, "logs", "github-writes.jsonl");
  const app = createApp({
    port: () => P,
    ui: async (c: Context) => c.html("x"),
    registry: registry(),
    gh: script(),
    writeLog: createWriteLog(file),
  } as never);
  await post(app, valid({ body: "SECRET-BODY-TEXT" }));
  const text = fs.readFileSync(file, "utf8");
  const lines = text
    .trimEnd()
    .split("\n")
    .map((l) => JSON.parse(l));
  assert.deepEqual(
    lines.map((l) => l.phase),
    ["start", "end"],
  );
  assert.doesNotMatch(text, /SECRET-BODY-TEXT/);
});

// ---------- AC6: untyped or unknown GraphQL errors may have written the issue ----------

const SOMETHING_WRONG =
  "Something went wrong while executing your query. This may be the result of a timeout, or it could be a GitHub bug.";
const untyped = (): GhOutcome => done(JSON.stringify({ errors: [{ message: SOMETHING_WRONG }] }), "", 1);
const unknownType = (): GhOutcome =>
  done(JSON.stringify({ errors: [{ type: "INTERNAL", message: SOMETHING_WRONG }] }), "", 1);

for (const [name, answer] of [
  ["no type", untyped],
  ["an unknown type", unknownType],
] as const) {
  test(`AC6 GraphQL errors with ${name} are unknown-outcome, not failed`, async () => {
    const res = await post(make(script({ mutation: answer })).app, valid());
    assert.equal(res.status, 504);
    const j = await bodyOf(res);
    assert.equal(j.code, "unknown-outcome");
    assert.doesNotMatch(JSON.stringify(j), /Something went wrong/);
  });

  test(`AC6 after errors with ${name} Try again looks on GitHub first and never sends a second createIssue without it`, async () => {
    let m = 0;
    let l = 0;
    const gh = script({
      mutation: () => (m++ === 0 ? answer() : done(createdJson(66))),
      lookup: () => (l++ === 0 ? { kind: "timeout" } : done(lookupJson([]))),
    });
    const { app } = make(gh);
    const b = valid();
    assert.equal((await post(app, b)).status, 504);
    const second = await post(app, b); // the look-up fails: nothing may be written
    assert.notEqual(second.status, 200);
    assert.equal(gh.mutations.length, 1);
    assert.ok(gh.log.some(isLookup));
    const third = await post(app, b); // look-up finds nothing: exactly one more write
    assert.equal(third.status, 200);
    assert.equal(gh.mutations.length, 2);
  });

  test(`AC6 after errors with ${name} a look-up match gives the number and no second mutation`, async () => {
    const b = valid({ title: "Found me", body: "text" });
    const gh = script({
      mutation: answer,
      lookup: () =>
        done(
          lookupJson([
            {
              number: 91,
              title: "Found me",
              body: "text",
              createdAt: new Date().toISOString(),
              author: { login: "owner-login" },
            },
          ]),
        ),
    });
    const { app } = make(gh);
    await post(app, b);
    const retry = await bodyOf(await post(app, b));
    assert.equal(retry.number, 91);
    assert.equal(retry.repeated, true);
    assert.equal(gh.mutations.length, 1);
  });
}

test("AC5 errors next to a valid data.createIssue.issue.number count as created", async () => {
  const both = () =>
    done(
      JSON.stringify({
        data: { createIssue: { issue: { number: 77 } } },
        errors: [{ message: "partial problem" }],
      }),
      "",
      1,
    );
  for (const outcome of [
    both,
    () => done(both().kind === "done" ? (both() as { stdout: string }).stdout : "", "", 0),
  ]) {
    const gh = script({ mutation: outcome });
    const { app } = make(gh);
    const b = valid();
    const res = await post(app, b);
    assert.equal(res.status, 200);
    const j = await bodyOf(res);
    assert.equal(j.number, 77);
    assert.equal(j.repeated, false);
    assert.equal((await bodyOf(await post(app, b))).repeated, true); // replayed
    assert.equal(gh.mutations.length, 1);
  }
});

test("AC6 definite error types still free the id (FORBIDDEN, NOT_FOUND, RATE_LIMITED, VALIDATION, UNPROCESSABLE)", async () => {
  for (const type of ["FORBIDDEN", "RATE_LIMITED", "VALIDATION", "UNPROCESSABLE"]) {
    let m = 0;
    const gh = script({ mutation: () => (m++ === 0 ? gqlErr(type) : done(createdJson(67))) });
    const { app } = make(gh);
    const b = valid();
    assert.notEqual((await post(app, b)).status, 200, type);
    assert.equal((await post(app, b)).status, 200, type);
    assert.equal(gh.mutations.length, 2, type);
    assert.ok(!gh.log.some(isLookup), type);
  }
});
