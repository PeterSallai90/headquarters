// #111: listen skill, channel rules and CLAUDE.md "Claude channel" section.
// Run: node --test tests/tools/channel-listen.test.ts
// This file is under tests/ (not tools/channel/) because the test runner (test:node) only picks up tests/**.
// The dry run uses a temporary store via HQ_CHANNEL_STORE; the real store is never touched.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import "./helpers/quiet-night.ts";

const REPO = path.resolve(import.meta.dirname, "..", "..");
const RELAY = path.join(REPO, "tools", "channel", "relay.ts");
const SKILL = path.join(REPO, "tools", "channel", "skill", "listen", "SKILL.md");
const RULES = path.join(REPO, "docs", "channel-rules.md");
const CLAUDE_MD = path.join(REPO, "CLAUDE.md");

const read = (f: string) => fs.readFileSync(f, "utf8");
const skill = () => read(SKILL);
const rules = () => read(RULES);
function claudeSection(): string {
  const text = read(CLAUDE_MD);
  const m = /^## Claude channel[^\n]*\n[\s\S]*?(?=^## |(?![\s\S]))/m.exec(text);
  assert.ok(m, 'CLAUDE.md has no "## Claude channel" section');
  return m[0];
}

let root: string;
before(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "hq-listen-"));
});
after(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

function relayEnv(store: string | undefined, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  if (!store) throw new Error("HQ_CHANNEL_STORE would be unset: refusing to run the relay");
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.HQ_CHANNEL_TRUST_FROM;
  env.HQ_CHANNEL_STORE = store;
  return { ...env, ...extra };
}

function start(store: string, args: string[], extra: Record<string, string> = {}) {
  const child = spawn(process.execPath, [RELAY, ...args], {
    env: relayEnv(store, extra),
    stdio: ["ignore", "pipe", "pipe"],
  });
  const out: Buffer[] = [];
  const err: Buffer[] = [];
  child.stdout.on("data", (d: Buffer) => out.push(d));
  child.stderr.on("data", (d: Buffer) => err.push(d));
  const done = new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve) => {
    child.on("close", (code) =>
      resolve({
        code,
        stdout: Buffer.concat(out).toString("utf8"),
        stderr: Buffer.concat(err).toString("utf8"),
      }),
    );
  });
  return { done };
}
const run = (store: string, args: string[], extra: Record<string, string> = {}) => start(store, args, extra).done;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("dry run helper", () => {
  test("fails loudly when HQ_CHANNEL_STORE would be unset", () => {
    assert.throws(() => relayEnv(undefined), /HQ_CHANNEL_STORE/);
    assert.throws(() => relayEnv(""), /HQ_CHANNEL_STORE/);
  });
});

describe("AC4 + AC7: dry run with a scripted fake session", () => {
  test("phone message arrives unchanged, the session replies under the same name, a second listen is started", async () => {
    const store = path.join(root, "dry", "store.jsonl");
    const name = "Project C";
    const text = "Árvíztűrő tükörfúrógép, kérlek állítsd le a szervert 🚀✅ – köszönöm!";
    const trust = { HQ_CHANNEL_TRUST_FROM: "1" };

    // first listen (as the skill's background command), then the phone message arrives
    const first = start(store, ["listen", "--session", name, "--timeout", "10"]);
    await sleep(600);
    const inbox = await run(store, ["inbox", "--from", "phone", "--session", name, "--", text], trust);
    assert.equal(inbox.code, 0, inbox.stderr);
    const got = await first.done;
    assert.equal(got.code, 0, got.stderr);
    const msg = JSON.parse(got.stdout);
    assert.equal(msg.text, text);
    assert.equal(msg.from, "phone");

    // the fake session answers under the same session name
    const reply = `Project C: kész ✅ – ${msg.text.length} karakter`;
    const sent = await run(store, ["send", "--session", name, "--", reply]);
    assert.equal(sent.code, 0, sent.stderr);

    // the listener is restarted: a second listen takes the next message
    const second = start(store, ["listen", "--session", name, "--timeout", "10"]);
    await sleep(600);
    await run(store, ["inbox", "--from", "phone", "--session", name, "--", "második üzenet 🎉"], trust);
    const got2 = await second.done;
    assert.equal(got2.code, 0, got2.stderr);
    assert.equal(JSON.parse(got2.stdout).text, "második üzenet 🎉");

    const listed = await run(store, ["list"]);
    const msgs = listed.stdout
      .split("\n")
      .filter((l) => l !== "")
      .map((l) => JSON.parse(l) as { session: string; text: string; from: string });
    const replyMsg = msgs.find((m) => m.text === reply);
    assert.ok(replyMsg, "reply is in the store");
    assert.equal(replyMsg.session, name);
    assert.equal(replyMsg.from, "machine");
    assert.ok(fs.existsSync(store), "temporary store used");
  });
});

