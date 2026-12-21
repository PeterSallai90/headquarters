// #71 AC1-AC4, AC7, AC8, AC10, AC14: the Settings page and the folder browser.
// Run: npx vitest run tests/ui/settings.test.tsx
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as appModule from "../../src/ui/App.tsx";
import { matchRoute } from "../../src/ui/router.tsx";

const App = ((appModule as Record<string, unknown>).default ??
  (appModule as Record<string, unknown>).App) as () => React.JSX.Element;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const settings = (over: Record<string, unknown> = {}) => ({
  backupFolder: null,
  problem: null,
  warnings: [],
  notice: null,
  ...over,
});
const listing = (over: Record<string, unknown> = {}) => ({
  ok: true,
  path: null,
  parent: null,
  drives: [],
  folders: [],
  truncated: false,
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
const folderCalls = (fn: ReturnType<typeof stub>) =>
  fn.mock.calls
    .map((c) => new URL(String(c[0]), "http://localhost"))
    .filter((u) => u.pathname === "/api/folders")
    .map((u) => u.searchParams.get("path"));
const posts = (fn: ReturnType<typeof stub>) =>
  fn.mock.calls.filter((c) => (c[1] as RequestInit | undefined)?.method === "POST");

function openSettings() {
  history.pushState({}, "", "/settings");
  return render(<App />);
}
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  history.pushState({}, "", "/");
});

describe("route and navigation", () => {
  it("AC1 /settings has its own route", () => {
    expect(matchRoute("/settings")).toEqual({ page: "settings" });
    expect(matchRoute("/settings/x").page).toBe("not-found");
  });

  it("AC1 the navigation has a Settings link to /settings", () => {
    stub(() => json([]));
    render(<App />);
    const link = within(screen.getByRole("navigation")).getByRole("link", { name: "Settings" });
    expect(link.getAttribute("href")).toBe("/settings");
  });

  it("AC1 opening /settings directly shows the Backup folder setting", async () => {
    stub(() => json(settings()));
    openSettings();
    expect(await screen.findByText(/Backup folder/)).toBeTruthy();
  });
});

