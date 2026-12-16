// #48: the plain sentences of the Run area. Shared by the page and the tests; no I/O.
import type { RunStatus } from "./api.ts";

/** The words of a command joined by spaces; a word with a space or a quote is shown in double quotes. */
export function commandText(words: string[]): string {
  return words
    .map((w) => (w === "" || /[\s"']/.test(w) ? `"${w.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"` : w))
    .join(" ");
}

/** The state in one sentence, including why a command ended. */
export function stateText(s: Pick<RunStatus, "state" | "failure" | "exit">): string {
  switch (s.state) {
    case "starting":
      return "Starting";
    case "running":
      return "Running";
    case "stopping":
      return "Stopping";
    case "failed":
      return `Failed to start: ${s.failure?.message ?? "The command could not be started."}`;
    case "stopped": {
      const e = s.exit;
      if (e === null || e.byStop) return "Stopped";
      if (e.code === 0) return "Stopped: exited with code 0";
      if (e.code !== null) return `Stopped/failed: exited with code ${e.code}`;
      if (e.signal !== null) return `Stopped/failed: ended by signal ${e.signal}`;
      return "Stopped/failed: ended unexpectedly";
    }
  }
}

/** The local address of a running command as a link target: http on localhost or 127.0.0.1 with a port, else null. */
export function localAddress(value: unknown): string | null {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
    if (url.protocol !== "http:" || !local || url.port === "" || url.username !== "" || url.password !== "")
      return null;
    return url.href;
  } catch {
    return null;
  }
}
