// #40 AC2-AC8: the Decisions screen, the route, the navigation entry and the count on the project home.
// Run: npx vitest run tests/ui/decisions.test.tsx
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as appModule from "../../src/ui/App.tsx";
import Decisions from "../../src/ui/Decisions.tsx";
import ProjectHome from "../../src/ui/ProjectHome.tsx";
import { matchRoute } from "../../src/ui/router.tsx";

const App = ((appModule as Record<string, unknown>).default ??
  (appModule as Record<string, unknown>).App) as () => React.JSX.Element;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

function waiting(over: Record<string, unknown> = {}) {
  return {
    projectId: "story",
    projectName: "Story",
    number: 12,
    title: "Pick a colour",
    createdAt: "2026-12-08T12:00:00Z",
    updatedAt: "2026-12-09T12:00:00Z",
    url: "https://github.com/example-owner/example-repo/issues/12",
    comments: 2,
    question: "Which colour?\nOption A: red\nOption B: blue\nRecommendation: Option A",
    questionRest: "",
    ...over,
  };
}
function recent(over: Record<string, unknown> = {}) {
  return {
    projectId: "story",
    projectName: "Story",
    number: 5,
    title: "Five",
    line: "BA decision: use the cache",
    date: "2026-12-09T10:00:00Z",
    url: "https://github.com/example-owner/example-repo/issues/5#issuecomment-1",
    ...over,
  };
}
const okProj = (id: string, name: string, over: Record<string, unknown> = {}) => ({
  id,
  name,
  ok: true,
  waitingCount: 0,
  waitingHasMore: false,
  recentCount: 0,
  ...over,
});
const failProj = (id: string, name: string, message: string) => ({ id, name, ok: false, code: "offline", message });
function answer(over: Record<string, unknown> = {}) {
  return { ok: true, waiting: [], recent: [], projects: [okProj("story", "Story")], ...over };
}
function stub(handler: (url: string) => Response | Promise<Response>) {
  const fn = vi.fn(async (input: RequestInfo | URL) => handler(String(input)));
  vi.stubGlobal("fetch", fn);
  return fn;
}
const callsTo = (fn: ReturnType<typeof stub>) => fn.mock.calls.filter((c) => String(c[0]).includes("/api/decisions"));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-11T12:00:00Z"));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  history.pushState({}, "", "/");
});

describe("route and navigation", () => {
  it("AC8 /decisions has its own address", () => {
    expect(matchRoute("/decisions")).toEqual({ page: "decisions" });
    expect(matchRoute("/decisions/x").page).toBe("not-found");
  });

  it("AC8 the navigation has a Decisions link to /decisions", () => {
    stub(() => json(answer()));
    render(<App />);
    const nav = screen.getByRole("navigation");
    const link = within(nav).getByRole("link", { name: "Decisions" });
    expect(link.getAttribute("href")).toBe("/decisions");
  });

  it("AC8 the Decisions page loads on open and shows the heading", async () => {
    history.pushState({}, "", "/decisions");
    const fn = stub(() => json(answer({ waiting: [waiting()] })));
    render(<App />);
    expect(await screen.findByText("Waiting for you")).toBeTruthy();
    expect(callsTo(fn).length).toBe(1);
  });
});

