// #215: a merged phone app change is published by itself (docs/adr/0014 rules 42 to 49).
// Run: node --test tests/tools/auto-publish.test.ts
//
// The plan fixes the command line, the files and the texts' content, but not the function signatures. These
// tests expect:
//   tools/phone-app/publish-run.ts
//     ADDRESS: string, BUILD_LIMIT_MS: number
//     publishRun(parts: Parts): Promise<number>      one "run"; the exit code. Parts: helpers/publish-world.ts.
//       buildCommand is [program, ...args] and replaces "<JAVA_HOME>/bin/java ... :app:assembleDebug": same
//       working folder (<run>/src/phone-app), same short environment, same output folder.
//     sendNotice(text: string): Promise<boolean>     the real phone message, through relay.ts send
//   tools/phone-app/auto-publish.ts
//     sessionStart({ repo, home, appFolder, address, env, sessionPid }): Promise<string>   the hook's stdout
// The stand-ins are parameters only: no environment variable or option replaces them (rule 43).
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, describe, test } from "node:test";
import "./helpers/quiet-night.ts";
import {
  APP_ID,
  COMMAND,
  clean,
  cleanUp,
  code,
  DUE,
  failsWith,
  git,
  hook,
  NOTHING,
  REPO,
  run,
  runModule,
  settled,
  snapshot,
  world,
  write,
} from "./helpers/publish-world.ts";

after(cleanUp);

describe("#215 criteria 1, 2, 6, 13: publishing what waits", () => {
  test("criterion 1: the session start says a publish is due and gives the exact command", async () => {
    const w = world();
    const text = await hook(w);
    assert.match(text, COMMAND);
    assert.match(text, DUE);
    assert.doesNotMatch(text, NOTHING);
    assert.equal(w.builds().length, 0, "the hook built by itself");
  });

  test("criterion 2 and 6: two merges since the last publish give one build of the newest develop", async () => {
    const w = await settled();
    w.merge("0.0.47");
    w.merge("0.0.48");
    assert.match(await hook(w), DUE);
    assert.equal(await run(w), 0);
    assert.equal(w.builds().length, 1);
    assert.equal(w.builds()[0].version, "0.0.48");
    assert.equal(w.builds()[0].screen, "screen 0.0.48");
    assert.equal(w.published(), "0.0.48");
    const after = await hook(w);
    assert.match(after, NOTHING);
    assert.match(after, COMMAND, "the command is also needed for a merge later in the session");
  });

  test("criterion 13: one phone message with the version, and a chat line", async () => {
    const w = world();
    assert.equal(await run(w), 0);
    assert.equal(w.published(), "0.0.46");
    assert.equal(w.sent.length, 1, w.sent.join(" | "));
    assert.match(w.sent[0], /0\.0\.46/);
    assert.match(w.sent[0], /ready/i);
    assert.match(w.sent[0], /Check for update/);
    assert.match(w.said.join("\n"), /0\.0\.46/);
    clean(w, [...w.sent, ...w.said]);
    await run(w);
    assert.equal(w.sent.length, 1, "a second message for the same version");
  });

  test("criterion 13: a phone message that cannot be sent is said in chat", async () => {
    const w = world();
    await run(w, { notify: async () => false });
    assert.equal(w.published(), "0.0.46");
    assert.match(w.said.join("\n"), /not (be )?sent|could not (be )?sen[dt]|message[^\n]*fail/i);
  });

  test("criterion 13: the message goes to Messages as a notice of the session Headquarters", async () => {
    const w = world();
    const store = path.join(w.root, "store.jsonl");
    const old = process.env.HQ_CHANNEL_STORE;
    process.env.HQ_CHANNEL_STORE = store;
    try {
      const { sendNotice } = await runModule();
      assert.equal(await sendNotice("--Version 0.0.47 is ready."), true);
    } finally {
      if (old === undefined) delete process.env.HQ_CHANNEL_STORE;
      else process.env.HQ_CHANNEL_STORE = old;
    }
    const lines = fs.readFileSync(store, "utf8").trim().split("\n");
    assert.equal(lines.length, 1);
    for (const part of ["--Version 0.0.47 is ready.", "notice", "Headquarters"])
      assert.ok(lines[0].includes(part), part);
  });

  test("something merged during the build is published right after it", async () => {
    const w = world();
    w.mode({ kind: "merge-meanwhile", version: "0.0.47" });
    assert.equal(await run(w), 0);
    assert.deepEqual(
      w.builds().map((b) => b.version),
      ["0.0.46", "0.0.47"],
    );
    assert.equal(w.published(), "0.0.47");
  });

  test("large develop: many and deep files reach the build", async () => {
    const w = world();
    for (let i = 0; i < 1500; i++)
      write(w.seed, `phone-app/app/src/main/kotlin/app/headquarters/mobile/F${i}.kt`, `${i}`);
    write(w.seed, "phone-app/app/big.bin", Buffer.alloc(8 * 1024 * 1024, 7));
    w.merge("0.0.47");
    assert.equal(await run(w), 0);
    assert.equal(w.published(), "0.0.47");
    assert.ok(w.builds()[0].files.length > 1500);
  });
});

