// One line per step on the result screen of a created issue (#64). Messages come from the server, as text.
import type { NewIssueSteps, StepResult } from "../shared/api.ts";

const WORDS: Record<keyof NewIssueSteps, Record<"done" | "already" | "skipped", string>> = {
  board: { done: "added to the board", already: "was already on the board", skipped: "skipped" },
  status: { done: "set to Backlog", already: "left as it is", skipped: "skipped" },
  priority: { done: "set", already: "left as it is", skipped: "skipped" },
  parent: { done: "done", already: "done (was already linked)", skipped: "skipped" },
};
const LABELS: Record<keyof NewIssueSteps, string> = {
  board: "Board",
  status: "Status",
  priority: "Priority",
  parent: "Parent",
};

/** True when a step did not end well, so "Retry missing steps" has something to repeat. */
export const needsRetry = (steps: NewIssueSteps | undefined): boolean =>
  steps !== undefined &&
  Object.values(steps).some((s) => (s !== undefined && s.state === "failed") || s.state === "not-tried");

function describe(step: keyof NewIssueSteps, r: StepResult): string {
  if (r.state === "failed") return `failed. ${r.message}`;
  if (r.state === "not-tried") return "not tried";
  return WORDS[step][r.state];
}

export default function StepLines({ steps }: { steps: NewIssueSteps }) {
  return (
    <ul>
      {(Object.keys(LABELS) as (keyof NewIssueSteps)[]).flatMap((k) => {
        const r: StepResult | undefined = steps[k];
        // An answer from an older server has no parent step: show nothing for it.
        return r === undefined
          ? []
          : [
              <li key={k}>
                {LABELS[k]}: {describe(k, r)}
              </li>,
            ];
      })}
    </ul>
  );
}
