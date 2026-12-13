// #67 AC 1, 3, 4, 12: the Restore screen. Run: npx vitest run tests/ui/restore.test.tsx
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { isPagePath } from "../../src/server/pages.ts";
import * as appModule from "../../src/ui/App.tsx";

const App = ((appModule as Record<string, unknown>).default ??
  (appModule as Record<string, unknown>).App) as () => React.JSX.Element;
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

const projects = {
  ok: true,
  message: "1 project",
  problems: [],
  notices: [],
  projects: [{ id: "story", name: "Story", repo: "o/r", folderFound: true }],
};
const backup = (over: Record<string, unknown> = {}) => ({
  backupId: "2026-12-13_190405",
  createdAt: "2026-12-13T18:04:05.000Z",
  kind: "manual",
  files: 5,
  bytes: 5000,
  restorable: 3,
  folder: "manual",
  damaged: false,
  ...over,
});
const status = (folder: Record<string, unknown>, backups: unknown[]) => ({
  folder: { set: true, problem: null, path: "D:\\Backups", ...folder },
  autoFolder: { set: false, problem: "not-set", path: null },
  active: null,
  projects: [{ id: "story", name: "Story", backups }],
});
const summary = {
  new: 2,
  overwrite: 1,
  identical: 0,
  refused: 0,
  unreadable: 0,
  "in-git": 1,
  "not-in-git": 1,
  newBytes: 10,
  overwriteBytes: 5,
};
const review = (over: Record<string, unknown> = {}) => ({
  reviewId: "r1",
  project: "story",
  backupId: "2026-12-13_190405",
  state: "ready",
  blocked: null,
  progress: null,
  summary,
  backupFilesFolder: "D:\\Backups\\story\\2026-12-13_190405\\files",
  result: null,
  ...over,
});
const rowsOf = (group: string, n: number, offset = 0) => ({
  rows: Array.from({ length: Math.min(500, n - offset) }, (_, k) => ({
    i: offset + k,
    path: `${group}/f${offset + k}.png`,
    size: 1,
    marker: group,
    reason: null,
  })),
  total: n,
});

function stub(
  st: unknown,
  rev = review(),
  counts: Record<string, number> = {
    overwrite: 1,
    new: 2,
    "in-git": 1,
    "not-in-git": 1,
  },
) {
  const fn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const u = new URL(String(input), "http://localhost");
    if (u.pathname === "/api/projects") return json(projects);
    if (u.pathname === "/api/restore") return json(st);
    if (u.pathname === "/api/restore/reviews" && init?.method === "POST") return json({ reviewId: "r1" }, 202);
    if (u.pathname === "/api/restore/reviews/r1") return json(rev);
    if (u.pathname === "/api/restore/reviews/r1/files") {
      const g = u.searchParams.get("group") ?? "new";
      return json(rowsOf(g, counts[g] ?? 0, Number(u.searchParams.get("offset") ?? 0)));
    }
    if (u.pathname === "/api/restore/reviews/r1/apply") return json({}, 202);
    return json({ ok: false }, 404);
  });
  vi.stubGlobal("fetch", fn);
  return fn;
}
function open() {
  history.pushState({}, "", "/restore");
  return render(<App />);
}
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("#67 the page", () => {
  it("/restore is a server page path", () => {
    expect(isPagePath("/restore")).toBe(true);
  });
});

describe("#67 AC 1: messages and no Review button", () => {
  it("no folder chosen", async () => {
    stub(status({ set: false, problem: "not-set", path: null }, []));
    open();
    await screen.findByText(/no backup folder chosen/i);
    expect(screen.queryByRole("button", { name: /review/i })).toBeNull();
  });
  it("folder cannot be found", async () => {
    stub(status({ problem: "missing" }, []));
    open();
    await screen.findByText(/backup folder cannot be found/i);
    expect(screen.queryByRole("button", { name: /review/i })).toBeNull();
  });
  it("no backups for the project", async () => {
    stub(status({}, []));
    open();
    await screen.findByText(/no backups found for story/i);
    expect(screen.queryByRole("button", { name: /review/i })).toBeNull();
  });
  it("a damaged backup is listed but cannot be reviewed", async () => {
    stub(
      status({}, [
        backup({
          backupId: "2026-12-12_100000",
          createdAt: null,
          kind: null,
          damaged: true,
        }),
      ]),
    );
    open();
    await screen.findByText(/damaged/i);
    expect(screen.queryByRole("button", { name: /review/i })).toBeNull();
  });
});

