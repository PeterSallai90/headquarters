// #113: tools/channel/check-tailscale.ts against a fake Tailscale binary (never the real one).
// Run: node --test tests/tools/check-tailscale.test.ts
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { REPO } from "./helpers/temp-root.ts";

const SCRIPT = path.join(REPO, "tools", "channel", "check-tailscale.ts");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hq-ts-"));
after(() => fs.rmSync(dir, { recursive: true, force: true }));

// Fake names that must never be echoed.
const FAKE_HOST = "pc-example.tail1234.ts.net";
const FAKE_IP = "100.101.102.103";

interface Fake {
  state?: string;
  statusRaw?: string;
  serve?: unknown;
  serveRaw?: string;
}

function runCheck(fake: Fake, port = "8787") {
  const calls = path.join(dir, `calls-${Math.random().toString(36).slice(2)}.log`);
  const cfg = path.join(dir, `cfg-${Math.random().toString(36).slice(2)}.json`);
  const status =
    fake.statusRaw ??
    JSON.stringify({
      BackendState: fake.state ?? "Running",
      Self: { DNSName: `${FAKE_HOST}.`, TailscaleIPs: [FAKE_IP] },
    });
  const serve = fake.serveRaw ?? JSON.stringify(fake.serve ?? {});
  fs.writeFileSync(cfg, JSON.stringify({ status, serve }));
  const bin = path.join(dir, "fake-tailscale.mjs");
  fs.writeFileSync(
    bin,
    `import fs from "node:fs";
const a = process.argv.slice(2);
fs.appendFileSync(process.env.FAKE_CALLS, a.join(" ") + "\\n");
const c = JSON.parse(fs.readFileSync(process.env.FAKE_CFG, "utf8"));
const k = a.join(" ");
if (k === "status --json") process.stdout.write(c.status);
else if (k === "serve status --json") process.stdout.write(c.serve);
else process.exit(9);
`,
  );
  const r = spawnSync(process.execPath, [SCRIPT], {
    encoding: "utf8",
    env: { ...process.env, HQ_TAILSCALE_BIN: bin, HQ_RELAY_PORT: port, FAKE_CALLS: calls, FAKE_CFG: cfg },
  });
  const log = fs.existsSync(calls) ? fs.readFileSync(calls, "utf8").trim().split("\n").filter(Boolean) : [];
  return { code: r.status, out: r.stdout, err: r.stderr, calls: log };
}

const good = (target = "http://127.0.0.1:8787", key = `${FAKE_HOST}:443`) => ({
  TCP: { "443": { HTTPS: true } },
  Web: { [key]: { Handlers: { "/": { Proxy: target } } } },
});

test("serve on 443 to loopback relay port, no funnel: success", () => {
  const r = runCheck({ serve: good() });
  assert.equal(r.code, 0);
  assert.equal(r.out.trim(), "serve on, funnel off");
});

test("only the two read-only subcommands are run", () => {
  const r = runCheck({ serve: good() });
  assert.deepEqual(r.calls, ["status --json", "serve status --json"]);
});

test("funnel active: exit 1 and names the port, even when serve is fine", () => {
  const r = runCheck({ serve: { ...good(), AllowFunnel: { [`${FAKE_HOST}:443`]: true } } });
  assert.equal(r.code, 1);
  assert.match(r.out, /funnel/i);
  assert.match(r.out, /443/);
  assert.doesNotMatch(r.out, /serve on, funnel off/);
});

test("funnel on another port also fails", () => {
  const r = runCheck({ serve: { ...good(), AllowFunnel: { [`${FAKE_HOST}:8443`]: true } } });
  assert.equal(r.code, 1);
  assert.match(r.out, /8443/);
});

test("binary missing: not installed", () => {
  const r = spawnSync(process.execPath, [SCRIPT], {
    encoding: "utf8",
    env: { ...process.env, HQ_TAILSCALE_BIN: path.join(dir, "does-not-exist") },
  });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /not installed/i);
});

test("signed out or NeedsLogin: not signed in", () => {
  for (const state of ["NeedsLogin", "Stopped"]) {
    const r = runCheck({ state, serve: good() });
    assert.equal(r.code, 1, state);
    assert.match(r.out, /not signed in/i);
  }
});

test("serve empty: exit 1 and shows the serve command", () => {
  const r = runCheck({ serve: {} });
  assert.equal(r.code, 1);
  assert.match(r.out, /tailscale serve --bg --https=443 http:\/\/127\.0\.0\.1:8787/);
});

test("serve target not loopback: exit 1", () => {
  const r = runCheck({ serve: good("http://192.0.2.10:8787") });
  assert.equal(r.code, 1);
  assert.match(r.out, /loopback/i);
});

test("serve target on another port: exit 1", () => {
  const r = runCheck({ serve: good("http://127.0.0.1:9999") });
  assert.equal(r.code, 1);
  assert.match(r.out, /relay port/i);
});

