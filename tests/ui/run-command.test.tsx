// #48: the run controls in the Run area of a command project. Run: npx vitest run tests/ui/run-command.test.tsx
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as appModule from "../../src/ui/App.tsx";

const App = ((appModule as Record<string, unknown>).default ??
  (appModule as Record<string, unknown>).App) as () => React.JSX.Element;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const status = (over: Record<string, unknown> = {}) => ({
  ok: true,
  command: ["npm", "run", "dev"],
  opens: "web",
  state: "stopped",
  runId: null,
  failure: null,
  exit: null,
  leftover: false,
  lines: [],
  droppedLines: 0,
  address: null,
  addressNote: null,
  ...over,
});
const line = (seq: number, text: string, extra: Record<string, unknown> = {}) => ({
  seq,
  stream: "out",
  text,
  cut: false,
  ...extra,
});
const exitOf = (code: number | null, over: Record<string, unknown> = {}) => ({
  code,
  signal: null,
  byStop: false,
  forced: false,
  ...over,
});

type Handlers = { get?: () => unknown; start?: () => unknown; stop?: () => unknown; run?: unknown };
function open(h: Handlers = {}) {
  history.pushState({}, "", "/projects/story");
  const project = {
    id: "story",
    name: "Example Story",
    repo: "example-owner/example-story",
    runKind: "command",
    folderFound: true,
  };
  const fn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    if (url.endsWith("/run/start")) return json((await h.start?.()) ?? status({ state: "running" }));
    if (url.endsWith("/run/stop")) return json((await h.stop?.()) ?? status({ state: "stopped" }));
    if (url.endsWith("/api/projects/story/run")) return json((await h.get?.()) ?? status());
    if (url.endsWith("/api/projects/story")) return json({ ok: true, project, run: h.run ?? { kind: "command" } });
    if (url.endsWith("/api/projects"))
      return json({
        ok: true,
        message: "1 project registered.",
        problems: [],
        notices: [],
        projectCount: 1,
        projects: [project],
      });
    return json({ ok: false, message: method, problems: [] }, 404);
  });
  vi.stubGlobal("fetch", fn);
  return { fn, ...render(<App />) };
}
const calls = (fn: ReturnType<typeof vi.fn>, suffix: string, method?: string) =>
  fn.mock.calls.filter(
    (c) => String(c[0]).endsWith(suffix) && (!method || (c[1]?.method ?? "GET").toUpperCase() === method),
  );
const section = async () =>
  (await screen.findByRole("heading", { level: 3, name: "Run" })).closest("section") as HTMLElement;

