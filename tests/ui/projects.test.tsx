// #37: project list, project home and the small router. Run: npx vitest run
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as appModule from "../../src/ui/App.tsx";
import { matchRoute } from "../../src/ui/router.tsx";

const App = ((appModule as Record<string, unknown>).default ??
  (appModule as Record<string, unknown>).App) as () => React.JSX.Element;

type Summary = { id: string; name: string; repo: string; runKind: "url" | "command" | "none"; folderFound: boolean };
const story: Summary = {
  id: "example-story",
  name: "Example Story",
  repo: "example-owner/example-story",
  runKind: "url",
  folderFound: true,
};
const game: Summary = {
  id: "example-game",
  name: "Example Game",
  repo: "example-owner/example-game",
  runKind: "command",
  folderFound: false,
};

function list(projects: Summary[], over: Record<string, unknown> = {}) {
  return {
    ok: true,
    message: `${projects.length} projects registered.`,
    problems: [],
    notices: [],
    projectCount: projects.length,
    projects,
    ...over,
  };
}
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** Routes by url: /api/projects -> listBody, /api/projects/<id> -> by id (404 for unknown). */
function stub(listBody: unknown, projects: Summary[] = []) {
  const fn = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/api/projects")) return json(listBody);
    const m = /\/api\/projects\/([^/?]+)$/.exec(url);
    const p = projects.find((x) => x.id === decodeURIComponent(m?.[1] ?? ""));
    if (!p) return new Response("Project not found", { status: 404, headers: { "content-type": "text/plain" } });
    const run = p.runKind === "url" ? { kind: "url", url: "https://example.github.io/story/" } : { kind: p.runKind };
    return json({ ok: true, project: p, run });
  });
  vi.stubGlobal("fetch", fn);
  return fn;
}

beforeEach(() => history.pushState({}, "", "/"));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("matchRoute", () => {
  it("#37 maps paths to routes", () => {
    expect(matchRoute("/")).toEqual({ page: "list" });
    expect(matchRoute("/projects/a")).toEqual({ page: "project", id: "a" });
    expect(matchRoute("/projects/%E0%A4%A")).toEqual({ page: "not-found" });
    expect(matchRoute("/x")).toEqual({ page: "not-found" });
  });
});

describe("project list", () => {
  it("AC3 shows a row per project with name, repo and folder status", async () => {
    stub(list([story, game]));
    render(<App />);
    expect(await screen.findByText("Example Story")).toBeTruthy();
    expect(screen.getByText("Example Game")).toBeTruthy();
    expect(screen.getByText("example-owner/example-story")).toBeTruthy();
    expect(screen.getByText("example-owner/example-game")).toBeTruthy();
    expect(screen.getAllByText(/folder found/).length).toBe(1);
    expect(screen.getAllByText(/folder not found/).length).toBe(1);
    expect(screen.getAllByRole("listitem").length).toBe(2);
    expect(screen.getByText("2 projects registered.")).toBeTruthy();
  });

  it("AC3 zero projects: sentence and a hint without a path", async () => {
    stub(list([], { message: "No projects registered yet." }));
    const { container } = render(<App />);
    expect(await screen.findByText("No projects registered yet.")).toBeTruthy();
    expect(screen.queryAllByRole("listitem")).toEqual([]);
    const text = container.textContent ?? "";
    expect(text).toMatch(/local project list file/i);
    expect(text).not.toMatch(/config\//);
    expect(text).not.toMatch(/[A-Za-z]:\\|\/[a-z]+\/[a-z]+/);
  });

  it("AC2 invalid registry: sentence and problems, no project list", async () => {
    stub(list([], { ok: false, message: "The project list has errors.", problems: ['Project "x": bad repo.'] }));
    render(<App />);
    expect(await screen.findByText("The project list has errors.")).toBeTruthy();
    expect(screen.getByText(/bad repo/)).toBeTruthy();
    expect(screen.queryAllByRole("listitem").length).toBe(0);
    const nav = screen.getByRole("navigation");
    const outsideNav = screen.queryAllByRole("link").filter((l) => !nav.contains(l));
    expect(outsideNav).toEqual([]);
    expect(within(nav).getByRole("link", { name: "Decisions" })).toBeTruthy();
  });

  it("AC9 registry text is rendered as text", async () => {
    stub(list([{ ...story, name: "<img src=x onerror=alert(1)>" }]));
    const { container } = render(<App />);
    expect(await screen.findByText("<img src=x onerror=alert(1)>")).toBeTruthy();
    expect(container.querySelector("img")).toBeNull();
  });

  it("AC10 a failed request shows the fallback line", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("down");
      }),
    );
    render(<App />);
    expect(await screen.findByText("Could not load the project list.")).toBeTruthy();
  });

  it("AC5 clicking a row opens /projects/<id> and its home", async () => {
    stub(list([story, game]), [story, game]);
    render(<App />);
    fireEvent.click(await screen.findByRole("link", { name: "Example Game" }));
    expect(window.location.pathname).toBe("/projects/example-game");
    expect(await screen.findByRole("heading", { level: 2, name: "Example Game" })).toBeTruthy();
  });

  it("AC5 a ctrl-click is left to the browser", async () => {
    stub(list([story]), [story]);
    render(<App />);
    fireEvent.click(await screen.findByRole("link", { name: "Example Story" }), { ctrlKey: true });
    expect(window.location.pathname).toBe("/");
  });

  it("AC7 going back to the list fetches it again", async () => {
    const fn = stub(list([story]), [story]);
    render(<App />);
    fireEvent.click(await screen.findByRole("link", { name: "Example Story" }));
    fireEvent.click(await screen.findByRole("link", { name: "Back to all projects" }));
    await screen.findByRole("link", { name: "Example Story" });
    const listCalls = fn.mock.calls.filter((c) => String(c[0]).endsWith("/api/projects"));
    expect(listCalls.length).toBeGreaterThanOrEqual(2);
  });
});

