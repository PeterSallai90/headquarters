// Rules for a new issue, used by the page and by the server (import only, no side effects).
// Lengths count string.length (UTF-16 units), the same unit as the browser's own limits, and are
// never looser than GitHub's (title 256, description 65,536).

export const TITLE_MAX = 256;
export const BODY_MAX = 60_000;
/** Labels that carry a meaning for the teams. They can never be set from the new-issue form. */
export const FORBIDDEN_LABELS: readonly string[] = ["needs:decision", "owner-approved"];

/** Labels no form may ever set or offer (needs:owner is the owner's own signal), compared without case. */
export const NEVER_SET_LABELS: readonly string[] = [...FORBIDDEN_LABELS, "needs:owner"];
export const isNeverSet = (name: string): boolean => NEVER_SET_LABELS.includes(name.toLowerCase());
/** True for a label the "Other labels" list may offer: not type:*, not lane:*, not a never-set label. */
export const isOtherLabel = (name: string): boolean =>
  !name.startsWith("type:") && !name.startsWith("lane:") && !isNeverSet(name);

const hasControl = (s: string): boolean => [...s].some((ch) => ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127);

/** The plain-words problem with a title, or null when it is fine. Trimming is used only for the empty check. */
export function titleProblem(title: string): string | null {
  if (title.trim() === "") return "Enter a title.";
  if (title.length > TITLE_MAX) return `The title is longer than ${TITLE_MAX} characters.`;
  if (hasControl(title)) return "The title cannot contain line breaks or other control characters.";
  return null;
}

/** The plain-words problem with a description, or null when it is fine. An empty description is allowed. */
export function bodyProblem(body: string): string | null {
  if (body.length > BODY_MAX) return `The description is longer than ${BODY_MAX.toLocaleString("en-US")} characters.`;
  if (body.includes("\u0000")) return "The description cannot contain the NUL character.";
  return null;
}

export const ANSWER_MAX = 60_000;

/** The plain-words problem with an answer to a decision, or null when it is fine. The text is never trimmed or cut. */
export function answerProblem(text: string): string | null {
  if (text.trim() === "") return "Enter an answer.";
  if (text.length > ANSWER_MAX) return `The answer is longer than ${ANSWER_MAX.toLocaleString("en-US")} characters.`;
  if (text.includes("\u0000")) return "The answer cannot contain the NUL character.";
  return null;
}
