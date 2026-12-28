// #117 criterion 7: tools/channel/publish-app.ts. Run: node --test tests/tools/channel-publish-app.test.ts
// Every run gets a made-up build folder (--build), a temporary home and app folder. The real build output,
// channel folder and signing key are never touched.
import assert from "node:assert/strict";
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import "./helpers/quiet-night.ts";
import { isolateChannelHome } from "./helpers/temp-home.ts";

const REPO = path.resolve(import.meta.dirname, "..", "..");
const SCRIPT = path.join(REPO, "tools", "channel", "publish-app.ts");
const SERVER = path.join(REPO, "tools", "channel", "relay-server.ts");
const APP_ID = "app.headquarters.mobile";
const MAX_SIZE = 209_715_200;

const NO_BUILD = "error: no built app found. Build it first: in phone-app, run gradlew.bat assembleDebug";
const CI_BUILD = "error: this is the CI build. It can never update the app. Build without -PciBuild";
const OTHER_APP = "error: this build is not Headquarters mobile";
const BAD_INFO = "error: the build information is not valid. Build the app again";
const BAD_APK = "error: the built file is not a usable APK";
const INSIDE = "error: the app folder must be outside the repository";
const NOT_WRITTEN = "error: the app could not be published. The version published before is unchanged";

let root: string;
let home: string;
let counter = 0;
const children: ChildProcess[] = [];
/** Folders a wrong script could create inside the repository. */
const inRepo = [path.join(REPO, "docs", "hq-publish-test"), path.join(REPO, "coverage", "hq-publish-test")];
before(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "hq-publish-"));
  home = isolateChannelHome(root);
});
after(async () => {
  for (const c of children) {
    if (c.exitCode === null) {
      const gone = new Promise((r) => c.once("close", r));
      c.kill();
      await gone;
    }
  }
  for (const dir of inRepo) fs.rmSync(dir, { recursive: true, force: true });
  fs.rmSync(root, { recursive: true, force: true });
});

const sha256 = (b: Buffer) => crypto.createHash("sha256").update(b).digest("hex");
const apkBytes = (n: number) => Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), crypto.randomBytes(n - 4)]);
const temp = (name: string) => {
  counter += 1;
  return path.join(root, `${name}${counter}`);
};

/** As Gradle writes it. */
function metadata(change: Record<string, unknown> = {}, element: Record<string, unknown> = {}) {
  return {
    version: 3,
    artifactType: { type: "APK", kind: "Directory" },
    applicationId: APP_ID,
    variantName: "debug",
    elements: [
      {
        type: "SINGLE",
        filters: [],
        attributes: [],
        versionCode: 44,
        versionName: "0.0.44",
        outputFile: "app-debug.apk",
        ...element,
      },
    ],
    elementType: "File",
    ...change,
  };
}

function build(apk: Buffer | null = apkBytes(5000), info: unknown = metadata()): string {
  const dir = temp("build");
  fs.mkdirSync(dir, { recursive: true });
  if (apk) fs.writeFileSync(path.join(dir, "app-debug.apk"), apk);
  if (info !== null) {
    fs.writeFileSync(path.join(dir, "output-metadata.json"), typeof info === "string" ? info : JSON.stringify(info));
  }
  return dir;
}

function env(app: string | undefined): NodeJS.ProcessEnv {
  const e: NodeJS.ProcessEnv = { ...process.env };
  for (const k of Object.keys(e)) if (k.startsWith("HQ_RELAY_")) delete e[k];
  if (app !== undefined) e.HQ_RELAY_APP = app;
  return e;
}

function run(app: string | undefined, args: string[]) {
  const r = spawnSync(process.execPath, [SCRIPT, ...args], { env: env(app), encoding: "utf8", timeout: 60_000 });
  return { code: r.status, out: r.stdout ?? "", err: r.stderr ?? "" };
}

const published = (app: string) => JSON.parse(fs.readFileSync(path.join(app, "app.json"), "utf8"));

