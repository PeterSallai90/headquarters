// #47: the Run area on the project home. Run: npx vitest run tests/ui/run-area.test.tsx
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as appModule from "../../src/ui/App.tsx";

const App = ((appModule as Record<string, unknown>).default ??
  (appModule as Record<string, unknown>).App) as () => React.JSX.Element;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const project = (over: Record<string, unknown> = {}) => ({
  id: "story",
  name: "Example Story",
  repo: "example-owner/example-story",
  runKind: "url",
  folderFound: true,
  ...over,
});
const URL_OK = "https://example.github.io/story/";

type Opts = {
  run?: unknown;
  project?: Record<string, unknown>;
  check?: () => Promise<Response> | Response;
  answer?: unknown;
};
/** Routes by url; records every call with its method. */
function open(o: Opts = {}) {
  history.pushState({}, "", "/projects/story");
  const p = project(o.project);
  const fn = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith("/run/link-check")) return o.check ? o.check() : json({ ok: true, check: { state: "answers" } });
    if (url.endsWith("/api/projects/story")) {
      return json(o.answer ?? { ok: true, project: p, run: o.run ?? { kind: "url", url: URL_OK } });
    }
    if (url.endsWith("/api/projects")) {
      return json({
        ok: true,
        message: "1 project registered.",
        problems: [],
        notices: [],
        projectCount: 1,
        projects: [p],
      });
    }
    return json({ ok: false, message: "x", problems: [] }, 404);
  });
  vi.stubGlobal("fetch", fn);
  return { fn, ...render(<App />) };
}
const linkChecks = (fn: ReturnType<typeof vi.fn>) =>
  fn.mock.calls.filter((c) => String(c[0]).endsWith("/run/link-check"));
const runSection = async () =>
  (await screen.findByRole("heading", { level: 3, name: "Run" })).closest("section") as HTMLElement;

