// #64 AC1, AC2, AC3, AC5, AC6, AC7, AC9, AC12: board, Priority and Status on the new-issue form.
// Run: npx vitest run tests/ui/new-issue-board.test.tsx. fetch is always a stub: no real request is made.
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ProjectHome from "../../src/ui/ProjectHome.tsx";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const REPO = "example-owner/example-story";
type Board = {
  number: number;
  title: string;
  priority: { options: string[]; more: boolean } | null;
  status: "backlog" | "no-backlog" | "board-sets-status";
};
const board = (over: Partial<Board> = {}): Board => ({
  number: 4,
  title: "Team board",
  priority: { options: ["High", "Medium", "Low"], more: false },
  status: "backlog",
  ...over,
});
const options = (boards: unknown) => ({
  ok: true,
  repo: REPO,
  issuesEnabled: true,
  types: ["type:bug", "type:feature"],
  lanes: ["lane:fast"],
  milestones: [{ number: 2, title: "M1 Cockpit" }],
  labels: [],
  boards,
});
const okBoards = (list: Board[], more = false) => ({ state: "ok", more, boards: list });
const created = (steps: Record<string, { state: string; code?: string; message?: string }>) => ({
  ok: true,
  number: 57,
  url: "x",
  repeated: false,
  logged: true,
  steps,
});
const allDone = { board: { state: "done" }, status: { state: "done" }, priority: { state: "done" } };

function stub(opts: { options: unknown; onPost?: (body: Record<string, unknown>) => Response }) {
  const posts: Record<string, unknown>[] = [];
  const fn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if ((init?.method ?? "GET").toUpperCase() === "POST") {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      posts.push(body);
      return (opts.onPost ?? (() => json(created(allDone))))(body);
    }
    if (url.includes("/issue-options")) return json(opts.options);
    if (url.includes("/issues")) return json({ ok: true, issues: [], hasMore: false });
    if (url.includes("/pulls")) return json({ ok: true, pulls: [], hasMore: false });
    return json({
      ok: true,
      project: { id: "story", name: "Example Story", repo: REPO, runKind: "url", folderFound: true },
    });
  });
  vi.stubGlobal("fetch", fn);
  return { posts, fn };
}

