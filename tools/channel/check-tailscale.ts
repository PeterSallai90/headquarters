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

const serve = parse(run(["serve", "status", "--json"]), "tailscale serve status");
const web = serve.Web;
const funnel = serve.AllowFunnel;
for (const key of ["Web", "AllowFunnel", "TCP"]) {
  if (serve[key] !== undefined && !isObj(serve[key])) {
    fail('Output of "tailscale serve status" not understood (unexpected shape).');
  }
}

// Funnel first: nothing may pass while any port is public.
if (isObj(funnel)) {
  const open = Object.entries(funnel).filter(([, on]) => on === true);
  if (open.length > 0) {
    const ports = open.map(([hostPort]) => hostPort.slice(hostPort.lastIndexOf(":") + 1)).join(", ");
    fail(
      `Funnel is active on port ${ports}: the relay is open to the internet. Run "tailscale funnel reset", then run this check again.`,
    );
  }
}

if (!isObj(web) || Object.keys(web).length === 0) {
  fail(`Serve is not configured. Run: tailscale serve --bg --https=443 http://127.0.0.1:${port}`);
}

let ok = false;
let problem = "";
for (const [hostPort, site] of Object.entries(web)) {
  if (!hostPort.endsWith(":443")) {
    problem = "Serve is not on HTTPS port 443.";
    continue;
  }
  const handlers = isObj(site) && isObj(site.Handlers) ? site.Handlers : null;
  if (!handlers) fail('Output of "tailscale serve status" not understood (Handlers missing).');
  for (const h of Object.values(handlers)) {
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
