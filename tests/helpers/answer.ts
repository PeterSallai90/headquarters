// #43: scripted fake gh for the answer-a-decision route. No process, no network.
import { randomUUID } from "node:crypto";
import { done, type GhCall, type GhOutcome, type ScriptedGh, scriptedGh } from "./gh.ts";
import { H, make, ORIGIN, REPO } from "./write-app.ts";

export type Kind = "add" | "remove" | "lookup" | "read";
export function queryOf(c: GhCall): string {
  if (c.input !== undefined) {
    try {
      return String((JSON.parse(c.input) as { query?: unknown }).query ?? "");
    } catch {
      return "";
    }
  }
  return c.args.find((a) => a.startsWith("query="))?.slice(6) ?? "";
}
export function kindOf(c: GhCall): Kind {
  const q = queryOf(c);
  if (q.includes("addComment")) return "add";
  if (q.includes("removeLabelsFromLabelable")) return "remove";
  if (q.includes("viewer")) return "lookup";
  return "read";
}
export const vars = (c: GhCall) => (JSON.parse(String(c.input)) as { variables: Record<string, unknown> }).variables;

export const ND = { id: "LA_nd", name: "needs:decision" };
export function issueJson(over: { state?: string; labels?: { id: string; name: string }[]; none?: boolean } = {}) {
  return JSON.stringify({
    data: {
      repository: {
        issue: over.none
          ? null
          : {
              id: "I_issue12",
              number: 12,
              title: "Pick a colour",
              state: over.state ?? "OPEN",
              labels: {
                nodes: over.labels ?? [
                  ND,
                  { id: "LA_ow", name: "owner-approved" },
                  { id: "LA_f", name: "type:feature" },
                ],
              },
            },
      },
    },
  });
}
export const COMMENT_URL = `https://github.com/${REPO}/issues/12#issuecomment-777`;
export const addedJson = (url = COMMENT_URL) =>
  JSON.stringify({ data: { addComment: { commentEdge: { node: { url } } } } });
export const removedJson = () => JSON.stringify({ data: { removeLabelsFromLabelable: { clientMutationId: null } } });
export function lookupComments(bodies: { body: string; login?: string; createdAt?: string }[], login = "owner-login") {
  return JSON.stringify({
    data: {
      viewer: { login },
      repository: {
        issue: {
          comments: {
            nodes: bodies.map((b, i) => ({
              author: { login: b.login ?? login },
              body: b.body,
              createdAt: b.createdAt ?? new Date().toISOString(),
              url: `https://github.com/${REPO}/issues/12#issuecomment-${900 + i}`,
            })),
          },
        },
      },
    },
  });
}

type Hook = (c: GhCall) => GhOutcome | Promise<GhOutcome>;
export function answerGh(hooks: { read?: Hook; add?: Hook; remove?: Hook; lookup?: Hook } = {}): ScriptedGh {
  return scriptedGh((c) => {
    switch (kindOf(c)) {
      case "add":
        return (hooks.add ?? (() => done(addedJson())))(c);
      case "remove":
        return (hooks.remove ?? (() => done(removedJson())))(c);
      case "lookup":
        return (hooks.lookup ?? (() => done(lookupComments([]))))(c);
      default:
        return (hooks.read ?? (() => done(issueJson())))(c);
    }
  });
}
export const count = (gh: ScriptedGh, k: Kind) => gh.log.filter((c) => kindOf(c) === k).length;

export const ANSWER_PATH = "/api/projects/story/decisions/12/answer";
export const REVIEW_PATH = "/api/projects/story/decisions/12";
export const req = (over: Record<string, unknown> = {}) => ({
  confirmationId: randomUUID(),
  step: "answer",
  text: "Option B\n\nGo with B, but keep A's naming.",
  ...over,
});
export function makeAnswer(gh: ScriptedGh, opts: Parameters<typeof make>[1] = {}) {
  return make(gh, opts);
}
type App = ReturnType<typeof make>["app"];
export const send = (app: App, body: unknown, headers: Record<string, string> = {}, p = ANSWER_PATH) =>
  app.request(p, {
    method: "POST",
    headers: { ...H, Origin: ORIGIN, "Content-Type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
export const review = (app: App, p = REVIEW_PATH) => app.request(p, { headers: H });