beforeEach(() => history.pushState({}, "", "/"));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function openForm() {
  render(<ProjectHome id="story" />);
  fireEvent.click(await screen.findByRole("button", { name: "New issue" }));
  await screen.findByLabelText(/Title/);
}
const type = (label: RegExp | string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const review = async () => {
  type(/Title/, "Fix the save dialog");
  type(/^Type/, "type:bug");
  fireEvent.click(screen.getByRole("button", { name: "Review" }));
  await screen.findByRole("button", { name: "Create issue" });
};
const page = () => document.body.textContent ?? "";
const optionTexts = (l: RegExp | string) =>
  Array.from((screen.getByLabelText(l) as HTMLSelectElement).options).map((o) => o.textContent);
/** A result line is a list item that mentions the step. */
const line = (re: RegExp) => Array.from(document.querySelectorAll("li")).find((li) => re.test(li.textContent ?? ""));

describe("Priority and board fields", () => {
  it("AC1 the Priority dropdown lists the board's options and starts empty (none)", async () => {
    stub({ options: options(okBoards([board()])) });
    await openForm();
    const sel = screen.getByLabelText(/Priority/) as HTMLSelectElement;
    expect(sel.value).toBe("");
    expect(optionTexts(/Priority/)).toEqual(expect.arrayContaining(["High", "Medium", "Low"]));
    expect(optionTexts(/Priority/)[0]).toMatch(/none/i);
  });

  it("AC1 created with the empty choice: priority null, board is the one linked board, issue null", async () => {
    const { posts } = stub({ options: options(okBoards([board()])) });
    await openForm();
    await review();
    fireEvent.click(screen.getByRole("button", { name: "Create issue" }));
    await screen.findByText(/Issue #57 created/);
    expect(posts).toHaveLength(1);
    expect(posts[0]?.priority).toBeNull();
    expect(posts[0]?.board).toBe(4);
    expect(posts[0]?.issue).toBeNull();
  });

  it("AC1 a chosen priority is posted by name", async () => {
    const { posts } = stub({ options: options(okBoards([board()])) });
    await openForm();
    type(/Priority/, "Medium");
    await review();
    fireEvent.click(screen.getByRole("button", { name: "Create issue" }));
    await screen.findByText(/Issue #57 created/);
    expect(posts[0]?.priority).toBe("Medium");
    expect(posts[0]?.board).toBe(4);
  });

  it("AC2 one board: no Board dropdown", async () => {
    stub({ options: options(okBoards([board()])) });
    await openForm();
    expect(screen.queryByLabelText(/^Board/)).toBeNull();
  });

  it("AC2 two boards: a Board dropdown, and the priority options follow the chosen board", async () => {
    const { posts } = stub({
      options: options(
        okBoards([
          board({ number: 4, title: "First", priority: { options: ["P0", "P1"], more: false } }),
          board({ number: 9, title: "Second", priority: { options: ["Now", "Later"], more: false } }),
        ]),
      ),
    });
    await openForm();
    expect(optionTexts(/^Board/)).toEqual(expect.arrayContaining(["First", "Second"]));
    expect(optionTexts(/Priority/)).toEqual(expect.arrayContaining(["P0", "P1"]));
    type(/^Board/, "9");
    expect(optionTexts(/Priority/)).toEqual(expect.arrayContaining(["Now", "Later"]));
    expect(optionTexts(/Priority/)).not.toContain("P0");
    type(/Priority/, "Later");
    await review();
    fireEvent.click(screen.getByRole("button", { name: "Create issue" }));
    await screen.findByText(/Issue #57 created/);
    expect(posts[0]?.board).toBe(9);
    expect(posts[0]?.priority).toBe("Later");
  });

  it("AC2 switching the board clears a priority chosen for the other board", async () => {
    const { posts } = stub({
      options: options(
        okBoards([
          board({ number: 4, title: "First", priority: { options: ["P0", "P1"], more: false } }),
          board({ number: 9, title: "Second", priority: { options: ["P0", "Later"], more: false } }),
        ]),
      ),
    });
    await openForm();
    type(/Priority/, "P1");
    type(/^Board/, "9");
    expect((screen.getByLabelText(/Priority/) as HTMLSelectElement).value).toBe("");
    await review();
    fireEvent.click(screen.getByRole("button", { name: "Create issue" }));
    await screen.findByText(/Issue #57 created/);
    expect(posts[0]?.priority).toBeNull();
  });

  it("AC2 no linked board: no Priority and no Board field; the confirmation says board skipped: none linked", async () => {
    const { posts } = stub({ options: options(okBoards([])) });
    await openForm();
    expect(screen.queryByLabelText(/Priority/)).toBeNull();
    expect(screen.queryByLabelText(/^Board/)).toBeNull();
    await review();
    expect(page()).toMatch(/board skipped: none linked/i);
    fireEvent.click(screen.getByRole("button", { name: "Create issue" }));
    await screen.findByText(/Issue #57 created/);
    expect(posts[0]?.board).toBeNull();
    expect(posts[0]?.priority).toBeNull();
  });

  it("AC3 a board without a Priority field: the dropdown is hidden, the confirmation says so, the board is still used", async () => {
    const { posts } = stub({ options: options(okBoards([board({ priority: null })])) });
    await openForm();
    expect(screen.queryByLabelText(/Priority/)).toBeNull();
    await review();
    expect(page()).toMatch(/priority skipped: no Priority field/i);
    expect(page()).toContain("Team board");
    fireEvent.click(screen.getByRole("button", { name: "Create issue" }));
    await screen.findByText(/Issue #57 created/);
    expect(posts[0]?.board).toBe(4);
    expect(posts[0]?.priority).toBeNull();
  });

  it("AC9 100 priority options stay usable in a native list and a 'first 100' note shows when more exist", async () => {
    const names = Array.from({ length: 100 }, (_, i) => `P${i}`);
    stub({ options: options(okBoards([board({ priority: { options: names, more: true } })])) });
    await openForm();
    expect(optionTexts(/Priority/)).toHaveLength(101);
    expect(page()).toMatch(/first 100/i);
  });

  it("AC12 the form has no Status control", async () => {
    stub({ options: options(okBoards([board()])) });
    await openForm();
    expect(screen.queryByLabelText(/Status/)).toBeNull();
  });
});

describe("AC7 boards that could not load", () => {
  const unavailable = {
    state: "unavailable",
    code: "missing-scope",
    message: "Run gh auth refresh -s project in a terminal.",
  };

  it("shows a 'could not load' note, hides both fields and still creates the issue with board null", async () => {
    const { posts } = stub({ options: options(unavailable) });
    await openForm();
    expect(page()).toMatch(/Board and priority could not load/i);
    expect(page()).toContain("gh auth refresh -s project");
    expect(screen.queryByLabelText(/Priority/)).toBeNull();
    await review();
    fireEvent.click(screen.getByRole("button", { name: "Create issue" }));
    await screen.findByText(/Issue #57 created/);
    expect(posts[0]?.board).toBeNull();
    expect(posts[0]?.priority).toBeNull();
  });
});

describe("AC5 AC12 confirmation screen", () => {
  it("shows board, priority and the planned Status step, and sends nothing before Create", async () => {
    const { fn } = stub({ options: options(okBoards([board()])) });
    await openForm();
    type(/Priority/, "High");
    await review();
    expect(page()).toContain("Team board");
    expect(page()).toContain("High");
    expect(page()).toContain("Status: Backlog (when Headquarters adds the item)");
    const posts = fn.mock.calls.filter((c) => (c[1] as RequestInit | undefined)?.method === "POST");
    expect(posts).toHaveLength(0);
  });

  it("no priority chosen: the confirmation shows none for priority", async () => {
    stub({ options: options(okBoards([board()])) });
    await openForm();
    await review();
    expect(page()).toMatch(/Priority\W+none/i);
  });

  it("Status skipped, no Backlog option", async () => {
    stub({ options: options(okBoards([board({ status: "no-backlog" })])) });
    await openForm();
    await review();
    expect(page()).toMatch(/Status skipped: no Backlog option/i);
  });

  it("Status skipped, the board sets it", async () => {
    stub({ options: options(okBoards([board({ status: "board-sets-status" })])) });
    await openForm();
    await review();
    expect(page()).toMatch(/Status skipped: the board sets it/i);
  });

  it("with several boards the confirmation names the chosen board", async () => {
    stub({ options: options(okBoards([board({ title: "First" }), board({ number: 9, title: "Second" })])) });
    await openForm();
    type(/^Board/, "9");
    await review();
    expect(page()).toContain("Second");
  });
});

describe("AC6 result screen and retry", () => {
  it("all steps done: one line per step and no retry button", async () => {
    stub({ options: options(okBoards([board()])) });
    await openForm();
    await review();
    fireEvent.click(screen.getByRole("button", { name: "Create issue" }));
    await screen.findByText(/Issue #57 created/);
    expect(line(/Board/)).toBeTruthy();
    expect(line(/Status/)).toBeTruthy();
    expect(line(/Priority/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Retry missing steps/ })).toBeNull();
  });

  it("a failed board step: link, one line per step, Retry missing steps sends the same id with the issue number", async () => {
    let n = 0;
    const { posts } = stub({
      options: options(okBoards([board()])),
      onPost: () =>
        n++ === 0
          ? json(
              created({
                board: { state: "failed", code: "failed", message: "GitHub did not add the issue to the board." },
                status: { state: "not-tried" },
                priority: { state: "not-tried" },
              }),
            )
          : json(created(allDone)),
    });
    await openForm();
    type(/Priority/, "High");
    await review();
    fireEvent.click(screen.getByRole("button", { name: "Create issue" }));
    await screen.findByText(/Issue #57 created/);
    const link = screen.getByRole("link", { name: /GitHub|#57/ });
    expect(link.getAttribute("href")).toBe(`https://github.com/${REPO}/issues/57`);
    expect(line(/Board/)?.textContent).toMatch(/failed/i);
    expect(line(/Board/)?.textContent).toContain("GitHub did not add the issue to the board.");
    expect(line(/Status/)?.textContent).toMatch(/not tried/i);
    expect(line(/Priority/)?.textContent).toMatch(/not tried/i);
    fireEvent.click(screen.getByRole("button", { name: /Retry missing steps/ }));
    await waitFor(() => expect(posts).toHaveLength(2));
    expect(posts[1]?.confirmationId).toBe(posts[0]?.confirmationId);
    expect(posts[1]?.issue).toBe(57);
    expect(posts[1]?.board).toBe(posts[0]?.board);
    expect(posts[1]?.priority).toBe("High");
    expect(posts[1]?.title).toBe(posts[0]?.title);
    await waitFor(() => expect(screen.queryByRole("button", { name: /Retry missing steps/ })).toBeNull());
    expect(line(/Board/)?.textContent).not.toMatch(/failed/i);
  });

  it("a failed Status step alone also offers the retry; skipped and already do not", async () => {
    stub({
      options: options(okBoards([board()])),
      onPost: () =>
        json(
          created({
            board: { state: "done" },
            status: { state: "failed", code: "failed", message: "GitHub did not set the status." },
            priority: { state: "skipped" },
          }),
        ),
    });
    await openForm();
    await review();
    fireEvent.click(screen.getByRole("button", { name: "Create issue" }));
    await screen.findByText(/Issue #57 created/);
    expect(screen.getByRole("button", { name: /Retry missing steps/ })).toBeTruthy();
    cleanup();
    stub({
      options: options(okBoards([board()])),
      onPost: () =>
        json(created({ board: { state: "already" }, status: { state: "skipped" }, priority: { state: "skipped" } })),
    });
    await openForm();
    await review();
    fireEvent.click(screen.getByRole("button", { name: "Create issue" }));
    await screen.findByText(/Issue #57 created/);
    expect(screen.queryByRole("button", { name: /Retry missing steps/ })).toBeNull();
  });

  it("AC5 the form is not sent twice: one Create click is one POST even with steps", async () => {
    const { posts } = stub({ options: options(okBoards([board()])) });
    await openForm();
    await review();
    const btn = screen.getByRole("button", { name: "Create issue" });
    fireEvent.click(btn);
    fireEvent.click(btn);
    await screen.findByText(/Issue #57 created/);
    expect(posts).toHaveLength(1);
  });
});
