// #68 AC 9, 10, 11: the home screen shows the automatic backup per project. Run: npx vitest run tests/ui/auto-backup-panel.test.tsx
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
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
const row = (id: string, name: string, over: Record<string, unknown> = {}) => ({
  id,
  name,
  lastBackup: null,
  backups: 0,
  problem: null,
  lastAutoBackup: null,
  autoBackups: 0,
  autoFailure: null,
  ...over,
});
const status = (
  rows: unknown[],
  over: { enabled?: boolean; activeKind?: string | null; activeRun?: string | null } = {},
) => ({
  folder: { set: true, problem: null },
  activeRun: over.activeRun ?? null,
  activeKind: over.activeKind ?? null,
  auto: { enabled: over.enabled ?? true, problem: null, nextCheck: null },
  projects: rows,
});
function stub(st: unknown, run?: unknown) {
  const fn = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
    const u = new URL(String(input), "http://localhost");
    if (u.pathname === "/api/projects") return json(projects);
    if (u.pathname === "/api/backup") return json(st);
    if (u.pathname === "/api/backup/runs/r1") return json(run ?? {});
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

describe("#68 AC10 last automatic backup next to the last manual one", () => {
  it("shows the date, or 'never' when there is none", async () => {
    stub(
      status([
        row("story", "Story", { lastAutoBackup: "2026-12-13T18:04:05.000Z", autoBackups: 2 }),
        row("other", "Other"),
      ]),
    );
    open();
    const lines = await screen.findAllByText(/Last automatic backup:/);
    expect(lines.length).toBe(2);
    const text = lines.map((l) => l.textContent ?? "");
    expect(text.some((t) => /never/.test(t))).toBe(true);
    expect(text.some((t) => !/never/.test(t) && /2026/.test(t))).toBe(true);
    // the manual line is still there for both
    expect(screen.getAllByText(/Last backup:/).length).toBe(2);
  });
});

describe("#68 AC9 a failure is one sentence on the home screen, no pop-up", () => {
  it("shows 'Last automatic backup failed: <reason>' for that project only", async () => {
    stub(status([row("story", "Story", { autoFailure: "The backup folder is full." }), row("other", "Other")]));
    open();
    const failed = await screen.findAllByText("Last automatic backup failed: The backup folder is full.");
    expect(failed.length).toBe(1);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("shows nothing about a failure when there is none", async () => {
    stub(status([row("story", "Story"), row("other", "Other")]));
    open();
    await screen.findAllByText(/Last automatic backup:/);
    expect(screen.queryByText(/failed/i)).toBeNull();
  });
});

describe("#68 AC1/AC11 automatic backup off, and an automatic run going", () => {
  it("off: one line 'Automatic backup is off.' with a link to Settings", async () => {
    stub(status([row("story", "Story"), row("other", "Other")], { enabled: false }));
    open();
    const line = await screen.findByText(/Automatic backup is off\./);
    const link = within(line.parentElement as HTMLElement).getByRole("link", { name: /settings/i });
    expect(link.getAttribute("href")).toBe("/settings");
    expect(screen.getAllByText(/Automatic backup is off\./).length).toBe(1);
  });

  it("on: no 'off' line", async () => {
    stub(status([row("story", "Story"), row("other", "Other")]));
    open();
    await screen.findAllByText(/Last automatic backup:/);
    expect(screen.queryByText(/Automatic backup is off\./)).toBeNull();
  });

  it("an automatic run shows 'Automatic backup running' and disables Back up now", async () => {
    stub(status([row("story", "Story"), row("other", "Other")], { activeKind: "auto", activeRun: "r1" }), {
      runId: "r1",
      kind: "auto",
      state: "copying",
      large: null,
      projects: [
        {
          id: "story",
          name: "Story",
          state: "copying",
          filesTotal: 10,
          filesDone: 4,
          bytesTotal: 1000,
          bytesDone: 400,
          result: null,
          error: null,
          prune: null,
          notice: null,
        },
      ],
    });
    open();
    expect((await screen.findAllByText(/Automatic backup running/)).length).toBeGreaterThan(0);
    await waitFor(() => {
      for (const b of screen.getAllByRole("button", { name: /back up now/i })) {
        expect((b as HTMLButtonElement).disabled).toBe(true);
      }
    });
  });
});
