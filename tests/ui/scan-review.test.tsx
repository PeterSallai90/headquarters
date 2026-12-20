// #100 AC5-AC12: the review screen and "Add selected". Fetch is stubbed. Entry: Home with an empty list.
// Run: npx vitest run tests/ui/scan-review.test.tsx
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ScanRow } from "../../src/shared/api.ts";
import { bodyOf, json, openAt, posts, projectsBody, row, scanOk, stub } from "./scan-helpers.tsx";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  history.pushState({}, "", "/");
});

const SCAN = "/api/discover/scan";
const ADD = "/api/discover/add";
type Add = Response | ((init: RequestInit | undefined) => Response | Promise<Response>);
async function review(rows: ScanRow[], over: Record<string, unknown> = {}, add?: Add, projects?: () => unknown) {
  const fn = stub((url, init) => {
    if (url.pathname === "/api/projects") return json(projects ? projects() : projectsBody());
    if (url.pathname === SCAN) return json(scanOk(rows, over));
    if (url.pathname === ADD)
      return typeof add === "function" ? add(init) : (add ?? json({ ok: true, added: [], skipped: [] }));
    return json({});
  });
  openAt("/");
  fireEvent.click(await screen.findByRole("button", { name: "Find projects" }));
  await screen.findAllByText(/Can be added|Already registered|Cannot be added|No projects found/);
  return fn;
}
const addButton = () => screen.getByRole("button", { name: /^Add selected/ }) as HTMLButtonElement;
const boxes = () => screen.getAllByRole("checkbox") as HTMLInputElement[];