describe("#215 criterion 5 and 9: nothing to build", () => {
  test("criterion 5: published by hand with the needed version: no build, no message, nothing said", async () => {
    const w = world();
    w.merge("0.0.47");
    w.publishByHand("0.0.47");
    const before = snapshot(w.appFolder);
    assert.equal(await run(w), 0);
    assert.equal(w.builds().length, 0);
    assert.deepEqual(w.sent, []);
    assert.deepEqual(w.said, []);
    assert.deepEqual(snapshot(w.appFolder), before);
    assert.match(await hook(w), NOTHING);
  });

  test("criterion 5 and 9: a higher published version is never replaced", async () => {
    const w = world();
    w.publishByHand("0.1.0");
    assert.equal(await run(w), 0);
    assert.equal(w.builds().length, 0);
    assert.ok(w.state()?.covered, "the run did not compare the versions");
    assert.equal(w.published(), "0.1.0");
    assert.deepEqual(w.sent, []);
  });

  test("criterion 5: a merge outside phone-app/ raises the version and publishes nothing", async () => {
    const w = await settled();
    w.merge("0.0.47", false);
    assert.equal(await run(w), 0);
    assert.equal(w.builds().length, 0);
    assert.equal(w.published(), "0.0.46");
    assert.deepEqual(w.sent, []);
    assert.deepEqual(w.said, []);
    assert.match(await hook(w), NOTHING);
  });

  test("criterion 5: a published app that is gone is not treated as covered", async () => {
    const w = world();
    await run(w);
    fs.rmSync(w.appFolder, { recursive: true, force: true });
    assert.match(await hook(w), DUE);
    await run(w);
    assert.equal(w.published(), "0.0.46");
  });

  test("criterion 9: publish() with onlyHigher refuses an equal and a lower version", async () => {
    const w = world();
    w.publishByHand("0.0.47");
    const { publish } = await import("../../tools/channel/publish-app.ts");
    const folder = (version: string, applicationId = APP_ID) => {
      const dir = path.join(w.root, `b-${version}-${applicationId}`);
      write(dir, "app-debug.apk", Buffer.from([0x50, 0x4b, 0x03, 0x04, 9]));
      const element = { versionCode: code(version), versionName: version, outputFile: "app-debug.apk" };
      write(dir, "output-metadata.json", JSON.stringify({ applicationId, elements: [element] }));
      return dir;
    };
    const before = snapshot(w.appFolder);
    for (const version of ["0.0.47", "0.0.46"]) {
      await assert.rejects(publish(folder(version), w.appFolder, { onlyHigher: true }), /same or higher/, version);
    }
    await assert.rejects(publish(folder("0.0.48", `${APP_ID}.ci`), w.appFolder, { onlyHigher: true }), /CI build/);
    assert.deepEqual(snapshot(w.appFolder), before);
    await publish(folder("0.0.48"), w.appFolder, { onlyHigher: true });
    assert.equal(w.published(), "0.0.48");
    await publish(folder("0.0.46"), w.appFolder); // by hand: unchanged
    assert.equal(w.published(), "0.0.46");
  });

  test("criterion 9: a higher version published by hand during the build stays, without a failure", async () => {
    const w = world();
    w.mode({ kind: "published-meanwhile", version: "0.0.50" });
    assert.equal(await run(w), 0);
    assert.equal(w.builds().length, 1);
    assert.equal(w.published(), "0.0.50");
    assert.deepEqual(w.sent, []);
  });

  test("criterion 9: a CI build is never published", async () => {
    const w = await settled();
    w.merge("0.0.47");
    w.mode({ kind: "ci" });
    await failsWith(w, /refused/i);
    assert.equal(w.builds().length, 1);
  });

  test("criterion 9: a build of another version than develop's is not published", async () => {
    const w = await settled();
    w.merge("0.0.47");
    w.mode({ kind: "old-version" });
    await failsWith(w, /refused/i);
    assert.match(w.sent[0], /0\.0\.47/);
    assert.equal(w.builds().length, 1);
  });
});