beforeEach(() => history.pushState({}, "", "/"));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Run area, link kind", () => {
  it("AC1 shows a link 'Open current version' to the address in a new tab, with the address as text beside it", async () => {
    open();
    const sec = await runSection();
    const link = within(sec).getByRole("link", { name: "Open current version" });
    expect(link.getAttribute("href")).toBe(URL_OK);
    expect(link.getAttribute("target")).toBe("_blank");
    expect(within(sec).getByText(URL_OK)).toBeTruthy();
    expect(window.location.pathname).toBe("/projects/story");
  });

  it("AC2 the control is a plain link: no form, no button, and only GET requests are sent", async () => {
    const { fn } = open();
    const sec = await runSection();
    await within(sec).findByText("Link answers");
    expect(sec.querySelector("form")).toBeNull();
    expect(within(sec).queryAllByRole("button")).toEqual([]);
    expect(within(sec).getByRole("link", { name: "Open current version" }).tagName).toBe("A");
    for (const c of fn.mock.calls) expect((c[1]?.method ?? "GET").toUpperCase()).toBe("GET");
  });

  it("AC4 the link has rel exactly 'noopener noreferrer'", async () => {
    open();
    const link = within(await runSection()).getByRole("link", { name: "Open current version" });
    expect(link.getAttribute("rel")).toBe("noopener noreferrer");
  });

  for (const bad of [
    "javascript:alert(1)",
    "file:///c:/x",
    "data:text/html,x",
    "ftp://example.com/",
    "JaVaScRiPt:alert(1)",
  ]) {
    it(`AC3 a crafted ${bad.slice(0, 11)} address gives the not-valid message, no link and no link check`, async () => {
      const { fn, container } = open({ run: { kind: "url", url: bad } });
      const sec = await runSection();
      expect(await within(sec).findByText(/not a valid web address/)).toBeTruthy();
      expect(within(sec).queryByRole("link", { name: "Open current version" })).toBeNull();
      expect(
        container.querySelector(`a[href^="javascript" i], a[href^="file" i], a[href^="data" i], a[href^="ftp" i]`),
      ).toBeNull();
      expect(sec.textContent).not.toContain(bad);
      expect(linkChecks(fn)).toEqual([]);
    });
  }

  it("AC5 an address with markup and quotes is shown as text, never as markup", async () => {
    const evil = `https://example.com/<script>alert(1)</script>"'x`;
    const { container } = open({ run: { kind: "url", url: evil } });
    const sec = await runSection();
    expect(container.querySelector("script")).toBeNull();
    expect(sec.textContent).toContain("<script>alert(1)</script>");
  });

  it("AC5 a 2,000-character address is shortened to at most 120 characters, the full text is in the title", async () => {
    const long = `https://example.com/${"a".repeat(1980)}`;
    open({ run: { kind: "url", url: long } });
    const sec = await runSection();
    expect(sec.textContent).not.toContain(long);
    const shown = sec.querySelector(`[title="${long}"]`) as HTMLElement | null;
    expect(shown).not.toBeNull();
    expect((shown?.textContent ?? "").length).toBeLessThanOrEqual(120);
    expect(within(sec).getByRole("link", { name: "Open current version" }).getAttribute("href")).toBe(long);
  });

  it("AC6 the link is visible at once, 'Checking the link' shows while the check runs, then 'Link answers'", async () => {
    let release: (r: Response) => void = () => {};
    const held = new Promise<Response>((r) => {
      release = r;
    });
    open({ check: () => held });
    const sec = await runSection();
    expect(within(sec).getByRole("link", { name: "Open current version" })).toBeTruthy();
    expect(await within(sec).findByText(/Checking the link/)).toBeTruthy();
    release(json({ ok: true, check: { state: "answers" } }));
    expect(await within(sec).findByText("Link answers")).toBeTruthy();
    expect(within(sec).queryByText(/Checking the link/)).toBeNull();
  });

  it("AC6 a failed check shows the plain sentence and the link stays usable", async () => {
    open({ check: () => json({ ok: true, check: { state: "failed", reason: "http-error", status: 500 } }) });
    const sec = await runSection();
    expect(
      await within(sec).findByText(
        /The link did not answer \(server error 500\)\. It may still work in your browser\./,
      ),
    ).toBeTruthy();
    expect(within(sec).getByRole("link", { name: "Open current version" }).getAttribute("href")).toBe(URL_OK);
  });

  it("AC7 a redirect problem has its own sentence", async () => {
    open({ check: () => json({ ok: true, check: { state: "failed", reason: "redirect-loop", status: null } }) });
    expect(await within(await runSection()).findByText(/it redirects in a loop/)).toBeTruthy();
  });

  it("AC8 offline shows the no-connection sentence and the rest of the home still renders", async () => {
    open({ check: () => json({ ok: true, check: { state: "failed", reason: "offline", status: null } }) });
    const sec = await runSection();
    expect(await within(sec).findByText(/no network connection/)).toBeTruthy();
    expect(screen.getByRole("heading", { level: 3, name: "Files" })).toBeTruthy();
    expect(screen.getByRole("heading", { level: 3, name: "Issues and pull requests" })).toBeTruthy();
    expect(screen.queryByText(/Error:|\n\s+at /)).toBeNull();
  });

  it("AC6 a failing or unexpected check request shows 'could not be checked', link still there, no stack trace", async () => {
    for (const check of [
      () => {
        throw new Error("boom at C:\\secret\\file.ts:1");
      },
      () => new Response("<html>nope</html>", { status: 502 }),
      () => json({ unexpected: true }),
    ]) {
      const { container, unmount } = open({ check });
      const sec = await runSection();
      expect(await within(sec).findByText("The link could not be checked.")).toBeTruthy();
      expect(within(sec).getByRole("link", { name: "Open current version" })).toBeTruthy();
      expect(container.textContent).not.toContain("secret");
      unmount();
      cleanup();
    }
  });

  it("AC11 one home visit sends one link-check request, to the id route", async () => {
    const { fn } = open();
    await within(await runSection()).findByText("Link answers");
    const calls = linkChecks(fn);
    expect(calls.length).toBe(1);
    expect(String(calls[0][0])).toBe("/api/projects/story/run/link-check");
  });

  it("AC10 a missing folder still shows the notice and the working link", async () => {
    open({ project: { folderFound: false } });
    const sec = await runSection();
    expect(screen.getByText(/folder not found/)).toBeTruthy();
    expect(within(sec).getByRole("link", { name: "Open current version" }).getAttribute("href")).toBe(URL_OK);
    await within(sec).findByText("Link answers");
  });
});

describe("Run area, other kinds", () => {
  it("AC9 a command project has the Run heading but no link and no link-check request", async () => {
    const { fn } = open({ project: { runKind: "command" }, run: { kind: "command" } });
    const sec = await runSection();
    expect(within(sec).queryByRole("link")).toBeNull();
    expect(sec.textContent).not.toMatch(/Open current version|Link answers|Checking the link/);
    await waitFor(() => expect(screen.getByRole("heading", { level: 2, name: "Example Story" })).toBeTruthy());
    expect(linkChecks(fn)).toEqual([]);
  });

  it("AC9 run kind none shows 'No way to run this project is set up yet'", async () => {
    const { fn } = open({ project: { runKind: "none" }, run: { kind: "none" } });
    const sec = await runSection();
    expect(within(sec).getByText("No way to run this project is set up yet")).toBeTruthy();
    expect(within(sec).queryByRole("link")).toBeNull();
    expect(linkChecks(fn)).toEqual([]);
  });

  it("AC9 an answer without a run field falls back to the project's run kind", async () => {
    open({ answer: { ok: true, project: project({ runKind: "none" }) } });
    expect(await within(await runSection()).findByText(/No way to run this project is set up yet/)).toBeTruthy();
  });

  it("AC9 an invalid registry shows the existing message screen and no Run area", async () => {
    open({ answer: { ok: false, message: "The project list has errors.", problems: ['Project "x": bad run.'] } });
    expect(await screen.findByText("The project list has errors.")).toBeTruthy();
    expect(screen.queryByRole("heading", { level: 3, name: "Run" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Open current version" })).toBeNull();
  });
});
