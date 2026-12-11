import type { GithubErrorCode } from "../../shared/api.ts";
import type { GhOutcome } from "./gh.ts";

export interface GithubFailure {
  code: GithubErrorCode;
  status: 502 | 503 | 504;
  message: string;
}

export const FAILURES: Record<GithubErrorCode, GithubFailure> = {
  "gh-missing": {
    code: "gh-missing",
    status: 503,
    message: "The GitHub CLI (gh) is not installed. Install it from https://cli.github.com, then try again.",
  },
  "not-logged-in": {
    code: "not-logged-in",
    status: 503,
    message: "The GitHub CLI is not logged in. Run gh auth login in a terminal, then try again.",
  },
  offline: {
    code: "offline",
    status: 504,
    message:
      "GitHub could not be reached (offline, or no answer within 30 seconds). Check the connection, then try again.",
  },
  "repo-not-found": {
    code: "repo-not-found",
    status: 502,
    message: "The repository was not found on GitHub, or this GitHub account has no access to it.",
  },
  "rate-limited": {
    code: "rate-limited",
    status: 503,
    message: "GitHub's rate limit was reached. Wait a few minutes, then try again.",
  },
  "bad-output": {
    code: "bad-output",
    status: 502,
    message: "GitHub's answer could not be read (unexpected or too large).",
  },
  failed: { code: "failed", status: 502, message: "GitHub could not be read. Try again later." },
};

const LOGIN = /gh auth login|HTTP 401|Bad credentials|not logged in/i;
const RATE = /rate limit/i;
const NOT_FOUND = /Could not resolve to a Repository|HTTP 404|SAML/i;
const OFFLINE =
  /error connecting to|dial tcp|no such host|could not resolve host|connection (refused|reset)|i\/o timeout|TLS handshake|network is unreachable/i;

/** First match wins (ADR 0005). graphqlTypes: the "type" of each GraphQL error, if any. */
export function classifyFailure(outcome: GhOutcome, graphqlTypes: readonly string[] = []): GithubFailure {
  if (outcome.kind === "missing") return FAILURES["gh-missing"];
  if (outcome.kind === "too-large") return FAILURES["bad-output"];
  if (outcome.kind === "timeout") return FAILURES.offline;
  if (outcome.kind === "spawn-failed") return FAILURES.failed;
  const err = outcome.stderr;
  if (outcome.exitCode === 4 || LOGIN.test(err)) return FAILURES["not-logged-in"];
  if (graphqlTypes.includes("RATE_LIMITED") || RATE.test(err)) return FAILURES["rate-limited"];
  if (graphqlTypes.includes("NOT_FOUND") || NOT_FOUND.test(err)) return FAILURES["repo-not-found"];
  if (OFFLINE.test(err)) return FAILURES.offline;
  return FAILURES.failed;
}