describe("the setting", () => {
  it("AC2 shows 'not set' when no folder is saved", async () => {
    stub(() => json(settings()));
    openSettings();
    expect(await screen.findByText(/not set/i)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Choose folder" })).toBeTruthy();
  });

  it("AC2 shows the saved folder", async () => {
    stub(() => json(settings({ backupFolder: "D:\\HQ-Backups" })));
    openSettings();
    expect(await screen.findByText(/D:\\HQ-Backups/)).toBeTruthy();
    expect(screen.queryByText(/not set/i)).toBeNull();
  });

  it("AC8 the secrets warning is shown next to the setting", async () => {
    stub(() => json(settings()));
    openSettings();
    const warning = await screen.findByText(/secret/i);
    expect(warning.textContent).toMatch(/\.env/);
    expect(warning.textContent).toMatch(/private/i);
    expect(warning.textContent).toMatch(/read keys, write codes and signing keys/);
  });

  it("AC14 a notice about an unreadable settings file is shown, not an error page", async () => {
    stub(() => json(settings({ notice: "The settings file could not be read; the backup folder is not set." })));
    openSettings();
    expect(await screen.findByText("The settings file could not be read; the backup folder is not set.")).toBeTruthy();
    expect(screen.getByText(/not set/i)).toBeTruthy();
  });

  it("AC13 a problem with the saved folder is shown in plain words", async () => {
    stub(() => json(settings({ backupFolder: "D:\\Gone", problem: "The backup folder cannot be reached." })));
    openSettings();
    expect(await screen.findByText("The backup folder cannot be reached.")).toBeTruthy();
  });
});

describe("typing a path", () => {
  it("AC4 a typed path is posted as JSON with Save, and Saved plus the folder is shown", async () => {
    const fn = stub((url, init) => {
      if (url.pathname === "/api/settings" && !init?.method) return json(settings());
      if (url.pathname === "/api/settings/backup-folder")
        return json({ ok: true, backupFolder: "E:\\Backups", warnings: [] });
      return json({});
    });
    openSettings();
    const field = await screen.findByRole("textbox");
    fireEvent.change(field, { target: { value: "E:\\Backups" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText(/Saved/)).toBeTruthy();
    expect(screen.getAllByText(/E:\\Backups/).length).toBeGreaterThan(0);
    const sent = posts(fn);
    expect(sent.length).toBe(1);
    const init = sent[0]?.[1] as RequestInit;
    expect(String(sent[0]?.[0])).toBe("/api/settings/backup-folder");
    expect(new Headers(init.headers).get("content-type")).toContain("application/json");
    expect(JSON.parse(String(init.body))).toEqual({ folder: "E:\\Backups" });
  });

  it("AC7 the same-drive warning from the server is shown after saving", async () => {
    const w = "Story is on the same drive. A backup there will not survive a failure of that drive.";
    stub((url, init) => {
      if (url.pathname === "/api/settings" && !init?.method) return json(settings());
      return json({ ok: true, backupFolder: "C:\\Backups", warnings: [w] });
    });
    openSettings();
    fireEvent.change(await screen.findByRole("textbox"), { target: { value: "C:\\Backups" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText(w)).toBeTruthy();
  });

  it("AC7 a warning of the stored folder is shown on load", async () => {
    stub(() => json(settings({ backupFolder: "C:\\B", warnings: ["Story is on the same drive."] })));
    openSettings();
    expect(await screen.findByText("Story is on the same drive.")).toBeTruthy();
  });

  it("AC6 a refusal is shown as its plain message and the old folder stays shown", async () => {
    stub((url, init) => {
      if (url.pathname === "/api/settings" && !init?.method) return json(settings({ backupFolder: "D:\\Old" }));
      return json({ ok: false, code: "inside-project", message: "That folder lies inside the project Story." }, 400);
    });
    openSettings();
    fireEvent.change(await screen.findByRole("textbox"), { target: { value: "C:\\Dev\\x" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("That folder lies inside the project Story.")).toBeTruthy();
    expect(screen.getByText(/D:\\Old/)).toBeTruthy();
    expect(screen.queryByText(/Saved/)).toBeNull();
  });

  it("AC12 a running backup answer is shown as its message", async () => {
    const m = "A backup is running. Try again when it has finished.";
    stub((url, init) => {
      if (url.pathname === "/api/settings" && !init?.method) return json(settings());
      return json({ ok: false, code: "run-active", message: m }, 409);
    });
    openSettings();
    fireEvent.change(await screen.findByRole("textbox"), { target: { value: "C:\\x" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText(m)).toBeTruthy();
  });
});

describe("folder browser", () => {
  const drives = listing({
    drives: [
      { path: "C:\\", available: true },
      { path: "Z:\\", available: false },
    ],
  });
  function browser(extra?: (url: URL, init: RequestInit | undefined) => Response | undefined) {
    return stub((url, init) => {
      if (url.pathname === "/api/settings" && !init?.method) return json(settings());
      if (url.pathname === "/api/folders") {
        const p = url.searchParams.get("path");
        if (p === null) return json(drives);
        const custom = extra?.(url, init);
        if (custom) return custom;
        if (p === "C:\\") return json(listing({ path: "C:\\", parent: null, folders: ["Backups", "Other"] }));
        if (p === "C:\\Backups")
          return json(listing({ path: "C:\\Backups", parent: "C:\\", folders: ["<b>bold</b>"] }));
      }
      if (url.pathname === "/api/settings/backup-folder")
        return json({ ok: true, backupFolder: "C:\\Backups", warnings: [] });
      return json({});
    });
  }
  const choose = async () => fireEvent.click(await screen.findByRole("button", { name: "Choose folder" }));

  it("AC3/AC9 Choose folder lists the drives and shows an unavailable drive as such", async () => {
    browser();
    openSettings();
    await choose();
    expect(await screen.findByText("C:\\")).toBeTruthy();
    const z = screen.getByText("Z:\\");
    expect(z.closest("li, button, div")?.textContent).toMatch(/unavailable/i);
  });

  it("AC3 opening a drive shows its path above the folder names; opening a folder goes down, Up goes back", async () => {
    const fn = browser();
    openSettings();
    await choose();
    fireEvent.click(await screen.findByText("C:\\"));
    expect(await screen.findByText("Backups")).toBeTruthy();
    expect(screen.getByText("Other")).toBeTruthy();
    expect(screen.getByText("C:\\", { selector: "*" })).toBeTruthy(); // the opened path is shown
    fireEvent.click(screen.getByText("Backups"));
    expect(await screen.findByText("C:\\Backups")).toBeTruthy();
    expect(folderCalls(fn)).toEqual([null, "C:\\", "C:\\Backups"]);
    fireEvent.click(screen.getByRole("button", { name: "Up" }));
    await waitFor(() => expect(folderCalls(fn).at(-1)).toBe("C:\\"));
    // at a root, Up goes back to the drive list
    fireEvent.click(await screen.findByRole("button", { name: "Up" }));
    await waitFor(() => expect(folderCalls(fn).at(-1)).toBeNull());
  });

  it("AC3 folder names are shown as text, never as HTML", async () => {
    browser();
    openSettings();
    await choose();
    fireEvent.click(await screen.findByText("C:\\"));
    fireEvent.click(await screen.findByText("Backups"));
    expect(await screen.findByText("<b>bold</b>")).toBeTruthy();
    expect(document.querySelector("b")).toBeNull();
  });

  it("AC3 Use this folder posts the opened path and shows Saved", async () => {
    const fn = browser();
    openSettings();
    await choose();
    fireEvent.click(await screen.findByText("C:\\"));
    fireEvent.click(await screen.findByText("Backups"));
    await screen.findByText("C:\\Backups");
    fireEvent.click(screen.getByRole("button", { name: "Use this folder" }));
    expect(await screen.findByText(/Saved/)).toBeTruthy();
    const init = posts(fn)[0]?.[1] as RequestInit;
    expect(JSON.parse(String(init.body))).toEqual({ folder: "C:\\Backups" });
  });

  it("AC10 a shortened list shows the note 'list shortened'", async () => {
    browser((url) =>
      url.searchParams.get("path") === "C:\\Other"
        ? json(listing({ path: "C:\\Other", parent: "C:\\", folders: ["a"], truncated: true }))
        : undefined,
    );
    openSettings();
    await choose();
    fireEvent.click(await screen.findByText("C:\\"));
    fireEvent.click(await screen.findByText("Other"));
    expect(await screen.findByText(/list shortened/i)).toBeTruthy();
  });

  it("AC10 an unreadable folder shows a plain error and the owner can go Up", async () => {
    const fn = browser((url) =>
      url.searchParams.get("path") === "C:\\Other"
        ? json({ ok: false, message: "This folder cannot be read.", path: "C:\\Other", parent: "C:\\" })
        : undefined,
    );
    openSettings();
    await choose();
    fireEvent.click(await screen.findByText("C:\\"));
    fireEvent.click(await screen.findByText("Other"));
    expect(await screen.findByText("This folder cannot be read.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Up" }));
    await waitFor(() => expect(folderCalls(fn).at(-1)).toBe("C:\\"));
  });

  it("a refused folder offers Back to the previous listing", async () => {
    const fn = browser((url) =>
      url.searchParams.get("path") === "C:\\Other"
        ? json({ ok: false, message: "This folder belongs to a managed project." }, 400)
        : undefined,
    );
    openSettings();
    await choose();
    fireEvent.click(await screen.findByText("C:\\"));
    fireEvent.click(await screen.findByText("Other"));
    expect(await screen.findByText("This folder belongs to a managed project.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    await waitFor(() => expect(folderCalls(fn).at(-1)).toBe("C:\\"));
  });

  it("Cancel is offered while the folders load", async () => {
    stub((url) => {
      if (url.pathname === "/api/settings") return json(settings());
      return new Promise<Response>(() => {}) as never;
    });
    openSettings();
    await choose();
    fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
    expect(screen.queryByText(/Looking at the folders/)).toBeNull();
  });
});