describe("Decisions screen", () => {
  it("AC8 shows loading first, then the list", async () => {
    stub(() => json(answer({ waiting: [waiting()] })));
    render(<Decisions />);
    expect(screen.getByText("Loading decisions...")).toBeTruthy();
    expect(await screen.findByText(/#12\s+Pick a colour/)).toBeTruthy();
    expect(screen.queryByText("Loading decisions...")).toBeNull();
  });

  it("AC3 each item shows project, number and title, age in days, the question and Open on GitHub in a new tab", async () => {
    stub(() => json(answer({ waiting: [waiting()] })));
    render(<Decisions />);
    await screen.findByText(/#12\s+Pick a colour/);
    expect(screen.getAllByText(/Story/).length).toBeGreaterThan(0);
    expect(screen.getByText("waiting 3 days")).toBeTruthy();
    expect(screen.getByText(/Option A: red/)).toBeTruthy();
    const link = screen.getByRole("link", { name: "Open on GitHub" });
    expect(link.getAttribute("href")).toBe("https://github.com/example-owner/example-repo/issues/12");
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toContain("noopener");
  });

  it("AC3 age uses 'waiting 1 day' for one day and has no answer controls", async () => {
    stub(() => json(answer({ waiting: [waiting({ createdAt: "2026-12-10T12:00:00Z" })] })));
    render(<Decisions />);
    expect(await screen.findByText("waiting 1 day")).toBeTruthy();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByRole("button", { name: /answer|send|close/i })).toBeNull();
  });

  it("AC2 an item without a question shows the title and 'No question found, open the issue'", async () => {
    stub(() => json(answer({ waiting: [waiting({ question: null })] })));
    render(<Decisions />);
    expect(await screen.findByText(/#12\s+Pick a colour/)).toBeTruthy();
    expect(screen.getByText("No question found, open the issue")).toBeTruthy();
  });

  it("AC2 a question with a rest shows Show more, which reveals the rest as text", async () => {
    stub(() => json(answer({ waiting: [waiting({ question: "FIRST-PART", questionRest: "SECOND-PART" })] })));
    render(<Decisions />);
    await screen.findByText(/FIRST-PART/);
    expect(screen.queryByText(/SECOND-PART/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show more" }));
    expect(screen.getByText(/SECOND-PART/)).toBeTruthy();
  });

  it("AC2 a question without a rest has no Show more", async () => {
    stub(() => json(answer({ waiting: [waiting()] })));
    render(<Decisions />);
    await screen.findByText(/Option A: red/);
    expect(screen.queryByRole("button", { name: "Show more" })).toBeNull();
  });

  it("AC5 nothing waiting: 'Nothing is waiting for you'", async () => {
    stub(() => json(answer()));
    render(<Decisions />);
    expect(await screen.findByText("Nothing is waiting for you")).toBeTruthy();
  });

  it("AC5 no registered project: the home screen's empty-registry wording", async () => {
    stub(() => json(answer({ projects: [] })));
    render(<Decisions />);
    expect(
      await screen.findByText("Add your projects to the local project list file, then reload this page."),
    ).toBeTruthy();
    expect(screen.queryByText("Nothing is waiting for you")).toBeNull();
  });

  it("AC5 a broken project list shows its message and problems", async () => {
    stub(() => json({ ok: false, message: "The project list has errors.", problems: ["line 3 is wrong"] }));
    render(<Decisions />);
    expect(await screen.findByText("The project list has errors.")).toBeTruthy();
    expect(screen.getByText("line 3 is wrong")).toBeTruthy();
  });

  it("AC4 one project failed: its name and message show, the others stay", async () => {
    stub(() =>
      json(
        answer({
          waiting: [waiting()],
          projects: [
            okProj("story", "Story", { waitingCount: 1 }),
            failProj("game", "Game", "GitHub could not be reached."),
          ],
        }),
      ),
    );
    render(<Decisions />);
    expect(await screen.findByText(/#12\s+Pick a colour/)).toBeTruthy();
    const line = screen.getByText(/GitHub could not be reached\./);
    expect(line.textContent).toContain("Game");
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("AC4 all projects failed: the messages and Try again, not 'Nothing is waiting'", async () => {
    const fn = stub(() =>
      json(answer({ projects: [failProj("story", "Story", "MSG-ONE"), failProj("game", "Game", "MSG-TWO")] })),
    );
    render(<Decisions />);
    expect(await screen.findByText(/MSG-ONE/)).toBeTruthy();
    expect(screen.getByText(/MSG-TWO/)).toBeTruthy();
    expect(screen.queryByText("Nothing is waiting for you")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(callsTo(fn).length).toBe(2));
  });

  it("AC8 a request that fails shows an error state with Try again", async () => {
    let n = 0;
    stub(() => {
      n += 1;
      if (n === 1) throw new Error("down");
      return json(answer());
    });
    render(<Decisions />);
    expect(await screen.findByText("Could not load decisions.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Nothing is waiting for you")).toBeTruthy();
  });

  it("AC8 Refresh loads again and shows the new data", async () => {
    let n = 0;
    const fn = stub(() => json(answer({ waiting: [waiting({ title: n++ === 0 ? "First title" : "Second title" })] })));
    render(<Decisions />);
    await screen.findByText(/First title/);
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    expect(await screen.findByText(/Second title/)).toBeTruthy();
    expect(callsTo(fn).length).toBe(2);
    expect(String(callsTo(fn)[0]?.[0])).toBe("/api/decisions");
  });

  it("AC6 a project with more than 100 shows 'Showing the first 100' with its name", async () => {
    stub(() =>
      json(
        answer({
          waiting: [waiting()],
          projects: [okProj("story", "Story", { waitingCount: 150, waitingHasMore: true })],
        }),
      ),
    );
    render(<Decisions />);
    const note = await screen.findByText(/Showing the first 100/);
    expect(note.textContent).toContain("Story");
  });

  it("AC6 without hasMore there is no 'Showing the first 100'", async () => {
    stub(() => json(answer({ waiting: [waiting()] })));
    render(<Decisions />);
    await screen.findByText(/#12/);
    expect(screen.queryByText(/Showing the first 100/)).toBeNull();
  });

  it("AC7 Recent BA decisions: number, title, first line, a link; a project with none says so", async () => {
    stub(() =>
      json(
        answer({
          recent: [recent()],
          projects: [okProj("story", "Story", { recentCount: 1 }), okProj("game", "Game")],
        }),
      ),
    );
    render(<Decisions />);
    expect(await screen.findByText("Recent BA decisions")).toBeTruthy();
    expect(screen.getByText(/#5\s+Five/)).toBeTruthy();
    expect(screen.getByText(/BA decision: use the cache/)).toBeTruthy();
    const link = screen
      .getAllByRole("link")
      .find((a) => a.getAttribute("href") === "https://github.com/example-owner/example-repo/issues/5#issuecomment-1");
    expect(link?.getAttribute("target")).toBe("_blank");
    const none = screen.getAllByText(/No recent BA decisions/);
    expect(none.length).toBe(1);
    expect(none[0]?.textContent).toContain("Game");
  });

  it("AC8 GitHub text is shown as text: the title appears literally and no element is made from it", async () => {
    const evil = "<img src=x onerror=alert(1)>";
    stub(() =>
      json(
        answer({
          waiting: [waiting({ title: evil, question: evil })],
          recent: [recent({ title: evil, line: evil })],
          projects: [okProj("story", "Story", { recentCount: 1 })],
        }),
      ),
    );
    const { container } = render(<Decisions />);
    expect((await screen.findAllByText(/<img src=x onerror=alert\(1\)>/)).length).toBeGreaterThanOrEqual(3);
    expect(container.querySelector("img")).toBeNull();
  });

  it("AC6 a long question is rendered once, from the server's 1500 characters", async () => {
    stub(() => json(answer({ waiting: [waiting({ question: "q".repeat(1500), questionRest: "r".repeat(20000) })] })));
    const { container } = render(<Decisions />);
    await screen.findByText(/#12/);
    expect(container.textContent).not.toContain("rrrr");
  });
});

describe("project home count", () => {
  const summary = {
    id: "story",
    name: "Story",
    repo: "example-owner/example-repo",
    runKind: "url",
    folderFound: true,
  };
  function homeStub(decisions: () => Response) {
    return stub((url) => {
      if (url.includes("/api/decisions")) return decisions();
      if (url.endsWith("/api/projects/story")) return json({ ok: true, project: summary });
      if (url.includes("/issues")) return json({ ok: true, issues: [], hasMore: false });
      if (url.includes("/pulls")) return json({ ok: true, pulls: [], hasMore: false });
      return new Response("Not found", { status: 404 });
    });
  }

  it("AC8 shows the number of waiting decisions of this project only, from /api/decisions", async () => {
    const fn = homeStub(() =>
      json(
        answer({
          projects: [okProj("story", "Story", { waitingCount: 3 }), okProj("game", "Game", { waitingCount: 9 })],
        }),
      ),
    );
    render(<ProjectHome id="story" />);
    expect(await screen.findByText(/3 decisions waiting/)).toBeTruthy();
    expect(screen.queryByText(/9 decisions waiting/)).toBeNull();
    expect(callsTo(fn).length).toBe(1);
  });

  it("AC8 one waiting decision reads '1 decision waiting'", async () => {
    homeStub(() => json(answer({ projects: [okProj("story", "Story", { waitingCount: 1 })] })));
    render(<ProjectHome id="story" />);
    expect(await screen.findByText(/1 decision waiting/)).toBeTruthy();
  });

  it("AC8 when the decisions cannot be read, the project home still shows and has no count", async () => {
    homeStub(() => json(answer({ projects: [failProj("story", "Story", "offline")] })));
    render(<ProjectHome id="story" />);
    expect(await screen.findByText("Story")).toBeTruthy();
    expect(screen.queryByText(/decisions? waiting/)).toBeNull();
    cleanup();
    homeStub(() => new Response("boom", { status: 500 }));
    render(<ProjectHome id="story" />);
    expect(await screen.findByText("Story")).toBeTruthy();
    expect(screen.queryByText(/decisions? waiting/)).toBeNull();
  });
});
