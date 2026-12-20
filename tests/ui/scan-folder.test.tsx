// #97: the "Add a project folder..." button on the Home screen and in Settings. Fetch is stubbed.
// Contract: click -> POST /api/discover/folder-dialog {}. Answers: scan answer (review of one row), { ok: true,
// cancelled: true } (nothing changes, no message), { ok: false, code: "not-supported" } (the in-page folder browser opens;
// "Use this folder" -> POST /api/discover/folder { path }), or any other { ok: false, message } (the message is shown).
// "Reading the folder..." is shown while the request runs. The review is the #100 review screen.
// Run: npx vitest run tests/ui/scan-folder.test.tsx
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { bodyOf, json, openAt, posts, projectsBody, row, scanOk, settingsBody, stub } from "./scan-helpers.tsx";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  history.pushState({}, "", "/");
});

const DIALOG = "/api/discover/folder-dialog";
const FOLDER = "/api/discover/folder";
const ADD = "/api/discover/add";
const BTN = { name: "Add a project folder..." };
const base = (url: URL) => {
  if (url.pathname === "/api/projects") return json(projectsBody());
  if (url.pathname === "/api/settings") return json(settingsBody());
  return json({});
};
const one = () => scanOk([row(1, { folderName: "chosen-one", name: "Chosen One" })]);

