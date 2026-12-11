// Finds the options (A, B, ...) a decision question offers. Pure: it only extracts letters and never acts on the text.
const LINE_START = /^\s*(?:[-*]\s+)?(?:\*\*)?(?:option\s+)?([A-Z])[.):](?:\*\*)?\s+\S/i;
const ANYWHERE = /\boption\s+([A-Z])\b/gi;

/** Unique upper-case letters in order of appearance; empty when the question has no options. */
export function findOptions(question: string): string[] {
  const found: string[] = [];
  const add = (letter: string | undefined) => {
    const l = letter?.toUpperCase();
    if (l && !found.includes(l)) found.push(l);
  };
  for (const line of question.split("\n")) {
    add(LINE_START.exec(line)?.[1]);
    for (const m of line.matchAll(ANYWHERE)) add(m[1]);
  }
  return found;
}
