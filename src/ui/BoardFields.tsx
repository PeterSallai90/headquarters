// The board and Priority fields of the new-issue form and the planned steps of the confirmation screen (#64).
// Board titles and option names come from GitHub: they are shown as text only.
import type { BoardOption, BoardsPart } from "../shared/api.ts";

const NO_BOARDS: BoardsPart = { state: "ok", more: false, boards: [] };

/** The board the owner has chosen: the one with this number, else the first one; null when there is none. */
export function chosenBoard(boards: BoardsPart | undefined, board: string): BoardOption | null {
  const part = boards ?? NO_BOARDS;
  if (part.state !== "ok") return null;
  return part.boards.find((b) => String(b.number) === board) ?? part.boards[0] ?? null;
}

/** The board and Priority that are still valid after the lists were read again. */
export function clampBoardFields(
  boards: BoardsPart | undefined,
  board: string,
  priority: string,
): { board: string; priority: string } {
  const chosen = chosenBoard(boards, board);
  if (!chosen) return { board: "", priority: "" };
  const keep = String(chosen.number) === board && (chosen.priority?.options.includes(priority) ?? false);
  return { board: String(chosen.number), priority: keep ? priority : "" };
}

export default function BoardFields({
  uid,
  boards,
  board,
  priority,
  onBoard,
  onPriority,
}: {
  uid: string;
  boards: BoardsPart | undefined;
  board: string;
  priority: string;
  onBoard: (value: string) => void;
  onPriority: (value: string) => void;
}) {
  const part = boards ?? NO_BOARDS;
  if (part.state !== "ok") {
    return <p>Board and priority could not load: {part.message} The issue can still be created without them.</p>;
  }
  const chosen = chosenBoard(part, board);
  if (!chosen) return null;
  return (
    <>
      {part.boards.length > 1 && (
        <p>
          <label htmlFor={`${uid}-board`}>Board</label>{" "}
          <select id={`${uid}-board`} value={String(chosen.number)} onChange={(e) => onBoard(e.target.value)}>
            {part.boards.map((b) => (
              <option key={b.number} value={String(b.number)}>
                {b.title}
              </option>
            ))}
          </select>
          {part.more && <> Only the first 100 boards are listed.</>}
        </p>
      )}
      {chosen.priority && (
        <p>
          <label htmlFor={`${uid}-priority`}>Priority</label>{" "}
          <select id={`${uid}-priority`} value={priority} onChange={(e) => onPriority(e.target.value)}>
            <option value="">none</option>
            {chosen.priority.options.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
          {chosen.priority.more && <> Only the first 100 options are shown.</>}
        </p>
      )}
    </>
  );
}

/** What the confirmation screen says will happen on the board, one line per step. */
export function plannedLines(boards: BoardsPart | undefined, board: string, priority: string): string[] {
  const part = boards ?? NO_BOARDS;
  if (part.state !== "ok") return ["Board skipped: could not load"];
  const chosen = chosenBoard(part, board);
  if (!chosen) return ["Board skipped: none linked"];
  const status =
    chosen.status === "backlog"
      ? "Status: Backlog (when Headquarters adds the item)"
      : chosen.status === "no-backlog"
        ? "Status skipped: no Backlog option"
        : "Status skipped: the board sets it";
  const prio = chosen.priority
    ? `Priority: ${priority === "" ? "none" : priority}`
    : "Priority skipped: no Priority field";
  return [`Board: ${chosen.title}`, status, prio];
}