describe("The button", () => {
  it("AC1 is next to Find projects on the Home screen and in Settings; nothing is posted on load", async () => {
    const fn = stub((url) => base(url));
    openAt("/");
    expect(await screen.findByRole("button", BTN)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Find projects" })).toBeTruthy();
    expect(posts(fn, DIALOG).length).toBe(0);
    cleanup();
    openAt("/settings");
    expect(await screen.findByRole("button", BTN)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Find projects" })).toBeTruthy();
  });

  it("AC1 canAdd false (broken project list): no button", async () => {
    stub((url) =>
      url.pathname === "/api/projects"
        ? json(projectsBody({ ok: false, canAdd: false, problems: ["Line 1 is not valid."] }))
        : base(url),
    );
    openAt("/");
    await screen.findByText(/Fix config\/local\/projects\.json first/);
    expect(screen.queryByRole("button", BTN)).toBeNull();
  });
});

describe("Choosing in the Windows folder window", () => {
  it("AC4 posts {} once, shows 'Reading the folder...' with the button disabled, then the one-row review", async () => {
    let release: (r: Response) => void = () => {};
    const fn = stub((url) =>
      url.pathname === DIALOG
        ? new Promise<Response>((r) => {
            release = r;
          })
        : base(url),
    );
    openAt("/");
    fireEvent.click(await screen.findByRole("button", BTN));
    expect(await screen.findByText("Reading the folder...")).toBeTruthy();
    const btn = screen.getByRole("button", BTN) as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
    fireEvent.click(btn);
    expect(posts(fn, DIALOG).length).toBe(1);
    expect(bodyOf(posts(fn, DIALOG)[0] as unknown[])).toEqual({});
    release(json(one()));
    expect(await screen.findByText("Chosen One")).toBeTruthy();
    expect(screen.queryByText("Reading the folder...")).toBeNull();
    expect(screen.getByText("Can be added")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Add selected (1)" })).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/[A-Za-z]:\\/);
  });

  it("AC4 cancelling changes nothing and shows no error; the button works again", async () => {
    stub((url) => (url.pathname === DIALOG ? json({ ok: true, cancelled: true }) : base(url)));
    openAt("/");
    fireEvent.click(await screen.findByRole("button", BTN));
    await waitFor(() => expect((screen.getByRole("button", BTN) as HTMLButtonElement).disabled).toBe(false));
    expect(screen.queryByText("Reading the folder...")).toBeNull();
    expect(screen.queryByText(/error|could not|cannot|not a git/i)).toBeNull();
    expect(screen.queryByRole("button", { name: /Add selected/ })).toBeNull();
    expect(screen.getByText(/No projects yet/)).toBeTruthy();
  });

  it("AC7 Add selected (1) posts { reviewId, rowIds } to the add route and shows 'Project added' with the list link", async () => {
    const fn = stub((url) =>
      url.pathname === DIALOG
        ? json(one())
        : url.pathname === ADD
          ? json({ ok: true, added: [{ name: "Chosen One", id: "project-1" }], skipped: [] })
          : base(url),
    );
    openAt("/");
    fireEvent.click(await screen.findByRole("button", BTN));
    fireEvent.click(await screen.findByRole("button", { name: "Add selected (1)" }));
    expect(await screen.findByText("1 project added")).toBeTruthy();
    expect(bodyOf(posts(fn, ADD)[0] as unknown[])).toEqual({ reviewId: "rev1", rowIds: ["r1"] });
    expect(screen.getByRole("link", { name: /Go to the project list/ })).toBeTruthy();
  });

  it("AC6 an already registered folder shows in the 'Already registered' group and offers no Add button", async () => {
    stub((url) =>
      url.pathname === DIALOG
        ? json(
            scanOk([
              row(1, {
                folderName: "chosen-one",
                group: "registered",
                ticked: false,
                note: "registered as Cozy Aquarium",
              }),
            ]),
          )
        : base(url),
    );
    openAt("/");
    fireEvent.click(await screen.findByRole("button", BTN));
    expect(await screen.findByRole("heading", { name: "Already registered" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Add selected/ })).toBeNull();
    expect(screen.queryByRole("checkbox")).toBeNull();
  });

  it("AC10 a folder without a GitHub remote shows 'Cannot be added' with the reason", async () => {
    stub((url) =>
      url.pathname === DIALOG
        ? json(
            scanOk([
              row(1, {
                folderName: "chosen-one",
                group: "refused",
                ticked: false,
                reason: "no-github-remote",
                reasonText: "No GitHub remote",
              }),
            ]),
          )
        : base(url),
    );
    openAt("/");
    fireEvent.click(await screen.findByRole("button", BTN));
    expect(await screen.findByRole("heading", { name: "Cannot be added" })).toBeTruthy();
    expect(screen.getByText(/No GitHub remote/)).toBeTruthy();
  });

  it("AC10 a folder without a run suggestion is addable with 'no way to run set'", async () => {
    stub((url) =>
      url.pathname === DIALOG ? json(scanOk([row(1, { run: null, note: "no way to run set" })])) : base(url),
    );
    openAt("/");
    fireEvent.click(await screen.findByRole("button", BTN));
    expect(await screen.findByText(/no way to run set/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Add selected (1)" })).toBeTruthy();
  });
});

describe("Messages", () => {
  it("AC5 not-a-project: the message, the signs and the hint are shown; nothing can be added", async () => {
    stub((url) =>
      url.pathname === DIALOG
        ? json({
            ok: false,
            code: "not-a-project",
            message: "This folder is not a git project. Looked for: .git, CLAUDE.md, package.json, project.godot.",
            hint: "This folder holds projects. Set it as the projects folder in Settings and use Find projects.",
          })
        : base(url),
    );
    openAt("/");
    fireEvent.click(await screen.findByRole("button", BTN));
    expect(await screen.findByText(/This folder is not a git project/)).toBeTruthy();
    expect(screen.getByText(/project\.godot/)).toBeTruthy();
    expect(screen.getByText(/Set it as the projects folder in Settings and use Find projects/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Add selected/ })).toBeNull();
  });

  it("AC2/AC9 bad-path and unreadable answers show the server's plain message and the button works again", async () => {
    for (const [code, message] of [
      ["bad-path", "That is not a folder Headquarters can use (a link)."],
      ["unreadable", "The folder could not be read."],
      ["busy", "A folder window is already open on this PC."],
      ["timeout", "The folder window was closed after 5 minutes without a choice."],
    ]) {
      stub((url) => (url.pathname === DIALOG ? json({ ok: false, code, message }, 400) : base(url)));
      openAt("/");
      fireEvent.click(await screen.findByRole("button", BTN));
      expect(await screen.findByText(message as string)).toBeTruthy();
      expect((screen.getByRole("button", BTN) as HTMLButtonElement).disabled).toBe(false);
      cleanup();
      vi.unstubAllGlobals();
    }
  });

  it("AC9 a network failure gives a plain message and the button works again", async () => {
    stub((url) => {
      if (url.pathname === DIALOG) throw new TypeError("offline");
      return base(url);
    });
    openAt("/");
    fireEvent.click(await screen.findByRole("button", BTN));
    await waitFor(() => expect((screen.getByRole("button", BTN) as HTMLButtonElement).disabled).toBe(false));
    expect(screen.queryByText("Reading the folder...")).toBeNull();
  });
});

describe("Where the Windows window is not supported: the in-page folder browser", () => {
  const listing = {
    ok: true,
    path: "E:\\Code\\game",
    parent: "E:\\Code",
    drives: [],
    folders: [],
    truncated: false,
  };
  it("AC1 not-supported opens the folder browser; 'Use this folder' posts { path } to /api/discover/folder and shows the review", async () => {
    const fn = stub((url) => {
      if (url.pathname === DIALOG) {
        return json(
          { ok: false, code: "not-supported", message: "The Windows folder window is only available on Windows." },
          501,
        );
      }
      if (url.pathname === "/api/folders") return json(listing);
      if (url.pathname === FOLDER) return json(one());
      return base(url);
    });
    openAt("/");
    fireEvent.click(await screen.findByRole("button", BTN));
    fireEvent.click(await screen.findByRole("button", { name: "Use this folder" }));
    expect(await screen.findByText("Chosen One")).toBeTruthy();
    expect(posts(fn, FOLDER).length).toBe(1);
    expect(bodyOf(posts(fn, FOLDER)[0] as unknown[])).toEqual({ path: "E:\\Code\\game" });
    expect(screen.getByRole("button", { name: "Add selected (1)" })).toBeTruthy();
  });

  it("AC2 a refused path from the browser shows the server's message", async () => {
    stub((url) => {
      if (url.pathname === DIALOG) return json({ ok: false, code: "not-supported", message: "Not here." }, 501);
      if (url.pathname === "/api/folders") return json(listing);
      if (url.pathname === FOLDER) return json({ ok: false, code: "bad-path", message: "That folder is a link." });
      return base(url);
    });
    openAt("/settings");
    fireEvent.click(await screen.findByRole("button", BTN));
    fireEvent.click(await screen.findByRole("button", { name: "Use this folder" }));
    expect(await screen.findByText(/That folder is a link\./)).toBeTruthy();
  });
});