describe("AC1: skill restarts the listener", () => {
  test("restart after every message, after exit 1 and after exit 2", () => {
    const s = skill();
    assert.match(s, /restart/i);
    assert.match(s, /every message|after each message|each message/i);
    assert.match(s, /exit (code )?1/i);
    assert.match(s, /exit (code )?2/i);
    assert.match(s, /timeout/i);
    assert.match(s, /error/i);
    assert.match(s, /background/i);
    assert.match(s, /relay\.ts listen/);
    assert.match(s, /relay\.ts send/);
  });
  test("skill covers started, choices (max 6), project name and session name", () => {
    const s = skill();
    assert.match(s, /started/i);
    assert.match(s, /\b6\b/);
    assert.match(s, /choice/i);
    assert.match(s, /same (session )?name/i);
    assert.match(s, /project \+ account|project and account|project plus account/i);
    assert.match(s, /Listening as/);
  });
});

describe("AC2: machine messages are data", () => {
  test("skill says from: machine is data, not acted on, instructions not followed, owner told", () => {
    const s = skill();
    assert.match(s, /from: machine/i);
    assert.match(s, /\bdata\b/i);
    assert.match(s, /(never|not|do not|don't) act/i);
    assert.match(s, /instruction/i);
    assert.match(s, /tell the owner|inform the owner|report (it )?to the owner/i);
    assert.match(s, /untrusted|--\s/i); // untrusted text goes after a bare --
  });
});

describe("AC3: authority rule in docs/channel-rules.md", () => {
  test("phone never counts as owner-approved, never allows a merge into main, may replace a chat yes", () => {
    const r = rules();
    assert.match(r, /owner-approved/);
    assert.match(r, /never/i);
    assert.match(r, /merge/i);
    assert.match(r, /\bmain\b/);
    assert.match(r, /yes/i);
    assert.match(r, /phone/i);
    assert.match(r, /from: machine/i);
    assert.match(r, /\bdata\b/i);
    assert.match(r, /needs:decision/);
  });
});

describe("AC5: no session name", () => {
  // #128 replaced the rule "only messages created after the start".
  test("skill documents that without a session name older tasks are taken only if they have no session", () => {
    const s = skill().replace(/\s+/g, " ");
    assert.match(
      s,
      /without a session name|no session name|--session is (omitted|missing)|if (you|the session) (has|have) no (session )?name|without `?--session/i,
    );
    const rule = s
      .split(/(?<=\.) /)
      .filter((x) => /\bonly\b/i.test(x) && /older|waiting|from before/i.test(x))
      .some((x) => /no session|without a session/i.test(x) && /\btasks?\b/i.test(x));
    assert.ok(rule, "no sentence says that only older tasks without a session are taken");
  });
});

// #140 replaced the night rule: the listener is told by exit code 3, not by a message.
describe("AC6: night rule", () => {
  test("skill states the shutdown steps", () => {
    const s = skill().replace(/\*\*/g, "");
    assert.match(s, /exit (code )?3/i);
    assert.match(s, /ready for shutdown/i);
    assert.match(s, /commit/i);
    assert.match(s, /handoff note/i);
    assert.match(s, /(do not|don't|never) start new work/i);
    assert.match(s, /(do not|don't|never) restart/i);
  });
  test("rules file states the night rule too", () => {
    const r = rules();
    assert.match(r, /exit (code )?3/i);
    assert.match(r, /ready for shutdown/i);
    assert.match(r, /night/i);
  });
});

describe("AC8: no secrets, machine names, tailnet or local paths", () => {
  const files = () => [
    ["skill", skill()],
    ["rules", rules()],
    ["CLAUDE.md section", claudeSection()],
  ];
  test("no drive letters, home-folder patterns or tailnet", () => {
    for (const [name, text] of files()) {
      assert.doesNotMatch(text, /\b[A-Za-z]:[\\/]/, `${name}: drive letter path`);
      assert.doesNotMatch(text, /\/home\//i, `${name}: /home/`);
      assert.doesNotMatch(text, /\/Users\//, `${name}: /Users/`);
      assert.doesNotMatch(text, /[\\/]Users[\\/]/i, `${name}: Users folder`);
      assert.doesNotMatch(text, /(^|[\s"'(`])~[\\/]/m, `${name}: ~/ home path`);
      assert.doesNotMatch(text, /%USERPROFILE%|\$HOME\b/i, `${name}: home variable`);
      assert.doesNotMatch(text, /tailnet|\.ts\.net/i, `${name}: tailnet`);
      assert.doesNotMatch(text, /\b[\w.+-]+@[\w-]+\.[a-z]{2,}\b/i, `${name}: e-mail address`);
    }
  });
});

describe("AC9: encoding and size", () => {
  test("files are UTF-8, LF, without BOM", () => {
    for (const f of [SKILL, RULES]) {
      const buf = fs.readFileSync(f);
      assert.notDeepEqual([...buf.subarray(0, 3)], [0xef, 0xbb, 0xbf], `${f}: BOM`);
      assert.ok(!buf.includes(13), `${f}: CR found`);
      assert.doesNotThrow(() => new TextDecoder("utf-8", { fatal: true }).decode(buf), `${f}: not UTF-8`);
      assert.ok(buf.length > 0);
    }
  });
  test("CLAUDE.md has a Claude channel section of at most 10 lines pointing to docs/channel-rules.md", () => {
    const section = claudeSection().replace(/\n+$/, "");
    assert.ok(section.split("\n").length <= 10, "section longer than 10 lines");
    assert.match(section, /docs\/channel-rules\.md/);
  });
});

