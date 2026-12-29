// #215, review round 1: state that cannot be written, unexpected errors, damaged leftovers, and a develop
// whose version goes down. See auto-publish.test.ts.
// Run: node --test tests/tools/auto-publish-recovery.test.ts
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, describe, test } from "node:test";
import "./helpers/quiet-night.ts";
import { clean, cleanUp, GIB, git, run, settled, sleeper, type World, world, write } from "./helpers/publish-world.ts";

after(cleanUp);

const FAILED = /could not be published|something went wrong/i;

/** A folder where state.json belongs: whichever way the state is written, it fails. */
const blockState = (w: World): void => {
  fs.rmSync(path.join(w.workFolder, "state.json"), { force: true });
  fs.mkdirSync(path.join(w.workFolder, "state.json", "in-the-way"), { recursive: true });
};

/** A merge that leaves a package.json on develop that cannot be read. */
function breakVersion(w: World, file: string, content: string): void {
  write(w.seed, "package.json", "{ not json");
  write(w.seed, file, content);
  git(w.seed, "add", "-A");
  git(w.seed, "commit", "-qm", "COMMITMARK broken package.json");
  git(w.seed, "push", "-q", "origin", "develop");
}

describe("#215 criterion 13: the state cannot be written", () => {
  test("after a publish the phone message and the chat line still come, and no failure is claimed", async () => {
    const w = world();
    blockState(w);
    assert.equal(await run(w), 0, w.said.join(" | "));
    assert.equal(w.published(), "0.0.46");
    assert.equal(w.sent.length, 1, `phone messages: ${w.sent.join(" | ")}; chat: ${w.said.join(" | ")}`);
    assert.match(w.sent[0], /0\.0\.46.*ready/i);
    assert.match(w.said.join("\n"), /0\.0\.46.*ready/i);
    assert.doesNotMatch(w.said.join("\n"), FAILED);
    clean(w, [...w.sent, ...w.said]);
  });

  test("with nothing due the run is silent and ends well", async () => {
    const w = world();
    w.publishByHand("0.0.46");
    blockState(w);
    assert.equal(await run(w), 0, w.said.join(" | "));
    assert.deepEqual(w.said, []);
    assert.deepEqual(w.sent, []);
    assert.equal(w.builds().length, 0);
  });
});

describe("#215 criterion 14: an unexpected error", () => {
  test("with a known phone app change: one phone message per change, a chat line every time", async () => {
    const w = await settled();
    w.merge("0.0.47");
    breakVersion(w, "docs/readme.md", "one");
    assert.equal(await run(w), 1);
    assert.equal(w.sent.length, 1, `phone messages: ${w.sent.join(" | ")}; chat: ${w.said.join(" | ")}`);
    assert.match(w.sent[0], /could not be published/i);
    assert.doesNotMatch(w.sent[0], /GitHub/);
    assert.equal(w.said.length, 1, w.said.join(" | "));

    await run(w);
    breakVersion(w, "docs/readme.md", "two"); // another head, the same phone app change
    await run(w);
    assert.equal(w.sent.length, 1, w.sent.join(" | "));
    assert.equal(w.said.length, 3, w.said.join(" | "));

    breakVersion(w, "phone-app/app/Screen.kt", "a new change");
    await run(w);
    assert.equal(w.sent.length, 2, w.sent.join(" | "));
    assert.equal(w.said.length, 4, w.said.join(" | "));
    assert.equal(w.published(), "0.0.46");
    clean(w, [...w.sent, ...w.said]);
  });

  test("with the change unknown: one phone message per head, a chat line every time", async () => {
    const w = await settled();
    w.merge("0.0.47");
    // a git setting that lets fetch work and "git log" fail, so no phone app change can be found
    const gitHome = path.join(w.root, "git-home");
    write(gitHome, ".gitconfig", "[log]\n\tdate = no-such-format\n");
    const env = { ...w.parts().env, HOME: gitHome, USERPROFILE: gitHome };
    assert.equal(await run(w, { env }), 1);
    assert.equal(w.sent.length, 1, `phone messages: ${w.sent.join(" | ")}; chat: ${w.said.join(" | ")}`);
    assert.match(w.sent[0], /could not be published/i);
    await run(w, { env });
    assert.equal(w.sent.length, 1, w.sent.join(" | "));
    assert.equal(w.said.length, 2, w.said.join(" | "));

    w.merge("0.0.48", false); // a new head
    await run(w, { env });
    assert.equal(w.sent.length, 2, w.sent.join(" | "));
    assert.equal(w.said.length, 3, w.said.join(" | "));
    assert.equal(w.builds().length, 0);
    clean(w, [...w.sent, ...w.said]);

    await run(w);
    assert.equal(w.published(), "0.0.48", "a later run without the error publishes");
  });

  test("a session that is not found and GitHub unreachable stay in the chat", async () => {
    const w = world();
    const gone = sleeper();
    const closed = new Promise((r) => gone.once("close", r));
    gone.kill("SIGKILL");
    await closed;
    await run(w, { sessionPid: gone.pid as number });
    await run(w, { address: path.join(w.root, "no-such-repository") });
    assert.equal(w.said.length, 2, w.said.join(" | "));
    assert.deepEqual(w.sent, []);
  });
});

