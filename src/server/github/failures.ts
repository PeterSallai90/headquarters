import type { GithubErrorCode, WriteErrorCode } from "../../shared/api.ts";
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
  "missing-scope": {
    code: "missing-scope",
    status: 503,
    message:
      "The GitHub CLI has no access to project boards. Run gh auth refresh -s project in a terminal, then try again.",
  },
  failed: { code: "failed", status: 502, message: "GitHub could not be read. Try again later." },
};

const LOGIN = /gh auth login|HTTP 401|Bad credentials|not logged in/i;
const RATE = /rate limit/i;
const NOT_FOUND = /Could not resolve to a Repository|HTTP 404|SAML/i;
const SCOPE = /INSUFFICIENT_SCOPES|not been granted the required scopes/i;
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
  if (graphqlTypes.includes("INSUFFICIENT_SCOPES") || SCOPE.test(err)) return FAILURES["missing-scope"];
  if (graphqlTypes.includes("NOT_FOUND") || NOT_FOUND.test(err)) return FAILURES["repo-not-found"];
  if (OFFLINE.test(err)) return FAILURES.offline;
  return FAILURES.failed;
}

// ---------- Writes (ADR 0006) ----------

export type WriteOnlyCode =
  | "forbidden"
  | "choice-gone"
  | "missing-labels"
  | "issues-disabled"
  | "in-progress"
  | "mismatch"
  | "unknown-outcome"
  | "log-failed"
  | "already-answered"
  | "not-answered"
  | "not-created";
export interface WriteFailure {
  code: WriteErrorCode;
  status: 400 | 409 | 500 | 502 | 503 | 504;
  message: string;
}

export const WRITE_FAILURES: Record<WriteOnlyCode, WriteFailure> = {
  forbidden: {
    code: "forbidden",
    status: 502,
    message: "This GitHub account may not create issues in this repository.",
  },
  "choice-gone": {
    code: "choice-gone",
    status: 409,
    message: "The chosen label or milestone no longer exists on GitHub. The lists were refreshed; choose again.",
  },
  "missing-labels": {
    code: "missing-labels",
    status: 409,
    message: "This repository has no type:… labels. Add them on GitHub first; Headquarters does not create labels.",
  },
  "issues-disabled": { code: "issues-disabled", status: 409, message: "Issues are turned off in this repository." },
  "in-progress": { code: "in-progress", status: 409, message: "This issue is already being sent." },
  mismatch: {
    code: "mismatch",
    status: 409,
    message: "This confirmation belongs to different content. Go back and review again.",
  },
  "unknown-outcome": {
    code: "unknown-outcome",
    status: 504,
    message:
      "GitHub did not confirm in time. The issue may have been created; Try again checks GitHub first and never creates it twice.",
  },
  "log-failed": {
    code: "log-failed",
    status: 500,
    message: "The local write log could not be written, so nothing was sent.",
  },
  "already-answered": {
    code: "already-answered",
    status: 400,
    message: "This decision is already answered or closed.",
  },
  "not-answered": {
    code: "not-answered",
    status: 409,
    message: "The answer was not found on GitHub, so the label was not removed.",
  },
  "not-created": {
    code: "not-created",
    status: 409,
    message: "The issue of this confirmation was not found on GitHub, so nothing was sent.",
  },
};

/** Wording for answering a decision; codes and statuses stay the same as for the other write. */
const ANSWER_MESSAGES: Partial<Record<WriteErrorCode, string>> = {
  failed: "GitHub did not post the answer. Try again later.",
  forbidden: "This GitHub account may not comment on or change labels in this repository.",
  "unknown-outcome":
    "GitHub did not confirm in time. The answer may have been posted; Try again checks GitHub first and never posts it twice.",
  "in-progress": "This answer is already being sent.",
  "choice-gone": "The issue or its label no longer exists on GitHub. Reload the decisions and check.",
};
export function answerFailure(f: WriteFailure): WriteFailure {
  const message = ANSWER_MESSAGES[f.code];
  return message === undefined ? f : { ...f, message };
}
/** A write that failed for a reason that proves nothing was written. */
export const WRITE_FAILED: WriteFailure = {
  code: "failed",
  status: 502,
  message: "GitHub did not create the issue. Try again later.",
};

