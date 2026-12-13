// #66 AC1, AC2, AC3, AC5: the parent issue field on the new-issue form.
// Run: npx vitest run tests/ui/new-issue-parent.test.tsx. fetch is always a stub: no real request is made.
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ProjectHome from "../../src/ui/ProjectHome.tsx";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const REPO = "example-owner/example-story";
type Epic = { number: number; title: string };
const options = (epics: unknown) => ({
  ok: true,
  repo: REPO,
  issuesEnabled: true,
  types: ["type:bug", "type:feature"],
  lanes: ["lane:fast"],
  milestones: [{ number: 2, title: "M1 Cockpit" }],
  labels: [],
  boards: { state: "ok", more: false, boards: [] },
  epics,
});
const okEpics = (epics: Epic[], more = false) => ({ state: "ok", more, epics });
const SHOP = { number: 12, title: "Shop" };
const TANK = { number: 9, title: "Tank" };
const created = (parent: Record<string, unknown>) => ({
  ok: true,
  number: 57,
  url: "x",
  repeated: false,
  logged: true,
  steps: { board: { state: "skipped" }, status: { state: "skipped" }, priority: { state: "skipped" }, parent },
});

interface Stub {
  options: unknown;
  onPost?: (body: Record<string, unknown>) => Response;
  /** Answers GET /epics?q=; may return a promise that never settles. */
  onSearch?: (q: string, signal: AbortSignal | undefined) => Promise<Response> | Response;
}
function stub(o: Stub) {
  const posts: Record<string, unknown>[] = [];
  const searches: { q: string; signal: AbortSignal | undefined }[] = [];
  const fn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if ((init?.method ?? "GET").toUpperCase() === "POST") {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      posts.push(body);
      return (o.onPost ?? (() => json(created({ state: "skipped" }))))(body);
    }
    if (url.includes("/epics")) {
      const q = new URL(url, "http://x").searchParams.get("q") ?? "";
      searches.push({ q, signal: init?.signal ?? undefined });
      return (o.onSearch ?? (() => json({ ok: true, epics: [], more: false })))(q, init?.signal ?? undefined);
    }
    if (url.includes("/issue-options")) return json(o.options);
    if (url.includes("/issues")) return json({ ok: true, issues: [], hasMore: false });
    if (url.includes("/pulls")) return json({ ok: true, pulls: [], hasMore: false });
    return json({
      ok: true,
      project: { id: "story", name: "Example Story", repo: REPO, runKind: "url", folderFound: true },
    });
  });
  vi.stubGlobal("fetch", fn);
  return { posts, searches };
}

beforeEach(() => history.pushState({}, "", "/"));
afterEach(() => {
  vi.useRealTimers();
  cleanup();
  vi.unstubAllGlobals();
});