describe("Review groups", () => {
  it("AC5 three groups with plain-word reasons; only addable rows have a tick", async () => {
    await review([
      row(1),
      row(2, { group: "registered", ticked: false, note: "registered as Cozy Aquarium" }),
      row(3, {
        group: "refused",
        ticked: false,
        reason: "no-github-remote",
        reasonText: "No GitHub remote",
        name: undefined,
      }),
    ]);
    expect(screen.getByText("Can be added")).toBeTruthy();
    expect(screen.getByText("Already registered")).toBeTruthy();
    expect(screen.getByText("Cannot be added")).toBeTruthy();
    expect(screen.getByText(/No GitHub remote/)).toBeTruthy();
    expect(screen.getByText(/registered as Cozy Aquarium/)).toBeTruthy();
    expect(boxes().length).toBe(1);
  });

  it("AC5 an addable row shows name, repo, stack, AI team, run words, opens, translations and the folder name", async () => {
    await review([
      row(1, { stack: "godot", aiTeam: true, translations: "po", run: { words: ["npm", "run", "dev"], opens: "web" } }),
    ]);
    expect(screen.getByText("Project 1")).toBeTruthy();
    expect(screen.getByText(/example-owner\/project-1/)).toBeTruthy();
    expect(screen.getByText(/godot/i)).toBeTruthy();
    expect(screen.getByText(/AI team/i)).toBeTruthy();
    expect(screen.getByText(/npm run dev/)).toBeTruthy();
    expect(screen.getByText(/opens web/i)).toBeTruthy();
    expect(screen.getByText(/translations/i)).toBeTruthy();
    expect(screen.getByText(/folder-1/)).toBeTruthy();
  });

  it("AC5 a row without a run shows 'no way to run set'", async () => {
    await review([row(1, { run: null })]);
    expect(screen.getByText(/no way to run set/i)).toBeTruthy();
  });

  it("AC5 no absolute path appears anywhere on the screen", async () => {
    await review([row(1), row(2, { group: "refused", ticked: false, reasonText: "Not a git folder" })]);
    expect(document.body.textContent).not.toMatch(/[A-Za-z]:\\|\/Users\/|\/home\//);
  });

  it("AC6 rows are ticked as the server says; a duplicate comes unticked with its note; the owner can toggle", async () => {
    await review([row(1), row(2, { ticked: false, note: "same repo as Project 1" })]);
    expect(screen.getByText(/same repo as Project 1/)).toBeTruthy();
    const [a, b] = boxes();
    expect(a.checked).toBe(true);
    expect(b.checked).toBe(false);
    fireEvent.click(b);
    expect(boxes()[1].checked).toBe(true);
    fireEvent.click(boxes()[0]);
    expect(boxes()[0].checked).toBe(false);
  });
});

describe("Hostile text and size", () => {
  it("AC7 markup in a name is shown as plain text, a long name and folder name are kept whole", async () => {
    const longName = "N".repeat(80);
    const longFolder = "f".repeat(120);
    await review([
      row(1, { name: "<img src=x onerror=alert(1)>", folderName: longFolder }),
      row(2, { name: longName, note: "<b>bold</b>", ticked: false }),
    ]);
    expect(screen.getByText("<img src=x onerror=alert(1)>")).toBeTruthy();
    expect(document.querySelector("img")).toBeNull();
    expect(document.querySelector("b")).toBeNull();
    expect(screen.getByText(longName)).toBeTruthy();
    expect(screen.getByText(new RegExp(longFolder))).toBeTruthy();
  });

  it("AC12 200 rows render, all addable rows are ticked, and the button counts them", async () => {
    const rows = Array.from({ length: 200 }, (_, i) => row(i + 1));
    await review(rows, { truncated: true });
    expect(boxes().length).toBe(200);
    expect(addButton().textContent).toContain("200");
  });
});

describe("Add selected button", () => {
  it("AC8 shows the count of ticked rows and is disabled at zero", async () => {
    await review([row(1), row(2), row(3, { ticked: false })]);
    expect(addButton().textContent).toBe("Add selected (2)");
    fireEvent.click(boxes()[0]);
    expect(addButton().textContent).toBe("Add selected (1)");
    fireEvent.click(boxes()[1]);
    expect(addButton().textContent).toBe("Add selected (0)");
    expect(addButton().disabled).toBe(true);
  });

  it("AC8 posts exactly { reviewId, rowIds } of the ticked rows; disabled while running (no double click)", async () => {
    let release: (r: Response) => void = () => {};
    const fn = await review(
      [row(1), row(2, { ticked: false })],
      {},
      () =>
        new Promise<Response>((r) => {
          release = r;
        }),
    );
    fireEvent.click(addButton());
    expect(addButton().disabled).toBe(true);
    fireEvent.click(addButton());
    expect(posts(fn, ADD).length).toBe(1);
    expect(bodyOf(posts(fn, ADD)[0] as unknown[])).toEqual({ reviewId: "rev1", rowIds: ["r1"] });
    release(json({ ok: true, added: [{ name: "Project 1", id: "project-1" }], skipped: [] }));
    await screen.findByText(/1 project added/);
  });
});

describe("Add results", () => {
  it("AC9 success: 'N projects added', a link to the project list, skipped rows with their note", async () => {
    await review(
      [row(1), row(2)],
      {},
      json({
        ok: true,
        added: [
          { name: "Project 1", id: "project-1" },
          { name: "Project 2", id: "project-2" },
        ],
        skipped: [{ name: "Project 3", note: "same repo as Project 1" }],
      }),
    );
    fireEvent.click(addButton());
    expect(await screen.findByText(/2 projects added/)).toBeTruthy();
    expect(screen.getByText(/Project 3/)).toBeTruthy();
    expect(screen.getByText(/same repo as Project 1/)).toBeTruthy();
    expect(screen.getByRole("link", { name: /project list/i })).toBeTruthy();
  });

  it("AC9 singular for one project", async () => {
    await review([row(1)], {}, json({ ok: true, added: [{ name: "Project 1", id: "project-1" }], skipped: [] }));
    fireEvent.click(addButton());
    expect(await screen.findByText(/^1 project added/)).toBeTruthy();
    expect(screen.queryByText(/1 projects added/)).toBeNull();
  });

  it("AC9 the project list shows the new projects without a restart", async () => {
    let added = false;
    await review(
      [row(1)],
      {},
      () => {
        added = true;
        return json({ ok: true, added: [{ name: "Project 1", id: "project-1" }], skipped: [] });
      },
      () =>
        added
          ? projectsBody({
              projectCount: 1,
              projects: [
                {
                  id: "project-1",
                  name: "Project 1",
                  repo: "example-owner/project-1",
                  runKind: "command",
                  folderFound: true,
                },
              ],
            })
          : projectsBody(),
    );
    fireEvent.click(addButton());
    fireEvent.click(await screen.findByRole("link", { name: /project list/i }));
    const link = await screen.findByRole("link", { name: "Project 1" });
    expect(link.getAttribute("href")).toBe("/projects/project-1");
  });

  for (const [code, message] of [
    ["registry-invalid", "The project list is not valid."],
    ["write-failed", "The project list could not be written."],
    ["internal", "Something went wrong inside Headquarters."],
  ] as const) {
    it(`AC10 ${code}: the server's message is shown and nothing is claimed as added`, async () => {
      await review([row(1)], {}, json({ ok: false, code, message }, 500));
      fireEvent.click(addButton());
      expect(await screen.findByText(message)).toBeTruthy();
      expect(screen.queryByText(/projects? added/)).toBeNull();
    });
  }

  it("AC10 review-expired: message shown and Find projects is offered again", async () => {
    const fn = await review(
      [row(1)],
      {},
      json({ ok: false, code: "review-expired", message: "This review is too old." }, 409),
    );
    fireEvent.click(addButton());
    expect(await screen.findByText("This review is too old.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Find projects" }));
    await waitFor(() => expect(posts(fn, SCAN).length).toBe(2));
  });
});

describe("Empty and cut scans", () => {
  it("AC11 no addable rows: 'No projects found in this folder' with the cannot-be-added list, Add disabled or absent", async () => {
    await review([row(1, { group: "refused", ticked: false, reasonText: "Not a git folder", name: undefined })]);
    expect(screen.getByText(/No projects found in this folder/)).toBeTruthy();
    expect(screen.getByText("Cannot be added")).toBeTruthy();
    expect(screen.getByText(/Not a git folder/)).toBeTruthy();
    const b = screen.queryByRole("button", { name: /^Add selected/ }) as HTMLButtonElement | null;
    expect(b === null || b.disabled).toBe(true);
  });

  it("AC11 a folder with nothing in it at all", async () => {
    await review([]);
    expect(screen.getByText(/No projects found in this folder/)).toBeTruthy();
  });

  it("AC11 a cut scan says 'showing the first 200'", async () => {
    await review([row(1)], { truncated: true, examined: 200 });
    expect(screen.getByText(/showing the first 200/i)).toBeTruthy();
  });

  it("AC12 the three groups are separate sections", async () => {
    await review([
      row(1),
      row(2, { group: "registered", ticked: false, note: "registered as X" }),
      row(3, { group: "refused", ticked: false, reasonText: "Not a git folder" }),
    ]);
    const heading = screen.getByText("Already registered");
    const section = heading.closest("section, details, fieldset, div") as HTMLElement;
    expect(within(section).queryByText("Project 1")).toBeNull();
  });
});
