// Request rules of the write routes (ADR 0006 rule 4) and the parser of the new-issue body.
import type { MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { AnswerRequest, NewIssueRequest } from "../../shared/api.ts";
import { answerProblem, bodyProblem, isNeverSet, isOtherLabel, titleProblem } from "../../shared/issue-rules.ts";

export const MAX_BODY_BYTES = 512 * 1024;
const JSON_TYPE = /^application\/json\s*(;.*)?$/i;
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const KEYS = ["body", "confirmationId", "labels", "lane", "milestone", "title", "type"];
const MAX_LABELS = 100;
// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are exactly what is refused
const CONTROL = /[\u0000-\u001f\u007f]/;

/**
 * On top of the Host and Origin guard: a write needs an Origin (the guard already checked it is this page),
 * a JSON content type and a body of at most 512 KiB.
 */
export function writeRoute(): [MiddlewareHandler, MiddlewareHandler, MiddlewareHandler] {
  const origin: MiddlewareHandler = async (c, next) => {
    if (!c.req.header("origin")) return c.text("Forbidden", 403);
    await next();
  };
  const jsonOnly: MiddlewareHandler = async (c, next) => {
    if (!JSON_TYPE.test(c.req.header("content-type") ?? "")) return c.text("Unsupported media type", 415);
    await next();
  };
  const limit = bodyLimit({ maxSize: MAX_BODY_BYTES, onError: (c) => c.text("Payload too large", 413) });
  return [origin, jsonOnly, limit];
}

export type ParsedRequest = { ok: true; value: NewIssueRequest } | { ok: false; message: string };
const invalid = (message: string): ParsedRequest => ({ ok: false, message });

/** Exact keys, types and limits. The message names the rule and never echoes the input. */
export function parseNewIssueRequest(json: unknown): ParsedRequest {
  if (typeof json !== "object" || json === null || Array.isArray(json)) return invalid("The request is not valid.");
  const o = json as Record<string, unknown>;
  const keys = Object.keys(o).sort();
  if (keys.length !== KEYS.length || keys.some((k, i) => k !== KEYS[i])) return invalid("The request is not valid.");
  const { confirmationId, title, body, type, lane, milestone, labels } = o;
  if (typeof confirmationId !== "string" || !UUID_V4.test(confirmationId)) return invalid("The request is not valid.");
  if (typeof title !== "string") return invalid("The request is not valid.");
  const tp = titleProblem(title);
  if (tp) return invalid(tp);
  if (typeof body !== "string") return invalid("The request is not valid.");
  const bp = bodyProblem(body);
  if (bp) return invalid(bp);
  if (typeof type !== "string" || typeof lane !== "string") return invalid("The request is not valid.");
  if (isNeverSet(type) || isNeverSet(lane)) return invalid("This label cannot be set here.");
  if (!Array.isArray(labels) || labels.length > MAX_LABELS) return invalid("The request is not valid.");
  for (const l of labels) {
    if (typeof l !== "string" || l === "" || l.length > 50 || CONTROL.test(l))
      return invalid("The request is not valid.");
    if (isNeverSet(l)) return invalid("This label cannot be set here.");
    if (!isOtherLabel(l)) return invalid("The request is not valid.");
  }
  if (!type.startsWith("type:") || (lane !== "" && !lane.startsWith("lane:")))
    return invalid("The request is not valid.");
  if (type.length > 50 || lane.length > 50) return invalid("The request is not valid.");
  if (milestone !== null && (typeof milestone !== "number" || !Number.isInteger(milestone) || milestone < 1)) {
    return invalid("The request is not valid.");
  }
  // Sorted and without duplicates, so the same set is the same content whatever the order.
  const names = [...new Set(labels as string[])].sort();
  return { ok: true, value: { confirmationId, title, body, type, lane, labels: names, milestone } };
}

export type ParsedAnswer = { ok: true; value: AnswerRequest } | { ok: false; message: string };

/** Exactly confirmationId, step and text. Any other key is refused, so no label, action or repo can be named. */
export function parseAnswerRequest(json: unknown): ParsedAnswer {
  const invalid = (message: string): ParsedAnswer => ({ ok: false, message });
  if (typeof json !== "object" || json === null || Array.isArray(json)) return invalid("The request is not valid.");
  const o = json as Record<string, unknown>;
  const keys = Object.keys(o).sort();
  const want = ["confirmationId", "step", "text"];
  if (keys.length !== want.length || keys.some((k, i) => k !== want[i])) return invalid("The request is not valid.");
  const { confirmationId, step, text } = o;
  if (typeof confirmationId !== "string" || !UUID_V4.test(confirmationId)) return invalid("The request is not valid.");
  if (step !== "answer" && step !== "label") return invalid("The request is not valid.");
  if (typeof text !== "string") return invalid("The request is not valid.");
  const problem = answerProblem(text);
  if (problem) return invalid(problem);
  return { ok: true, value: { confirmationId, step, text } };
}