/** Every file with its content, to see that nothing changed. */
function snapshot(dir: string): Record<string, string> {
  if (!fs.existsSync(dir)) return {};
  return Object.fromEntries(
    fs.readdirSync(dir).map((f) => {
      const full = path.join(dir, f);
      return [f, fs.statSync(full).isDirectory() ? "folder" : sha256(fs.readFileSync(full))];
    }),
  );
}

function refused(app: string, args: string[], line: string, what: string) {
  const before = snapshot(app);
  const r = run(app, args);
  assert.equal(r.code, 1, `${what}: ${r.out}${r.err}`);
  assert.equal(r.err.trimEnd(), line, what);
  assert.equal(r.out, "", what);
  assert.deepEqual(snapshot(app), before, `${what}: the app folder changed`);
  for (const bad of [root, REPO]) assert.ok(!r.err.includes(bad), `${what}: path printed`);
}

/** A publication that a refusal must leave as it is. */
function publishedBefore(): string {
  const app = temp("app");
  const r = run(app, ["--build", build(apkBytes(3000), metadata({}, { versionCode: 43, versionName: "0.0.43" }))]);
  assert.equal(r.code, 0, r.out + r.err);
  return app;
}

describe("#117 publishing", () => {
  test("copies the APK under its hash, writes app.json and prints one line", () => {
    const app = temp("app");
    const apk = apkBytes(1_572_864);
    const r = run(app, ["--build", build(apk)]);
    assert.equal(r.code, 0, r.out + r.err);
    assert.equal(
      r.out.trimEnd(),
      'Published version 0.0.44 (version code 44, 1.5 MB). On the phone: PCs, "Check for update".',
    );
    assert.deepEqual(fs.readdirSync(app).sort(), [`${sha256(apk)}.apk`, "app.json"].sort());
    assert.ok(fs.readFileSync(path.join(app, `${sha256(apk)}.apk`)).equals(apk));
    const { published: when, ...rest } = published(app);
    assert.deepEqual(rest, {
      v: 1,
      applicationId: APP_ID,
      versionCode: 44,
      versionName: "0.0.44",
      size: apk.length,
      sha256: sha256(apk),
    });
    assert.match(when, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/);
    assert.ok(fs.statSync(path.join(app, "app.json")).size <= 4096);
  });

  test("a large APK is copied unchanged", () => {
    const app = temp("app");
    const apk = apkBytes(40 * 1024 * 1024);
    const r = run(app, ["--build", build(apk)]);
    assert.equal(r.code, 0, r.out + r.err);
    assert.ok(r.out.includes("40.0 MB"), r.out);
    assert.equal(sha256(fs.readFileSync(path.join(app, `${sha256(apk)}.apk`))), sha256(apk));
  });

  test("the version code is major, minor and patch in one number", () => {
    const app = temp("app");
    const info = metadata({}, { versionCode: 2_030_004, versionName: "2.3.4" });
    const r = run(app, ["--build", build(apkBytes(100), info)]);
    assert.equal(r.code, 0, r.out + r.err);
    assert.equal(published(app).versionCode, 2_030_004);
  });

  test("without HQ_RELAY_APP the folder app in the channel folder is filled", () => {
    const folder = path.join(home, ".headquarters", "channel", "app");
    try {
      const r = run(undefined, ["--build", build()]);
      assert.equal(r.code, 0, r.out + r.err);
      assert.equal(published(folder).versionCode, 44);
    } finally {
      fs.rmSync(folder, { recursive: true, force: true });
    }
  });

  test("a second publish removes the older APK and leftovers, and keeps other files", () => {
    const app = publishedBefore();
    for (const f of [`${"a".repeat(64)}.apk`, "half.tmp", "notes.txt", "other.apk"]) {
      fs.writeFileSync(path.join(app, f), "x");
    }
    const apk = apkBytes(4000);
    const r = run(app, ["--build", build(apk)]);
    assert.equal(r.code, 0, r.out + r.err);
    assert.deepEqual(fs.readdirSync(app).sort(), [`${sha256(apk)}.apk`, "app.json", "notes.txt", "other.apk"].sort());
  });

  test("the same and a lower version can be published again", () => {
    const app = temp("app");
    const apk = apkBytes(5000);
    const same = build(apk);
    for (const dir of [same, same]) assert.equal(run(app, ["--build", dir]).code, 0);
    assert.deepEqual(fs.readdirSync(app).sort(), [`${sha256(apk)}.apk`, "app.json"].sort());
    const low = build(apkBytes(100), metadata({}, { versionCode: 1, versionName: "0.0.1" }));
    const r = run(app, ["--build", low]);
    assert.equal(r.code, 0, r.out + r.err);
    assert.equal(published(app).versionCode, 1);
  });

  test("a relay started before the publish serves the new app", async () => {
    const dir = temp("relay");
    const app = path.join(dir, "app");
    const keys = path.join(dir, "keys", "relay-keys.json");
    const readKey = crypto.randomBytes(24).toString("base64url");
    fs.mkdirSync(path.dirname(keys), { recursive: true });
    fs.writeFileSync(keys, JSON.stringify({ readKey, writeCode: crypto.randomBytes(24).toString("base64url") }));
    const child = spawn(process.execPath, [SERVER, "--port", "0"], {
      env: {
        ...env(app),
        HQ_RELAY_KEYS: keys,
        HQ_RELAY_MACHINE: path.join(dir, "keys", "machine.json"),
        HQ_CHANNEL_STORE: path.join(dir, "store.jsonl"),
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    children.push(child);
    const port = await new Promise<number>((resolve, reject) => {
      let out = "";
      const t = setTimeout(() => reject(new Error("no listening line")), 15_000);
      child.stdout?.on("data", (d: Buffer) => {
        out += d.toString("utf8");
        const m = /127\.0\.0\.1:(\d+)/.exec(out);
        if (m) {
          clearTimeout(t);
          resolve(Number(m[1]));
        }
      });
    });
    const apk = apkBytes(9000);
    const r = run(app, ["--build", build(apk)]);
    assert.equal(r.code, 0, r.out + r.err);
    const body = await new Promise<Buffer>((resolve, reject) => {
      const headers = { authorization: `Bearer ${readKey}` };
      http
        .get({ host: "127.0.0.1", port, path: "/app/apk", headers, agent: false }, (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (d: Buffer) => chunks.push(d));
          res.on("end", () => resolve(Buffer.concat(chunks)));
        })
        .on("error", reject);
    });
    assert.ok(body.equals(apk), body.subarray(0, 200).toString("utf8"));
  });
});

describe("#117 criterion 7: the publish script refuses", () => {
  test("a missing APK or a missing build information", () => {
    const app = publishedBefore();
    refused(app, ["--build", build(null)], NO_BUILD, "no APK");
    refused(app, ["--build", build(apkBytes(100), null)], NO_BUILD, "no metadata");
    refused(app, ["--build", path.join(root, "no-such-folder")], NO_BUILD, "no folder");
    const never = temp("app");
    refused(never, ["--build", build(null)], NO_BUILD, "nothing published yet");
    assert.ok(!fs.existsSync(path.join(never, "app.json")));
  });

  test("the CI build and any other application", () => {
    const app = publishedBefore();
    refused(app, ["--build", build(apkBytes(100), metadata({ applicationId: `${APP_ID}.ci` }))], CI_BUILD, "CI");
    for (const id of ["com.example.other", `${APP_ID}.debug`, "", undefined]) {
      refused(app, ["--build", build(apkBytes(100), metadata({ applicationId: id }))], OTHER_APP, `id ${id}`);
    }
  });

  test("build information that is not valid", () => {
    const app = publishedBefore();
    const one = metadata().elements[0];
    const cases: [string, unknown][] = [
      ["not JSON", "CONTENTMARK {"],
      ["no element", metadata({ elements: [] })],
      ["two elements", metadata({ elements: [one, one] })],
      ["no elements field", metadata({ elements: undefined })],
      ["another file name", metadata({}, { outputFile: "other.apk" })],
      ["a path as file name", metadata({}, { outputFile: "../app-debug.apk" })],
      ["version name not valid", metadata({}, { versionName: "0.0.44-x" })],
      ["no version name", metadata({}, { versionName: undefined })],
      ["version code text", metadata({}, { versionCode: "44" })],
      ["version code zero", metadata({}, { versionCode: 0, versionName: "0.0.0" })],
      ["version code does not fit the name", metadata({}, { versionCode: 45 })],
    ];
    for (const [what, info] of cases) refused(app, ["--build", build(apkBytes(100), info)], BAD_INFO, what);
  });

  test("a file that is not a usable APK", () => {
    const app = publishedBefore();
    refused(app, ["--build", build(Buffer.alloc(0))], BAD_APK, "empty");
    refused(app, ["--build", build(Buffer.from("MZ this is something else"))], BAD_APK, "other start");
    refused(app, ["--build", build(Buffer.from([0x50, 0x4b]))], BAD_APK, "too short");
    const large = build(apkBytes(100));
    fs.truncateSync(path.join(large, "app-debug.apk"), MAX_SIZE + 1);
    refused(app, ["--build", large], BAD_APK, "over 200 MB");
    fs.rmSync(large, { recursive: true, force: true });
  });

  for (const [what, target] of [
    ["a tracked folder", inRepo[0]],
    ["an ignored folder", inRepo[1]],
  ]) {
    test(`${what} of the repository as target`, () => {
      const r = run(target, ["--build", build()]);
      assert.equal(r.code, 1, r.out + r.err);
      assert.equal(r.err.trimEnd(), INSIDE);
      assert.ok(!fs.existsSync(target), "something was written into the repository");
    });
  }

  test("a link that leads into the repository as target", () => {
    const link = temp("link");
    fs.symlinkSync(path.join(REPO, "docs"), link, "junction");
    try {
      const r = run(path.join(link, "hq-publish-test"), ["--build", build()]);
      assert.equal(r.code, 1, r.out + r.err);
      assert.equal(r.err.trimEnd(), INSIDE);
      assert.ok(!fs.existsSync(inRepo[0]), "something was written into the repository");
    } finally {
      fs.unlinkSync(link);
    }
  });

  test("an empty HQ_RELAY_APP, an unknown option and --build without a folder", () => {
    const app = temp("app");
    for (const [what, folder, args] of [
      ["empty setting", "", ["--build", build()]],
      ["unknown option", app, ["--build", build(), "--force"]],
      ["no folder", app, ["--build"]],
    ] as [string, string, string[]][]) {
      const r = run(folder, args);
      assert.equal(r.code, 1, `${what}: ${r.out}${r.err}`);
      assert.match(r.err, /^(error|usage)/i, what);
      assert.match(r.err, /HQ_RELAY_APP|--build|usage/i, what);
      assert.ok(!fs.existsSync(app), what);
    }
  });

  test("a target that cannot be written", () => {
    const file = temp("file");
    fs.writeFileSync(file, "keep");
    const r = run(file, ["--build", build()]);
    assert.equal(r.code, 1, r.out + r.err);
    assert.equal(r.err.trimEnd(), NOT_WRITTEN);
    assert.equal(fs.readFileSync(file, "utf8"), "keep");
  });

  test("when app.json cannot be replaced, the older APK stays", () => {
    const app = temp("app");
    const old = `${"b".repeat(64)}.apk`;
    fs.mkdirSync(path.join(app, "app.json"), { recursive: true });
    fs.writeFileSync(path.join(app, old), "x");
    const r = run(app, ["--build", build()]);
    assert.equal(r.code, 1, r.out + r.err);
    assert.equal(r.err.trimEnd(), NOT_WRITTEN);
    assert.ok(fs.existsSync(path.join(app, old)));
  });

  test("--help explains the command and exits 0", () => {
    const r = run(temp("app"), ["--help"]);
    assert.equal(r.code, 0, r.out + r.err);
    for (const need of ["publish-app.ts", "--build", "HQ_RELAY_APP"]) assert.ok(r.out.includes(need), need);
  });
});
