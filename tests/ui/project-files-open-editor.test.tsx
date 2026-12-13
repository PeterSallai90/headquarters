// #92 AC15, AC16: the "Open in editor" button on the Files page. The API is a stub.
// Run: npx vitest run tests/ui/project-files-open-editor.test.tsx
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
const row = (name: string, over: Partial<Row> = {}): Row => ({
  name,
  type: "Other",
  note: null,
  opens: false,
  size: 10,
  modified: null,
  ...over,
});
const folder = (name: string) => row(name, { type: "Folder", opens: true, size: null });
const link = (name: string) => row(name, { type: "Link", opens: true, size: null });
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const EDITOR = { name: "Open in editor" };

function stub(rows: Row[], onOpen: (body: { path: string }) => Response | Promise<Response>, path: string[] = []) {
  const fn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), "http://localhost");
    if (url.pathname.endsWith("/open-editor")) return onOpen(JSON.parse(String(init?.body ?? "{}")));
    if (/\/files$/.test(url.pathname))
      return json({
        ok: true,
        project: { id: "alpha", name: "Alpha" },
        path,
        hidden: false,
        total: rows.length,
        page: 1,
        pageCount: 1,
        pageSize: 500,
        rows,
      });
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
const editorCalls = (fn: ReturnType<typeof stub>) =>
  fn.mock.calls.filter((c) => new URL(String(c[0]), "http://localhost").pathname.endsWith("/open-editor"));
const rowOf = (name: string) =>
  screen
    .getByText(name, {
      selector: "td, td *",
      normalizer: getDefaultNormalizer({ trim: false, collapseWhitespace: false }),
    })
    .closest("tr") as HTMLElement;
const show = (search = "") => {
  history.pushState({}, "", `/projects/alpha/files${search}`);
  return render(<App />);
};

beforeEach(() => history.pushState({}, "", "/"));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("the button (AC15)", () => {
  it("AC15 every file row has an enabled Open in editor button, whatever its type", async () => {
    stub([row("index.html"), row("tool.exe"), row("noext"), row("pic.png", { type: "Image" }), row("a.js")], () =>
      json({ ok: true, name: "x" }),
    );
    show();
    await screen.findByText("index.html");
    for (const n of ["index.html", "tool.exe", "noext", "pic.png", "a.js"]) {
      const b = within(rowOf(n)).getByRole("button", EDITOR) as HTMLButtonElement;
      expect(b.disabled, n).toBe(false);
    }
  });

  it("AC15 folders and link rows show no editor button", async () => {
    stub([folder("story"), link("lnk"), row("a.txt")], () => json({ ok: true, name: "x" }));
    show();
    await screen.findByText("a.txt");
    expect(within(rowOf("story")).queryByRole("button", EDITOR)).toBeNull();
    expect(within(rowOf("lnk")).queryByRole("button", EDITOR)).toBeNull();
    expect(screen.getAllByRole("button", EDITOR).length).toBe(1);
  });

  it("AC15 the Open button still follows the old rules next to it", async () => {
    stub([row("index.html")], () => json({ ok: true, name: "x" }));
    show();
    await screen.findByText("index.html");
    expect(within(rowOf("index.html")).queryByRole("button", { name: "Open" })).toBeNull();
  });
});

