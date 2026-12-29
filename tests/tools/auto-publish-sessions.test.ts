// #215: sessions, the switch, the session start, the command line and the texts. See auto-publish.test.ts.
// Run: node --test tests/tools/auto-publish-sessions.test.ts
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { after, describe, test } from "node:test";
import "./helpers/quiet-night.ts";
import {
  alive,
  COMMAND,
  clean,
  cleanUp,
  DUE,
  failsWith,
  hook,
  otherRun,
  REPO,
  run,
  settled,
  sleeper,
  snapshot,
  TOOLS,
  UNREACHABLE,
  until,
  type World,
  world,
  write,
} from "./helpers/publish-world.ts";

after(cleanUp);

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
    assert.match(w.said.join("\n"), /session/i);
    assert.ok(!fs.existsSync(w.workFolder), "GitHub was fetched");
  });
});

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

describe("#215 criterion 10: the session start", () => {
  test("GitHub does not answer: the hook ends within 5 seconds with one line", { timeout: 30_000 }, async () => {
    const sockets: net.Socket[] = [];
    const server = net.createServer((s) => {
      s.on("error", () => {}); // the killed git resets the connection
      sockets.push(s);
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const { port } = server.address() as net.AddressInfo;
    try {
      const w = world();
      const env = { ...w.parts().env, NO_PROXY: "127.0.0.1", no_proxy: "127.0.0.1" };
      const start = Date.now();
      const text = await hook(w, { address: `http://127.0.0.1:${port}/silent.git`, env });
      assert.ok(Date.now() - start < 5000, `${Date.now() - start} ms`);
      assert.ok(sockets.length > 0, "git never reached the silent server");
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

  test("after a failed publish the start text does not ask to run it again in that session", async () => {
    const w = world();
    w.mode({ kind: "fail" });
    await run(w);
    assert.equal(w.sent.length, 1, "setup: the publish did not fail");
    // the same session after a compaction: the publish still waits
    const text = (await hook(w)).replace(COMMAND, "<command>");
    assert.match(text, DUE);
    const exception = text.split(/[.!?](?:\s|$)/).find((s) => /\b(unless|except)\b/i.test(s));
    assert.ok(exception, `no exception in: ${text}`);
    assert.match(exception, /failed/i);
    assert.match(exception, /this session/i);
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
    w.enable("{ not json"); // the same command line does speak when it has something to say
    assert.match(cli(w, ["session-start"]).out, /app-publish\.json/);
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
