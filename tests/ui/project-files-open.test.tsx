// #46 AC1, AC2, AC7, AC8: the Open button on the Files page. The API is a stub.
// Run: npx vitest run tests/ui/project-files-open.test.tsx
import { act, cleanup, fireEvent, getDefaultNormalizer, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as appModule from "../../src/ui/App.tsx";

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
  type: "Other",
  note: null,
  opens: false,
  size: 10,
  modified: MOD,
  ...over,
});
const folder = (name: string) => row(name, { type: "Folder", opens: true, size: null });
const link = (name: string, opens: boolean, note: string | null = null) =>
  row(name, { type: "Link", opens, note, size: null });
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const NO_OPEN = "This type cannot be opened from here.";

function listing(rows: Row[], path: string[] = []) {
  return {
    ok: true,
    project: { id: "alpha", name: "Alpha" },
    path,
    hidden: false,
    total: rows.length,
    page: 1,
    pageCount: 1,
    pageSize: 500,
    rows,
  };
}
function stub(rows: Row[], onOpen: (body: { path: string }) => Response | Promise<Response>, path: string[] = []) {
  const fn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), "http://localhost");
    if (/\/api\/projects\/[^/]+\/open$/.test(url.pathname)) {
      return onOpen(JSON.parse(String(init?.body ?? "{}")));
    }
    if (/\/api\/projects\/[^/]+\/files$/.test(url.pathname)) return json(listing(rows, path));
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
const openCalls = (fn: ReturnType<typeof stub>) =>
  fn.mock.calls.filter((c) => new URL(String(c[0]), "http://localhost").pathname.endsWith("/open"));
const show = (search = "") => {
  history.pushState({}, "", `/projects/alpha/files${search}`);
  return render(<App />);
};
const rowOf = (name: string) => {
  const cell = screen.getByText(name, {
    selector: "td, td *",
    normalizer: getDefaultNormalizer({ trim: false, collapseWhitespace: false }),
  });
  return cell.closest("tr") as HTMLElement;
};

beforeEach(() => history.pushState({}, "", "/"));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Open button (AC1)", () => {
  it("AC1 shows Open for a folder, a folder link, allowed files in any case and a file link; a note elsewhere", async () => {
    stub(
      [
        folder("story"),
        link("lnkdir", true),
        row("cover.PNG", { type: "Image" }),
        row("a.exe.png", { type: "Image" }),
        link("alias.png", false),
        row("tool.bat"),
        row("a.png.exe"),
        row("noext"),
        row("a.png "),
        row("a.exe"),
      ],
      () => json({ ok: true, name: "x" }),
    );
    show();
    await screen.findByText("tool.bat");
    for (const n of ["story", "lnkdir", "cover.PNG", "a.exe.png", "alias.png"]) {
      expect(within(rowOf(n)).getByRole("button", { name: "Open" }), n).toBeTruthy();
      expect(within(rowOf(n)).queryByText(NO_OPEN), n).toBeNull();
    }
    for (const n of ["tool.bat", "a.png.exe", "noext", "a.png ", "a.exe"]) {
      expect(within(rowOf(n)).queryByRole("button", { name: "Open" }), n).toBeNull();
      expect(within(rowOf(n)).getByText(NO_OPEN), n).toBeTruthy();
    }
  });

  it("AC1 rows that carry a note (refused link, unreadable, not available) have no Open button", async () => {
    stub(
      [
        link("out.png", false, "refused-link"),
        row("bad.png", { note: "unreadable" }),
        row("gone.png", { note: "not-available" }),
      ],
      () => json({ ok: true, name: "x" }),
    );
    show();
    await screen.findByText("out.png");
    expect(screen.queryAllByRole("button", { name: "Open" }).length).toBe(0);
  });
});

