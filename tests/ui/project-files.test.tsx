// #45: the Files page. The API is a stub. Run: npx vitest run tests/ui/project-files.test.tsx
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { formatDateTime } from "../../src/shared/format.ts";
import * as appModule from "../../src/ui/App.tsx";
import { matchRoute, navigate } from "../../src/ui/router.tsx";

const App = ((appModule as Record<string, unknown>).default ??
  (appModule as Record<string, unknown>).App) as () => React.JSX.Element;

type Row = {
  name: string;
  type: string;
  note: string | null;
  opens: boolean;
  size: number | null;
  modified: string | null;
};
const MOD = new Date(2026, 0, 2, 3, 4).toISOString();
const row = (name: string, over: Partial<Row> = {}): Row => ({
  name,
  type: "Text",
  note: null,
  opens: false,
  size: 4210,
  modified: MOD,
  ...over,
});
const folder = (name: string) => row(name, { type: "Folder", opens: true, size: null });
function ok(over: Record<string, unknown> = {}) {
  const rows = (over.rows as Row[] | undefined) ?? [];
  return {
    ok: true,
    project: { id: "alpha", name: "Alpha" },
    path: [],
    hidden: false,
    total: rows.length,
    page: 1,
    pageCount: 1,
    pageSize: 500,
    rows,
    ...over,
  };
}
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const plain404 = () => new Response("Project not found", { status: 404, headers: { "content-type": "text/plain" } });

/** Answers /api/projects/alpha/files by its query; anything else (project home) by the summary. */
function stub(answer: (params: URLSearchParams) => Response | Promise<Response>) {
  const fn = vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(String(input), "http://localhost");
    if (/\/api\/projects\/[^/]+\/files$/.test(url.pathname)) return answer(url.searchParams);
    if (/\/api\/projects\/[^/]+$/.test(url.pathname))
      return json({
        ok: true,
        project: { id: "alpha", name: "Alpha", repo: "o/alpha", runKind: "none", folderFound: true },
      });
    return json({ ok: true, projects: [] });
  });
  vi.stubGlobal("fetch", fn);
  return fn;
}
const filesCalls = (fn: ReturnType<typeof stub>) =>
  fn.mock.calls.map((c) => new URL(String(c[0]), "http://localhost")).filter((u) => u.pathname.endsWith("/files"));
const open = (search = "") => {
  history.pushState({}, "", `/projects/alpha/files${search}`);
  return render(<App />);
};
const hrefOf = (el: HTMLElement) => new URL(el.getAttribute("href") ?? "", "http://localhost");

beforeEach(() => history.pushState({}, "", "/"));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("routes", () => {
  it("AC2 matchRoute maps the files path to the files page", () => {
    expect(matchRoute("/projects/a/files")).toEqual({ page: "files", id: "a" });
    expect(matchRoute("/projects/a/files/y")).toEqual({ page: "not-found" });
    expect(matchRoute("/projects/x.y/files")).toEqual({ page: "not-found" });
  });
});

describe("table (AC1, AC3)", () => {
  it("AC1 shows the columns and one row per entry in the order of the answer", async () => {
    stub(() =>
      json(ok({ rows: [folder("story"), row("intro.ink"), row("pic.png", { type: "Image", size: 2_500_000 })] })),
    );
    open();
    await screen.findByText("intro.ink");
    const headers = screen.getAllByRole("columnheader").map((h) => h.textContent);
    expect(headers).toEqual(["Name", "Type", "Size", "Last changed"]);
    const rows = screen.getAllByRole("row").slice(1);
    expect(rows.map((r) => r.textContent)).toEqual([
      `storyFolder-${formatDateTime(MOD)}`,
      `intro.inkText4.2 KB${formatDateTime(MOD)}`,
      `pic.pngImage2.5 MB${formatDateTime(MOD)}`,
    ]);
    expect(formatDateTime(MOD)).toBe("2026-01-02 03:04");
  });

  it("AC3 a row that was not read shows - for size and date", async () => {
    stub(() => json(ok({ rows: [row("x.txt", { note: "unreadable", size: null, modified: null })] })));
    open();
    await screen.findByText("x.txt");
    const r = screen.getAllByRole("row")[1] as HTMLElement;
    expect(within(r).getAllByText("-").length).toBe(2);
  });

  it("AC1 the page asks the API once with the project id and no extra parameters at the top", async () => {
    const fn = stub(() => json(ok({ rows: [row("a.txt")] })));
    open();
    await screen.findByText("a.txt");
    const calls = filesCalls(fn);
    expect(calls.length).toBe(1);
    expect(calls[0]?.pathname).toBe("/api/projects/alpha/files");
    expect(calls[0]?.search).toBe("");
  });
});

