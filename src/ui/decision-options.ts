// Finds the options (A, B, ...) a decision question offers. Pure: it only extracts letters and never acts on the text.
import { parseQuestions } from "../shared/questions.ts";

/** Upper-case letters of the first question that has options, in order; empty when there are none. */
export function findOptions(question: string): string[] {
  const q = parseQuestions(question).find((x) => x.options.length > 0);
  return q ? q.options.map((o) => o.letter.toUpperCase()) : [];
}