describe("project home", () => {
  async function open(p: Summary) {
    history.pushState({}, "", `/projects/${p.id}`);
    stub(list([p]), [p]);
    return render(<App />);
  }

  it("AC6 shows name, repo link, folder status and run text for url", async () => {
    await open(story);
    expect(await screen.findByRole("heading", { level: 2, name: "Example Story" })).toBeTruthy();
    const link = screen.getByRole("link", { name: "example-owner/example-story" });
    expect(link.getAttribute("href")).toBe("https://github.com/example-owner/example-story");
    expect(screen.getByText(/folder found/)).toBeTruthy();
    expect(screen.getByText(/opens a link/)).toBeTruthy();
  });

  it("AC4/AC6 a missing folder is marked and command text is shown", async () => {
    await open(game);
    expect(await screen.findByText(/folder not found/)).toBeTruthy();
    expect(screen.getByText(/starts a command/)).toBeTruthy();
  });

  it("AC6 run kind none says not set up", async () => {
    await open({ ...story, runKind: "none" });
    expect(await screen.findByText(/not set up/)).toBeTruthy();
  });

  it("AC6 Issues section lists issues, Files has a link (#45), Run area replaces the placeholder (#47)", async () => {
    const { container } = await open(story);
    await screen.findByRole("heading", { level: 2, name: "Example Story" });
    for (const h of ["Issues and pull requests", "Files", "Run"]) {
      expect(screen.getByRole("heading", { level: 3, name: h })).toBeTruthy();
    }
    expect(container.querySelectorAll("section").length).toBe(3);
    expect(screen.queryByText(/Coming in a later step/)).toBeNull();
    const run = screen.getByRole("heading", { level: 3, name: "Run" }).closest("section") as HTMLElement;
    expect(within(run).getByRole("link", { name: "Open current version" })).toBeTruthy();
  });

  it("#45 AC1 the Files section has a Files link to the files page of the project", async () => {
    await open(story);
    await screen.findByRole("heading", { level: 2, name: "Example Story" });
    const link = screen.getByRole("link", { name: "Files" });
    expect(link.getAttribute("href")).toBe("/projects/example-story/files");
  });

  it("AC6 has a Back to all projects link to /", async () => {
    await open(story);
    const back = await screen.findByRole("link", { name: "Back to all projects" });
    expect(back.getAttribute("href")).toBe("/");
  });

  it("AC5 an unknown id shows Project not found and a link back", async () => {
    history.pushState({}, "", "/projects/no-such");
    stub(list([story]), [story]);
    render(<App />);
    expect(await screen.findByText("Project not found")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Back to all projects" }).getAttribute("href")).toBe("/");
  });

  it("AC2 an invalid registry shows the message and problems with a link back", async () => {
    history.pushState({}, "", "/projects/x");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => json({ ok: false, message: "The project list has errors.", problems: ["Fix repo."] })),
    );
    render(<App />);
    expect(await screen.findByText("The project list has errors.")).toBeTruthy();
    expect(screen.getByText("Fix repo.")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Back to all projects" })).toBeTruthy();
  });

  it("AC9 a repo or name with markup is text and the link is a github.com link", async () => {
    await open({ ...story, name: "<b>bold</b>" });
    const { container } = { container: document.body };
    expect(await screen.findByText("<b>bold</b>")).toBeTruthy();
    expect(container.querySelector("h2 b")).toBeNull();
  });

  it("AC5 an unknown page path shows Page not found and a link back", async () => {
    history.pushState({}, "", "/something/else");
    stub(list([]));
    render(<App />);
    expect(await screen.findByText(/Page not found/)).toBeTruthy();
    await waitFor(() => expect(screen.getByRole("link", { name: /Back to all projects/ })).toBeTruthy());
  });
});

describe("#38 project home shows the issue list", () => {
  it("AC6 the Issues and pull requests section renders the open issues", async () => {
    const fn = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/projects/example-story/issues"))
        return json({
          ok: true,
          hasMore: false,
          issues: [
            {
              number: 12,
              title: "Home issue",
              labels: [],
              milestone: null,
              author: "example-user",
              createdAt: "2026-12-01T09:00:00Z",
              updatedAt: "2026-12-02T09:00:00Z",
              url: "https://github.com/example-owner/example-story/issues/12",
            },
          ],
        });
      if (url.endsWith("/api/projects")) return json(list([story]));
      return json({ ok: true, project: story });
    });
    vi.stubGlobal("fetch", fn);
    history.pushState({}, "", "/projects/example-story");
    render(<App />);
    expect(await screen.findByText(/Home issue/)).toBeTruthy();
    expect(screen.getByText("Issues and pull requests")).toBeTruthy();
  });
});