describe("navigation (AC2)", () => {
  it("AC2 a folder name is a link to its address; clicking it loads that folder", async () => {
    const fn = stub((p) =>
      p.get("path") === "story"
        ? json(ok({ path: ["story"], rows: [row("intro.ink")] }))
        : json(ok({ rows: [folder("story")] })),
    );
    open();
    const link = await screen.findByRole("link", { name: "story" });
    expect(hrefOf(link).pathname).toBe("/projects/alpha/files");
    expect(hrefOf(link).searchParams.get("path")).toBe("story");
    fireEvent.click(link);
    expect(await screen.findByText("intro.ink")).toBeTruthy();
    expect(window.location.pathname).toBe("/projects/alpha/files");
    expect(new URLSearchParams(window.location.search).get("path")).toBe("story");
    expect(filesCalls(fn).at(-1)?.searchParams.get("path")).toBe("story");
  });

  it("AC2 the path line shows project and segments, each part is a link; the last one too", async () => {
    stub(() => json(ok({ path: ["story", "en"], rows: [row("x.txt")] })));
    open("?path=story%2Fen");
    await screen.findByText("x.txt");
    const alpha = screen.getByRole("link", { name: "Alpha" });
    const story = screen.getByRole("link", { name: "story" });
    const en = screen.getByRole("link", { name: "en" });
    expect(hrefOf(alpha).pathname).toBe("/projects/alpha/files");
    expect(hrefOf(alpha).searchParams.has("path")).toBe(false);
    expect(hrefOf(story).searchParams.get("path")).toBe("story");
    expect(hrefOf(en).searchParams.get("path")).toBe("story/en");
    expect(document.body.textContent).toMatch(/Alpha\s*\/\s*story\s*\/\s*en/);
  });

  it("AC2 'Up one folder' is missing in the top folder and links to the parent elsewhere", async () => {
    stub((p) => json(ok({ path: p.get("path") ? (p.get("path") as string).split("/") : [], rows: [row("x.txt")] })));
    const view = open();
    await screen.findByText("x.txt");
    expect(screen.queryByRole("link", { name: "Up one folder" })).toBeNull();
    view.unmount();
    open("?path=story%2Fen");
    const up = await screen.findByRole("link", { name: "Up one folder" });
    expect(hrefOf(up).searchParams.get("path")).toBe("story");
    cleanup();
    open("?path=story");
    const up1 = await screen.findByRole("link", { name: "Up one folder" });
    expect(hrefOf(up1).searchParams.has("path")).toBe(false);
  });

  it("AC2 the browser back button shows the previous folder again", async () => {
    stub((p) =>
      p.get("path") === "story"
        ? json(ok({ path: ["story"], rows: [row("inside.txt")] }))
        : json(ok({ rows: [folder("story")] })),
    );
    open();
    fireEvent.click(await screen.findByRole("link", { name: "story" }));
    await screen.findByText("inside.txt");
    act(() => history.back());
    await waitFor(() => expect(screen.queryByText("inside.txt")).toBeNull());
    expect(await screen.findByRole("link", { name: "story" })).toBeTruthy();
    expect(window.location.search).toBe("");
  });

  it("AC2 an older slow answer never replaces a newer one", async () => {
    let releaseOld: (r: Response) => void = () => {};
    stub((p) =>
      p.get("path") === "a"
        ? new Promise<Response>((res) => {
            releaseOld = res;
          })
        : json(ok({ path: ["b"], rows: [row("from-b.txt")] })),
    );
    open("?path=a");
    await waitFor(() => expect(window.location.search).toBe("?path=a"));
    act(() => navigate("/projects/alpha/files?path=b"));
    await screen.findByText("from-b.txt");
    await act(async () => {
      releaseOld(json(ok({ path: ["a"], rows: [row("from-a.txt")] })));
      await Promise.resolve();
    });
    expect(screen.queryByText("from-a.txt")).toBeNull();
    expect(screen.getByText("from-b.txt")).toBeTruthy();
  });

  it("AC2 the query is passed to the API unchanged (path, page, hidden)", async () => {
    const fn = stub(() =>
      json(ok({ path: ["Ő mappa"], page: 2, pageCount: 3, hidden: true, total: 1200, rows: [row("x.txt")] })),
    );
    open("?path=%C5%90%20mappa%2Fa%2Bb&page=2&hidden=1");
    await screen.findByText("x.txt");
    const c = filesCalls(fn)[0] as URL;
    expect(c.searchParams.get("path")).toBe("Ő mappa/a+b");
    expect(c.searchParams.get("page")).toBe("2");
    expect(c.searchParams.get("hidden")).toBe("1");
  });
});

