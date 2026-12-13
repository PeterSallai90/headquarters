// #47 / ADR 0011 rule 5c: which addresses a redirect that leaves the registered site may connect to.
import dns from "node:dns";
import net from "node:net";
import os from "node:os";

// One list for everything that is not a public address (IPv4 first, then IPv6).
const notPublic = new net.BlockList();
for (const [start, bits] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["224.0.0.0", 3], // multicast, reserved and broadcast: 224.0.0.0 and above (224/4 and 240/4)
] as const) {
  notPublic.addSubnet(start, bits, "ipv4");
}
for (const [start, bits] of [
  ["::", 96], // "::", "::1" and the old IPv4-compatible forms
  ["fc00::", 7],
  ["fe80::", 10],
  ["ff00::", 8],
] as const) {
  notPublic.addSubnet(start, bits, "ipv6");
}

/** The eight 16-bit groups of an IPv6 address, or null when the text is not one. */
function groups(ip: string): number[] | null {
  let text = ip.split("%")[0] ?? "";
  const dot = text.lastIndexOf(".");
  if (dot !== -1) {
    // An embedded IPv4 tail such as ::ffff:127.0.0.1 becomes two groups.
    const colon = text.lastIndexOf(":");
    const v4 = text
      .slice(colon + 1)
      .split(".")
      .map(Number);
    if (v4.length !== 4 || v4.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
    const hex = (hi: number, lo: number) => ((hi << 8) | lo).toString(16);
    text = `${text.slice(0, colon + 1)}${hex(v4[0] as number, v4[1] as number)}:${hex(v4[2] as number, v4[3] as number)}`;
  }
  const halves = text.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const missing = 8 - head.length - tail.length;
  if (halves.length === 1 ? missing !== 0 : missing < 1) return null;
  const all = [...head, ...Array<string>(halves.length === 2 ? missing : 0).fill("0"), ...tail];
  const nums = all.map((g) => (/^[0-9a-f]{1,4}$/i.test(g) ? Number.parseInt(g, 16) : Number.NaN));
  return nums.length === 8 && nums.every((n) => !Number.isNaN(n)) ? nums : null;
}

/** True only for an address that may be connected to after a redirect left the registered site. */
export function isPublicAddress(ip: string): boolean {
  const host = ip.startsWith("[") && ip.endsWith("]") ? ip.slice(1, -1) : ip;
  const family = net.isIP(host);
  if (family === 4) return !notPublic.check(host, "ipv4");
  if (family !== 6) return false;
  const g = groups(host);
  if (g === null) return false;
  const mapped = g.slice(0, 5).every((n) => n === 0) && g[5] === 0xffff; // ::ffff:a.b.c.d
  const nat64 = g[0] === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every((n) => n === 0); // 64:ff9b::a.b.c.d
  if (mapped || nat64) {
    const v4 = `${(g[6] as number) >> 8}.${(g[6] as number) & 255}.${(g[7] as number) >> 8}.${(g[7] as number) & 255}`;
    return !notPublic.check(v4, "ipv4");
  }
  return !notPublic.check(host, "ipv6");
}

const notPublicError = () => Object.assign(new Error("Address is not public"), { code: "HQ_NOT_PUBLIC" });

/**
 * A `lookup` function for http.request: every address the name resolves to must pass `isPublic`, so a
 * name cannot be re-pointed between the check and the connect. Answers in both shapes of net.LookupFunction.
 */
export function guardedLookup(
  isPublic: (ip: string) => boolean,
  base: net.LookupFunction = dns.lookup as net.LookupFunction,
): net.LookupFunction {
  return (hostname, options, callback) => {
    const wantsAll = options?.all === true;
    base(hostname, { ...options, all: true }, (err, found, family) => {
      if (err) return callback(err, [], 0);
      const list: dns.LookupAddress[] = Array.isArray(found)
        ? found
        : [{ address: found, family: family ?? net.isIP(found) }];
      if (list.length === 0) {
        return callback(Object.assign(new Error("No address"), { code: "ENOTFOUND" }), [], 0);
      }
      if (!list.every((a) => isPublic(a.address))) return callback(notPublicError(), [], 0);
      if (wantsAll) return callback(null, list);
      return callback(null, (list[0] as dns.LookupAddress).address, (list[0] as dns.LookupAddress).family);
    });
  };
}

/** True when the PC has a network address that is neither internal nor link-local. */
export function hasNetwork(): boolean {
  return Object.values(os.networkInterfaces()).some((list) =>
    (list ?? []).some((i) => !i.internal && !i.address.startsWith("169.254.") && !/^fe[89ab]/i.test(i.address)),
  );
}