export type WriteVerdict = { kind: "failed" | "unknown"; failure: WriteFailure };

/** GraphQL error types that prove GitHub refused the write. */
const DEFINITE_TYPES = new Set(["FORBIDDEN", "NOT_FOUND", "RATE_LIMITED", "VALIDATION", "UNPROCESSABLE"]);
const FORBIDDEN = /HTTP 403|Resource not accessible|FORBIDDEN/i;
const NOT_FOUND_WRITE = /HTTP 404|Could not resolve to a/i;
const BEFORE_CONNECT = /dial tcp|no such host|could not resolve host|connection refused|network is unreachable/i;

/**
 * Decides what a failed write means. "failed": nothing was written, so the confirmation can be tried again.
 * "unknown": it may have been written, so the next try must look on GitHub first.
 * graphqlTypes: the "type" of each GraphQL error ("" if it has none), or null when the answer holds no errors array.
 */
export function classifyWriteFailure(outcome: GhOutcome, graphqlTypes: readonly string[] | null): WriteVerdict {
  const failed = (failure: WriteFailure): WriteVerdict => ({ kind: "failed", failure });
  const unknown: WriteVerdict = { kind: "unknown", failure: WRITE_FAILURES["unknown-outcome"] };
  if (outcome.kind === "missing") return failed(FAILURES["gh-missing"]);
  if (outcome.kind === "spawn-failed") return failed(WRITE_FAILED);
  if (outcome.kind === "timeout" || outcome.kind === "too-large") return unknown;
  const err = outcome.stderr;
  const types = graphqlTypes ?? [];
  if (outcome.exitCode === 4 || LOGIN.test(err)) return failed(FAILURES["not-logged-in"]);
  if (types.includes("RATE_LIMITED") || RATE.test(err)) return failed(FAILURES["rate-limited"]);
  if (types.includes("INSUFFICIENT_SCOPES") || SCOPE.test(err)) return failed(FAILURES["missing-scope"]);
  if (types.includes("FORBIDDEN") || FORBIDDEN.test(err)) return failed(WRITE_FAILURES.forbidden);
  if (types.includes("NOT_FOUND") || NOT_FOUND_WRITE.test(err)) return failed(WRITE_FAILURES["choice-gone"]);
  // Errors without a type, or with a type we do not know (for example INTERNAL), may still have written the issue.
  if (graphqlTypes !== null && graphqlTypes.length > 0 && graphqlTypes.every((t) => DEFINITE_TYPES.has(t))) {
    return failed(WRITE_FAILED);
  }
  if (graphqlTypes !== null) return unknown;
  if (BEFORE_CONNECT.test(err)) return failed(FAILURES.offline);
  return unknown;
}

export type StepName = "board" | "status" | "priority" | "parent";
const STEP_MESSAGES: Record<StepName, string> = {
  board: "GitHub did not add the issue to the board. Retry missing steps tries again.",
  status: "GitHub did not set the status. Retry missing steps tries again.",
  priority: "GitHub did not set the priority. Retry missing steps tries again.",
  parent: "GitHub did not link the parent issue. Retry missing steps tries again.",
};
/** Wording for a step after the issue exists; codes stay the same as for the other writes. */
export function stepFailure(step: StepName, f: WriteFailure): { code: WriteErrorCode; message: string } {
  if (step === "parent") {
    if (f.code === "forbidden") {
      return { code: f.code, message: "This GitHub account may not change issues in this repository." };
    }
    if (f.code === "choice-gone") {
      return {
        code: f.code,
        message: "The parent issue is closed, deleted or no longer an epic, so it was not linked.",
      };
    }
    if (f.code === "mismatch") {
      return { code: f.code, message: "The issue already has another parent; Headquarters does not change it." };
    }
  }
  if (f.code === "forbidden") return { code: f.code, message: "This GitHub account may not change this board." };
  if (f.code === "missing-scope") return { code: f.code, message: f.message };
  if (f.code === "choice-gone") {
    return { code: f.code, message: "The board or its field no longer exists on GitHub. Reload the page and check." };
  }
  if (f.code === "failed" || f.code === "unknown-outcome") return { code: f.code, message: STEP_MESSAGES[step] };
  return { code: f.code, message: f.message };
}
