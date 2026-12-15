// #48, ADR 0012 rule 11: the one request Headquarters sends to a command's local address. It reaches
// http://localhost or http://127.0.0.1 only, follows no redirect and discards the body.

function isLoopbackOrigin(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  return (
    url.protocol === "http:" &&
    (url.hostname === "localhost" || url.hostname === "127.0.0.1") &&
    url.port !== "" &&
    url.username === "" &&
    url.password === ""
  );
}

/** True when the address answers with any HTTP status. Never throws; a non-local address is never requested. */
export async function probeLocal(url: string): Promise<boolean> {
  if (!isLoopbackOrigin(url)) return false;
  try {
    const res = await fetch(url, {
      method: "GET",
      redirect: "manual",
      signal: AbortSignal.timeout(2000),
      headers: { "User-Agent": "Headquarters" },
    });
    await res.body?.cancel().catch(() => {});
    return true;
  } catch {
    return false;
  }
}
