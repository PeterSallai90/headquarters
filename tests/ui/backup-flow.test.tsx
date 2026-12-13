// #63: the large-backup question, the summary and the "remove the oldest?" question on the home screen.
// Run: npx vitest run tests/ui/backup-flow.test.tsx
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as appModule from "../../src/ui/App.tsx";

const App = ((appModule as Record<string, unknown>).default ??
  (appModule as Record<string, unknown>).App) as () => React.JSX.Element;
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const projects = {
  ok: true,
  message: "1 project",
  problems: [],
  notices: [],
  projects: [{ id: "story", name: "Story", repo: "o/r", folderFound: true }],
};
const status = {
  folder: { set: true, problem: null },
  activeRun: null,
  activeKind: null,
  auto: { enabled: true, problem: null, nextCheck: null },
  projects: [{ id: "story", name: "Story", lastBackup: null, backups: 0, problem: null }],
};
const project = (over: Record<string, unknown>) => ({
  id: "story",
  name: "Story",
  state: "waiting",
  filesTotal: 3,
  filesDone: 0,
  bytesTotal: 3000000000,
  bytesDone: 0,
  result: null,
  error: null,
  prune: null,
  notice: null,
  ...over,
});
const done = project({
  state: "done",
  filesDone: 3,
  result: {
    backupId: "2026-12-13_190405",
    folder: "D:\\Backups\\story\\2026-12-13_190405",
    files: 3,
    bytes: 3000,
    groups: { ignored: { files: 1, bytes: 1000 }, alwaysIncluded: { files: 2, bytes: 2000 } },
    skipped: [{ path: "previews/a.png", reason: "locked" }],
    skippedCount: 1,
  },
  prune: { backupId: "2026-12-01_100000", createdAt: "2026-12-01T09:00:00.000Z" },
});

function stub(runs: unknown[]) {
  let polls = 0;
  const fn = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
    const u = new URL(String(input), "http://localhost");
    if (u.pathname === "/api/projects") return json(projects);
    if (u.pathname === "/api/backup") return json(status);
    if (u.pathname === "/api/backup/runs") return json({ ok: true, runId: "r1" }, 202);
    if (u.pathname === "/api/backup/runs/r1") return json(runs[Math.min(polls++, runs.length - 1)]);
    if (u.pathname.endsWith("/confirm")) return json({});
    if (u.pathname.endsWith("/prune")) return json({ ok: true });
    return json({ ok: false }, 404);
  });
  vi.stubGlobal("fetch", fn);
  return fn;
}
const bodyOf = (fn: ReturnType<typeof stub>, suffix: string) => {
  const call = fn.mock.calls.find((c) => String(c[0]).endsWith(suffix) && c[1]?.method === "POST");
  return call ? JSON.parse(String(call[1]?.body)) : undefined;
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("#63 backup run on the home screen", () => {
  it("asks before a large backup, then shows the summary and the question about the oldest backup", async () => {
    const fn = stub([
      { runId: "r1", state: "confirm", large: { files: 3, bytes: 3000000000 }, projects: [project({})] },
      { runId: "r1", state: "done", large: null, projects: [done] },
    ]);
    history.pushState({}, "", "/");
    render(<App />);
    await waitFor(() => expect(screen.getAllByRole("button", { name: /back up now/i }).length).toBe(1));
    fireEvent.click(screen.getByRole("button", { name: /back up now/i }));
    await waitFor(() => expect(screen.getByText(/This backup is large: 3 files, 3\.0 GB/)).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: /yes, back up/i }));
    await waitFor(() => expect(bodyOf(fn, "/confirm")).toEqual({ proceed: true }));
    await waitFor(() => expect(screen.getByText(/Backed up 3 files/)).toBeTruthy(), { timeout: 3000 });
    expect(screen.getByText(/with 1 skipped file/)).toBeTruthy();
    expect(screen.getByText("previews/a.png")).toBeTruthy();
    expect(screen.getByText(/Remove the backup of/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /yes, remove it/i }));
    await waitFor(() => expect(bodyOf(fn, "/prune")).toEqual({ backupId: "2026-12-01_100000" }));
  });

  it("says no to a large backup", async () => {
    const fn = stub([
      { runId: "r1", state: "confirm", large: { files: 3, bytes: 3000000000 }, projects: [project({})] },
    ]);
    history.pushState({}, "", "/");
    render(<App />);
    await waitFor(() => expect(screen.getAllByRole("button", { name: /back up now/i }).length).toBe(1));
    fireEvent.click(screen.getByRole("button", { name: /back up now/i }));
    await waitFor(() => expect(screen.getByRole("button", { name: /no, cancel/i })).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: /no, cancel/i }));
    await waitFor(() => expect(bodyOf(fn, "/confirm")).toEqual({ proceed: false }));
  });

  it("shows a plain error for a failed project", async () => {
    stub([
      {
        runId: "r1",
        state: "done",
        large: null,
        projects: [
          project({
            state: "failed",
            error: { code: "disk-full", message: "The backup folder is full. The unfinished copy was removed." },
          }),
        ],
      },
    ]);
    history.pushState({}, "", "/");
    render(<App />);
    await waitFor(() => expect(screen.getAllByRole("button", { name: /back up now/i }).length).toBe(1));
    fireEvent.click(screen.getByRole("button", { name: /back up now/i }));
    await waitFor(() => expect(screen.getByText(/The backup folder is full/)).toBeTruthy());
  });
});

