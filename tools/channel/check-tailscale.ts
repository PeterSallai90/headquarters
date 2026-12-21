// Channel check (#113): is the relay reachable over Tailscale serve, and is Funnel off?
// Run: node tools/channel/check-tailscale.ts   (node: modules only, D9; read-only)
// Runs only `tailscale status --json` and `tailscale serve status --json`; changes nothing.
// Env: HQ_TAILSCALE_BIN (default tailscale; a .js/.mjs/.ts file is run with Node, used by tests),
//      HQ_RELAY_PORT (default 8787).
// Exit 0 only for "serve on, funnel off"; exit 1 with a reason otherwise. Names of the tailnet
// and devices are never printed.
import { spawnSync } from "node:child_process";

const bin = process.env.HQ_TAILSCALE_BIN || "tailscale";
const port = Number(process.env.HQ_RELAY_PORT || "8787");

function fail(message: string): never {
  process.stderr.write(`${message}\n`);
  process.stdout.write(`FAIL: ${message}\n`);
  process.exit(1);
}

function run(args: string[]): string {
  const script = /\.(m?js|ts)$/.test(bin);
  const r = spawnSync(script ? process.execPath : bin, script ? [bin, ...args] : args, {
    encoding: "utf8",
    timeout: 15_000,
    windowsHide: true,
  });
  if (r.error) {
    if ((r.error as NodeJS.ErrnoException).code === "ENOENT") {
      fail("Tailscale is not installed (or HQ_TAILSCALE_BIN is wrong).");
    }
    fail("Tailscale could not be run.");
  }
  return r.stdout ?? "";
}

function parse(text: string, what: string): Record<string, unknown> {
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    fail(`Output of "${what}" not understood (not JSON). The Tailscale CLI may have changed.`);
  }
  if (typeof v !== "object" || v === null || Array.isArray(v)) {
    fail(`Output of "${what}" not understood (unexpected shape). The Tailscale CLI may have changed.`);
  }
  return v as Record<string, unknown>;
}

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

if (!Number.isInteger(port) || port < 1 || port > 65535) fail("HQ_RELAY_PORT is not a valid port.");

const status = parse(run(["status", "--json"]), "tailscale status");
if (typeof status.BackendState !== "string") {
  fail('Output of "tailscale status" not understood (BackendState missing).');
}
if (status.BackendState !== "Running") fail("Tailscale is not signed in or is stopped (not signed in).");

const NOT_UNDERSTOOD =
  'Output of "tailscale serve status" not understood (unexpected shape). The Tailscale CLI may have changed.';
const LOOPBACK = ["127.0.0.1", "localhost", "[::1]"];

// `null` means nothing is configured.
const serveText = run(["serve", "status", "--json"]);
const serve: Record<string, unknown> = serveText.trim() === "null" ? {} : parse(serveText, "tailscale serve status");

const TOP_KEYS = ["TCP", "Web", "AllowFunnel", "Foreground", "ETag"];
const FG_KEYS = ["TCP", "Web", "AllowFunnel", "ETag"];
for (const key of Object.keys(serve)) {
  if (key === "Services" && isObj(serve.Services) && Object.keys(serve.Services).length === 0) continue;
  if (!TOP_KEYS.includes(key)) fail(NOT_UNDERSTOOD);
}
if (serve.Foreground !== undefined && !isObj(serve.Foreground)) fail(NOT_UNDERSTOOD);

// The main config plus every foreground session (each is a full config of its own).
const configs: Record<string, unknown>[] = [serve];
for (const fg of Object.values((serve.Foreground as Record<string, unknown> | undefined) ?? {})) {
  if (!isObj(fg)) fail(NOT_UNDERSTOOD);
  for (const key of Object.keys(fg)) if (!FG_KEYS.includes(key)) fail(NOT_UNDERSTOOD);
  configs.push(fg);
}
for (const c of configs) {
  for (const key of ["Web", "AllowFunnel", "TCP"]) {
    if (c[key] !== undefined && !isObj(c[key])) fail(NOT_UNDERSTOOD);
  }
}