describe("clicking Open (AC2, AC7, AC8)", () => {
  it("AC2 posts the relative path as JSON and shows Opened <name>.", async () => {
    const fn = stub([row("cover.png", { type: "Image" })], () => json({ ok: true, name: "cover.png" }), [
      "Assets",
      "sub",
    ]);
    show("?path=Assets%2Fsub");
    const r = await screen.findByText("cover.png");
    fireEvent.click(within(r.closest("tr") as HTMLElement).getByRole("button", { name: "Open" }));
    expect(await screen.findByText("Opened cover.png.")).toBeTruthy();
    const calls = openCalls(fn);
    expect(calls.length).toBe(1);
    const [url, init] = calls[0] as [string, RequestInit];
    expect(new URL(String(url), "http://localhost").pathname).toBe("/api/projects/alpha/open");
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual({ path: "Assets/sub/cover.png" });
    expect(new Headers(init.headers).get("content-type")).toMatch(/application\/json/);
  });

  it("AC2 a folder row sends its own path", async () => {
    const fn = stub([folder("story")], () => json({ ok: true, name: "story" }));
    show();
    await screen.findByText("story");
    fireEvent.click(within(rowOf("story")).getByRole("button", { name: "Open" }));
    expect(await screen.findByText("Opened story.")).toBeTruthy();
    expect(JSON.parse(String((openCalls(fn)[0] as [string, RequestInit])[1].body))).toEqual({ path: "story" });
  });

  it("AC8 the button is disabled at once and a double click sends one request", async () => {
    let release: (r: Response) => void = () => {};
    const fn = stub([row("cover.png", { type: "Image" })], () => new Promise<Response>((r) => (release = r)));
    show();
    await screen.findByText("cover.png");
    const btn = within(rowOf("cover.png")).getByRole("button", { name: "Open" }) as HTMLButtonElement;
    fireEvent.click(btn);
    fireEvent.click(btn);
    expect(btn.disabled).toBe(true);
    expect(openCalls(fn).length).toBe(1);
    await act(async () => release(json({ ok: true, name: "cover.png" })));
    expect(await screen.findByText("Opened cover.png.")).toBeTruthy();
    await waitFor(() =>
      expect((within(rowOf("cover.png")).getByRole("button", { name: "Open" }) as HTMLButtonElement).disabled).toBe(
        false,
      ),
    );
  });

  it("AC7 a refusal or failure shows the message of the answer next to the row, and the page stays usable", async () => {
    const fn = stub([row("a.png", { type: "Image" }), row("b.png", { type: "Image" })], (b) =>
      b.path === "a.png"
        ? json({ ok: false, code: "no-app", message: "No program is set to open this type on this PC." }, 409)
        : json({ ok: true, name: "b.png" }),
    );
    show();
    await screen.findByText("a.png");
    fireEvent.click(within(rowOf("a.png")).getByRole("button", { name: "Open" }));
    expect(await within(rowOf("a.png")).findByText("No program is set to open this type on this PC.")).toBeTruthy();
    fireEvent.click(within(rowOf("b.png")).getByRole("button", { name: "Open" }));
    expect(await screen.findByText("Opened b.png.")).toBeTruthy();
    expect(openCalls(fn).length).toBe(2);
  });

  it("AC8 a file that is gone shows That file no longer exists. (404 JSON)", async () => {
    stub([row("a.png", { type: "Image" })], () =>
      json({ ok: false, code: "missing", message: "That file no longer exists." }, 404),
    );
    show();
    await screen.findByText("a.png");
    fireEvent.click(within(rowOf("a.png")).getByRole("button", { name: "Open" }));
    expect(await screen.findByText("That file no longer exists.")).toBeTruthy();
  });

  it("AC7 a plain-text 404 (unknown project) shows Project not found.", async () => {
    stub(
      [row("a.png", { type: "Image" })],
      () => new Response("Project not found", { status: 404, headers: { "content-type": "text/plain" } }),
    );
    show();
    await screen.findByText("a.png");
    fireEvent.click(within(rowOf("a.png")).getByRole("button", { name: "Open" }));
    expect(await screen.findByText("Project not found.")).toBeTruthy();
  });

  it("AC7 a network failure shows a plain message without details and re-enables the button", async () => {
    stub([row("a.png", { type: "Image" })], () => {
      throw new TypeError("SENTINEL-network C:\\secret");
    });
    show();
    await screen.findByText("a.png");
    fireEvent.click(within(rowOf("a.png")).getByRole("button", { name: "Open" }));
    await waitFor(() => expect(screen.queryByText(/SENTINEL/)).toBeNull());
    await waitFor(() =>
      expect((within(rowOf("a.png")).getByRole("button", { name: "Open" }) as HTMLButtonElement).disabled).toBe(false),
    );
    expect(within(rowOf("a.png")).getByText(/could not be opened/i)).toBeTruthy();
  });

  it("AC7 the message of the answer is shown as text, not as markup", async () => {
    stub([row("a.png", { type: "Image" })], () =>
      json({ ok: false, code: "failed", message: "<img src=x onerror=alert(1)>" }, 500),
    );
    const { container } = show();
    await screen.findByText("a.png");
    fireEvent.click(within(rowOf("a.png")).getByRole("button", { name: "Open" }));
    expect(await screen.findByText("<img src=x onerror=alert(1)>")).toBeTruthy();
    expect(container.querySelector("img")).toBeNull();
  });
});