beforeEach(() => history.pushState({}, "", "/"));
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("Run controls, command kind", () => {
  it("AC1 shows 'Runs: npm run dev', Stopped, a Start button and an empty output", async () => {
    open();
    const sec = await section();
    expect(await within(sec).findByText("Runs: npm run dev")).toBeTruthy();
    expect(within(sec).getByText("Stopped")).toBeTruthy();
    expect(within(sec).getByRole("button", { name: "Start" })).toBeTruthy();
    expect(within(sec).queryByRole("button", { name: "Stop" })).toBeNull();
    expect(sec.querySelector("pre")?.textContent ?? "").toBe("");
  });

  it("AC1 url and none projects render no Start or Stop and make no run request", async () => {
    for (const run of [{ kind: "url", url: "https://example.github.io/s/" }, { kind: "none" }]) {
      const { fn, unmount } = open({ run });
      const sec = await section();
      await new Promise((r) => setTimeout(r, 30));
      expect(within(sec).queryByRole("button", { name: "Start" })).toBeNull();
      expect(within(sec).queryByRole("button", { name: "Stop" })).toBeNull();
      expect(calls(fn, "/api/projects/story/run")).toEqual([]);
      unmount();
      cleanup();
    }
  });

  it("AC2 Start sends only a POST with body {} to the start route", async () => {
    const { fn } = open();
    fireEvent.click(await screen.findByRole("button", { name: "Start" }));
    await waitFor(() => expect(calls(fn, "/run/start", "POST")).toHaveLength(1));
    const init = calls(fn, "/run/start")[0][1] as RequestInit;
    expect(init.body).toBe("{}");
    expect(
      String(
        (init.headers as Record<string, string>)["Content-Type"] ??
          (init.headers as Record<string, string>)["content-type"],
      ),
    ).toMatch(/json/);
  });

  it("AC3/screen 2 after Start: Running, lines shown, Start becomes Stop, Open disabled with the waiting text", async () => {
    open({
      start: () =>
        status({ state: "running", runId: "r", lines: [line(1, "VITE ready"), line(2, "second", { stream: "err" })] }),
    });
    fireEvent.click(await screen.findByRole("button", { name: "Start" }));
    const sec = await section();
    expect(await within(sec).findByText("Running")).toBeTruthy();
    expect(sec.querySelector("pre")?.textContent).toContain("VITE ready");
    expect(sec.querySelector("pre")?.textContent).toContain("second");
    expect(within(sec).getByRole("button", { name: "Stop" })).toBeTruthy();
    expect(within(sec).queryByRole("button", { name: "Start" })).toBeNull();
    const open_ = within(sec).getByRole("button", { name: "Open" }) as HTMLButtonElement;
    expect(open_.disabled).toBe(true);
    expect(within(sec).getByText("Waiting for the address")).toBeTruthy();
  });

  it("AC3 polling shows new lines without a reload while running and stops when stopped", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let n = 1;
    const { fn } = open({
      get: () =>
        status({
          state: "running",
          runId: "r",
          lines: Array.from({ length: n }, (_, i) => line(i + 1, `row ${i + 1}`)),
        }),
    });
    const sec = await section();
    expect(await within(sec).findByText(/row 1/)).toBeTruthy();
    n = 3;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1500);
    });
    await waitFor(() => expect(sec.querySelector("pre")?.textContent).toContain("row 3"));
    expect(calls(fn, "/api/projects/story/run").length).toBeGreaterThanOrEqual(2);
  });

  it("AC3/AC7 after a run ends the page polls about 3 s more, then stops", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let ended = false;
    const { fn } = open({
      get: () =>
        ended
          ? status({ state: "stopped", runId: "r", leftover: true, lines: [line(1, "last words")] })
          : status({ state: "running", runId: "r", lines: [line(1, "first")] }),
    });
    const sec = await section();
    expect(await within(sec).findByText(/first/)).toBeTruthy();
    ended = true;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1500);
    });
    await waitFor(() => expect(within(sec).getByText("Stopped")).toBeTruthy());
    const afterEnd = calls(fn, "/api/projects/story/run").length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(calls(fn, "/api/projects/story/run").length).toBeGreaterThan(afterEnd);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });
    const settled = calls(fn, "/api/projects/story/run").length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4000);
    });
    expect(calls(fn, "/api/projects/story/run").length).toBe(settled);
  });

  it("AC3 a stopped project is not polled", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { fn } = open();
    await screen.findByRole("button", { name: "Start" });
    const before = calls(fn, "/api/projects/story/run").length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4000);
    });
    expect(calls(fn, "/api/projects/story/run").length).toBe(before);
  });

  it("AC3 a cut line ends with ' [cut]' and output is text, never markup", async () => {
    const { container } = open({
      get: () =>
        status({
          state: "running",
          lines: [line(1, "x".repeat(10), { cut: true }), line(2, "<img src=x onerror=alert(1)>")],
        }),
    });
    const sec = await section();
    await within(sec).findByText("Running");
    expect(sec.querySelector("pre")?.textContent).toContain(`${"x".repeat(10)} [cut]`);
    expect(container.querySelector("img")).toBeNull();
    expect(sec.querySelector("pre")?.textContent).toContain("<img src=x onerror=alert(1)>");
  });

  it("AC4/screen 4 Stop posts to the stop route and the output stays visible after it", async () => {
    let state = "running";
    const lines = [line(1, "kept line")];
    const { fn } = open({
      get: () => status({ state, lines }),
      stop: () => {
        state = "stopped";
        return status({ state, lines });
      },
    });
    const sec = await section();
    fireEvent.click(await within(sec).findByRole("button", { name: "Stop" }));
    await waitFor(() => expect(calls(fn, "/run/stop", "POST")).toHaveLength(1));
    expect(await within(sec).findByRole("button", { name: "Start" })).toBeTruthy();
    expect(sec.querySelector("pre")?.textContent).toContain("kept line");
  });

  it("AC5 the button is disabled while its request is in flight, so a double click sends one request", async () => {
    let release: () => void = () => {};
    const held = new Promise<void>((r) => (release = r));
    const { fn } = open({
      start: async () => {
        await held;
        return status({ state: "running" });
      },
    });
    const btn = await screen.findByRole("button", { name: "Start" });
    fireEvent.click(btn);
    fireEvent.click(btn);
    await waitFor(() => expect((btn as HTMLButtonElement).disabled).toBe(true));
    expect(calls(fn, "/run/start", "POST")).toHaveLength(1);
    release();
  });

  it("AC6 a failed start shows 'Failed to start' with the reason and no Running", async () => {
    open({
      start: () =>
        status({
          state: "failed",
          failure: {
            code: "not-found",
            message: 'The program "npm" was not found. Check the run command in the registry.',
          },
        }),
    });
    fireEvent.click(await screen.findByRole("button", { name: "Start" }));
    const sec = await section();
    expect(await within(sec).findByText(/Failed to start: The program "npm" was not found/)).toBeTruthy();
    expect(within(sec).queryByText("Running")).toBeNull();
    expect(within(sec).getByRole("button", { name: "Start" })).toBeTruthy();
  });

  it("AC6 a refused start (409 folder missing) shows its message in the Run section", async () => {
    history.pushState({}, "", "/projects/story");
    const fnBase = open({});
    cleanup();
    vi.unstubAllGlobals();
    const f = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/run/start"))
        return json(
          { ok: false, code: "folder-missing", message: "The project folder was not found, so nothing was started." },
          409,
        );
      return fnBase.fn(input);
    });
    vi.stubGlobal("fetch", f);
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "Start" }));
    expect(await screen.findByText(/The project folder was not found, so nothing was started/)).toBeTruthy();
  });

  it("AC7 exit sentences: code 0, code 3 as failure, signal; lines stay visible", async () => {
    for (const [exit, text] of [
      [exitOf(0), "Stopped: exited with code 0"],
      [exitOf(3), "Stopped/failed: exited with code 3"],
      [exitOf(null, { signal: "SIGKILL" }), "Stopped/failed: ended by signal SIGKILL"],
    ] as const) {
      const { unmount } = open({ get: () => status({ exit, lines: [line(1, "last words")] }) });
      const sec = await section();
      expect(await within(sec).findByText(text)).toBeTruthy();
      expect(sec.querySelector("pre")?.textContent).toContain("last words");
      expect(within(sec).getByRole("button", { name: "Start" })).toBeTruthy();
      unmount();
      cleanup();
    }
  });

  it("AC7 leftover processes on Windows get a warning sentence", async () => {
    open({ get: () => status({ exit: exitOf(0), leftover: true }) });
    expect(await screen.findByText(/Some programs this command started may still be running/)).toBeTruthy();
  });

  it("AC9 Open becomes a link in a new tab when the address answers", async () => {
    open({ get: () => status({ state: "running", address: { url: "http://localhost:5173/", answers: true } }) });
    const sec = await section();
    const link = await within(sec).findByRole("link", { name: "Open" });
    expect(link.getAttribute("href")).toBe("http://localhost:5173/");
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toBe("noopener noreferrer");
    expect(within(sec).queryByText("Waiting for the address")).toBeNull();
  });

  it("AC9 an address that does not answer yet keeps Open disabled", async () => {
    open({ get: () => status({ state: "running", address: { url: "http://localhost:5173/", answers: false } }) });
    const sec = await section();
    expect(await within(sec).findByText("Waiting for the address")).toBeTruthy();
    expect(within(sec).queryByRole("link", { name: "Open" })).toBeNull();
  });

  it("AC9 the note 'No local address found yet; see the output' shows while the state stays Running", async () => {
    open({ get: () => status({ state: "running", addressNote: "none-yet" }) });
    const sec = await section();
    expect(await within(sec).findByText("No local address found yet; see the output")).toBeTruthy();
    expect(within(sec).getByText("Running")).toBeTruthy();
  });

  for (const bad of [
    "javascript:alert(1)",
    "http://evil.test:80/",
    "https://localhost:5173/",
    "http://localhost.evil.test:5173/",
    "file:///c:/x",
  ]) {
    it(`AC9 a crafted address ${bad.slice(0, 18)} renders no link`, async () => {
      open({ get: () => status({ state: "running", address: { url: bad, answers: true } }) });
      const sec = await section();
      await within(sec).findByText("Running");
      expect(within(sec).queryByRole("link", { name: "Open" })).toBeNull();
      expect(
        sec.querySelector(`a[href^="javascript" i], a[href*="evil" i], a[href^="file" i], a[href^="https" i]`),
      ).toBeNull();
    });
  }

  it("AC1 a late answer after leaving the project makes no request after unmount", async () => {
    const { fn, unmount } = open({ get: () => status({ state: "running" }) });
    await section();
    unmount();
    const n = calls(fn, "/api/projects/story/run").length;
    await new Promise((r) => setTimeout(r, 1300));
    expect(calls(fn, "/api/projects/story/run").length).toBe(n);
  });
});