describe("#215 criteria 7 and 8: what is built, and the checkout stays as it is", () => {
  test("only develop on GitHub goes into the build; branch, files, staged changes and build folder are unchanged", async () => {
    const w = await settled();
    w.merge("0.0.47");
    // a pull request from a fork, only on GitHub
    git(w.seed, "switch", "-qc", "fork");
    write(w.seed, "phone-app/app/Evil.kt", "from a fork");
    git(w.seed, "add", "-A");
    git(w.seed, "commit", "-qm", "fork");
    git(w.seed, "push", "-q", "origin", "HEAD:refs/pull/1/head", "HEAD:refs/heads/fork");
    git(w.seed, "switch", "-q", "develop");
    // the owner's and the agents' work
    const c = w.checkout;
    write(c, "phone-app/app/Unpushed.kt", "unpushed");
    git(c, "add", "-A");
    git(c, "commit", "-qm", "local commit on develop");
    git(c, "switch", "-qc", "9-feature");
    write(c, "phone-app/app/Screen.kt", "not committed");
    write(c, "phone-app/app/Staged.kt", "staged");
    git(c, "add", "phone-app/app/Staged.kt");
    write(c, "phone-app/app/Untracked.kt", "untracked");
    write(c, "phone-app/app/build/outputs/apk/debug/app-debug.apk", "the owner's own build");
    const seen = () => ({
      status: git(c, "status", "--porcelain=v1", "-uall"),
      staged: git(c, "diff", "--cached"),
      refs: git(c, "for-each-ref"),
      head: git(c, "symbolic-ref", "HEAD"),
      files: snapshot(c, [".git"]),
    });
    const before = seen();

    const env: NodeJS.ProcessEnv = { ...w.parts().env, GIT_DIR: path.join(c, ".git"), GIT_WORK_TREE: c };
    env.GIT_INDEX_FILE = path.join(c, ".git", "index");
    const saved = { ...process.env };
    Object.assign(process.env, { GIT_DIR: env.GIT_DIR, GIT_WORK_TREE: c, GIT_INDEX_FILE: env.GIT_INDEX_FILE });
    try {
      assert.equal(await run(w, { env }), 0);
    } finally {
      for (const k of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"]) {
        if (saved[k] === undefined) delete process.env[k];
        else process.env[k] = saved[k];
      }
    }

    assert.deepEqual(seen(), before);
    const [built] = w.builds();
    assert.equal(built.version, "0.0.47");
    assert.equal(built.screen, "screen 0.0.47");
    assert.deepEqual(built.files, git(w.seed, "ls-tree", "-r", "--name-only", "develop").split("\n").sort());
  });

  test("criterion 8: the build runs in its own folder outside the checkout, removed afterwards", async () => {
    const w = world();
    await run(w);
    const cwd = w.builds()[0].cwd;
    assert.match(cwd, /app-build[\\/]r-[0-9a-f]{8}[\\/]src[\\/]phone-app$/);
    assert.ok(!cwd.startsWith(w.checkout));
    assert.deepEqual(
      fs.readdirSync(w.workFolder).filter((n) => n.startsWith("r-")),
      [],
    );
    assert.match(fs.readFileSync(path.join(w.workFolder, "last-build.log"), "utf8"), /BUILDOUTPUTMARK/);
    clean(w, [...w.sent, ...w.said]);
  });

  test("a work folder inside this repository is refused", async () => {
    const w = world();
    const home = path.join(REPO, "coverage", "hq-auto-publish-test");
    try {
      write(home, ".android/debug.keystore", "not a key");
      assert.equal(await run(w, { home }), 1);
      assert.equal(w.builds().length, 0);
      assert.ok(!fs.existsSync(path.join(home, ".headquarters", "app-build")));
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  test("rule 45: another gradle-wrapper.jar is not run", async () => {
    const w = await settled();
    write(w.seed, "phone-app/gradle/wrapper/gradle-wrapper.jar", "another jar");
    w.merge("0.0.47");
    await failsWith(w, /build failed/i);
    assert.equal(w.builds().length, 0);
  });

  test("rule 43: the address is this project's GitHub repository", async () => {
    const { ADDRESS } = await runModule();
    assert.match(ADDRESS, /^https:\/\/github\.com\/PeterSallai90\/headquarters(\.git)?$/);
  });
});
