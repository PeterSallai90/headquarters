// #48, ADR 0012 rule 11: the first local web address in one line of command output.
const LOCAL = /http:\/\/(localhost|127\.0\.0\.1):(\d{1,5})(?=[/\s]|$)/gi;

/** `http://localhost:<port>/` or `http://127.0.0.1:<port>/` (path dropped), else null. Any other host is ignored. */
export function findLocalAddress(line: string): string | null {
  for (const m of line.matchAll(LOCAL)) {
    const port = Number(m[2]);
    if (port >= 1 && port <= 65535) return `http://${(m[1] ?? "").toLowerCase()}:${port}/`;
  }
  return null;
}
