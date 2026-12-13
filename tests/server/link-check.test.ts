// #47: checkLink against local fake servers (ADR 0011). Run: node --test tests/server/link-check.test.ts
import assert from "node:assert/strict";
import net from "node:net";
import { after, test } from "node:test";
import { checkLink } from "../../src/server/run/link-check.ts";
import { fakeSite, redirect, type Site } from "../helpers/fake-site.ts";
import { getFreePort } from "../helpers/net.ts";

const sites: Site[] = [];
const site = async (h: Parameters<typeof fakeSite>[0]) => {
  const s = await fakeSite(h);
  sites.push(s);
  return s;
};
after(async () => {
  await Promise.all(sites.map((s) => s.close()));
});
const ok = (_q: unknown, res: import("node:http").ServerResponse) => {
  res.writeHead(200, { "content-type": "text/plain" });
  res.end("hello");
};
const status = (code: number) => (_q: unknown, res: import("node:http").ServerResponse) => {
  res.writeHead(code);
  res.end();
};
const failed = (reason: string, st: number | null = null) => ({ state: "failed", reason, status: st });
const online = { hasNetwork: () => true };

test("AC6 a 200 answer gives answers, with one GET and exactly host, user-agent, accept, connection headers", async () => {
  const s = await site(ok);
  assert.deepEqual(await checkLink(`${s.origin}/play/`, online), { state: "answers" });
  assert.equal(s.seen.length, 1);
  assert.equal(s.seen[0].method, "GET");
  assert.equal(s.seen[0].url, "/play/");
  assert.deepEqual([...s.seen[0].rawHeaderNames].sort(), ["accept", "connection", "host", "user-agent"]);
  assert.equal(s.seen[0].headers["user-agent"], "Headquarters-link-check");
  assert.equal(s.seen[0].headers.accept, "*/*");
  assert.equal(s.seen[0].headers.connection, "close");
});

test("AC6 404 and 500 give http-error with the status", async () => {
  const a = await site(status(404));
  const b = await site(status(500));
  assert.deepEqual(await checkLink(a.origin, online), failed("http-error", 404));
  assert.deepEqual(await checkLink(b.origin, online), failed("http-error", 500));
});

test("AC6 a server that never sends headers gives timeout and the socket is closed", async () => {
  let closed: () => void = () => {};
  const wasClosed = new Promise<void>((r) => {
    closed = r;
  });
  const s = await site((req) => {
    req.socket.on("close", closed);
  });
  const t0 = Date.now();
  assert.deepEqual(await checkLink(s.origin, { ...online, timeoutMs: 200 }), failed("timeout"));
  assert.ok(Date.now() - t0 < 3000);
  await wasClosed;
});

test("AC6 headers sent but body never ended still gives answers (body is not read)", async () => {
  const s = await site((_q, res) => {
    res.writeHead(200);
    res.flushHeaders();
    res.write("partial");
  });
  assert.deepEqual(await checkLink(s.origin, { ...online, timeoutMs: 2000 }), { state: "answers" });
});

test("AC6 a very large body is not read and does not slow the answer", async () => {
  const s = await site((_q, res) => {
    res.writeHead(200);
    res.write("x".repeat(1_000_000));
    // never ends
  });
  assert.deepEqual(await checkLink(s.origin, { ...online, timeoutMs: 2000 }), { state: "answers" });
});

test("AC7 a redirect to file: gives redirect-scheme; javascript: too", async () => {
  const a = await site(redirect("file:///etc/passwd"));
  const b = await site(redirect("javascript:alert(1)"));
  assert.deepEqual(await checkLink(a.origin, online), failed("redirect-scheme"));
  assert.deepEqual(await checkLink(b.origin, online), failed("redirect-scheme"));
});

test("AC7 a redirect loop A to B to A gives redirect-loop", async () => {
  const s = await site((req, res) => {
    res.writeHead(302, { Location: req.url === "/a" ? "/b" : "/a" });
    res.end();
  });
  assert.deepEqual(await checkLink(`${s.origin}/a`, online), failed("redirect-loop"));
  const self = await site(redirect("/same"));
  assert.deepEqual(await checkLink(`${self.origin}/same`, online), failed("redirect-loop"));
});

test("AC7 four redirects give too-many-redirects, three then 200 give answers", async () => {
  const chain = (n: number) =>
    site((req, res) => {
      const i = Number(/^\/r(\d+)$/.exec(req.url ?? "")?.[1] ?? 0);
      if (i < n) {
        res.writeHead(301, { Location: `/r${i + 1}` });
        res.end();
      } else {
        res.writeHead(200);
        res.end();
      }
    });
  const four = await chain(4);
  assert.deepEqual(await checkLink(`${four.origin}/r0`, online), failed("too-many-redirects"));
  const three = await chain(3);
  assert.deepEqual(await checkLink(`${three.origin}/r0`, online), { state: "answers" });
});