describe("Run controls, programs with their own window (addendum 1, AC-W5)", () => {
  for (const state of ["starting", "running", "stopping"]) {
    it(`AC-W5 opens window in ${state}: no Open link or button, no waiting text, no note, even with addressNote forced`, async () => {
      open({
        get: () =>
          status({
            command: ["godot", "--path", "game"],
            opens: "window",
            state,
            runId: "r1",
            addressNote: "none-yet",
            address: state === "running" ? { url: "http://localhost:5173/", answers: true } : null,
          }),
      });
      const sec = await section();
      expect(await within(sec).findByText("Runs: godot --path game")).toBeTruthy();
      expect(within(sec).queryByText("Open")).toBeNull();
      expect(within(sec).queryByRole("link")).toBeNull();
      expect(within(sec).queryByRole("button", { name: "Open" })).toBeNull();
      expect(within(sec).queryByText("Waiting for the address")).toBeNull();
      expect(within(sec).queryByText(/No local address found yet/)).toBeNull();
    });
  }

  for (const state of ["stopped", "failed"]) {
    it(`AC-W5 opens window in ${state}: still no Open or note, Start stays`, async () => {
      open({ get: () => status({ opens: "window", state, addressNote: "none-yet" }) });
      const sec = await section();
      expect(await within(sec).findByRole("button", { name: "Start" })).toBeTruthy();
      expect(within(sec).queryByText("Open")).toBeNull();
      expect(within(sec).queryByText(/No local address found yet/)).toBeNull();
      expect(within(sec).queryByText("Waiting for the address")).toBeNull();
    });
  }

  it("AC-W5 opens window running still shows state, Stop and the output", async () => {
    open({
      get: () => status({ opens: "window", state: "running", runId: "r1", lines: [line(1, "hello from godot")] }),
    });
    const sec = await section();
    expect(await within(sec).findByText("Running")).toBeTruthy();
    expect(within(sec).getByRole("button", { name: "Stop" })).toBeTruthy();
    expect(sec.querySelector("pre")?.textContent).toContain("hello from godot");
  });

  it("AC-W5 opens web keeps the Open area", async () => {
    open({ get: () => status({ opens: "web", state: "running", runId: "r1" }) });
    const sec = await section();
    expect(await within(sec).findByText("Waiting for the address")).toBeTruthy();
  });
});
