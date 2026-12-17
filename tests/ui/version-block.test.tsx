// #99 AC1, AC2, AC4, AC5, AC8: version block in the project list and on the project home. Run: npx vitest run
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as appModule from "../../src/ui/App.tsx";

const App = ((appModule as Record<string, unknown>).default ??
  (appModule as Record<string, unknown>).App) as () => React.JSX.Element;

type Summary = { id: string; name: string; repo: string; runKind: "url" | "command" | "none"; folderFound: boolean };
const a: Summary = { id: "example-a", name: "Example A", repo: "example-owner/a", runKind: "url", folderFound: true };
const b: Summary = { id: "example-b", name: "Example B", repo: "example-owner/b", runKind: "url", folderFound: true };
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

type VersionBody = Record<string, unknown>;
const versionOk = (released: unknown, development: unknown, local: unknown): VersionBody => ({
  ok: true,
  version: { released, development, local },
});

/** versions: id -> body, or a promise to hold the answer back. */
function stub(versions: Record<string, VersionBody | Promise<VersionBody>>) {
  const fn = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    const v = /\/api\/projects\/([^/?]+)\/version/.exec(url);
    if (v) return json(await versions[decodeURIComponent(v[1] as string)]);
    if (url.endsWith("/api/projects"))
      return json({
        ok: true,
        message: "2 projects registered.",
        problems: [],
        notices: [],
        projectCount: 2,
        projects: [a, b],
      });
    const m = /\/api\/projects\/([^/?]+)$/.exec(url);
    const p = [a, b].find((x) => x.id === decodeURIComponent(m?.[1] ?? ""));
    if (!p) return new Response("Project not found", { status: 404, headers: { "content-type": "text/plain" } });
    return json({ ok: true, project: p, run: { kind: "url", url: "https://example.github.io/x/" } });
  });
  vi.stubGlobal("fetch", fn);
  return fn;
}
beforeEach(() => history.pushState({}, "", "/"));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const tag = { state: "tag", tag: "v0.2.0" };
const dev = (v: string) => ({ state: "version", version: v });
const loc = (v: string, branch: string | null = "develop") => ({ state: "version", version: v, branch });

describe("version block", () => {
  it("AC1 the list renders its rows before any version answer arrives (the list is not slowed down)", async () => {
    let release: (v: VersionBody) => void = () => {};
    const held = new Promise<VersionBody>((r) => {
      release = r;
    });
    stub({ "example-a": held, "example-b": held });
    render(<App />);
    expect(await screen.findByText("Example A")).toBeTruthy();
    expect(screen.queryByText("Released v0.2.0")).toBeNull();
    release(versionOk(tag, { state: "absent" }, loc("0.2.0")));
    expect((await screen.findAllByText("Released v0.2.0")).length).toBe(2);
  });

  it("AC1/AC2 each row shows released, in development and on this PC", async () => {
    stub({
      "example-a": versionOk(tag, dev("0.3.0"), loc("0.3.0")),
      "example-b": versionOk({ state: "none" }, { state: "absent" }, loc("0.1.0")),
    });
    render(<App />);
    expect(await screen.findByText("Released v0.2.0")).toBeTruthy();
    expect(screen.getByText("In development: 0.3.0")).toBeTruthy();
    expect(screen.getByText("On this PC: 0.3.0 (branch develop)")).toBeTruthy();
    expect(screen.getByText("No version yet")).toBeTruthy();
    expect(screen.getByText("On this PC: 0.1.0 (branch develop)")).toBeTruthy();
  });

  it("AC4 an older local version shows a warning as text, and a feature branch the note 'not on develop'", async () => {
    stub({
      "example-a": versionOk(tag, { state: "absent" }, loc("0.1.0", "12-feature")),
      "example-b": versionOk(tag, { state: "absent" }, loc("0.2.0")),
    });
    render(<App />);
    expect(await screen.findByText(/Your local version is older than released v0\.2\.0/)).toBeTruthy();
    expect(screen.getAllByText(/Your local version is older/).length).toBe(1);
    expect(screen.getByText(/not on develop/)).toBeTruthy();
  });

  it("AC7 GitHub not reachable is worded in the row, and the list still shows both projects", async () => {
    stub({
      "example-a": versionOk({ state: "unknown" }, { state: "absent" }, loc("0.1.0")),
      "example-b": versionOk({ state: "unknown" }, { state: "absent" }, loc("0.1.0")),
    });
    render(<App />);
    expect((await screen.findAllByText("Released: unknown (GitHub not reachable)")).length).toBe(2);
    expect(screen.getByText("Example A")).toBeTruthy();
    expect(screen.getByText("Example B")).toBeTruthy();
  });

  it("AC5/AC8 problems are explained on the project home only, not in the list", async () => {
    const body = versionOk(
      tag,
      { state: "absent", problem: "The version in package.json is not a number like 1.2.3" },
      { state: "unknown", problem: "The project folder was not found." },
    );
    stub({ "example-a": body, "example-b": body });
    const { unmount } = render(<App />);
    expect((await screen.findAllByText("On this PC: unknown")).length).toBe(2);
    expect(screen.queryByText(/not a number like 1\.2\.3/)).toBeNull();
    expect(screen.queryByText(/folder was not found/)).toBeNull();
    unmount();

    history.pushState({}, "", "/projects/example-a");
    render(<App />);
    expect(await screen.findByText(/not a number like 1\.2\.3/)).toBeTruthy();
    expect(screen.getByText(/The project folder was not found\./)).toBeTruthy();
    expect(screen.getByText("On this PC: unknown")).toBeTruthy();
  });

  it("AC1 the project home repeats the version block at the top", async () => {
    stub({ "example-a": versionOk(tag, dev("0.3.0"), loc("0.1.0")) });
    history.pushState({}, "", "/projects/example-a");
    render(<App />);
    expect(await screen.findByText("Released v0.2.0")).toBeTruthy();
    expect(screen.getByText("In development: 0.3.0")).toBeTruthy();
    expect(screen.getByText(/Your local version is older than in development 0.3.0/)).toBeTruthy();
  });

  it("AC7 a failed version request shows no crash: the page and name stay", async () => {
    const fn = stub({});
    fn.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (/\/version/.test(url)) throw new Error("down");
      if (url.endsWith("/api/projects"))
        return json({
          ok: true,
          message: "2 projects registered.",
          problems: [],
          notices: [],
          projectCount: 2,
          projects: [a, b],
        });
      return json({ ok: true, project: a, run: { kind: "none" } });
    });
    render(<App />);
    expect(await screen.findByText("Example A")).toBeTruthy();
    await waitFor(() => expect(fn.mock.calls.some((c) => /\/version/.test(String(c[0])))).toBe(true));
    expect(screen.getByText("Example B")).toBeTruthy();
  });
});