describe("#67 AC 3/4: review, confirm and button text", () => {
  it("shows the groups, the in-git and not-in-git hints, and the exact button text; cancel calls nothing", async () => {
    const fn = stub(status({}, [backup()]));
    open();
    fireEvent.click(await screen.findByRole("button", { name: /review/i }));
    await screen.findByRole("button", {
      name: /write 2 new files and overwrite 0 files/i,
    });
    expect(screen.getByText(/restore with git/i)).toBeTruthy();
    expect(screen.getByText(/copy by hand/i)).toBeTruthy();
    expect(screen.getByText(/D:\\Backups\\story\\2026-12-13_190405\\files/)).toBeTruthy();
    // the overwrite row is not ticked by default; ticking it changes the button text
    const box = await screen.findByRole("checkbox", {
      name: /overwrite\/f0\.png/i,
    });
    expect((box as HTMLInputElement).checked).toBe(false);
    fireEvent.click(box);
    await screen.findByRole("button", {
      name: /write 2 new files and overwrite 1 file\b/i,
    });
    fireEvent.click(screen.getByRole("button", { name: /cancel/i }));
    expect(fn.mock.calls.some(([u]) => String(u).endsWith("/apply"))).toBe(false);
  });
  it("sends exactly the counts it shows in the apply request", async () => {
    const fn = stub(status({}, [backup()]));
    open();
    fireEvent.click(await screen.findByRole("button", { name: /review/i }));
    fireEvent.click(
      await screen.findByRole("button", {
        name: /write 2 new files and overwrite 0 files/i,
      }),
    );
    await waitFor(() => expect(fn.mock.calls.some(([u]) => String(u).endsWith("/apply"))).toBe(true));
    const call = fn.mock.calls.find(([u]) => String(u).endsWith("/apply"));
    const body = JSON.parse(String(((call as unknown[])[1] as RequestInit).body));
    expect(body.expect).toEqual({ new: 2, overwrite: 0 });
    expect(body.overwrite).toEqual([]);
  });
  it("tracked and untracked rows have no tick box", async () => {
    stub(status({}, [backup()]));
    open();
    fireEvent.click(await screen.findByRole("button", { name: /review/i }));
    await screen.findByText(/restore with git/i);
    expect(screen.queryByRole("checkbox", { name: /in-git\//i })).toBeNull();
    expect(screen.queryByRole("checkbox", { name: /not-in-git\//i })).toBeNull();
  });
  it("shows a clone-first block with no write button", async () => {
    stub(
      status({}, [backup()]),
      review({
        state: "blocked",
        blocked: { code: "clone-first", message: "Clone the project first." },
      }),
    );
    open();
    fireEvent.click(await screen.findByRole("button", { name: /review/i }));
    await screen.findByText(/clone the project first/i);
    expect(screen.queryByRole("button", { name: /write \d+ new/i })).toBeNull();
  });
});

describe("#67 AC 5: result", () => {
  it("lists failed files with their reason", async () => {
    stub(
      status({}, [backup()]),
      review({
        state: "done",
        result: {
          written: 1,
          overwritten: 0,
          skipped: 2,
          failed: 1,
          failures: [{ path: "previews/locked.png", reason: "locked" }],
          logNotice: null,
        },
      }),
    );
    open();
    fireEvent.click(await screen.findByRole("button", { name: /review/i }));
    const failed = await screen.findByText("previews/locked.png");
    expect(failed).toBeTruthy();
    expect(within(failed.closest("li") ?? document.body).getByText(/locked|in use/i)).toBeTruthy();
    expect(screen.getByText(/\b2 skipped\b/i)).toBeTruthy();
  });
  const doneResult = (over: Record<string, unknown>) =>
    review({
      state: "done",
      result: {
        written: 1,
        overwritten: 0,
        skipped: 0,
        failed: 0,
        failures: [],
        logNotice: null,
        ...over,
      },
    });
  it("says the restore was recorded in the local restore log when the log write succeeded", async () => {
    stub(status({}, [backup()]), doneResult({}));
    open();
    fireEvent.click(await screen.findByRole("button", { name: /review/i }));
    await screen.findByText(/recorded in the local restore log/i);
  });
  it("does not claim a record when the log write failed", async () => {
    stub(status({}, [backup()]), doneResult({ logNotice: "The restore log could not be written." }));
    open();
    fireEvent.click(await screen.findByRole("button", { name: /review/i }));
    await screen.findByText(/restore log could not be written/i);
    expect(screen.queryByText(/recorded in the local restore log/i)).toBeNull();
  });
  it("never hides failures: says how many more failed files are in the local restore log", async () => {
    const failures = Array.from({ length: 500 }, (_, k) => ({
      path: `p/f${k}.png`,
      reason: "locked",
    }));
    stub(status({}, [backup()]), doneResult({ failed: 620, failures }));
    open();
    fireEvent.click(await screen.findByRole("button", { name: /review/i }));
    await screen.findByText("p/f0.png");
    expect(screen.getByText(/120 more failed files are in the local restore log/i)).toBeTruthy();
  });
});

describe("#67 AC 12: leaving the review", () => {
  it("the reviewing state has a Back button that leaves without writing anything", async () => {
    const fn = stub(
      status({}, [backup()]),
      review({
        state: "reviewing",
        progress: { done: 1, total: 9, bytesDone: 1, bytesTotal: 9 },
      }),
    );
    open();
    fireEvent.click(await screen.findByRole("button", { name: /review/i }));
    fireEvent.click(await screen.findByRole("button", { name: /^back$/i }));
    await screen.findByRole("heading", {
      name: /restore files from a backup/i,
    });
    expect(
      fn.mock.calls.some(([u, i]) => String(u).endsWith("/apply") || (i as RequestInit | undefined)?.method === "PUT"),
    ).toBe(false);
  });
});

describe("#67 project filter", () => {
  const two = {
    folder: { set: true, problem: null, path: "D:\\Backups" },
    active: null,
    projects: [
      { id: "story", name: "Story", backups: [] },
      { id: "other", name: "Other", backups: [] },
    ],
  };
  it("All projects on /restore?project=<id> shows every project again", async () => {
    stub(two);
    history.pushState({}, "", "/restore?project=story");
    render(<App />);
    await screen.findByText(/no backups found for story/i);
    expect(screen.queryByText(/no backups found for other/i)).toBeNull();
    fireEvent.click(screen.getByRole("link", { name: /all projects/i }));
    await screen.findByText(/no backups found for other/i);
    expect(screen.getByText(/no backups found for story/i)).toBeTruthy();
  });
  it("the menu's Restore link shows every project again", async () => {
    stub(two);
    history.pushState({}, "", "/restore?project=story");
    render(<App />);
    await screen.findByText(/no backups found for story/i);
    fireEvent.click(screen.getByRole("link", { name: /^restore$/i }));
    await screen.findByText(/no backups found for other/i);
  });
});

describe("#67 AC 12: a large backup", () => {
  it("renders at most 500 rows of a group until Show more", async () => {
    stub(status({}, [backup()]), review({ summary: { ...summary, new: 5000 } }), { new: 5000 });
    open();
    fireEvent.click(await screen.findByRole("button", { name: /review/i }));
    await screen.findByText("new/f0.png");
    expect(screen.queryByText("new/f500.png")).toBeNull();
    expect(screen.getAllByText(/^new\/f\d+\.png$/).length).toBe(500);
    fireEvent.click(screen.getByRole("button", { name: /show more/i }));
    await screen.findByText("new/f500.png");
  });
});

// ---- #68 AC6: Restore lists the backups of both folders, marked manual or automatic ----
describe("#68 AC6 both folders in the list", () => {
  const withAuto = (backups: unknown[]) => ({
    ...status({}, backups),
    autoFolder: { set: true, problem: null, path: "E:\\HQ-Auto" },
  });
  const manualB = backup({ backupId: "2026-12-10_100000", createdAt: "2026-12-10T09:00:00.000Z", folder: "manual" });
  const autoB = backup({
    backupId: "2026-12-12_100000",
    createdAt: "2026-12-12T09:00:00.000Z",
    kind: "auto",
    folder: "auto",
  });

  it("marks each backup 'manual' or 'automatic'", async () => {
    stub(withAuto([manualB, autoB]));
    open();
    await screen.findAllByRole("button", { name: /review/i });
    expect(screen.getAllByText(/\bmanual\b/i).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/\bautomatic\b/i).length).toBeGreaterThan(0);
  });

  it("newest first across both folders; the request names the folder of the chosen backup", async () => {
    const fn = stub(withAuto([manualB, autoB]));
    open();
    const buttons = await screen.findAllByRole("button", { name: /review/i });
    expect(buttons.length).toBe(2);
    fireEvent.click(buttons[0] as HTMLElement); // the automatic one is newer
    await waitFor(() => {
      const post = fn.mock.calls.find((c) => (c[1] as RequestInit | undefined)?.method === "POST");
      expect(post).toBeTruthy();
      expect(JSON.parse(String(post?.[1]?.body))).toEqual({
        project: "story",
        backupId: "2026-12-12_100000",
        folder: "auto",
      });
    });
  });

  it("a manual backup is requested with folder manual", async () => {
    const fn = stub(withAuto([manualB]));
    open();
    fireEvent.click(await screen.findByRole("button", { name: /review/i }));
    await waitFor(() => {
      const post = fn.mock.calls.find((c) => (c[1] as RequestInit | undefined)?.method === "POST");
      expect(JSON.parse(String(post?.[1]?.body))).toEqual({
        project: "story",
        backupId: "2026-12-10_100000",
        folder: "manual",
      });
    });
  });

  it("with only the automatic folder set, its backups are listed", async () => {
    stub({
      ...status({ set: false, problem: "not-set", path: null }, []),
      autoFolder: { set: true, problem: null, path: "E:\\HQ-Auto" },
      projects: [{ id: "story", name: "Story", backups: [autoB] }],
    });
    open();
    expect(await screen.findByRole("button", { name: /review/i })).toBeTruthy();
  });
});