describe("hidden switch (AC5)", () => {
  it("AC5 'Show hidden entries' is a checkbox, off by default; turning it on reloads with hidden=1 and page 1", async () => {
    const fn = stub((p) =>
      json(ok({ hidden: p.get("hidden") === "1", rows: p.get("hidden") === "1" ? [folder(".git")] : [row("a.txt")] })),
    );
    open();
    const box = (await screen.findByRole("checkbox", { name: "Show hidden entries" })) as HTMLInputElement;
    expect(box.checked).toBe(false);
    fireEvent.click(box);
    await screen.findByRole("link", { name: ".git" });
    expect(new URLSearchParams(window.location.search).get("hidden")).toBe("1");
    expect(new URLSearchParams(window.location.search).has("page")).toBe(false);
    expect(filesCalls(fn).at(-1)?.searchParams.get("hidden")).toBe("1");
    expect(((await screen.findByRole("checkbox", { name: "Show hidden entries" })) as HTMLInputElement).checked).toBe(
      true,
    );
  });

  it("AC5 the switch is kept when a folder is opened", async () => {
    stub(() => json(ok({ hidden: true, rows: [folder("story")] })));
    open("?hidden=1");
    const link = await screen.findByRole("link", { name: "story" });
    expect(hrefOf(link).searchParams.get("hidden")).toBe("1");
  });
});

