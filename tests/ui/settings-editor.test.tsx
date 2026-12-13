// #92 AC1, AC2: the Editor section of the Settings page. The API is a stub.
// Run: npx vitest run tests/ui/settings-editor.test.tsx
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as appModule from "../../src/ui/App.tsx";

const App = ((appModule as Record<string, unknown>).default ??
  (appModule as Record<string, unknown>).App) as () => React.JSX.Element;
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const settings = (over: Record<string, unknown> = {}) => ({
  backupFolder: null,
  problem: null,
  warnings: [],
  notice: null,
  folderDialog: false,
  editor: null,
  ...over,
});
type Handler = (url: URL, init: RequestInit | undefined) => Response | Promise<Response>;
function stub(handler: Handler) {
  const fn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
    handler(new URL(String(input), "http://localhost"), init),
  );
  vi.stubGlobal("fetch", fn);
  return fn;
}
const posts = (fn: ReturnType<typeof stub>, suffix: string) =>
  fn.mock.calls.filter(
    (c) =>
      (c[1] as RequestInit | undefined)?.method === "POST" &&
      new URL(String(c[0]), "http://localhost").pathname === suffix,
  );
const open = () => {
  history.pushState({}, "", "/settings");
  return render(<App />);
};
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  history.pushState({}, "", "/");
});

describe("Editor setting", () => {
  it("AC1 shows 'Editor: not set' when none is saved", async () => {
    stub(() => json(settings()));
    open();
    expect(await screen.findByText(/Editor: not set/)).toBeTruthy();
  });

  it("AC1/AC3 shows the saved program path (the one place it may be shown)", async () => {
    stub(() => json(settings({ editor: "C:\\Tools\\ed.exe" })));
    open();
    expect(await screen.findByText(/C:\\Tools\\ed\.exe/)).toBeTruthy();
  });

  it("AC1 saving posts exactly { path } to /api/settings/editor and shows the new value", async () => {
    let saved: string | null = null;
    const fn = stub((url, init) => {
      if (url.pathname === "/api/settings/editor") {
        saved = (JSON.parse(String(init?.body)) as { path: string }).path;
        return json({ ok: true, editor: saved });
      }
      return json(settings({ editor: saved }));
    });
    open();
    await screen.findByText(/Editor: not set/);
    fireEvent.change(screen.getByLabelText("Program path"), { target: { value: "C:\\Tools\\ed.exe" } });
    fireEvent.click(screen.getByRole("button", { name: "Save editor" }));
    await waitFor(() => expect(posts(fn, "/api/settings/editor").length).toBe(1));
    expect(JSON.parse(String((posts(fn, "/api/settings/editor")[0] as [string, RequestInit])[1].body))).toEqual({
      path: "C:\\Tools\\ed.exe",
    });
    expect(await screen.findByText(/Editor: C:\\Tools\\ed\.exe/)).toBeTruthy();
  });

  it("AC2 a refused path shows the fixed message and keeps the old value", async () => {
    stub((url) =>
      url.pathname === "/api/settings/editor"
        ? json({ ok: false, code: "not-exe", message: "Choose a program file ending in .exe." }, 400)
        : json(settings({ editor: "C:\\Old\\old.exe" })),
    );
    open();
    await screen.findByText(/C:\\Old\\old\.exe/);
    fireEvent.change(screen.getByLabelText("Program path"), { target: { value: "C:\\x.bat" } });
    fireEvent.click(screen.getByRole("button", { name: "Save editor" }));
    expect(await screen.findByText("Choose a program file ending in .exe.")).toBeTruthy();
    expect(screen.getByText(/C:\\Old\\old\.exe/)).toBeTruthy();
  });

  it("AC1 Browse is offered only when the file dialog is available and puts the answer into a save", async () => {
    stub(() => json(settings({ folderDialog: false })));
    open();
    await screen.findByText(/Editor: not set/);
    expect(screen.queryByRole("button", { name: "Browse..." })).toBeNull();
    cleanup();
    const fn = stub((url) =>
      url.pathname === "/api/settings/editor-dialog"
        ? json({ ok: true, path: "C:\\Tools\\ed.exe" })
        : url.pathname === "/api/settings/editor"
          ? json({ ok: true, editor: "C:\\Tools\\ed.exe" })
          : json(settings({ folderDialog: true })),
    );
    open();
    fireEvent.click(await screen.findByRole("button", { name: "Browse..." }));
    await waitFor(() => expect(posts(fn, "/api/settings/editor").length).toBe(1));
    expect(posts(fn, "/api/settings/editor-dialog").length).toBe(1);
  });
});