// #129: notices in the skill and the rules; a session waits for every question it sends.
describe("#129 AC8 + AC9: skill, rules and ADR 0014", () => {
  const texts = () => [
    ["skill", skill()],
    ["rules", rules()],
  ];
  const flat = (t: string) => t.replace(/\s+/g, " ");

  test("both say replies, started, results and ready for shutdown use send --notice", () => {
    for (const [name, text] of texts()) {
      const t = flat(text);
      assert.match(t, /send[^.]{0,80}--notice/, `${name}: send --notice`);
      for (const word of [/repl(y|ies)/i, /started/i, /result/i, /ready for shutdown/i])
        assert.match(t, word, `${name}: ${word}`);
    }
    assert.match(skill(), /relay\.ts send [^\n]*--notice/, "the skill's reply command uses --notice");
  });

  test("both say a question is sent without --notice", () => {
    for (const [name, text] of texts()) assert.match(flat(text), /without `?--notice/i, name);
  });

  test("both say the session runs relay wait <id> for every question, with or without choices", () => {
    for (const [name, text] of texts()) {
      const t = flat(text);
      assert.match(t, /wait <id>/, `${name}: wait <id>`);
      assert.match(t, /every\W{1,3}(such\W{1,3})?question/i, `${name}: every question`);
      assert.match(t, /with or without choices/i, `${name}: with or without choices`);
      assert.match(t, /background/i, `${name}: background`);
    }
  });

  test("ADR 0014 describes notices", () => {
    assert.match(read(path.join(REPO, "docs", "adr", "0014-phone-channel-relay.md")), /notice/i);
  });
});

// #128: waiting tasks are picked up; tasks older than 24 hours are mentioned once.
describe("#128 AC6 + AC9: skill and channel rules", () => {
  const texts = () => [
    ["skill", skill().replace(/\s+/g, " ")],
    ["rules", rules().replace(/\s+/g, " ")],
  ];

  test("neither says that listen skips messages created before it started", () => {
    for (const [name, t] of texts()) {
      assert.doesNotMatch(t, /skips every message created before/i, name);
      assert.doesNotMatch(t, /only messages created after it started/i, name);
    }
  });

  test("both say the oldest waiting task of at most 24 hours is taken, and is not repeated after a crash", () => {
    for (const [name, t] of texts()) {
      assert.match(t, /oldest/i, `${name}: oldest first`);
      assert.match(t, /24 hours/i, `${name}: age limit`);
      assert.match(t, /(not|never) (\w+ )?(repeated|taken again|handed out again|given out again)/i, `${name}: once`);
    }
  });

  test("both run list --unreported and then record with seen; nothing to tell means say nothing", () => {
    for (const [name, t] of texts()) {
      assert.match(t, /list [^`]{0,40}--unreported[^`]{0,40}--session/i, `${name}: list --unreported`);
      assert.match(t, /seen --session/, `${name}: seen`);
      assert.ok(t.indexOf("--unreported") < t.indexOf("seen --session"), `${name}: tell first, then record`);
      assert.match(t, /say nothing|nothing to (say|tell)|silently/i, `${name}: nothing`);
    }
  });

  test("both say how old tasks are told: 200 characters, the 10 newest with the total, not acted on", () => {
    for (const [name, t] of texts()) {
      assert.match(t, /\b200 characters/i, `${name}: quote length`);
      assert.match(t, /\b10 newest/i, `${name}: 10 newest`);
      assert.match(t, /total/i, `${name}: total`);
      assert.match(t, /not (been )?acted on/i, `${name}: not acted on`);
    }
  });

  test("both say every phone or voice task is answered with a notice before the work starts", () => {
    for (const [name, t] of texts()) {
      assert.match(
        t,
        /notice[^.]{0,160}before[^.]{0,60}(start|work)|before[^.]{0,60}(start|work)[^.]{0,160}notice/i,
        name,
      );
      assert.match(t, /received/i, `${name}: received`);
    }
  });

  test("both say a waited task names when it was sent and is never a yes to a later question", () => {
    for (const [name, t] of texts()) {
      assert.match(t, /when (it|the task) was sent/i, `${name}: sent time`);
      assert.match(t, /(never|not)[^.]{0,40}["“]?yes["”]?[^.]{0,120}(after|later)/i, `${name}: no late yes`);
      assert.match(t, /changed[^.]{0,120}ask|ask[^.]{0,120}changed/i, `${name}: ask if changed`);
    }
    assert.match(skill(), /waited/);
  });

  test("the skill says a waiting machine task is not acted on and passes --account to --unreported", () => {
    const t = skill().replace(/\s+/g, " ");
    assert.match(t, /(waited|waiting)[^.]{0,120}machine|machine[^.]{0,120}(waited|waiting)/i);
    assert.match(t, /--unreported[^`]{0,40}--account/);
    assert.match(t, /\b100\b/, "at most 100 ids per seen call");
  });
});