test("AC7 every redirect status 301, 302, 303, 307, 308 is followed", async () => {
  for (const code of [301, 302, 303, 307, 308]) {
    const s = await site((req, res) => {
      if (req.url === "/go") {
        res.writeHead(code, { Location: "/there" });
      } else res.writeHead(200);
      res.end();
    });
    assert.deepEqual(await checkLink(`${s.origin}/go`, online), { state: "answers" }, String(code));
    assert.equal(s.seen[1]?.method, "GET");
  }
});

test("AC7 a redirect without Location, or with an invalid one, gives bad-redirect", async () => {
  const none = await site(status(302));
  assert.deepEqual(await checkLink(none.origin, online), failed("bad-redirect"));
  const bad = await site(redirect("http://"));
  assert.deepEqual(await checkLink(bad.origin, online), failed("bad-redirect"));
});

test("Q1b a redirect to another origin on loopback gives redirect-local and the target gets no request", async () => {
  const b = await site(ok);
  const a = await site(redirect(`${b.origin}/x`));
  assert.deepEqual(await checkLink(a.origin, online), failed("redirect-local"));
  assert.equal(b.seen.length, 0);
});

test("Q1b a redirect to a host name that resolves to loopback gives redirect-local", async () => {
  const a = await site((_q, res) => {
    res.writeHead(302, { Location: `http://other.test:${a.port}/` });
    res.end();
  });
  const lookup = ((_h: string, o: { all?: boolean }, cb: (...x: unknown[]) => void) =>
    o?.all ? cb(null, [{ address: "127.0.0.1", family: 4 }]) : cb(null, "127.0.0.1", 4)) as never;
  assert.deepEqual(await checkLink(a.origin, { ...online, lookup }), failed("redirect-local"));
  assert.equal(a.seen.length, 1, "the second hop sent no request");
});

test("Q1b a redirect to an IP literal that is not public (v4, bracketed v6, mapped) gives redirect-local", async () => {
  for (const target of [
    "http://10.0.0.1/",
    "http://192.168.1.1:8080/",
    "http://[::1]/",
    "http://[::ffff:127.0.0.1]:9/",
    "http://169.254.169.254/",
  ]) {
    const a = await site(redirect(target));
    assert.deepEqual(await checkLink(a.origin, online), failed("redirect-local"), target);
  }
});

test("Q1b a same-origin redirect on 127.0.0.1 is followed", async () => {
  const s = await site((req, res) => {
    if (req.url === "/") {
      res.writeHead(302, { Location: "/next" });
    } else res.writeHead(200);
    res.end();
  });
  assert.deepEqual(await checkLink(s.origin, online), { state: "answers" });
  assert.equal(s.seen.length, 2);
});

test("Q1b with isPublic treating 127.0.0.1 as public a cross-origin hop is followed", async () => {
  const b = await site(ok);
  const a = await site(redirect(`${b.origin}/x`));
  assert.deepEqual(await checkLink(a.origin, { ...online, isPublic: () => true }), { state: "answers" });
  assert.equal(b.seen.length, 1);
});

test("AC8 a closed port gives offline without network and refused with network", async () => {
  const port = await getFreePort();
  assert.deepEqual(await checkLink(`http://127.0.0.1:${port}/`, { hasNetwork: () => false }), failed("offline"));
  assert.deepEqual(await checkLink(`http://127.0.0.1:${port}/`, { hasNetwork: () => true }), failed("refused"));
});

test("AC8 a failing lookup gives offline without network and host-not-found with network", async () => {
  const lookup = ((_h: string, _o: unknown, cb: (e: Error) => void) =>
    cb(Object.assign(new Error("nope"), { code: "ENOTFOUND" }))) as never;
  assert.deepEqual(await checkLink("http://nohost.test:81/", { lookup, hasNetwork: () => false }), failed("offline"));
  assert.deepEqual(
    await checkLink("http://nohost.test:81/", { lookup, hasNetwork: () => true }),
    failed("host-not-found"),
  );
});

test("AC8 checkLink never rejects, even for an address that cannot be parsed", async () => {
  const r = await checkLink("not a url", online);
  assert.equal(r.state, "failed");
});

test("AC8 a connection that is closed without an answer gives network", async () => {
  const srv = net.createServer((sock) => sock.destroy());
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  const port = (srv.address() as net.AddressInfo).port;
  try {
    assert.deepEqual(await checkLink(`http://127.0.0.1:${port}/`, online), failed("network"));
  } finally {
    srv.close();
  }
});

test("AC12 user name, password and fragment are never sent; the query is; no cookie, authorization or referer", async () => {
  const s = await site(ok);
  await checkLink(`http://user:secret@127.0.0.1:${s.port}/p?token=abc#frag`, online);
  assert.equal(s.seen.length, 1);
  assert.equal(s.seen[0].url, "/p?token=abc");
  for (const h of ["authorization", "cookie", "referer", "proxy-authorization", "origin"]) {
    assert.equal(s.seen[0].headers[h], undefined, h);
  }
  assert.equal(s.seen[0].headers["user-agent"], "Headquarters-link-check");
});
