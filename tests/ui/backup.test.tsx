// #63 AC 1, 2, 5, 6: the backup panel on the home screen.
// Run: npx vitest run tests/ui/backup.test.tsx
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as appModule from "../../src/ui/App.tsx";

const App = ((appModule as Record<string, unknown>).default ??
  (appModule as Record<string, unknown>).App) as () => React.JSX.Element;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const projects = {
  ok: true,
  message: "2 projects",
  problems: [],
  notices: [],
  projects: [
    { id: "story", name: "Story", repo: "o/r", folderFound: true },
    { id: "other", name: "Other", repo: "o/s", folderFound: true },
  ],
};
const status = (folderSet: boolean, last: string | null = null) => ({
  folder: { set: folderSet, problem: null },
  activeRun: null,
  activeKind: null,
  auto: { enabled: true, problem: null, nextCheck: null },
  projects: [
    { id: "story", name: "Story", lastBackup: last, backups: last ? 1 : 0, problem: null },
    { id: "other", name: "Other", lastBackup: null, backups: 0, problem: null },
  ],
});
const preview = {
  ok: true,
  ignored: { files: 2, bytes: 2048, entries: [{ path: "previews/", files: 2, bytes: 2048 }] },
  alwaysIncluded: {
    files: 9,
    bytes: 4096,
    categories: [
      { category: "ai-team", label: "AI-team files", files: 4, bytes: 1000, tracked: 3, untracked: 1 },
      { category: "docs", label: "Documentation", files: 2, bytes: 1000, tracked: 1, untracked: 1 },
      { category: "settings", label: "Settings files", files: 3, bytes: 2096, tracked: 3, untracked: 0 },
    ],
    paths: ["CLAUDE.md"],
  },
  excluded: [{ path: "node_modules/", rule: "node_modules", reason: "Rebuildable dependencies" }],
  skipped: [],
  totals: { files: 11, bytes: 6144 },
};

function stub(folderSet: boolean, last: string | null = null) {
  const fn = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
    const u = new URL(String(input), "http://localhost");
    if (u.pathname === "/api/projects") return json(projects);
    if (u.pathname === "/api/backup") return json(status(folderSet, last));
    if (u.pathname.endsWith("/preview")) return json(preview);
    return json({ ok: false }, 404);
  });
  vi.stubGlobal("fetch", fn);
  return fn;
}
function open() {
  history.pushState({}, "", "/");
  return render(<App />);
}
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("#63 home screen", () => {
  it("AC 1: without a backup folder the buttons are disabled and a message points to Settings", async () => {
    stub(false);
    open();
    await waitFor(() => expect(screen.getAllByRole("button", { name: /back up now/i }).length).toBe(2));
    for (const b of screen.getAllByRole("button", { name: /back up now/i }))
      expect((b as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: /back up all projects/i }) as HTMLButtonElement).disabled).toBe(true);
    const link = screen.getAllByRole("link", { name: /settings/i }).find((a) => a.getAttribute("href") === "/settings");
    expect(link).toBeTruthy();
  });

  it("AC 2: shows the last backup or never, and the buttons are enabled with a folder", async () => {
    stub(true, "2026-12-13T18:04:05.000Z");
    open();
    await waitFor(() => expect(screen.getAllByText(/last backup/i).length).toBe(2));
    expect(screen.getAllByText(/never/i).length).toBeGreaterThanOrEqual(1);
    for (const b of screen.getAllByRole("button", { name: /back up now/i }))
      expect((b as HTMLButtonElement).disabled).toBe(false);
    expect((screen.getByRole("button", { name: /back up all projects/i }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("AC 5: the What is backed up panel shows the three groups before any click", async () => {
    stub(true);
    open();
    await waitFor(() => expect(screen.getAllByText(/what is backed up/i).length).toBeGreaterThan(0));
    const first = screen.getAllByText(/what is backed up/i)[0] as HTMLElement;
    fireEvent.click(first);
    await waitFor(() => expect(screen.getByText(/AI-team files/)).toBeTruthy());
    expect(screen.getByText(/Documentation/)).toBeTruthy();
    expect(screen.getByText(/Settings files/)).toBeTruthy();
    expect(screen.getByText(/node_modules/)).toBeTruthy();
    expect(screen.getByText(/Rebuildable dependencies/)).toBeTruthy();
    expect(screen.getByText(/previews/)).toBeTruthy();
  });

  it("starts a run for one project with a POST that names only that project", async () => {
    const fn = stub(true);
    open();
    await waitFor(() => expect(screen.getAllByRole("button", { name: /back up now/i }).length).toBe(2));
    fireEvent.click(screen.getAllByRole("button", { name: /back up now/i })[0] as HTMLElement);
    await waitFor(() => {
      const post = fn.mock.calls.find((c) => (c[1] as RequestInit | undefined)?.method === "POST");
      expect(post).toBeTruthy();
      expect(JSON.parse(String(((post?.[1] ?? {}) as RequestInit).body))).toEqual({ projects: ["story"] });
    });
  });
});