describe("#215 criterion 12: damaged leftovers do not block the next run", () => {
  const emptyFiles = (dir: string): void => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true, recursive: true })) {
      if (!e.isFile()) continue;
      const file = path.join(e.parentPath, e.name);
      fs.chmodSync(file, 0o644); // git writes objects read-only
      fs.truncateSync(file, 0);
    }
  };
  const damage: [string, (repo: string) => void][] = [
    ["a damaged config in repo.git", (repo) => fs.writeFileSync(path.join(repo, "config"), "[[[ not a config")],
    ["a damaged HEAD in repo.git", (repo) => fs.writeFileSync(path.join(repo, "HEAD"), "")],
    ["a damaged develop ref in repo.git", (repo) => write(repo, "refs/heads/develop", "not a commit\n")],
    ["emptied objects in repo.git", (repo) => emptyFiles(path.join(repo, "objects"))],
    [
      "repo.git that is a file",
      (repo) => {
        fs.rmSync(repo, { recursive: true, force: true });
        fs.writeFileSync(repo, "not a folder");
      },
    ],
    ["a leftover config.lock", (repo) => fs.writeFileSync(path.join(repo, "config.lock"), "")],
  ];
  for (const [what, harm] of damage) {
    test(`${what}: the next run publishes`, async () => {
      const w = world();
      await run(w);
      assert.equal(w.published(), "0.0.46", "setup");
      harm(path.join(w.workFolder, "repo.git"));
      w.merge("0.0.47");
      w.said.length = 0;
      w.sent.length = 0;
      assert.equal(await run(w), 0, w.said.join(" | "));
      assert.equal(w.published(), "0.0.47", w.said.join(" | "));
      assert.equal(w.sent.length, 1, w.sent.join(" | "));
      assert.match(w.sent[0], /ready/i);
      assert.doesNotMatch(w.said.join("\n"), /GitHub|could not|went wrong/i);
    });
  }
});

describe("#215 criteria 6 and 9: the version on develop goes down", () => {
  test("the same head is not built a second time in one run", { timeout: 90_000 }, async () => {
    const w = await settled();
    w.merge("0.0.47");
    w.merge("0.0.45", false); // lower than the published 0.0.46; the phone app change still needs 0.0.47
    // ends the run while the defect is there: after three builds the stand-in reports a full disk
    const freeBytes = async () => (w.builds().length < 3 ? 100 * GIB : 0);
    await run(w, { freeBytes });
    assert.ok(w.builds().length <= 1, `${w.builds().length} builds of one head`);
    assert.equal(w.published(), "0.0.46");
  });
});
