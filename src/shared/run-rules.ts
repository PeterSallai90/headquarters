// #47 / ADR 0011: pure rules of the Run link. Shared by the page and the server so there is one scheme rule.
import type { LinkCheck, LinkFailure } from "./api.ts";

/** The normalised address when it is an http or https address, else null. Any other scheme is refused. */
export function webAddress(value: unknown): string | null {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:" ? url.href : null;
  } catch {
    return null;
  }
}

/** The text unchanged up to `max` characters, else the first `max - 1` characters and an ellipsis. */
export function shortAddress(text: string, max = 120): string {
  const chars = [...text];
  return chars.length <= max ? text : `${chars.slice(0, max - 1).join("")}…`;
}

const NOTE = " It may still work in your browser.";

function httpDetail(status: number | null): string {
  if (status === 404 || status === 410) return "page not found, 404";
  if (status !== null && status >= 500) return `server error ${status}`;
  return status === null ? "error" : `error ${status}`;
}

const DETAIL: Record<Exclude<LinkFailure, "offline" | "http-error">, string> = {
  timeout: "timed out",
  "host-not-found": "address not found",
  refused: "connection refused",
  certificate: "certificate problem",
  network: "network error",
  "redirect-scheme": "it redirects to an address that is not a web page",
  "redirect-loop": "it redirects in a loop",
  "too-many-redirects": "more than 3 redirects",
  "redirect-local": "it redirects to an address on this PC or the local network",
  "bad-redirect": "invalid redirect",
};

/** The plain sentence for the link status. */
export function linkStatusText(check: LinkCheck): string {
  if (check.state === "answers") return "Link answers";
  if (check.reason === "offline") {
    return "The link did not answer because this PC has no network connection. It may still work later.";
  }
  const detail = check.reason === "http-error" ? httpDetail(check.status) : DETAIL[check.reason];
  return `The link did not answer (${detail}).${NOTE}`;
}

const FAILURES: readonly string[] = [
  "offline",
  "timeout",
  "host-not-found",
  "refused",
  "certificate",
  "network",
  "http-error",
  "redirect-scheme",
  "redirect-loop",
  "too-many-redirects",
  "redirect-local",
  "bad-redirect",
] satisfies LinkFailure[];

/** True when an answer of the link-check route has the expected shape. */
export function isLinkCheck(value: unknown): value is LinkCheck {
  if (typeof value !== "object" || value === null) return false;
  const v = value as { state?: unknown; reason?: unknown; status?: unknown };
  if (v.state === "answers") return true;
  return (
    v.state === "failed" &&
    typeof v.reason === "string" &&
    FAILURES.includes(v.reason) &&
    (v.status === null || typeof v.status === "number")
  );
}