describe("#63 backup folder problems and the prune question", () => {
  it("says the folder cannot be used and links to Settings when the status reports a problem", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const u = new URL(String(input), "http://localhost");
        if (u.pathname === "/api/projects") return json(projects);
        if (u.pathname === "/api/backup")
          return json({ ...status, folder: { set: true, problem: "That folder was not found." } });
        return json({ ok: false }, 404);
      }),
    );
    history.pushState({}, "", "/");
    render(<App />);
    await waitFor(() =>
      expect(screen.getByText(/The backup folder cannot be used: That folder was not found\./)).toBeTruthy(),
    );
    const link = screen.getAllByRole("link", { name: /open settings/i })[0];
    expect(link?.getAttribute("href")).toBe("/settings");
  });

  it("shows the refusal of a start when the saved folder fails the check", async () => {
    const fn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const u = new URL(String(input), "http://localhost");
      if (u.pathname === "/api/projects") return json(projects);
      if (u.pathname === "/api/backup") return json(status);
      if (u.pathname === "/api/backup/runs" && init?.method === "POST")
        return json({ ok: false, code: "not-writable", message: "Headquarters cannot write to that folder." }, 400);
      return json({ ok: false }, 404);
    });
    vi.stubGlobal("fetch", fn);
    history.pushState({}, "", "/");
    render(<App />);
    await waitFor(() => expect(screen.getAllByRole("button", { name: /back up now/i }).length).toBe(1));
    fireEvent.click(screen.getByRole("button", { name: /back up now/i }));
    await waitFor(() =>
      expect(
        screen.getByText(/The backup folder cannot be used: Headquarters cannot write to that folder\./),
      ).toBeTruthy(),
    );
    expect(screen.getAllByRole("link", { name: /open settings/i }).length).toBeGreaterThan(0);
  });

  it("No, keep it hides the question", async () => {
    stub([{ runId: "r1", state: "done", large: null, projects: [done] }]);
    history.pushState({}, "", "/");
    render(<App />);
    await waitFor(() => expect(screen.getAllByRole("button", { name: /back up now/i }).length).toBe(1));
    fireEvent.click(screen.getByRole("button", { name: /back up now/i }));
    await waitFor(() => expect(screen.getByText(/Remove the backup of/)).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: /no, keep it/i }));
    expect(screen.queryByText(/Remove the backup of/)).toBeNull();
  });
});
