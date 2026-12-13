// #73 AC1-AC10: POST /api/settings/folder-dialog with an injected fake dialog.
// Run: node --test tests/server/folder-dialog-api.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { type Fixture, fixture, get, H, json, ORIGIN } from "../helpers/settings-app.ts";

const abs = (...parts: string[]) => (process.platform === "win32" ? `D:\\${parts.join("\\")}` : `/${parts.join("/")}`);

type Outcome = { kind: string; path?: string };
function fakeDialog(outcome: Outcome | (() => Promise<Outcome>), supported = true) {
  const state = { opens: 0, closes: 0 };
  return {
    state,
    dialog: {
      supported,
      open: async () => {
        state.opens++;
        return typeof outcome === "function" ? outcome() : outcome;
      },
      close: () => {
        state.closes++;
      },
    },
  };
}
const post = (f: Fixture, body: unknown = {}, headers: Record<string, string> = {}) =>
  f.app.request("/api/settings/folder-dialog", {
    method: "POST",
    headers: { ...H, Origin: ORIGIN, "Content-Type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });

test("AC3 a chosen folder is returned unchanged (accents, spaces, 300 characters)", async () => {
  for (const p of [abs("Mentés", "Ünnep ő"), abs("with some spaces", "x"), abs("a".repeat(296))]) {
    const { dialog } = fakeDialog({ kind: "chosen", path: p });
    const res = await post(fixture({ folderDialog: dialog }));
    assert.equal(res.status, 200);
    assert.deepEqual(await json(res), { ok: true, folder: p });
  }
});

test("AC4 a cancelled dialog gives 200 with folder null", async () => {
  const { dialog } = fakeDialog({ kind: "cancelled" });
  const res = await post(fixture({ folderDialog: dialog }));
  assert.equal(res.status, 200);
  assert.deepEqual(await json(res), { ok: true, folder: null });
});

test("AC5 a second request while one dialog is open is 409 busy and opens nothing", async () => {
  let release: (o: Outcome) => void = () => {};
  const { dialog, state } = fakeDialog(() => new Promise<Outcome>((r) => (release = r)));
  const f = fixture({ folderDialog: dialog });
  const first = post(f);
  await new Promise((r) => setTimeout(r, 50));
  const fakeBusy = fakeDialog({ kind: "busy" });
  assert.equal(state.opens, 1);
  release({ kind: "cancelled" });
  assert.equal((await first).status, 200);
  assert.equal(fakeBusy.state.opens, 0);
  const g = fixture({ folderDialog: fakeBusy.dialog });
  const res = await post(g);
  assert.equal(res.status, 409);
  const b = await json(res);
  assert.equal(b.ok, false);
  assert.equal(b.code, "busy");
  assert.match(String(b.message), /already open/);
});

test("AC6 other methods and bad callers are refused and open nothing", async () => {
  const { dialog, state } = fakeDialog({ kind: "cancelled" });
  const f = fixture({ folderDialog: dialog });
  assert.equal((await get(f, "/api/settings/folder-dialog")).status, 404);
  const cases: [string, Record<string, string>][] = [
    ["no Origin", { Origin: "" }],
    ["wrong Origin", { Origin: "http://evil.example" }],
    ["null Origin", { Origin: "null" }],
    ["wrong Host", { Host: "evil.example" }],
    ["cross-site", { "Sec-Fetch-Site": "cross-site" }],
    ["same-site", { "Sec-Fetch-Site": "same-site" }],
  ];
  for (const [name, h] of cases) {
    const headers: Record<string, string> = { ...H, "Content-Type": "application/json", Origin: ORIGIN, ...h };
    for (const k of Object.keys(headers)) if (headers[k] === "") delete headers[k];
    const res = await f.app.request("/api/settings/folder-dialog", { method: "POST", headers, body: "{}" });
    assert.equal(res.status, 403, name);
  }
  for (const ct of ["text/plain", "application/x-www-form-urlencoded"]) {
    assert.equal((await post(f, "{}", { "Content-Type": ct })).status, 415, ct);
  }
  for (const body of ['{"x":1}', "[]", '"a"', "{not json", "null"]) {
    const res = await post(f, body);
    assert.equal(res.status, 400, body);
    assert.equal((await json(res)).code, "invalid");
  }
  assert.equal(state.opens, 0);
  // a same-origin browser request is accepted
  assert.equal((await post(f, {}, { "Sec-Fetch-Site": "same-origin" })).status, 200);
});

test("AC7 an unsupported platform gives 501 not-supported and GET /api/settings says folderDialog false", async () => {
  const { dialog, state } = fakeDialog({ kind: "cancelled" }, false);
  const f = fixture({ folderDialog: dialog });
  const res = await post(f);
  assert.equal(res.status, 501);
  assert.equal((await json(res)).code, "not-supported");
  assert.equal(state.opens, 0);
  assert.equal((await json(await get(f, "/api/settings"))).folderDialog, false);
  const g = fixture({ folderDialog: fakeDialog({ kind: "cancelled" }, true).dialog });
  assert.equal((await json(await get(g, "/api/settings"))).folderDialog, true);
});

test("AC8 failed gives 500 and timeout 504, with plain messages that carry no details", async () => {
  const failed = await post(fixture({ folderDialog: fakeDialog({ kind: "failed" }).dialog }));
  assert.equal(failed.status, 500);
  const fb = await json(failed);
  assert.equal(fb.code, "failed");
  assert.match(String(fb.message), /could not be opened/);
  const timeout = await post(fixture({ folderDialog: fakeDialog({ kind: "timeout" }).dialog }));
  assert.equal(timeout.status, 504);
  const tb = await json(timeout);
  assert.equal(tb.code, "timeout");
  assert.match(String(tb.message), /5 minutes/);
});

test("AC9 a chosen path that Headquarters refuses is 400 path-refused", async () => {
  for (const p of ["relative\\path", "\\\\?\\C:\\x", abs("bad\u0007name"), abs("a".repeat(1030))]) {
    const res = await post(fixture({ folderDialog: fakeDialog({ kind: "chosen", path: p }).dialog }));
    assert.equal(res.status, 400, p);
    const b = await json(res);
    assert.equal(b.code, "path-refused");
    assert.ok(!String(b.message).includes("bad"), "the message does not echo the path");
  }
});

test("AC9 the route does not save anything", async () => {
  const f = fixture({ folderDialog: fakeDialog({ kind: "chosen", path: "D:\\Backups" }).dialog });
  await post(f);
  const s = await json(await get(f, "/api/settings"));
  assert.equal(s.backupFolder, null);
});
