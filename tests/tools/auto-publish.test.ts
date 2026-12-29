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
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { after, describe, test } from "node:test";
import { pathToFileURL } from "node:url";
import "./helpers/quiet-night.ts";
import {
  APP_ID,
  alive,
  cleanUp,
  code,
  git,
  NIGHT,
  type Parts,
  REPO,
  sleeper,
  snapshot,
  track,
  until,
  type World,
  world,
  write,
} from "./helpers/publish-world.ts";

const TOOLS = path.join(REPO, "tools");

after(cleanUp);

const runModule = async () => await import("../../tools/phone-app/publish-run.ts");
const hookModule = async () => await import("../../tools/phone-app/auto-publish.ts");

async function run(w: World, change: Partial<Parts> = {}): Promise<number> {
  const { publishRun } = await runModule();
  return publishRun(w.parts(change));
}

/** The hook's answer: "" or the text it gives the session. */
async function hook(w: World, change: Partial<Parts> = {}): Promise<string> {
  const { sessionStart } = await hookModule();
  const p = w.parts(change);
  const out = await sessionStart({
    repo: p.repo,
    home: p.home,
    appFolder: p.appFolder,
    address: p.address,
    env: p.env,
    sessionPid: 4242,
  });
  if (out.trim() === "") return "";
  const json = JSON.parse(out) as { hookSpecificOutput: { hookEventName: string; additionalContext: string } };
  assert.equal(json.hookSpecificOutput.hookEventName, "SessionStart");
  return json.hookSpecificOutput.additionalContext;
}

const COMMAND = /node "[^"\n]*tools[\\/]phone-app[\\/]auto-publish\.ts" run --session-pid 4242/;
const DUE = /background/i;
const NOTHING = /nothing waits/i;
const UNREACHABLE = /GitHub could not be reached/i;

/** No path, address, build output or commit text in what reaches the session and the phone. */
function clean(w: World, texts: string[]): void {
  for (const text of texts) {
    for (const bad of [w.root, w.root.replaceAll("\\", "/"), "BUILDOUTPUTMARK", "COMMITMARK", "github.git", "http"]) {
      assert.ok(!text.includes(bad), `"${bad}" in: ${text}`);
    }
    assert.doesNotMatch(text, /[A-Za-z]:[\\/]|\\/, text);
  }
}

/** One failure: one phone message and a chat line, the published app as it was, clean texts. */
async function failsWith(w: World, reason: RegExp, change: Partial<Parts> = {}): Promise<void> {
  const before = snapshot(w.appFolder);
  await run(w, change);
  assert.deepEqual(snapshot(w.appFolder), before, "the published app changed");
  assert.equal(w.sent.length, 1, `phone messages: ${w.sent.join(" | ")}; chat: ${w.said.join(" | ")}`);
  assert.match(w.sent[0], /could not be published/i);
  assert.match(w.sent[0], reason);
  assert.ok(w.said.length >= 1, "no chat line");
  assert.match(w.said.join("\n"), reason);
  clean(w, [...w.sent, ...w.said]);
}