// Funnel first: nothing may pass while any port is public.
const openPorts: string[] = [];
for (const c of configs) {
  if (!isObj(c.AllowFunnel)) continue;
  for (const [hostPort, on] of Object.entries(c.AllowFunnel)) {
    if (on !== true && on !== false) fail(NOT_UNDERSTOOD);
    if (on === false) continue;
    const p = hostPort.slice(hostPort.lastIndexOf(":") + 1);
    openPorts.push(/^\d+$/.test(p) ? p : "unknown");
  }
}
if (openPorts.length > 0) {
  fail(
    `Funnel is active on port ${openPorts.join(", ")}: the relay is open to the internet. Run "tailscale funnel reset", then run this check again.`,
  );
}

function isRelayTarget(addr: string): boolean {
  const i = addr.lastIndexOf(":");
  return (
    i > 0 &&
    LOOPBACK.includes(addr.slice(0, i)) &&
    /^\d+$/.test(addr.slice(i + 1)) &&
    Number(addr.slice(i + 1)) === port
  );
}

// TCP entries: only HTTPS or a forward to the relay on loopback.
for (const c of configs) {
  if (!isObj(c.TCP)) continue;
  for (const entry of Object.values(c.TCP)) {
    if (!isObj(entry)) fail(NOT_UNDERSTOOD);
    const keys = Object.keys(entry);
    if (keys.length === 1 && keys[0] === "HTTPS" && entry.HTTPS === true) continue;
    if (keys.length === 1 && keys[0] === "TCPForward" && typeof entry.TCPForward === "string") {
      if (!isRelayTarget(entry.TCPForward))
        fail("Serve forwards a TCP port to something other than the relay on loopback.");
      continue;
    }
    fail(NOT_UNDERSTOOD);
  }
}

const web: Record<string, unknown> = {};
configs.forEach((c, i) => {
  if (isObj(c.Web)) for (const [k, v] of Object.entries(c.Web)) web[`${i}|${k}`] = v;
});
if (!isObj(serve.Web) || Object.keys(serve.Web).length === 0) {
  fail(`Serve is not configured. Run: tailscale serve --bg --https=443 http://127.0.0.1:${port}`);
}

let ok = false;
let problem = "";
// Shape checks on every entry first, whatever its port.
for (const site of Object.values(web)) {
  const handlers = isObj(site) && isObj(site.Handlers) ? site.Handlers : null;
  if (!handlers || Object.keys(site as object).length !== 1) fail(NOT_UNDERSTOOD);
  for (const h of Object.values(handlers)) {
    if (!isObj(h) || Object.keys(h).length !== 1 || !("Proxy" in h)) fail(NOT_UNDERSTOOD);
  }
}
// Only the relay on HTTPS port 443 is allowed.
for (const hostPort of Object.keys(web)) {
  if (!hostPort.endsWith(":443")) fail("Serve is not only on HTTPS port 443: only the relay on 443 is allowed.");
}
for (const site of Object.values(web)) {
  const handlers = (site as { Handlers: Record<string, unknown> }).Handlers;
  for (const h of Object.values(handlers) as Record<string, unknown>[]) {
    const proxy = isObj(h) && typeof h.Proxy === "string" ? h.Proxy : null;
    if (proxy === null) {
      problem = "Serve target is not a local web address.";
      continue;
    }
    let u: URL;
    try {
      u = new URL(proxy);
    } catch {
      fail('Output of "tailscale serve status" not understood (target is not an address).');
    }
    const loopback = u.hostname === "127.0.0.1" || u.hostname === "localhost" || u.hostname === "[::1]";
    if (!loopback) problem = "Serve target is not loopback (127.0.0.1).";
    else if (Number(u.port) !== port) problem = `Serve target is not on the relay port ${port}.`;
    else ok = true;
  }
}
if (!ok) fail(problem || "Serve target not found.");
if (
  Object.values(web).some(
    (s) =>
      isObj(s) &&
      isObj(s.Handlers) &&
      Object.values(s.Handlers).some((h) => {
        if (!isObj(h) || typeof h.Proxy !== "string") return true;
        try {
          const u = new URL(h.Proxy);
          return !(["127.0.0.1", "localhost", "[::1]"].includes(u.hostname) && Number(u.port) === port);
        } catch {
          return true;
        }
      }),
  )
) {
  fail("Serve has a target that is not the relay on loopback.");
}

process.stdout.write("serve on, funnel off\n");