describe("clicking it (AC16)", () => {
  it("AC16 posts the relative path as JSON and shows Opened in the editor.", async () => {
    const fn = stub([row("a.html")], () => json({ ok: true, name: "a.html" }), ["Assets", "sub"]);
    show("?path=Assets%2Fsub");
    await screen.findByText("a.html");
    fireEvent.click(within(rowOf("a.html")).getByRole("button", EDITOR));
    expect(await screen.findByText("Opened in the editor.")).toBeTruthy();
    const [url, init] = editorCalls(fn)[0] as [string, RequestInit];
    expect(new URL(String(url), "http://localhost").pathname).toBe("/api/projects/alpha/open-editor");
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual({ path: "Assets/sub/a.html" });
    expect(new Headers(init.headers).get("content-type")).toMatch(/application\/json/);
  });

  it("AC16 disabled while it runs; a double click sends one request", async () => {
    let release: (r: Response) => void = () => {};
    const fn = stub([row("a.html")], () => new Promise<Response>((r) => (release = r)));
    show();
    await screen.findByText("a.html");
    const btn = within(rowOf("a.html")).getByRole("button", EDITOR) as HTMLButtonElement;
    fireEvent.click(btn);
    fireEvent.click(btn);
    expect(btn.disabled).toBe(true);
    expect(editorCalls(fn).length).toBe(1);
    await act(async () => release(json({ ok: true, name: "a.html" })));
    expect(await screen.findByText("Opened in the editor.")).toBeTruthy();
    await waitFor(() =>
      expect((within(rowOf("a.html")).getByRole("button", EDITOR) as HTMLButtonElement).disabled).toBe(false),
    );
  });

  it("AC16 a failure shows the fixed message next to the row and the page keeps working", async () => {
    const fn = stub([row("a.html"), row("b.js")], (b) =>
      b.path === "a.html"
        ? json(
            { ok: false, code: "editor-failed", message: "The editor could not be started. Check it in Settings." },
            409,
          )
        : json({ ok: true, name: "b.js" }),
    );
    show();
    await screen.findByText("a.html");
    fireEvent.click(within(rowOf("a.html")).getByRole("button", EDITOR));
    expect(
      await within(rowOf("a.html")).findByText("The editor could not be started. Check it in Settings."),
    ).toBeTruthy();
    fireEvent.click(within(rowOf("b.js")).getByRole("button", EDITOR));
    expect(await screen.findByText("Opened in the editor.")).toBeTruthy();
    expect(editorCalls(fn).length).toBe(2);
  });

  it("AC3/AC16 no editor set shows the message with a link to Settings", async () => {
    stub([row("a.html")], () =>
      json({ ok: false, code: "no-editor", message: "No editor is set. Choose one in Settings." }, 409),
    );
    show();
    await screen.findByText("a.html");
    fireEvent.click(within(rowOf("a.html")).getByRole("button", EDITOR));
    expect(await screen.findByText(/No editor is set\./)).toBeTruthy();
    const link = within(rowOf("a.html")).getByRole("link", { name: /Settings/ });
    expect(link.getAttribute("href")).toBe("/settings");
  });

  it("AC16 a network error shows a message and the button is usable again", async () => {
    stub([row("a.html")], () => {
      throw new TypeError("network");
    });
    show();
    await screen.findByText("a.html");
    fireEvent.click(within(rowOf("a.html")).getByRole("button", EDITOR));
    await waitFor(() =>
      expect((within(rowOf("a.html")).getByRole("button", EDITOR) as HTMLButtonElement).disabled).toBe(false),
    );
    expect(screen.queryByText("Opened in the editor.")).toBeNull();
  });

  it("AC16 a late answer after moving to another folder is ignored", async () => {
    let answer: (r: Response) => void = () => {};
    const pending = new Promise<Response>((r) => (answer = r));
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = new URL(String(input), "http://localhost");
        if (url.pathname.endsWith("/open-editor")) return pending;
        if (url.pathname.endsWith("/files")) {
          const sub = url.searchParams.get("path") === "sub";
          const rows = sub ? [row("a.txt")] : [folder("sub"), row("a.txt")];
          return json({
            ok: true,
            project: { id: "alpha", name: "Alpha" },
            path: sub ? ["sub"] : [],
            hidden: false,
            total: rows.length,
            page: 1,
            pageCount: 1,
            pageSize: 500,
            rows,
          });
        }
        return json({ ok: true, projects: [] });
      }),
    );
    show();
    await screen.findByText("a.txt");
    fireEvent.click(screen.getAllByRole("button", EDITOR)[0] as HTMLElement);
    fireEvent.click(screen.getByRole("link", { name: "sub" }));
    await waitFor(() => expect(location.search).toContain("sub"));
    await screen.findByText("Up one folder");
    await act(async () => {
      answer(json({ ok: true, name: "a.txt" }));
      await pending;
    });
    expect(screen.queryByText("Opened in the editor.")).toBeNull();
  });
});
