// #215: failed publishes, errors and the night rule. See auto-publish.test.ts.
// Run: node --test tests/tools/auto-publish-errors.test.ts
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, describe, test } from "node:test";
import "./helpers/quiet-night.ts";
import {
  alive,
  clean,
  cleanUp,
  failsWith,
  NIGHT,
  run,
  runModule,
  settled,
  until,
  world,
  write,
} from "./helpers/publish-world.ts";

after(cleanUp);

describe("#215 criterion 14: a failed publish", () => {
  test("the same failure of the same change is sent once, and said every time", async () => {
    const w = await settled();
    w.merge("0.0.47");
    w.mode({ kind: "fail" });
    await failsWith(w, /build failed/i);
    assert.match(w.sent[0], /0\.0\.47/);
    assert.match(w.sent[0], /version before is still offered/i);
    const lines = w.said.length;
    await run(w);
    assert.equal(w.builds().length, 2, "a later occasion tries again");
    assert.equal(w.sent.length, 1);
    assert.ok(w.said.length > lines, "no chat line the second time");

    w.merge("0.0.48", false); // unrelated merge: still the same phone app change
    await run(w);
    assert.equal(w.sent.length, 1, w.sent.join(" | "));

    w.merge("0.0.49"); // a new phone app change
    await run(w);
    assert.equal(w.sent.length, 2);
    assert.match(w.sent[1], /0\.0\.49/);
  });

  test("another reason for the same change is a new message", async () => {
    const w = world();
    w.mode({ kind: "fail" });
    await run(w);
    fs.rmSync(w.keyFile);
    await run(w);
    assert.equal(w.sent.length, 2, w.sent.join(" | "));
    assert.match(w.sent[1], /key/i);
  });

  test("with nothing published before, no earlier version is promised", async () => {
    const w = world();
    w.mode({ kind: "fail" });
    await failsWith(w, /build failed/i);
    assert.doesNotMatch(w.sent[0], /still offered/i);
  });
});

describe("#215 criteria 17 and 18: errors", () => {
  test("criterion 17: fetch fails: one line, no message, state unchanged, the next run tries again", async () => {
    const w = await settled();
    const state = w.state();
    w.merge("0.0.47");
    await run(w, { address: path.join(w.root, "no-such-repository") });
    assert.equal(w.said.length, 1, w.said.join(" | "));
    assert.equal(w.said[0].trim().split("\n").length, 1);
    assert.match(w.said[0], /GitHub/);
    clean(w, w.said);
    assert.deepEqual(w.sent, []);
    assert.equal(w.builds().length, 0);
    assert.deepEqual(w.state(), state);
    await run(w);
    assert.equal(w.published(), "0.0.47");
  });

  test("criterion 18: Java is missing", async () => {
    for (const javaHome of [undefined, "no-jdk"]) {
      const w = world();
      const env = { ...w.parts().env };
      if (javaHome) env.JAVA_HOME = path.join(w.root, javaHome);
      else delete env.JAVA_HOME;
      await failsWith(w, /Java/, { env });
      assert.equal(w.builds().length, 0);
    }
  });

  test("criterion 18: the Android SDK is missing", async () => {
    const w = world();
    const env = { ...w.parts().env };
    delete env.ANDROID_HOME;
    await failsWith(w, /SDK/, { env });
    assert.equal(w.builds().length, 0);
  });

  test("criterion 18: without ANDROID_HOME the SDK of the checkout's local.properties is used", async () => {
    const w = world();
    const sdk = w.sdk.replaceAll("\\", "/");
    write(w.checkout, "phone-app/local.properties", `sdk.dir=${sdk}\n`);
    const env = { ...w.parts().env };
    delete env.ANDROID_HOME;
    await run(w, { env });
    assert.equal(w.published(), "0.0.46");
    assert.equal(path.resolve(w.builds()[0].env.ANDROID_HOME), w.sdk);
  });

  test("criterion 18: not enough disk space", async () => {
    const w = world();
    await failsWith(w, /disk|space/i, { freeBytes: async () => 2 * 1024 ** 3 });
    assert.equal(w.builds().length, 0);
  });

  test("criterion 18: a build over the time limit is stopped with its child processes", async () => {
    const { BUILD_LIMIT_MS } = await runModule();
    assert.equal(BUILD_LIMIT_MS, 30 * 60_000);
    const w = world();
    w.mode({ kind: "hang" });
    await failsWith(w, /30 minutes|too long|time/i, { limitMs: 8000 });
    const [b] = w.builds();
    await until("the build and its child process ended", () => !alive(b.pid) && !alive(b.child as number), 15_000);
  });

  test("criterion 18: publish-app refuses a built file that is too large", async () => {
    const w = await settled();
    w.merge("0.0.47");
    w.mode({ kind: "too-large" });
    await failsWith(w, /refused/i);
    assert.equal(w.builds().length, 1);
  });

  test("criterion 18: the app folder cannot be written", async () => {
    const w = world();
    fs.writeFileSync(w.appFolder, "a file");
    await run(w);
    assert.equal(w.sent.length, 1, w.said.join(" | "));
    assert.match(w.sent[0], /could not be saved/i);
    assert.equal(w.builds().length, 1);
    assert.equal(fs.readFileSync(w.appFolder, "utf8"), "a file");
    clean(w, [...w.sent, ...w.said]);
  });

  test("an unreadable state file counts as empty", async () => {
    const w = await settled();
    fs.writeFileSync(path.join(w.workFolder, "state.json"), "{ broken");
    assert.equal(await run(w), 0);
    assert.equal(w.builds().length, 0);
    assert.equal((w.state() as { v: number }).v, 1);
  });
});

describe("#215 criterion 19: the night rule", () => {
  // 2026-12-08 is a Tuesday: the next day is a work day. 2026-12-11 is a Friday.
  for (const [time, builds] of [
    ["2026-12-08T22:00", true],
    ["2026-12-08T22:40", true],
    ["2026-12-08T22:50", false], // would not finish before the wrap-up at 23:15
    ["2026-12-08T23:20", false],
    ["2026-12-08T23:50", false],
    ["2026-12-09T00:30", false],
    ["2026-12-11T23:20", true],
  ] as const) {
    test(`at ${time} a build ${builds ? "starts" : "does not start"}`, async () => {
      const w = world();
      assert.equal(await run(w, { now: () => new Date(time), night: NIGHT }), 0);
      assert.equal(w.builds().length, builds ? 1 : 0);
      if (builds) return;
      assert.equal(w.said.length, 1, w.said.join(" | "));
      assert.match(w.said[0], /later/i);
      assert.deepEqual(w.sent, []);
      await run(w);
      assert.equal(w.published(), "0.0.46", "a later occasion publishes");
    });
  }
});
