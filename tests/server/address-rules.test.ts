// #47 / ADR 0011 rule 5c: which addresses count as public. Run: node --test tests/server/address-rules.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { guardedLookup, hasNetwork, isPublicAddress } from "../../src/server/run/address-rules.ts";

test("AC7 IPv4 ranges of the rule are not public, including their boundaries", () => {
  const notPublic = [
    "0.0.0.0",
    "0.255.255.255",
    "10.0.0.1",
    "10.255.255.255",
    "100.64.0.1",
    "100.127.255.255",
    "127.0.0.1",
    "127.255.255.255",
    "169.254.0.1",
    "169.254.169.254",
    "172.16.0.1",
    "172.31.255.255",
    "192.0.0.1",
    "192.168.0.1",
    "192.168.255.255",
    "198.18.0.1",
    "198.19.255.255",
    "224.0.0.1",
    "239.255.255.255",
    "255.255.255.255",
  ];
  for (const ip of notPublic) assert.equal(isPublicAddress(ip), false, ip);
});

test("AC7 addresses just outside the listed ranges are public", () => {
  for (const ip of [
    "1.1.1.1",
    "8.8.8.8",
    "9.255.255.255",
    "11.0.0.0",
    "100.63.255.255",
    "100.128.0.0",
    "126.255.255.255",
    "128.0.0.1",
    "169.253.255.255",
    "169.255.0.0",
    "172.15.255.255",
    "172.32.0.0",
    "192.0.1.1",
    "192.167.255.255",
    "192.169.0.0",
    "198.17.255.255",
    "198.20.0.0",
    "223.255.255.255",
    "93.184.216.34",
  ]) {
    assert.equal(isPublicAddress(ip), true, ip);
  }
});

test("AC7 IPv6 ranges of the rule are not public", () => {
  for (const ip of ["::", "::1", "fc00::1", "fd12:3456::1", "fe80::1", "febf::1", "ff02::1", "ff00::"]) {
    assert.equal(isPublicAddress(ip), false, ip);
  }
});

test("AC7 IPv4-mapped IPv6 forms follow the IPv4 list", () => {
  assert.equal(isPublicAddress("::ffff:127.0.0.1"), false);
  assert.equal(isPublicAddress("::ffff:10.0.0.1"), false);
  assert.equal(isPublicAddress("::ffff:192.168.1.1"), false);
  assert.equal(isPublicAddress("::ffff:8.8.8.8"), true);
});

test("AC7 public IPv6 addresses are public", () => {
  assert.equal(isPublicAddress("2606:4700:4700::1111"), true);
  assert.equal(isPublicAddress("2001:4860:4860::8888"), true);
});

type Cb = (err: NodeJS.ErrnoException | null, a?: unknown, f?: number) => void;
const call = (lookup: unknown, host: string, options: object) =>
  new Promise<{ err: NodeJS.ErrnoException | null; a?: unknown; f?: number }>((resolve) => {
    (lookup as (h: string, o: object, cb: Cb) => void)(host, options, (err, a, f) => resolve({ err, a, f }));
  });

test("AC7 guardedLookup answers the array shape when options.all is true", async () => {
  const r = await call(
    guardedLookup(() => true),
    "127.0.0.1",
    { all: true },
  );
  assert.equal(r.err, null);
  assert.deepEqual(r.a, [{ address: "127.0.0.1", family: 4 }]);
});

test("AC7 guardedLookup answers address and family when options.all is not set", async () => {
  const r = await call(
    guardedLookup(() => true),
    "127.0.0.1",
    {},
  );
  assert.equal(r.err, null);
  assert.equal(r.a, "127.0.0.1");
  assert.equal(r.f, 4);
});

test("AC7 guardedLookup refuses with HQ_NOT_PUBLIC when any resolved address is not public, in both shapes", async () => {
  for (const options of [{ all: true }, {}]) {
    const r = await call(
      guardedLookup(() => false),
      "127.0.0.1",
      options,
    );
    assert.equal(r.err?.code, "HQ_NOT_PUBLIC");
  }
  const r = await call(guardedLookup(isPublicAddress), "127.0.0.1", { all: true });
  assert.equal(r.err?.code, "HQ_NOT_PUBLIC");
});

test("AC8 hasNetwork returns a boolean", () => {
  assert.equal(typeof hasNetwork(), "boolean");
});
