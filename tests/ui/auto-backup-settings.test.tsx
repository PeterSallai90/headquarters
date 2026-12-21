// #68 AC 1-4: the "Automatic backup" section of Settings. Run: npx vitest run tests/ui/auto-backup-settings.test.tsx
// Controls are found by role inside the section that has the heading "Automatic backup": a checkbox, a select
// (combobox), a text field for the folder, a number field (spinbutton) and a "Save" button.
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as appModule from "../../src/ui/App.tsx";

const App = ((appModule as Record<string, unknown>).default ??
  (appModule as Record<string, unknown>).App) as () => React.JSX.Element;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const auto = (over: Record<string, unknown> = {}) => ({
  enabled: false,
  frequency: "daily",
  folder: null,
  keep: 5,
  problem: null,
  warnings: [],
  ...over,
});
const settings = (a: Record<string, unknown> = {}, over: Record<string, unknown> = {}) => ({
  backupFolder: null,
  problem: null,
  warnings: [],
  notice: null,
  folderDialog: false,
  autoBackup: auto(a),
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
  fn.mock.calls.filter(
    (c) =>
      (c[1] as RequestInit | undefined)?.method === "POST" && new URL(String(c[0]), "http://localhost").pathname === p,
  );

async function section() {
  const heading = await screen.findByRole("heading", { name: /automatic backup/i });
  const el = heading.closest("section");
  if (!el) throw new Error("the heading must be inside a <section>");
  return within(el);
}
function open() {
  history.pushState({}, "", "/settings");
  return render(<App />);
}
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("#68 AC1/AC2/AC4 the section", () => {
  it("shows off by default, the four frequencies with their labels, 5 versions and the fixed 'only while running' line", async () => {
    stub(() => json(settings()));
    open();
    const s = await section();
    expect((s.getByRole("checkbox") as HTMLInputElement).checked).toBe(false);
    const select = s.getByRole("combobox") as HTMLSelectElement;
    expect(
      within(select)
        .getAllByRole("option")
        .map((o) => o.textContent),
    ).toEqual(["Every hour", "Every 6 hours", "Daily", "Weekly"]);
    expect(select.value).toBe("daily");
    expect((s.getByRole("spinbutton") as HTMLInputElement).value).toBe("5");
    expect(s.getByText("Automatic backups run only while Headquarters is running.")).toBeTruthy();
  });

  it("shows the saved values", async () => {
    stub(() => json(settings({ enabled: true, frequency: "weekly", folder: "E:\\HQ-Auto", keep: 9 })));
    open();
    const s = await section();
    expect((s.getByRole("checkbox") as HTMLInputElement).checked).toBe(true);
    expect((s.getByRole("combobox") as HTMLSelectElement).value).toBe("weekly");
    expect((s.getByRole("spinbutton") as HTMLInputElement).value).toBe("9");
    expect(s.getAllByText(/E:\\HQ-Auto/).length).toBeGreaterThan(0);
  });

  it("AC3 the secrets warning is shown in the section", async () => {
    stub(() => json(settings()));
    open();
    const s = await section();
    const warning = s.getByText(/secret/i);
    expect(warning.textContent).toMatch(/\.env/);
    expect(warning.textContent).toMatch(/read keys, write codes and signing keys/);
  });

  it("AC3 a problem with the saved folder and a notice are shown in plain words", async () => {
    stub(() =>
      json(
        settings(
          { enabled: true, folder: "E:\\Gone", problem: "The automatic backup folder cannot be reached." },
          { notice: "The automatic backup settings could not be read; automatic backup is off." },
        ),
      ),
    );
    open();
    const s = await section();
    expect(s.getByText("The automatic backup folder cannot be reached.")).toBeTruthy();
    expect(screen.getByText("The automatic backup settings could not be read; automatic backup is off.")).toBeTruthy();
  });

  it("the folder has its own 'Choose folder' button that opens the folder browser", async () => {
    stub((url) => {
      if (url.pathname === "/api/folders")
        return json({
          ok: true,
          path: null,
          parent: null,
          drives: [{ name: "C:\\", path: "C:\\" }],
          folders: [],
          truncated: false,
        });
      return json(settings());
    });
    open();
    const s = await section();
    fireEvent.click(s.getByRole("button", { name: "Choose folder" }));
    expect(await screen.findByText(/C:\\/)).toBeTruthy();
  });
});

describe("#68 AC1 saving", () => {
  it("Save posts exactly the four keys to /api/settings/auto-backup and shows Saved", async () => {
    const fn = stub((url, init) => {
      if (url.pathname === "/api/settings/auto-backup" && init?.method === "POST")
        return json({
          ok: true,
          autoBackup: { ...auto({ enabled: true, frequency: "6-hours", folder: "E:\\HQ-Auto", keep: 3 }) },
          warnings: [],
        });
      return json(settings());
    });
    open();
    const s = await section();
    fireEvent.click(s.getByRole("checkbox"));
    fireEvent.change(s.getByRole("combobox"), { target: { value: "6-hours" } });
    fireEvent.change(s.getAllByRole("textbox")[0] as HTMLElement, { target: { value: "E:\\HQ-Auto" } });
    fireEvent.change(s.getByRole("spinbutton"), { target: { value: "3" } });
    fireEvent.click(s.getByRole("button", { name: "Save" }));
    expect(await s.findByText(/Saved/)).toBeTruthy();
    const sent = posts(fn, "/api/settings/auto-backup");
    expect(sent.length).toBe(1);
    const init = sent[0]?.[1] as RequestInit;
    expect(new Headers(init.headers).get("content-type")).toContain("application/json");
    expect(JSON.parse(String(init.body))).toEqual({
      enabled: true,
      frequency: "6-hours",
      folder: "E:\\HQ-Auto",
      keep: 3,
    });
    // the manual folder route is not called by this Save
    expect(posts(fn, "/api/settings/backup-folder").length).toBe(0);
  });

  it("the server's refusal message is shown and Saved is not", async () => {
    stub((url, init) => {
      if (url.pathname === "/api/settings/auto-backup" && init?.method === "POST")
        return json({ ok: false, code: "keep-range", message: "Enter a whole number from 1 to 99." }, 400);
      return json(settings());
    });
    open();
    const s = await section();
    fireEvent.change(s.getByRole("spinbutton"), { target: { value: "100" } });
    fireEvent.click(s.getByRole("button", { name: "Save" }));
    expect(await s.findByText("Enter a whole number from 1 to 99.")).toBeTruthy();
    expect(s.queryByText(/Saved/)).toBeNull();
  });

  it("an overlap refusal is shown as the server worded it", async () => {
    stub((url, init) => {
      if (url.pathname === "/api/settings/auto-backup" && init?.method === "POST")
        return json(
          {
            ok: false,
            code: "overlaps-backup-folder",
            message: "That folder overlaps the folder used for the manual backup.",
          },
          400,
        );
      return json(settings());
    });
    open();
    const s = await section();
    fireEvent.click(s.getByRole("button", { name: "Save" }));
    expect(await s.findByText("That folder overlaps the folder used for the manual backup.")).toBeTruthy();
  });

  it("warnings of the answer (same drive) are shown after saving", async () => {
    const w = "Story is on the same drive. A backup there will not survive a failure of that drive.";
    stub((url, init) => {
      if (url.pathname === "/api/settings/auto-backup" && init?.method === "POST")
        return json({ ok: true, autoBackup: auto({ folder: "C:\\Auto" }), warnings: [w] });
      return json(settings());
    });
    open();
    const s = await section();
    fireEvent.click(s.getByRole("button", { name: "Save" }));
    expect(await s.findByText(w)).toBeTruthy();
  });
});

describe("#68 AC7 the note when the number of versions is lowered", () => {
  const note = (n: number) =>
    `The next automatic backup deletes the oldest automatic backups beyond ${n} for each project, without asking.`;
  it("appears when the number goes below the saved one, with the new number", async () => {
    stub(() => json(settings({ keep: 5 })));
    open();
    const s = await section();
    expect(s.queryByText(/deletes the oldest automatic backups/)).toBeNull();
    fireEvent.change(s.getByRole("spinbutton"), { target: { value: "3" } });
    expect(await s.findByText(note(3))).toBeTruthy();
  });
  it("is absent for the same number and for a higher one", async () => {
    stub(() => json(settings({ keep: 5 })));
    open();
    const s = await section();
    fireEvent.change(s.getByRole("spinbutton"), { target: { value: "5" } });
    expect(s.queryByText(/deletes the oldest automatic backups/)).toBeNull();
    fireEvent.change(s.getByRole("spinbutton"), { target: { value: "8" } });
    expect(s.queryByText(/deletes the oldest automatic backups/)).toBeNull();
  });
  it("disappears again when the number is raised back", async () => {
    stub(() => json(settings({ keep: 5 })));
    open();
    const s = await section();
    fireEvent.change(s.getByRole("spinbutton"), { target: { value: "2" } });
    await s.findByText(note(2));
    fireEvent.change(s.getByRole("spinbutton"), { target: { value: "6" } });
    await waitFor(() => expect(s.queryByText(/deletes the oldest automatic backups/)).toBeNull());
  });
});
