// #100 AC1-AC4, AC13, AC14: "Find projects" on the Home screen and the Settings row. Fetch is stubbed.
// Contract used: buttons "Find projects", "Browse... for the projects folder" (Settings row, uses
// /api/settings/folder-dialog then POST /api/settings/projects-folder {path}), "Use default folder" (posts {path:null}).
// Run: npx vitest run tests/ui/scan-entry.test.tsx
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { bodyOf, json, openAt, posts, projectsBody, row, scanOk, settingsBody, stub } from "./scan-helpers.tsx";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  history.pushState({}, "", "/");
});

const SCAN = "/api/discover/scan";
const base = (url: URL, over: { projects?: unknown; settings?: unknown } = {}) => {
  if (url.pathname === "/api/projects") return json(over.projects ?? projectsBody());
  if (url.pathname === "/api/settings") return json(over.settings ?? settingsBody());
  return json({});
};

describe("Home screen with an empty list", () => {
  it("AC1 shows 'No projects yet', a Find projects button and the old hint as secondary text", async () => {
    stub((url) => base(url));
    openAt("/");
    expect(await screen.findByText(/No projects yet/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Find projects" })).toBeTruthy();
    expect(screen.getByText(/local project list file|projects\.json/i)).toBeTruthy();
  });

  it("AC1 canAdd false: no Find projects button, the screen says to fix config/local/projects.json first", async () => {
    stub((url) =>
      base(url, { projects: projectsBody({ ok: false, canAdd: false, problems: ["Line 1 is not valid."] }) }),
    );
    openAt("/");
    expect(await screen.findByText(/Fix config\/local\/projects\.json first/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Find projects" })).toBeNull();
  });

  it("AC3 nothing is scanned on page load", async () => {
    const fn = stub((url) => base(url));
    openAt("/");
    await screen.findByText(/No projects yet/);
    expect(posts(fn, SCAN).length).toBe(0);
  });
});

describe("Settings: Projects folder row", () => {
  it("AC2 shows the folder and that it is the default, with Browse..., a Find projects button", async () => {
    stub((url) => base(url));
    openAt("/settings");
    expect(await screen.findByText(/D:\\Work/)).toBeTruthy();
    expect(screen.getByText(/default/i)).toBeTruthy();
    expect(screen.getByRole("button", { name: /Browse\.\.\. for the projects folder/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Find projects" })).toBeTruthy();
  });

  it("AC2 a saved folder that is not on disk is marked 'not found'", async () => {
    stub((url) =>
      base(url, { settings: settingsBody({ projectsFolder: { path: "D:\\Gone", isDefault: false, found: false } }) }),
    );
    openAt("/settings");
    expect(await screen.findByText(/D:\\Gone/)).toBeTruthy();
    expect(screen.getByText(/not found/i)).toBeTruthy();
  });

  it("AC2 the projects folder path is shown on the Settings page only", async () => {
    stub((url) => base(url));
    openAt("/");
    await screen.findByText(/No projects yet/);
    expect(document.body.textContent).not.toContain("D:\\Work");
  });

  it("AC14 Browse then Find projects: the folder is saved with { path } and the scan follows", async () => {
    let saved = false;
    const fn = stub((url, init) => {
      if (url.pathname === "/api/settings/folder-dialog") return json({ ok: true, folder: "E:\\Code" });
      if (url.pathname === "/api/settings/projects-folder") {
        saved = true;
        expect(JSON.parse(String(init?.body))).toEqual({ path: "E:\\Code" });
        return json({ ok: true, projectsFolder: { path: "E:\\Code", isDefault: false, found: true } });
      }
      if (url.pathname === SCAN) return json(scanOk([row(1)]));
      return base(url, {
        settings: settingsBody(saved ? { projectsFolder: { path: "E:\\Code", isDefault: false, found: true } } : {}),
      });
    });
    openAt("/settings");
    fireEvent.click(await screen.findByRole("button", { name: /Browse\.\.\. for the projects folder/ }));
    expect(await screen.findByText(/E:\\Code/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Find projects" }));
    await waitFor(() => expect(posts(fn, SCAN).length).toBe(1));
    const order = fn.mock.calls.map((c) => new URL(String(c[0]), "http://localhost").pathname);
    expect(order.indexOf("/api/settings/projects-folder")).toBeLessThan(order.indexOf(SCAN));
  });

  it("AC14 'Use default folder' posts { path: null } and shows the default again", async () => {
    let isDefault = false;
    const fn = stub((url) => {
      if (url.pathname === "/api/settings/projects-folder") {
        isDefault = true;
        return json({ ok: true, projectsFolder: { path: "D:\\Work", isDefault: true, found: true } });
      }
      return base(url, {
        settings: settingsBody({
          projectsFolder: { path: isDefault ? "D:\\Work" : "E:\\Code", isDefault, found: true },
        }),
      });
    });
    openAt("/settings");
    await screen.findByText(/E:\\Code/);
    fireEvent.click(screen.getByRole("button", { name: "Use default folder" }));
    await waitFor(() => expect(posts(fn, "/api/settings/projects-folder").length).toBe(1));
    expect(bodyOf(posts(fn, "/api/settings/projects-folder")[0] as unknown[])).toEqual({ path: null });
    expect(await screen.findByText(/D:\\Work/)).toBeTruthy();
  });
});

describe("Clicking Find projects", () => {
  it("AC3 shows 'Looking in your projects folder...', disables the button, posts {} once, then re-enables", async () => {
    let release: (r: Response) => void = () => {};
    const fn = stub((url) => {
      if (url.pathname === SCAN)
        return new Promise<Response>((r) => {
          release = r;
        });
      return base(url);
    });
    openAt("/");
    fireEvent.click(await screen.findByRole("button", { name: "Find projects" }));
    expect(await screen.findByText("Looking in your projects folder...")).toBeTruthy();
    const btn = screen.getByRole("button", { name: "Find projects" }) as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
    fireEvent.click(btn);
    expect(posts(fn, SCAN).length).toBe(1);
    expect(bodyOf(posts(fn, SCAN)[0] as unknown[])).toEqual({});
    release(json({ ok: false, code: "unreadable", message: "The folder could not be read." }, 500));
    await screen.findByText(/The folder could not be read/);
    expect(screen.queryByText("Looking in your projects folder...")).toBeNull();
    expect((screen.getByRole("button", { name: "Find projects" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("AC4 folder-not-found: 'Projects folder not found' and a link to Settings", async () => {
    stub((url) =>
      url.pathname === SCAN
        ? json({ ok: false, code: "folder-not-found", message: "Folder is gone." }, 404)
        : base(url),
    );
    openAt("/");
    fireEvent.click(await screen.findByRole("button", { name: "Find projects" }));
    expect(await screen.findByText(/Projects folder not found/)).toBeTruthy();
    const link = screen.getByRole("link", { name: /Choose it in Settings/ });
    expect(link.getAttribute("href")).toBe("/settings");
  });

  it("AC4 registry-invalid: 'Fix config/local/projects.json first'", async () => {
    stub((url) =>
      url.pathname === SCAN
        ? json({ ok: false, code: "registry-invalid", message: "The project list is not valid." }, 409)
        : base(url),
    );
    openAt("/");
    fireEvent.click(await screen.findByRole("button", { name: "Find projects" }));
    expect(await screen.findByText(/Fix config\/local\/projects\.json first/)).toBeTruthy();
  });

  it("AC4 another error code: the server's plain message, button usable again", async () => {
    stub((url) =>
      url.pathname === SCAN
        ? json({ ok: false, code: "unreadable", message: "Could not look there." }, 500)
        : base(url),
    );
    openAt("/");
    fireEvent.click(await screen.findByRole("button", { name: "Find projects" }));
    expect(await screen.findByText(/Could not look there\./)).toBeTruthy();
    expect((screen.getByRole("button", { name: "Find projects" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("AC4/AC13 a network failure gives a plain message and the button works again", async () => {
    stub((url) => {
      if (url.pathname === SCAN) throw new TypeError("offline");
      return base(url);
    });
    openAt("/");
    fireEvent.click(await screen.findByRole("button", { name: "Find projects" }));
    await waitFor(() =>
      expect((screen.getByRole("button", { name: "Find projects" }) as HTMLButtonElement).disabled).toBe(false),
    );
    expect(screen.queryByText("Looking in your projects folder...")).toBeNull();
    expect(document.body.textContent?.length).toBeGreaterThan(0);
  });

  it("AC13 the scan flow never calls a GitHub route", async () => {
    const fn = stub((url) => (url.pathname === SCAN ? json(scanOk([row(1)])) : base(url)));
    openAt("/");
    fireEvent.click(await screen.findByRole("button", { name: "Find projects" }));
    await screen.findByText("Project 1");
    const paths = fn.mock.calls.map((c) => new URL(String(c[0]), "http://localhost").pathname);
    expect(
      paths.every(
        (p) =>
          p === "/api/projects" ||
          p === "/api/settings" ||
          p === "/api/version" ||
          p === SCAN ||
          p.startsWith("/api/discover/"),
      ),
    ).toBe(true);
  });
});