test("HQ_RELAY_PORT is honoured", () => {
  const r = runCheck({ serve: good("http://127.0.0.1:9100") }, "9100");
  assert.equal(r.code, 0);
});

test("serve not on 443: exit 1", () => {
  const r = runCheck({ serve: good("http://127.0.0.1:8787", `${FAKE_HOST}:8443`) });
  assert.equal(r.code, 1);
});

test("a second, wrong handler next to a good one fails", () => {
  const r = runCheck({
    serve: {
      Web: {
        [`${FAKE_HOST}:443`]: {
          Handlers: { "/": { Proxy: "http://127.0.0.1:8787" }, "/x": { Proxy: "http://192.0.2.10:1" } },
        },
      },
    },
  });
  assert.equal(r.code, 1);
});

test("unparsable or unexpected output: not understood, never exit 0", () => {
  const cases: Fake[] = [
    { statusRaw: "" },
    { statusRaw: "not json" },
    { statusRaw: "{}" },
    { statusRaw: "[]" },
    { serveRaw: "" },
    { serveRaw: "garbage" },
    { serveRaw: "[]" },
    { serve: { Web: "x" } },
    { serve: { Web: { "h:443": {} } } },
  ];
  for (const c of cases) {
    const r = runCheck(c.statusRaw !== undefined ? c : { ...c, serve: c.serve ?? undefined });
    assert.equal(r.code, 1, JSON.stringify(c));
    assert.match(r.out, /not understood/i, JSON.stringify(c));
  }
});

test("failure output never contains tailnet names or addresses", () => {
  const variants: Fake[] = [
    { state: "NeedsLogin" },
    { serve: {} },
    { serve: good("http://192.0.2.10:8787") },
    { serve: { ...good(), AllowFunnel: { [`${FAKE_HOST}:443`]: true } } },
    { serve: good("http://127.0.0.1:9999") },
  ];
  for (const v of variants) {
    const r = runCheck(v);
    assert.equal(r.code, 1);
    for (const text of [r.out, r.err]) {
      assert.doesNotMatch(text, /ts\.net/);
      assert.doesNotMatch(text, /pc-example|tail1234/);
      assert.ok(!text.includes(FAKE_IP));
    }
  }
});

test("tracked files hold no tailnet hostnames or Tailscale addresses", () => {
  const files = [
    path.join(REPO, "docs", "channel-tailscale.md"),
    SCRIPT,
    path.join(REPO, "tests", "tools", "check-tailscale.test.ts"),
  ];
  // Real hostnames (name, dot, ts, net) not wrapped in angle brackets; placeholders in angle brackets pass.
  const host = /(?<![<>])\b[a-z0-9][a-z0-9-]*\.ts\.net\b/gi;
  const v4 = /\b100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}\b/;
  const v6 = new RegExp(`fd7a:${"115c"}:a1e0`, "i");
  for (const f of files) {
    const text = fs.readFileSync(f, "utf8");
    // The test itself builds its fake names from parts that must not match; strip its own fixtures.
    const body = f.endsWith("check-tailscale.test.ts")
      ? text.replace(/const FAKE_HOST[^\n]*\n/, "").replace(/const FAKE_IP[^\n]*\n/, "")
      : text;
    for (const m of body.matchAll(host)) {
      const before = body.slice(Math.max(0, m.index - 12), m.index);
      assert.ok(/<[a-z]+>\.$/.test(before) || m[0].startsWith("<"), `${path.basename(f)}: hostname ${m[0]}`);
    }
    assert.doesNotMatch(body, v4, `${path.basename(f)} has a Tailscale IPv4`);
    assert.doesNotMatch(body, v6, `${path.basename(f)} has a Tailscale IPv6`);
  }
});