/** A world whose 0.0.46 is already published by the automatic way. */
async function settled(): Promise<World> {
  const w = world();
  w.publishByHand("0.0.46");
  await run(w);
  assert.equal(w.builds().length, 0, "setup: a published version was built again");
  return w;
}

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
      await assert.rejects(publish(folder(version), w.appFolder, { onlyHigher: true }), version);
    }
    await assert.rejects(publish(folder("0.0.48", `${APP_ID}.ci`), w.appFolder, { onlyHigher: true }));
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
    await failsWith(w, /refused|APK|app|build/i);
  });

  test("criterion 9: a build of another version than develop's is not published", async () => {
    const w = await settled();
    w.merge("0.0.47");
    w.mode({ kind: "old-version" });
    await failsWith(w, /0\.0\.47/);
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
    await runModule(); // the catch below must not hide a missing module
    const home = path.join(REPO, "coverage", "hq-auto-publish-test");
    try {
      write(home, ".android/debug.keystore", "not a key");
      await run(w, { home }).catch(() => {});
      assert.equal(w.builds().length, 0);
      assert.ok(!fs.existsSync(path.join(home, ".headquarters", "app-build", "repo.git")));
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  test("rule 45: another gradle-wrapper.jar is not run", async () => {
    const w = await settled();
    write(w.seed, "phone-app/gradle/wrapper/gradle-wrapper.jar", "another jar");
    w.merge("0.0.47");
    await failsWith(w, /build/i);
    assert.equal(w.builds().length, 0);
  });

  test("rule 43: the address is this project's GitHub repository", async () => {
    const { ADDRESS } = await runModule();
    assert.match(ADDRESS, /^https:\/\/github\.com\/PeterSallai90\/headquarters(\.git)?$/);
  });
});

describe("#215 criteria 4 and 12: a closed session or a shutdown", () => {
  test("criterion 12: the session ends during the build: build stopped, published app unchanged, next run builds", async () => {
    const w = await settled();
    w.merge("0.0.47");
    const before = snapshot(w.appFolder);
    w.mode({ kind: "hang" });
    const session = sleeper();
    let done = false;
    let failure: unknown;
    const running = run(w, { sessionPid: session.pid as number, limitMs: 600_000 })
      .catch((e: unknown) => {
        failure = e;
      })
      .finally(() => {
        done = true;
      });
    await until("the build started", () => w.builds().length === 1 || done);
    assert.ifError(failure);
    assert.equal(done, false, "the run ended before the session did");
    session.kill("SIGKILL");
    await until("the run ended after its session", () => done, 20_000);
    await running;
    assert.ifError(failure);
    const [b] = w.builds();
    await until("the build and its child process ended", () => !alive(b.pid) && !alive(b.child as number), 15_000);
    assert.deepEqual(snapshot(w.appFolder), before);
    assert.deepEqual(w.sent, []);
    w.mode({ kind: "ok" });
    await run(w);
    assert.equal(w.published(), "0.0.47");
  });

  test("criterion 12: a hard kill of the run leaves the app unchanged and does not block the next one", async () => {
    const w = await settled();
    w.merge("0.0.47");
    w.mode({ kind: "hang" });
    const before = snapshot(w.appFolder);
    const other = otherRun(w);
    await until("the build of the other run started", () => w.builds().length === 1);
    const gone = new Promise((r) => other.once("close", r));
    other.kill("SIGKILL");
    await gone;
    assert.deepEqual(snapshot(w.appFolder), before);
    w.mode({ kind: "ok" });
    await run(w);
    assert.equal(w.builds().length, 2);
    assert.equal(w.published(), "0.0.47");
  });

  test("criterion 4: an unknown session process is an error and nothing is built", async () => {
    const w = world();
    const session = sleeper();
    const gone = new Promise((r) => session.once("close", r));
    session.kill("SIGKILL");
    await gone;
    assert.equal(await run(w, { sessionPid: session.pid as number }), 1);
    assert.equal(w.builds().length, 0);
  });
});

/** A run in another process, with the same stand-ins. */
function otherRun(w: World) {
  const { now: _now, freeBytes: _free, notify: _notify, say: _say, ...plain } = w.parts({ limitMs: 600_000 });
  const module = pathToFileURL(path.join(TOOLS, "phone-app", "publish-run.ts")).href;
  const driver = path.join(w.root, "driver.mjs");
  fs.writeFileSync(
    driver,
    `const { publishRun } = await import(${JSON.stringify(module)});
await publishRun({ ...${JSON.stringify(plain)}, sessionPid: ${process.pid}, now: () => new Date("2026-12-08T14:00"),
  freeBytes: async () => 1e12, notify: async () => true, say: () => {} });
`,
  );
  return track(spawn(process.execPath, [driver], { stdio: "ignore" }));
}

describe("#215 criterion 11: two sessions at once", () => {
  test("two runs at once: one build, the other ends without output", async () => {
    const w = world();
    const second: string[] = [];
    const codes = await Promise.all([run(w), run(w, { say: (l) => second.push(l), notify: async () => true })]);
    assert.deepEqual(codes, [0, 0]);
    assert.equal(w.builds().length, 1);
    assert.ok(second.length === 0 || w.said.length === 0, "both runs said something");
  });

  test("while another process builds, a run does not wait, says and sends nothing", { timeout: 60_000 }, async () => {
    const w = world();
    w.mode({ kind: "hang" });
    otherRun(w);
    await until("the build of the other run started", () => w.builds().length === 1);
    const start = Date.now();
    assert.equal(await run(w), 0);
    assert.ok(Date.now() - start < 10_000, "waited for the other run");
    assert.equal(w.builds().length, 1);
    assert.deepEqual(w.said, []);
    assert.deepEqual(w.sent, []);
  });
});

describe("#215 criteria 15 and 16: the switch and the key", () => {
  for (const [what, content] of [
    ["without the settings file", null],
    ["switched off", '{ "enabled": false }'],
  ] as const) {
    test(`criterion 16: ${what}, a PC with a key does nothing and says nothing`, async () => {
      const w = world();
      if (content === null) fs.rmSync(path.join(w.checkout, "config"), { recursive: true });
      else w.enable(content);
      assert.equal(await hook(w), "");
      assert.equal(await run(w), 0);
      assert.equal(w.builds().length, 0);
      assert.deepEqual(w.said, []);
      assert.deepEqual(w.sent, []);
      assert.ok(!fs.existsSync(w.workFolder), "GitHub was fetched");
    });
  }

  test("rule 42: an invalid settings file is off, and the hook says so in one line", async () => {
    for (const content of ["{ not json", '{ "enabled": "yes" }', ""]) {
      const w = world();
      w.enable(content);
      const text = await hook(w);
      assert.match(text, /app-publish\.json/, content);
      assert.equal(text.trim().split("\n").length, 1, text);
      assert.doesNotMatch(text, COMMAND);
      await run(w);
      assert.equal(w.builds().length, 0, content);
    }
  });

  test("criterion 15: switched on without the key: reported, and no key file appears", async () => {
    const w = world();
    fs.rmSync(w.keyFile);
    await failsWith(w, /key/i);
    assert.equal(w.builds().length, 0);
    assert.ok(!fs.existsSync(w.keyFile));
  });

  test("criterion 15: ANDROID_USER_HOME decides where the key is, and the build gets that folder", async () => {
    const w = world();
    fs.rmSync(w.keyFile);
    const android = path.join(w.root, "android-user");
    write(android, "debug.keystore", "not a key");
    await run(w, { env: { ...w.parts().env, ANDROID_USER_HOME: android } });
    assert.equal(w.published(), "0.0.46");
    assert.equal(w.builds()[0].env.ANDROID_USER_HOME, android);
  });

  test("criterion 20: the build gets a short environment without tokens", async () => {
    const w = world();
    const secrets = [
      "GH_TOKEN",
      "GITHUB_TOKEN",
      "ORG_GRADLE_PROJECT_ciBuild",
      "HQ_FIXTURE_SECRET",
      "ANTHROPIC_API_KEY",
    ];
    const env = { ...w.parts().env };
    for (const name of secrets) env[name] = "SECRETMARK";
    await run(w, { env });
    const seen = w.builds()[0].env;
    for (const name of secrets) assert.equal(seen[name], undefined, name);
    assert.ok(!Object.values(seen).includes("SECRETMARK"));
    assert.equal(seen.JAVA_HOME, w.javaHome);
    assert.equal(seen.ANDROID_HOME, w.sdk);
    assert.equal(seen.ANDROID_USER_HOME, path.join(w.home, ".android"));
  });
});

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
    await failsWith(w, /30 minutes|too long|time/i, { limitMs: 3000 });
    const [b] = w.builds();
    await until("the build and its child process ended", () => !alive(b.pid) && !alive(b.child as number), 15_000);
  });

  test("criterion 18: publish-app refuses a built file that is too large", async () => {
    const w = await settled();
    w.merge("0.0.47");
    w.mode({ kind: "too-large" });
    await failsWith(w, /refused|large|APK/i);
  });

  test("criterion 18: the app folder cannot be written", async () => {
    const w = world();
    fs.writeFileSync(w.appFolder, "a file");
    await run(w);
    assert.equal(w.sent.length, 1, w.said.join(" | "));
    assert.match(w.sent[0], /could not be published/i);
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

describe("#215 criterion 10: the session start", () => {
  test("GitHub does not answer: the hook ends within 5 seconds with one line", { timeout: 30_000 }, async () => {
    const sockets: net.Socket[] = [];
    const server = net.createServer((s) => sockets.push(s));
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const { port } = server.address() as net.AddressInfo;
    try {
      const w = world();
      const env = { ...w.parts().env, NO_PROXY: "127.0.0.1", no_proxy: "127.0.0.1" };
      const start = Date.now();
      const text = await hook(w, { address: `http://127.0.0.1:${port}/silent.git`, env });
      assert.ok(Date.now() - start < 5000, `${Date.now() - start} ms`);
      assert.match(text, UNREACHABLE);
      assert.match(text, COMMAND);
      clean(w, [text.replace(COMMAND, "")]);
    } finally {
      for (const s of sockets) s.destroy();
      server.close();
    }
  });

  test("GitHub fails: one line that says so, and no error", async () => {
    const w = world();
    const text = await hook(w, { address: path.join(w.root, "no-such-repository") });
    assert.match(text, UNREACHABLE);
  });
});

describe("#215 command line: session-start, run, status, on, off", () => {
  /** A copy of tools/ in the fixture checkout, so the script reads that checkout's settings, never this PC's. */
  function cli(w: World, args: string[]) {
    fs.cpSync(TOOLS, path.join(w.checkout, "tools"), { recursive: true });
    write(w.checkout, "tools/package.json", '{ "type": "module" }');
    const env: NodeJS.ProcessEnv = { ...w.parts().env, HOME: w.home, USERPROFILE: w.home, HQ_RELAY_APP: w.appFolder };
    env.HQ_CHANNEL_STORE = path.join(w.root, "store.jsonl");
    const script = path.join(w.checkout, "tools", "phone-app", "auto-publish.ts");
    const r = spawnSync(process.execPath, [script, ...args], { env, encoding: "utf8", timeout: 30_000 });
    return { code: r.status, out: r.stdout ?? "", err: r.stderr ?? "" };
  }
  const settings = (w: World) => path.join(w.checkout, "config", "local", "app-publish.json");
  const setUp = () => {
    assert.ok(fs.existsSync(path.join(TOOLS, "phone-app", "auto-publish.ts")), "tools/phone-app/auto-publish.ts");
    const w = world();
    fs.rmSync(path.join(w.checkout, "config"), { recursive: true });
    return w;
  };

  test("criterion 16: not switched on, session-start and run print nothing and exit 0", () => {
    const w = setUp();
    for (const args of [["session-start"], ["run", "--session-pid", String(process.pid)]]) {
      const r = cli(w, args);
      assert.deepEqual(r, { code: 0, out: "", err: "" }, args.join(" "));
    }
  });

  test("on switches on, off writes false", () => {
    const w = setUp();
    assert.equal(cli(w, ["on"]).code, 0);
    assert.deepEqual(JSON.parse(fs.readFileSync(settings(w), "utf8")), { enabled: true });
    assert.equal(cli(w, ["off"]).code, 0);
    assert.deepEqual(JSON.parse(fs.readFileSync(settings(w), "utf8")), { enabled: false });
  });

  test("criterion 15: on refuses without a key file and creates none", () => {
    const w = setUp();
    fs.rmSync(w.keyFile);
    const r = cli(w, ["on"]);
    assert.notEqual(r.code, 0);
    assert.match(r.out + r.err, /key/i);
    assert.ok(!fs.existsSync(settings(w)));
    assert.ok(!fs.existsSync(w.keyFile));
  });

  test("status shows the last result", async () => {
    const w = setUp();
    w.enable();
    await run(w);
    const r = cli(w, ["status"]);
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /published/i);
    assert.match(r.out, /0\.0\.46/);
  });

  test("--help names the commands; no option can change the source", () => {
    const w = setUp();
    const help = cli(w, ["--help"]);
    assert.equal(help.code, 0, help.err);
    for (const word of ["session-start", "run", "status", "on", "off", "--session-pid"]) {
      assert.ok(help.out.includes(word), word);
    }
    for (const option of ["--address", "--branch", "--commit"]) {
      assert.notEqual(cli(w, ["run", "--session-pid", String(process.pid), option, "x"]).code, 0, option);
    }
  });
});

describe("#215 criteria 1, 3, 4 and 21: what tells the session and the owner", () => {
  const read = (file: string) => fs.readFileSync(path.join(REPO, file), "utf8");

  test("criterion 1 and 10: the SessionStart hook is registered with a timeout of 5 seconds", () => {
    interface Hook {
      command: string;
      args?: string[];
      timeout?: number;
    }
    const all = (
      JSON.parse(read(".claude/settings.json")) as { hooks: Record<string, { matcher?: string; hooks: Hook[] }[]> }
    ).hooks;
    const found = Object.entries(all).flatMap(([event, groups]) =>
      groups.flatMap((g) =>
        g.hooks
          .filter((h) => h.args?.join(" ").includes("auto-publish.ts"))
          .map((h) => ({ event, matcher: g.matcher, h })),
      ),
    );
    assert.deepEqual(found, [
      {
        event: "SessionStart",
        matcher: "startup|resume|clear|compact",
        h: {
          type: "command",
          command: "node",
          // biome-ignore lint/suspicious/noTemplateCurlyInString: the placeholder of the settings file
          args: ["${CLAUDE_PROJECT_DIR}/tools/phone-app/auto-publish.ts", "session-start"],
          timeout: 5,
        },
      },
    ]);
  });

  test("criterion 3 and 4: the orchestrator runs the command after a merge, in the background, without polling", () => {
    const text = read(".claude/orchestrator.md");
    const section = /^## Publishing the phone app\n([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(text)?.[1] ?? "";
    assert.ok(section, "no section Publishing the phone app");
    for (const need of [/background/i, /merged/i, /phone-app\//, /poll/i]) assert.match(section, need);
  });

  test("criterion 21: docs/phone-app.md explains switching, occasions, the last result and the hand commands", () => {
    const text = read("docs/phone-app.md");
    for (const need of [
      "config/local/app-publish.json",
      "auto-publish.ts on",
      "auto-publish.ts off",
      "auto-publish.ts status",
      "node tools/channel/publish-app.ts",
    ]) {
      assert.ok(text.includes(need), need);
    }
    assert.match(text, /session start|starting a session|start of (a|the next) session/i);
    assert.match(text, /publish[\s\S]{0,600}from the phone|from the phone[\s\S]{0,600}publish/i);
  });
});