describe("empty and large (AC6, AC7)", () => {
  it("AC6 an empty folder shows the sentence and no table", async () => {
    stub(() => json(ok({ rows: [], total: 0 })));
    const { container } = open();
    expect(await screen.findByText("This folder is empty.")).toBeTruthy();
    expect(container.querySelector("table")).toBeNull();
    expect(screen.getByRole("checkbox", { name: "Show hidden entries" })).toBeTruthy();
  });

  it("AC7 page 2 of 20 shows the range text and Previous and Next links that carry the page", async () => {
    stub(() => json(ok({ total: 10000, page: 2, pageCount: 20, rows: [row("x.txt")] })));
    open("?page=2");
    expect(await screen.findByText("Showing 501-1000 of 10,000")).toBeTruthy();
    const prev = screen.getByRole("link", { name: "Previous" });
    const next = screen.getByRole("link", { name: "Next" });
    expect(hrefOf(prev).searchParams.has("page")).toBe(false); // page 1 is the default
    expect(hrefOf(next).searchParams.get("page")).toBe("3");
  });

  it("AC7 first page has no Previous, last page has no Next; the switch and path stay in the links", async () => {
    stub((p) =>
      json(
        ok({
          path: ["big"],
          hidden: true,
          total: 10000,
          page: p.get("page") === "20" ? 20 : 1,
          pageCount: 20,
          rows: [row("x.txt")],
        }),
      ),
    );
    const first = open("?path=big&hidden=1");
    expect(await screen.findByText("Showing 1-500 of 10,000")).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Previous" })).toBeNull();
    const next = screen.getByRole("link", { name: "Next" });
    expect(hrefOf(next).searchParams.get("page")).toBe("2");
    expect(hrefOf(next).searchParams.get("path")).toBe("big");
    expect(hrefOf(next).searchParams.get("hidden")).toBe("1");
    first.unmount();
    open("?path=big&hidden=1&page=20");
    expect(await screen.findByText("Showing 9501-10000 of 10,000")).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Next" })).toBeNull();
    expect(hrefOf(screen.getByRole("link", { name: "Previous" })).searchParams.get("page")).toBe("19");
  });

  it("AC7 a single page shows neither the range text nor Previous and Next", async () => {
    stub(() => json(ok({ rows: [row("x.txt")] })));
    open();
    await screen.findByText("x.txt");
    expect(screen.queryByText(/Showing/)).toBeNull();
    expect(screen.queryByRole("link", { name: "Previous" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Next" })).toBeNull();
  });
});

describe("links, unreadable, files, markup (AC8, AC9, AC11, AC12)", () => {
  it("AC8/AC9 refused, unreadable and not available rows carry a grey note and no link", async () => {
    stub(() =>
      json(
        ok({
          rows: [
            row("out", { type: "Link", note: "refused-link", size: null, modified: null }),
            row("locked", { type: "Folder", note: "unreadable", size: null, modified: null }),
            row("bad.", { note: "not-available", size: null, modified: null }),
            row("lnk", { type: "Link", opens: true, size: null }),
          ],
        }),
      ),
    );
    open();
    await screen.findByText("bad.");
    const body = document.body.textContent ?? "";
    expect(body).toContain("Refused: points outside the project");
    expect(body).toContain("Cannot be read");
    expect(body).toContain("Not available");
    for (const n of ["out", "locked", "bad."]) expect(screen.queryByRole("link", { name: n })).toBeNull();
    expect(screen.getByRole("link", { name: "lnk" })).toBeTruthy();
    expect(screen.getAllByText("Link").length).toBe(2);
  });

  it("AC11 a file name is never a link", async () => {
    stub(() => json(ok({ rows: [row("a.txt"), row("b.png", { type: "Image" })] })));
    open();
    await screen.findByText("a.txt");
    const rows = screen.getAllByRole("row").slice(1);
    for (const r of rows) expect(within(r).queryByRole("link")).toBeNull();
  });

  it("AC12 a name with markup is shown as text and creates no element", async () => {
    stub(() =>
      json(ok({ rows: [row("<img src=x onerror=alert(1)>"), row("árvíztűrő tükörfúrógép.txt"), folder("Ő mappa")] })),
    );
    const { container } = open();
    expect(await screen.findByText("<img src=x onerror=alert(1)>")).toBeTruthy();
    expect(container.querySelector("img")).toBeNull();
    expect(screen.getByText("árvíztűrő tükörfúrógép.txt")).toBeTruthy();
    const link = screen.getByRole("link", { name: "Ő mappa" });
    expect(hrefOf(link).searchParams.get("path")).toBe("Ő mappa");
  });

  it("AC12 a path segment with markup in the path line is text too", async () => {
    stub(() => json(ok({ path: ["<b>x</b>"], rows: [row("a.txt")] })));
    const { container } = open("?path=%3Cb%3Ex%3C%2Fb%3E");
    await screen.findByText("a.txt");
    expect(container.querySelector("b")).toBeNull();
    expect(screen.getByText("<b>x</b>")).toBeTruthy();
  });
});

describe("messages (AC10)", () => {
  const SENTENCE = "The folder of this project was not found. Check the project list.";

  it("AC10 a 404 shows the plain sentence, no table and a link back to the project", async () => {
    stub(() => plain404());
    const { container } = open();
    expect(await screen.findByText(SENTENCE)).toBeTruthy();
    expect(container.querySelector("table")).toBeNull();
    expect(screen.getAllByRole("link").some((a) => a.getAttribute("href") === "/projects/alpha")).toBe(true);
  });

  it("AC10 an invalid registry shows the same sentence and no table", async () => {
    stub(() => json({ ok: false, kind: "registry", message: "The project list has errors.", problems: ["x"] }));
    const { container } = open();
    expect(await screen.findByText(SENTENCE)).toBeTruthy();
    expect(container.querySelector("table")).toBeNull();
  });

  it("AC10 not-found shows its message and a link to the top folder", async () => {
    stub(() => json({ ok: false, kind: "not-found", message: "This folder was not found." }));
    const { container } = open("?path=missing");
    expect(await screen.findByText("This folder was not found.")).toBeTruthy();
    expect(container.querySelector("table")).toBeNull();
    const top = screen.getAllByRole("link").find((a) => a.getAttribute("href") === "/projects/alpha/files");
    expect(top).toBeTruthy();
  });

  it("AC4 a refused path shows the message and a link to the top folder", async () => {
    stub(() => json({ ok: false, kind: "refused", message: "The path leaves the project folder." }, 400));
    const { container } = open("?path=..");
    expect(await screen.findByText("The path leaves the project folder.")).toBeTruthy();
    expect(container.querySelector("table")).toBeNull();
    expect(screen.getAllByRole("link").some((a) => a.getAttribute("href") === "/projects/alpha/files")).toBe(true);
  });

  it("AC9 an unreadable folder shows its message and no table", async () => {
    stub(() => json({ ok: false, kind: "unreadable", message: "This folder cannot be read." }));
    const { container } = open("?path=locked");
    expect(await screen.findByText("This folder cannot be read.")).toBeTruthy();
    expect(container.querySelector("table")).toBeNull();
  });

  it("AC10 a network failure shows 'Could not load the files.'", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Promise.reject(new TypeError("Failed to fetch"))),
    );
    open();
    expect(await screen.findByText("Could not load the files.")).toBeTruthy();
  });

  it("#87 a late 404 for a folder already left does not change the page", async () => {
    let late: (r: Response) => void = () => {};
    stub((params) => {
      if (params.get("path") === "old") return new Promise<Response>((r) => (late = r));
      return json(ok({ rows: [row("fresh.txt")] }));
    });
    open("?path=old");
    await act(async () => navigate("/projects/alpha/files"));
    expect(await screen.findByText("fresh.txt")).toBeTruthy();
    await act(async () => late(plain404()));
    expect(screen.getByText("fresh.txt")).toBeTruthy();
    expect(screen.queryByText(/was not found/)).toBeNull();
  });
});