async function openForm() {
  render(<ProjectHome id="story" />);
  fireEvent.click(await screen.findByRole("button", { name: "New issue" }));
  await screen.findByLabelText(/Title/);
}
const type = (label: RegExp | string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const review = async () => {
  type(/Title/, "Fix the save dialog");
  type(/^Type/, "type:bug");
  fireEvent.click(screen.getByRole("button", { name: "Review" }));
  await screen.findByRole("button", { name: "Create issue" });
};
const page = () => document.body.textContent ?? "";
const optionTexts = (l: RegExp | string) =>
  Array.from((screen.getByLabelText(l) as HTMLSelectElement).options).map((o) => o.textContent);
const many = (n: number): Epic[] =>
  Array.from({ length: n }, (_, i) => ({ number: 100 + i, title: `Epic number ${i}` }));

describe("Parent issue field", () => {
  it("AC1 epics are offered as '#N title' after a 'none' default", async () => {
    stub({ options: options(okEpics([SHOP, TANK])) });
    await openForm();
    const sel = screen.getByLabelText(/Parent issue/) as HTMLSelectElement;
    expect(sel.value).toBe("");
    expect(optionTexts(/Parent issue/)[0]).toMatch(/none/i);
    expect(optionTexts(/Parent issue/)).toEqual(expect.arrayContaining(["#12 Shop", "#9 Tank"]));
    expect(screen.queryByLabelText(/Filter epics/)).toBeNull();
  });

  it("AC1 no epics: no Parent field, and the confirmation says Parent skipped: no epics", async () => {
    const { posts } = stub({ options: options(okEpics([])) });
    await openForm();
    expect(screen.queryByLabelText(/Parent issue/)).toBeNull();
    await review();
    expect(page()).toContain("Parent skipped: no epics");
    fireEvent.click(screen.getByRole("button", { name: "Create issue" }));
    await screen.findByText(/Issue #57 created/);
    expect(posts[0]?.parent).toBeNull();
  });

  it("AC3 the planned lines show 'Parent: #12 Shop' and nothing is posted before Create issue", async () => {
    const { posts } = stub({ options: options(okEpics([SHOP, TANK])) });
    await openForm();
    type(/Parent issue/, "12");
    await review();
    expect(page()).toContain("Parent: #12 Shop");
    expect(posts).toHaveLength(0);
  });

  it("AC3 the default is 'Parent: none' and posts parent null", async () => {
    const { posts } = stub({ options: options(okEpics([SHOP])) });
    await openForm();
    await review();
    expect(page()).toContain("Parent: none");
    fireEvent.click(screen.getByRole("button", { name: "Create issue" }));
    await screen.findByText(/Issue #57 created/);
    expect(posts[0]?.parent).toBeNull();
  });

  it("AC3 a chosen epic is posted as a number", async () => {
    const { posts } = stub({ options: options(okEpics([SHOP, TANK])) });
    await openForm();
    type(/Parent issue/, "12");
    await review();
    fireEvent.click(screen.getByRole("button", { name: "Create issue" }));
    await screen.findByText(/Issue #57 created/);
    expect(posts[0]?.parent).toBe(12);
  });

  it("AC3 result lines: done, failed with the message, skipped", async () => {
    for (const [parent, text] of [
      [{ state: "done" }, /Parent: done/],
      [
        { state: "failed", code: "choice-gone", message: "The parent issue is closed." },
        /Parent: failed\. The parent issue is closed\./,
      ],
      [{ state: "skipped" }, /Parent: skipped/],
    ] as const) {
      stub({ options: options(okEpics([SHOP])), onPost: () => json(created(parent)) });
      await openForm();
      type(/Parent issue/, "12");
      await review();
      fireEvent.click(screen.getByRole("button", { name: "Create issue" }));
      await screen.findByText(/Issue #57 created/);
      expect(page()).toMatch(text);
      cleanup();
    }
  });

  it("AC3 an epic title is shown as text, never as markup", async () => {
    stub({ options: options(okEpics([{ number: 3, title: "<img src=x onerror=alert(1)> **bold**" }])) });
    await openForm();
    expect(document.querySelector("img")).toBeNull();
    expect(optionTexts(/Parent issue/)).toContain("#3 <img src=x onerror=alert(1)> **bold**");
  });
});

describe("Parent issue could not load", () => {
  it("AC5 unavailable: a note, no dropdown, the form still works and posts parent null", async () => {
    const { posts } = stub({ options: options({ state: "unavailable", code: "offline", message: "No connection." }) });
    await openForm();
    expect(screen.queryByLabelText(/Parent issue/)).toBeNull();
    expect(page()).toContain("Parent issue could not load: No connection.");
    expect(page()).toContain("The issue can still be created without it.");
    await review();
    expect(page()).toContain("Parent skipped: could not load");
    fireEvent.click(screen.getByRole("button", { name: "Create issue" }));
    await screen.findByText(/Issue #57 created/);
    expect(posts[0]?.parent).toBeNull();
  });
});

describe("Parent issue filter and search", () => {
  it("AC2 more than 20 epics: a filter input appears and filters the loaded list locally", async () => {
    const { searches } = stub({ options: options(okEpics(many(25))) });
    await openForm();
    const f = screen.getByLabelText(/Filter epics/);
    fireEvent.change(f, { target: { value: "number 7" } });
    expect(optionTexts(/Parent issue/).filter((t) => /Epic number/.test(String(t)))).toEqual(["#107 Epic number 7"]);
    fireEvent.change(f, { target: { value: "104" } });
    expect(optionTexts(/Parent issue/)).toContain("#104 Epic number 4");
    expect(searches).toHaveLength(0);
  });

  it("AC2 20 epics or fewer and more false: no filter input", async () => {
    stub({ options: options(okEpics(many(20))) });
    await openForm();
    expect(screen.queryByLabelText(/Filter epics/)).toBeNull();
  });

  it("AC2 more is true: typing 2 characters searches once, 300 ms after the last key", async () => {
    const { searches } = stub({
      options: options(okEpics([SHOP], true)),
      onSearch: () => json({ ok: true, epics: [{ number: 412, title: "Shop rework" }], more: false }),
    });
    await openForm();
    vi.useFakeTimers();
    const f = screen.getByLabelText(/Filter epics/);
    fireEvent.change(f, { target: { value: "s" } });
    await act(() => vi.advanceTimersByTimeAsync(500));
    expect(searches).toHaveLength(0);
    fireEvent.change(f, { target: { value: "sh" } });
    await act(() => vi.advanceTimersByTimeAsync(299));
    expect(searches).toHaveLength(0);
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(searches.map((s) => s.q)).toEqual(["sh"]);
    vi.useRealTimers();
    await waitFor(() => expect(optionTexts(/Parent issue/)).toContain("#412 Shop rework"));
    expect(optionTexts(/Parent issue/)).toContain("#12 Shop");
  });

  it("AC2 typing again aborts the earlier request and only the last text is merged", async () => {
    const { searches } = stub({
      options: options(okEpics([SHOP], true)),
      onSearch: (q, signal) =>
        new Promise<Response>((resolve, reject) => {
          signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
          if (q === "sho") resolve(json({ ok: true, epics: [{ number: 500, title: "Shop two" }], more: false }));
        }),
    });
    await openForm();
    vi.useFakeTimers();
    const f = screen.getByLabelText(/Filter epics/);
    fireEvent.change(f, { target: { value: "sh" } });
    await act(() => vi.advanceTimersByTimeAsync(300));
    expect(searches).toHaveLength(1);
    fireEvent.change(f, { target: { value: "sho" } });
    await act(() => vi.advanceTimersByTimeAsync(300));
    expect(searches).toHaveLength(2);
    expect(searches[0]?.signal?.aborted).toBe(true);
    vi.useRealTimers();
    await waitFor(() => expect(optionTexts(/Parent issue/)).toContain("#500 Shop two"));
  });

  it("AC2 hits are deduplicated by number and 'Only the first 50 matches are shown.' appears when more", async () => {
    stub({
      options: options(okEpics([SHOP], true)),
      onSearch: () => json({ ok: true, epics: [SHOP, { number: 412, title: "Shop rework" }], more: true }),
    });
    await openForm();
    vi.useFakeTimers();
    fireEvent.change(screen.getByLabelText(/Filter epics/), { target: { value: "shop" } });
    await act(() => vi.advanceTimersByTimeAsync(300));
    vi.useRealTimers();
    await waitFor(() => expect(page()).toContain("Only the first 50 matches are shown."));
    expect(optionTexts(/Parent issue/).filter((t) => t === "#12 Shop")).toHaveLength(1);
  });

  it("AC2 the chosen epic stays in the list when the filter hides it", async () => {
    stub({ options: options(okEpics(many(25))) });
    await openForm();
    type(/Parent issue/, "103");
    fireEvent.change(screen.getByLabelText(/Filter epics/), { target: { value: "zzz-nothing" } });
    expect(optionTexts(/Parent issue/)).toContain("#103 Epic number 3");
    expect((screen.getByLabelText(/Parent issue/) as HTMLSelectElement).value).toBe("103");
  });

  it("AC2 a failed search shows a message and keeps the loaded list", async () => {
    stub({
      options: options(okEpics([SHOP], true)),
      onSearch: () => json({ ok: false, code: "offline", message: "No connection." }, 502),
    });
    await openForm();
    vi.useFakeTimers();
    fireEvent.change(screen.getByLabelText(/Filter epics/), { target: { value: "shop" } });
    await act(() => vi.advanceTimersByTimeAsync(300));
    vi.useRealTimers();
    await waitFor(() => expect(page()).toContain("No connection."));
    expect(optionTexts(/Parent issue/)).toContain("#12 Shop");
  });
});