test("doc has the required parts", () => {
  const t = fs.readFileSync(path.join(REPO, "docs", "channel-tailscale.md"), "utf8");
  assert.match(t, /tailscale serve --bg --https=443 http:\/\/127\.0\.0\.1:<port>/);
  assert.match(t, /tailscale serve --help/);
  assert.match(t, /tailscale funnel reset/);
  assert.match(t, /## Never/);
  assert.match(t, /## Second PC/);
  assert.equal((t.match(/How to check/g) ?? []).length >= 8, true);
});

test("funnel in a foreground session: exit 1", () => {
  const r = runCheck({
    serve: { ...good(), Foreground: { s1: { ...good(), AllowFunnel: { [`${FAKE_HOST}:443`]: true } } } },
  });
  assert.equal(r.code, 1);
  assert.match(r.out, /funnel/i);
});

test("foreground session with a non-relay target: exit 1", () => {
  const r = runCheck({ serve: { ...good(), Foreground: { s1: good("http://192.0.2.1:8787") } } });
  assert.equal(r.code, 1);
});

test("unknown top-level key: not understood", () => {
  const r = runCheck({ serve: { ...good(), Surprise: {} } });
  assert.equal(r.code, 1);
  assert.match(r.out, /not understood/);
});

test("non-empty Services: not understood", () => {
  const r = runCheck({ serve: { ...good(), Services: { "svc:x": {} } } });
  assert.equal(r.code, 1);
  assert.match(r.out, /not understood/);
});

test("TCP forward to a non-loopback address: exit 1", () => {
  const r = runCheck({ serve: { ...good(), TCP: { "443": { HTTPS: true }, "22": { TCPForward: "192.0.2.1:22" } } } });
  assert.equal(r.code, 1);
  assert.doesNotMatch(r.out, /serve on, funnel off/);
});

test("unknown TCP handler key: not understood", () => {
  const r = runCheck({ serve: { ...good(), TCP: { "443": { HTTPS: true }, "22": { Weird: true } } } });
  assert.equal(r.code, 1);
  assert.match(r.out, /not understood/);
});

test("serve status null: Serve is not configured, with the command", () => {
  const r = runCheck({ serveRaw: "null" });
  assert.equal(r.code, 1);
  assert.match(r.out, /not configured/);
  assert.match(r.out, /tailscale serve --bg/);
});

test("funnel key without numeric port prints unknown, never a host name", () => {
  const r = runCheck({ serve: { ...good(), AllowFunnel: { [FAKE_HOST]: true } } });
  assert.equal(r.code, 1);
  assert.match(r.out, /unknown/);
  assert.doesNotMatch(r.out, /pc-example/);
});

for (const v of ["true", 1, { Enabled: true }, null]) {
  test(`AllowFunnel value ${JSON.stringify(v)} is not understood: exit 1`, () => {
    const r = runCheck({ serve: { ...good(), AllowFunnel: { [`${FAKE_HOST}:443`]: v } } });
    assert.equal(r.code, 1);
    assert.match(r.out, /not understood/);
  });
}

test("handler with Path beside Proxy: not understood", () => {
  const r = runCheck({
    serve: {
      ...good(),
      Web: { [`${FAKE_HOST}:443`]: { Handlers: { "/": { Proxy: "http://127.0.0.1:8787", Path: "C:/" } } } },
    },
  });
  assert.equal(r.code, 1);
  assert.match(r.out, /not understood/);
});

test("site with extra key beside Handlers: not understood", () => {
  const r = runCheck({
    serve: {
      ...good(),
      Web: { [`${FAKE_HOST}:443`]: { Handlers: { "/": { Proxy: "http://127.0.0.1:8787" } }, Funnel: true } },
    },
  });
  assert.equal(r.code, 1);
  assert.match(r.out, /not understood/);
});

test("TCP forward to loopback on another port: exit 1", () => {
  const r = runCheck({ serve: { ...good(), TCP: { "443": { HTTPS: true }, "22": { TCPForward: "127.0.0.1:22" } } } });
  assert.equal(r.code, 1);
  assert.doesNotMatch(r.out, /serve on, funnel off/);
});

test("TCP forward to loopback relay port: allowed", () => {
  const r = runCheck({
    serve: { ...good(), TCP: { "443": { HTTPS: true }, "9000": { TCPForward: "127.0.0.1:8787" } } },
  });
  assert.equal(r.code, 0);
});

const extra = (web: unknown) => ({ ...good(), Web: { ...good().Web, ...(web as object) } });
const H = { Handlers: { "/": { Proxy: "http://127.0.0.1:8787", Path: "C:/" } } };

test("non-443 site with Path beside Proxy: exit 1", () => {
  const r = runCheck({ serve: extra({ [`${FAKE_HOST}:8443`]: H }) });
  assert.equal(r.code, 1);
  assert.doesNotMatch(r.out, /serve on, funnel off/);
});

test("non-443 site without Handlers: exit 1", () => {
  const r = runCheck({ serve: extra({ [`${FAKE_HOST}:8443`]: { Weird: {} } }) });
  assert.equal(r.code, 1);
});

test("non-443 site that is a string: exit 1", () => {
  const r = runCheck({ serve: extra({ [`${FAKE_HOST}:8443`]: "x" }) });
  assert.equal(r.code, 1);
});

test("non-443 site with an extra key beside Handlers: exit 1", () => {
  const r = runCheck({
    serve: extra({ [`${FAKE_HOST}:8443`]: { Handlers: { "/": { Proxy: "http://127.0.0.1:8787" } }, X: 1 } }),
  });
  assert.equal(r.code, 1);
});

test("valid-shaped relay site on a non-443 port: exit 1", () => {
  const r = runCheck({
    serve: extra({ [`${FAKE_HOST}:8443`]: { Handlers: { "/": { Proxy: "http://127.0.0.1:8787" } } } }),
  });
  assert.equal(r.code, 1);
  assert.match(r.out, /443/);
});

test("foreground session on port 9000 with Path beside Proxy: exit 1", () => {
  const r = runCheck({
    serve: { ...good(), Foreground: { s1: { Web: { [`${FAKE_HOST}:9000`]: H } } } },
  });
  assert.equal(r.code, 1);
});
