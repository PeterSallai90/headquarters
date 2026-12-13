// #73 AC1-AC5, AC8: the Browse... button on the Settings page. Fetch is stubbed.
// Run: npx vitest run tests/ui/settings-dialog.test.tsx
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
  folderDialog: true,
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
const posts = (fn: ReturnType<typeof stub>, p: string) =>
  fn.mock.calls.filter((c) => (c[1] as RequestInit | undefined)?.method === "POST" && String(c[0]) === p);
const DIALOG = "/api/settings/folder-dialog";
const SAVE = "/api/settings/backup-folder";
const openSettings = () => {
  history.pushState({}, "", "/settings");
  return render(<App />);
};
const browse = () => screen.findByRole("button", { name: /^Browse/ });
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  history.pushState({}, "", "/");
});

describe("Browse button", () => {
  it("AC1 is shown when the server says the folder window is available, next to the existing controls", async () => {
    stub(() => json(settings()));
    openSettings();
    expect(await browse()).toBeTruthy();
    expect(screen.getByRole("textbox")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Save" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Choose folder" })).toBeTruthy();
  });

  it("AC7 is absent when folderDialog is false or missing; the rest stays", async () => {
    stub(() => json(settings({ folderDialog: false })));
    openSettings();
    expect(await screen.findByRole("button", { name: "Choose folder" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Browse/ })).toBeNull();
  });

  it("AC2 AC5 while the window is open the button is disabled and the hint is shown, then both go away", async () => {
    let release: (r: Response) => void = () => {};
    stub((url, init) => {
      if (url.pathname === DIALOG) return new Promise<Response>((r) => (release = r));
      if (!init?.method) return json(settings());
      return json({});
    });
    openSettings();
    fireEvent.click(await browse());
    expect(await screen.findByText(/folder window opened on this PC/i)).toBeTruthy();
    expect((screen.getByRole("button", { name: /^Browse/ }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "Save" }) as HTMLButtonElement).disabled).toBe(true);
    release(json({ ok: true, folder: null }));
    await waitFor(() => expect(screen.queryByText(/folder window opened on this PC/i)).toBeNull());
    expect((screen.getByRole("button", { name: /^Browse/ }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("AC2 the request is a JSON POST with an empty object body", async () => {
    const fn = stub((url, init) =>
      url.pathname === DIALOG ? json({ ok: true, folder: null }) : init?.method ? json({}) : json(settings()),
    );
    openSettings();
    fireEvent.click(await browse());
    await waitFor(() => expect(posts(fn, DIALOG).length).toBe(1));
    const init = posts(fn, DIALOG)[0]?.[1] as RequestInit;
    expect(new Headers(init.headers).get("content-type")).toContain("application/json");
    expect(JSON.parse(String(init.body))).toEqual({});
  });

  it("AC3 a chosen folder is saved with exactly that path, then Saved and the folder are shown", async () => {
    const folder = "D:\\Mentés\\HQ Backups";
    const fn = stub((url, init) => {
      if (url.pathname === DIALOG) return json({ ok: true, folder });
      if (url.pathname === SAVE) return json({ ok: true, backupFolder: folder, warnings: [] });
      return init?.method ? json({}) : json(settings());
    });
    openSettings();
    fireEvent.click(await browse());
    expect(await screen.findByText(/Saved/)).toBeTruthy();
    expect(screen.getAllByText(/HQ Backups/).length).toBeGreaterThan(0);
    const sent = posts(fn, SAVE);
    expect(sent.length).toBe(1);
    expect(JSON.parse(String(((sent[0] as unknown[])[1] as RequestInit).body))).toEqual({ folder });
  });

  it("AC3 when the save is refused the field keeps the chosen folder and shows the server's text", async () => {
    const folder = "C:\\Dev\\project";
    stub((url, init) => {
      if (url.pathname === DIALOG) return json({ ok: true, folder });
      if (url.pathname === SAVE)
        return json({ ok: false, code: "project-folder", message: "That is a project folder." }, 400);
      return init?.method ? json({}) : json(settings());
    });
    openSettings();
    fireEvent.click(await browse());
    expect(await screen.findByText("That is a project folder.")).toBeTruthy();
    expect((screen.getByRole("textbox") as HTMLInputElement).value).toBe(folder);
  });

  it("AC4 cancelling changes nothing: typed text stays, no save, no error", async () => {
    const fn = stub((url, init) => {
      if (url.pathname === DIALOG) return json({ ok: true, folder: null });
      return init?.method ? json({}) : json(settings());
    });
    openSettings();
    const field = await screen.findByRole("textbox");
    fireEvent.change(field, { target: { value: "E:\\typed" } });
    fireEvent.click(await browse());
    await waitFor(() => expect(posts(fn, DIALOG).length).toBe(1));
    await waitFor(() =>
      expect((screen.getByRole("button", { name: /^Browse/ }) as HTMLButtonElement).disabled).toBe(false),
    );
    expect((screen.getByRole("textbox") as HTMLInputElement).value).toBe("E:\\typed");
    expect(posts(fn, SAVE).length).toBe(0);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("AC5 AC8 a busy or failed answer shows its message and the button works again", async () => {
    for (const [status, message] of [
      [409, "A folder window is already open on this PC. Choose a folder there or close it first."],
      [500, "The Windows folder window could not be opened. Type the path or use Choose folder."],
      [504, "The folder window was closed after 5 minutes without a choice."],
    ] as const) {
      const fn = stub((url, init) =>
        url.pathname === DIALOG
          ? json({ ok: false, code: "x", message }, status)
          : init?.method
            ? json({})
            : json(settings()),
      );
      openSettings();
      fireEvent.click(await browse());
      expect(await screen.findByText(message)).toBeTruthy();
      expect((screen.getByRole("button", { name: /^Browse/ }) as HTMLButtonElement).disabled).toBe(false);
      expect(posts(fn, SAVE).length).toBe(0);
      cleanup();
    }
  });

  it("AC8 a network error shows a plain message and the button works again", async () => {
    stub((url, init) => {
      if (url.pathname === DIALOG) throw new TypeError("Failed to fetch");
      return init?.method ? json({}) : json(settings());
    });
    openSettings();
    fireEvent.click(await browse());
    expect(await screen.findByText(/folder window could not be opened/i)).toBeTruthy();
    expect((screen.getByRole("button", { name: /^Browse/ }) as HTMLButtonElement).disabled).toBe(false);
  });
});
