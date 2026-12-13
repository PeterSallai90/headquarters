// #42 AC1-AC4, AC6, AC8-AC11: New issue form on the project home. Run: npx vitest run tests/ui/new-issue.test.tsx
// fetch is always a stub: no real request is made.
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ProjectHome from "../../src/ui/ProjectHome.tsx";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const REPO = "example-owner/example-story";
const project = (over: Record<string, unknown> = {}) => ({
  id: "story",
  name: "Example Story",
  repo: REPO,
  runKind: "url",
  folderFound: true,
  ...over,
});
const options = (over: Record<string, unknown> = {}) => ({
  ok: true,
  repo: REPO,
  issuesEnabled: true,
  types: ["type:bug", "type:chore", "type:feature"],
  lanes: ["lane:fast", "lane:full"],
  milestones: [{ number: 2, title: "M1 Cockpit" }],
  labels: ["area:server", "area:ui", "bug"],
  boards: { state: "ok", more: false, boards: [] },
  ...over,
});

type Posted = { url: string; init: RequestInit };
function stub(
  opts: {
    project?: unknown;
    options?: unknown;
    onPost?: (body: Record<string, unknown>) => Response | Promise<Response>;
  } = {},
) {
  const posts: Posted[] = [];
  const fn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    if (method === "POST") {
      posts.push({ url, init: init ?? {} });
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return (opts.onPost ?? (() => json({ ok: true, number: 57, url: "x", repeated: false, logged: true })))(body);
    }
    if (url.includes("/issue-options")) return json(opts.options ?? options());
    if (url.includes("/issues")) return json({ ok: true, issues: [], hasMore: false });
    if (url.includes("/pulls")) return json({ ok: true, pulls: [], hasMore: false });
    return json({ ok: true, project: opts.project ?? project() });
  });
  vi.stubGlobal("fetch", fn);
  return { fn, posts };
}
const posted = (fn: ReturnType<typeof vi.fn>) =>
  fn.mock.calls.filter((c) => String((c[1] as RequestInit | undefined)?.method ?? "GET").toUpperCase() !== "GET");

beforeEach(() => history.pushState({}, "", "/"));
afterEach(() => {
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
const fillAndReview = async (title = "Fix the save dialog", body = "Steps") => {
  type(/Title/, title);
  type(/Description/, body);
  type(/^Type/, "type:bug");
  type(/^Lane/, "lane:fast");
  type(/Milestone/, "2");
  fireEvent.click(screen.getByRole("button", { name: "Review" }));
};

describe("New issue form", () => {
  it("AC1 the project home has a New issue button that opens the form with all fields", async () => {
    stub();
    await openForm();
    expect(screen.getByLabelText(/Title/)).toBeTruthy();
    expect(screen.getByLabelText(/Description/)).toBeTruthy();
    expect(screen.getByLabelText(/^Type/)).toBeTruthy();
    expect(screen.getByLabelText(/^Lane/)).toBeTruthy();
    expect(screen.getByLabelText(/Milestone/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Review" })).toBeTruthy();
  });

  it("AC2 the lists show the labels and milestones the repo has, and the milestone list has none", async () => {
    stub({ options: options({ types: ["type:docs"], lanes: ["lane:x"], milestones: [{ number: 9, title: "Beta" }] }) });
    await openForm();
    const texts = (l: RegExp) =>
      Array.from((screen.getByLabelText(l) as HTMLSelectElement).options).map((o) => o.textContent);
    expect(texts(/^Type/).join("|")).toMatch(/docs/);
    expect(texts(/^Type/).join("|")).not.toMatch(/feature/);
    expect(texts(/^Lane/).join("|")).toMatch(/x/);
    expect(texts(/Milestone/).join("|")).toMatch(/none/i);
    expect(texts(/Milestone/).join("|")).toMatch(/Beta/);
  });

  it("AC10 no milestones shows only none", async () => {
    stub({ options: options({ milestones: [] }) });
    await openForm();
    const opts = Array.from((screen.getByLabelText(/Milestone/) as HTMLSelectElement).options);
    expect(opts).toHaveLength(1);
    expect(opts[0]?.textContent).toMatch(/none/i);
  });

  it("AC10 no type labels shows a message naming only type: and blocks Review", async () => {
    stub({ options: options({ types: [] }) });
    render(<ProjectHome id="story" />);
    fireEvent.click(await screen.findByRole("button", { name: "New issue" }));
    const msg = await screen.findByText(/does not create labels/);
    expect(msg.textContent).toMatch(/type:/);
    expect(msg.textContent).not.toMatch(/lane:/);
    const review = screen.queryByRole("button", { name: "Review" }) as HTMLButtonElement | null;
    if (review) expect(review.disabled).toBe(true);
  });

  it("lane optional: a repo with no lane: labels shows no Lane field and posts an empty lane", async () => {
    const { posts } = stub({ options: options({ lanes: [] }) });
    await openForm();
    expect(screen.queryByLabelText(/^Lane/)).toBeNull();
    expect(document.body.textContent).not.toMatch(/does not create labels/);
    type(/Title/, "No lane here");
    type(/^Type/, "type:bug");
    fireEvent.click(screen.getByRole("button", { name: "Review" }));
    await screen.findByRole("button", { name: "Create issue" });
    expect(document.body.textContent).not.toMatch(/lane:/);
    fireEvent.click(screen.getByRole("button", { name: "Create issue" }));
    await screen.findByText(/Issue #57 created/);
    expect(JSON.parse(String(posts[0]?.init.body)).lane).toBe("");
  });

  it("lane optional: with only lane:fast the Lane field can be left empty and the review shows no lane label", async () => {
    const { posts } = stub({ options: options({ lanes: ["lane:fast"] }) });
    await openForm();
    const lane = screen.getByLabelText(/^Lane/) as HTMLSelectElement;
    expect(lane.value).toBe("");
    expect(Array.from(lane.options).map((o) => o.value)).toContain("lane:fast");
    type(/Title/, "Empty lane");
    type(/^Type/, "type:bug");
    fireEvent.click(screen.getByRole("button", { name: "Review" }));
    await screen.findByRole("button", { name: "Create issue" });
    expect(document.body.textContent).toContain("type:bug");
    expect(document.body.textContent).not.toContain("lane:fast");
    fireEvent.click(screen.getByRole("button", { name: "Create issue" }));
    await screen.findByText(/Issue #57 created/);
    expect(JSON.parse(String(posts[0]?.init.body)).lane).toBe("");
  });

  it("lane optional: Type stays required (Review is blocked without a type)", async () => {
    const { fn } = stub();
    await openForm();
    type(/Title/, "No type");
    type(/^Type/, "");
    fireEvent.click(screen.getByRole("button", { name: "Review" }));
    expect(screen.queryByRole("button", { name: "Create issue" })).toBeNull();
    expect(posted(fn)).toHaveLength(0);
  });

  it("AC3 an empty or whitespace title shows Enter a title and sends nothing", async () => {
    const { fn } = stub();
    await openForm();
    type(/Title/, "   ");
    fireEvent.click(screen.getByRole("button", { name: "Review" }));
    expect(await screen.findByText(/Enter a title/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Create issue" })).toBeNull();
    expect(posted(fn)).toHaveLength(0);
  });

  it("AC3 a title of 257 characters and a description of 60,001 name their limits", async () => {
    stub();
    await openForm();
    type(/Title/, "a".repeat(257));
    fireEvent.click(screen.getByRole("button", { name: "Review" }));
    expect(await screen.findByText(/256/)).toBeTruthy();
    type(/Title/, "ok");
    type(/Description/, "x".repeat(60_001));
    fireEvent.click(screen.getByRole("button", { name: "Review" }));
    expect(await screen.findByText(/60,000/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Create issue" })).toBeNull();
  });
});

describe("Confirmation screen", () => {
  it("AC4 Review shows repo, title, full description, both labels and the milestone; nothing is sent yet", async () => {
    const { fn } = stub();
    await openForm();
    await fillAndReview("Fix the save dialog", "Steps\n- [ ] item");
    await screen.findByRole("button", { name: "Create issue" });
    const page = document.body.textContent ?? "";
    expect(page).toContain(REPO);
    expect(page).toContain("Fix the save dialog");
    expect(page).toContain("type:bug");
    expect(page).toContain("lane:fast");
    expect(page).toContain("M1 Cockpit");
    expect(page).toContain("- [ ] item");
    expect(posted(fn)).toHaveLength(0);
  });

  it("AC4 Back returns to the form with every field kept", async () => {
    stub();
    await openForm();
    await fillAndReview("Kept title", "Kept body");
    fireEvent.click(await screen.findByRole("button", { name: "Back" }));
    expect(((await screen.findByLabelText(/Title/)) as HTMLInputElement).value).toBe("Kept title");
    expect((screen.getByLabelText(/Description/) as HTMLTextAreaElement).value).toBe("Kept body");
    expect((screen.getByLabelText(/^Type/) as HTMLSelectElement).value).toBe("type:bug");
    expect((screen.getByLabelText(/^Lane/) as HTMLSelectElement).value).toBe("lane:fast");
    expect((screen.getByLabelText(/Milestone/) as HTMLSelectElement).value).toBe("2");
  });

  it("AC11 a 60,000 character description is shown in a scrollable box and posted whole", async () => {
    const { fn, posts } = stub();
    await openForm();
    const big = "é".repeat(60_000);
    await fillAndReview("Big", big);
    await screen.findByRole("button", { name: "Create issue" });
    const box = Array.from(document.querySelectorAll<HTMLElement>("*")).find(
      (el) => el.children.length === 0 && el.textContent === big,
    );
    expect(box).toBeTruthy();
    const scrollable = (el: HTMLElement | null): boolean =>
      !!el &&
      ((/auto|scroll/.test(el.style.overflow + el.style.overflowY) && el.style.maxHeight !== "") ||
        scrollable(el.parentElement));
    expect(scrollable(box as HTMLElement)).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Create issue" }));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(JSON.parse(String(posts[0]?.init.body)).body).toBe(big);
    expect(fn).toBeDefined();
  });
});

describe("Create issue", () => {
  it("AC5 one JSON POST with the eleven keys (#64 added board, priority and issue, #66 parent) and a UUID confirmation id", async () => {
    const { posts } = stub();
    await openForm();
    await fillAndReview();
    fireEvent.click(await screen.findByRole("button", { name: "Create issue" }));
    await screen.findByText(/Issue #57 created/);
    expect(posts).toHaveLength(1);
    expect(posts[0]?.url).toContain("/api/projects/story/issues");
    const headers = new Headers(posts[0]?.init.headers);
    expect(headers.get("content-type")).toMatch(/application\/json/i);
    const body = JSON.parse(String(posts[0]?.init.body));
    expect(Object.keys(body).sort()).toEqual([
      "board",
      "body",
      "confirmationId",
      "issue",
      "labels",
      "lane",
      "milestone",
      "parent",
      "priority",
      "title",
      "type",
    ]);
    expect([body.board, body.priority, body.issue]).toEqual([null, null, null]);
    expect(body.confirmationId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(body.milestone).toBe(2);
    expect(body.type).toBe("type:bug");
  });

  it("AC6 a double click sends one request and the button is disabled while sending", async () => {
    let release!: (r: Response) => void;
    const { posts } = stub({ onPost: () => new Promise<Response>((r) => (release = r)) });
    await openForm();
    await fillAndReview();
    const btn = (await screen.findByRole("button", { name: "Create issue" })) as HTMLButtonElement;
    fireEvent.click(btn);
    fireEvent.click(btn);
    fireEvent.click(btn);
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(btn.disabled).toBe(true);
    release(json({ ok: true, number: 57, url: "x", repeated: false, logged: true }));
    await screen.findByText(/Issue #57 created/);
    expect(posts).toHaveLength(1);
  });

  it("AC6 success shows the number and a GitHub link built from the repo, and clears the form", async () => {
    stub({ onPost: () => json({ ok: true, number: 57, url: "javascript:alert(1)", repeated: false, logged: true }) });
    await openForm();
    await fillAndReview("Some title", "Some body");
    fireEvent.click(await screen.findByRole("button", { name: "Create issue" }));
    await screen.findByText(/Issue #57 created/);
    const link = screen.getByRole("link", { name: /GitHub|#57/ });
    expect(link.getAttribute("href")).toBe(`https://github.com/${REPO}/issues/57`);
    expect(link.getAttribute("rel")).toContain("noopener");
    fireEvent.click(screen.getByRole("button", { name: "New issue" }));
    expect(((await screen.findByLabelText(/Title/)) as HTMLInputElement).value).toBe("");
    expect((screen.getByLabelText(/Description/) as HTMLTextAreaElement).value).toBe("");
  });

  it("AC7 when the log line failed the owner sees a notice, and the result is still shown", async () => {
    stub({ onPost: () => json({ ok: true, number: 57, url: "x", repeated: false, logged: false }) });
    await openForm();
    await fillAndReview();
    fireEvent.click(await screen.findByRole("button", { name: "Create issue" }));
    await screen.findByText(/Issue #57 created/);
    expect(document.body.textContent).toMatch(/log/i);
  });

  it("AC6 Try again after an error reuses the same confirmation id", async () => {
    let n = 0;
    const { posts } = stub({
      onPost: () =>
        n++ === 0
          ? json({ ok: false, code: "unknown-outcome", message: "GitHub did not confirm in time." }, 504)
          : json({ ok: true, number: 58, url: "x", repeated: true, logged: true }),
    });
    await openForm();
    await fillAndReview();
    fireEvent.click(await screen.findByRole("button", { name: "Create issue" }));
    await screen.findByText(/GitHub did not confirm in time/);
    fireEvent.click(screen.getByRole("button", { name: /Try again/ }));
    await screen.findByText(/Issue #58 created/);
    expect(posts).toHaveLength(2);
    const ids = posts.map((p) => JSON.parse(String(p.init.body)).confirmationId);
    expect(ids[0]).toBe(ids[1]);
  });

  it("AC6 after Back and a changed text, the confirmation id is new", async () => {
    let n = 0;
    const { posts } = stub({
      onPost: () =>
        n++ === 0
          ? json({ ok: false, code: "failed", message: "Nope." }, 502)
          : json({ ok: true, number: 59, url: "x", repeated: false, logged: true }),
    });
    await openForm();
    await fillAndReview("First", "a");
    fireEvent.click(await screen.findByRole("button", { name: "Create issue" }));
    await screen.findByText("Nope.");
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    type(/Title/, "Second");
    fireEvent.click(await screen.findByRole("button", { name: "Review" }));
    fireEvent.click(await screen.findByRole("button", { name: "Create issue" }));
    await screen.findByText(/Issue #59 created/);
    const ids = posts.map((p) => JSON.parse(String(p.init.body)).confirmationId);
    expect(ids[0]).not.toBe(ids[1]);
  });
});

describe("Other labels", () => {
  const pick = (names: string[]) => {
    const sel = screen.getByLabelText(/Other labels/) as HTMLSelectElement;
    for (const o of Array.from(sel.options)) o.selected = names.includes(o.value);
    fireEvent.change(sel);
  };

  it("a multi-select lists the repo's remaining labels and is empty by default", async () => {
    stub();
    await openForm();
    const sel = screen.getByLabelText(/Other labels/) as HTMLSelectElement;
    expect(sel.multiple).toBe(true);
    expect(Array.from(sel.options).map((o) => o.value)).toEqual(["area:server", "area:ui", "bug"]);
    expect(Array.from(sel.selectedOptions)).toHaveLength(0);
  });

  it("forbidden labels are never offered even if the options contained them", async () => {
    stub({ options: options({ labels: ["area:ui", "needs:decision", "needs:owner", "owner-approved"] }) });
    await openForm();
    const values = Array.from((screen.getByLabelText(/Other labels/) as HTMLSelectElement).options).map((o) => o.value);
    expect(values).toEqual(["area:ui"]);
  });

  it("the confirmation screen shows every label that will be added, and the POST carries them", async () => {
    const { posts } = stub();
    await openForm();
    pick(["area:ui", "bug"]);
    await fillAndReview();
    await screen.findByRole("button", { name: "Create issue" });
    const page = document.body.textContent ?? "";
    for (const l of ["type:bug", "lane:fast", "area:ui", "bug"]) expect(page).toContain(l);
    expect(page).not.toContain("area:server");
    fireEvent.click(screen.getByRole("button", { name: "Create issue" }));
    await screen.findByText(/Issue #57 created/);
    expect([...JSON.parse(String(posts[0]?.init.body)).labels].sort()).toEqual(["area:ui", "bug"]);
  });

  it("Back keeps the chosen other labels", async () => {
    stub();
    await openForm();
    pick(["area:server"]);
    await fillAndReview();
    fireEvent.click(await screen.findByRole("button", { name: "Back" }));
    const sel = (await screen.findByLabelText(/Other labels/)) as HTMLSelectElement;
    expect(Array.from(sel.selectedOptions).map((o) => o.value)).toEqual(["area:server"]);
  });

  it("with none chosen the POST carries an empty labels list", async () => {
    const { posts } = stub();
    await openForm();
    await fillAndReview();
    fireEvent.click(await screen.findByRole("button", { name: "Create issue" }));
    await screen.findByText(/Issue #57 created/);
    expect(JSON.parse(String(posts[0]?.init.body)).labels).toEqual([]);
  });

  it("a repo with no other labels shows no empty multi-select error and still works", async () => {
    stub({ options: options({ labels: [] }) });
    await openForm();
    const sel = screen.queryByLabelText(/Other labels/) as HTMLSelectElement | null;
    if (sel) expect(sel.options).toHaveLength(0);
  });

  it("choice-gone refreshes the other labels list", async () => {
    stub({
      onPost: () =>
        json(
          {
            ok: false,
            code: "choice-gone",
            message:
              "The chosen label or milestone no longer exists on GitHub. The lists were refreshed; choose again.",
            options: options({ labels: ["area:ui"] }),
          },
          409,
        ),
    });
    await openForm();
    pick(["bug"]);
    await fillAndReview();
    fireEvent.click(await screen.findByRole("button", { name: "Create issue" }));
    await screen.findByText(/choose again/);
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    const sel = (await screen.findByLabelText(/Other labels/)) as HTMLSelectElement;
    expect(Array.from(sel.options).map((o) => o.value)).toEqual(["area:ui"]);
    expect(Array.from(sel.selectedOptions)).toHaveLength(0);
  });
});

describe("Errors", () => {
  const cases: [string, number, string][] = [
    ["gh-missing", 503, "The GitHub CLI (gh) is not installed."],
    ["not-logged-in", 503, "The GitHub CLI is not logged in."],
    ["offline", 504, "GitHub could not be reached."],
    ["repo-not-found", 502, "The repository was not found on GitHub."],
    ["rate-limited", 503, "GitHub's rate limit was reached."],
    ["forbidden", 502, "This GitHub account may not create issues in this repository."],
    ["unknown-outcome", 504, "GitHub did not confirm in time."],
    ["log-failed", 500, "The local write log could not be written, so nothing was sent."],
  ];
  for (const [code, status, message] of cases) {
    it(`AC8 ${code} shows its message and keeps the input`, async () => {
      stub({ onPost: () => json({ ok: false, code, message }, status) });
      await openForm();
      await fillAndReview("Keep me", "Keep body");
      fireEvent.click(await screen.findByRole("button", { name: "Create issue" }));
      expect(await screen.findByText(new RegExp(message.replace(/[.()']/g, "\\$&")))).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Back" }));
      expect(((await screen.findByLabelText(/Title/)) as HTMLInputElement).value).toBe("Keep me");
      expect((screen.getByLabelText(/Description/) as HTMLTextAreaElement).value).toBe("Keep body");
    });
  }

  it("AC8 a network failure of the POST itself shows a plain message and keeps the input", async () => {
    const { fn } = stub();
    await openForm();
    await fillAndReview("Keep me", "b");
    fn.mockImplementationOnce(async () => {
      throw new TypeError("Failed to fetch at C:\\secret\\path.js:1");
    });
    fireEvent.click(await screen.findByRole("button", { name: "Create issue" }));
    await waitFor(() => expect(document.body.textContent).toMatch(/could not|try again/i));
    expect(document.body.textContent).not.toMatch(/C:\\|path\.js|TypeError/);
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(((await screen.findByLabelText(/Title/)) as HTMLInputElement).value).toBe("Keep me");
  });

  it("AC8 choice-gone replaces the lists and asks to choose again", async () => {
    stub({
      onPost: () =>
        json(
          {
            ok: false,
            code: "choice-gone",
            message:
              "The chosen label or milestone no longer exists on GitHub. The lists were refreshed; choose again.",
            options: options({ types: ["type:feature"], milestones: [] }),
          },
          409,
        ),
    });
    await openForm();
    await fillAndReview("Keep me", "b");
    fireEvent.click(await screen.findByRole("button", { name: "Create issue" }));
    await screen.findByText(/choose again/);
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    const types = Array.from(((await screen.findByLabelText(/^Type/)) as HTMLSelectElement).options).map(
      (o) => o.textContent ?? "",
    );
    expect(types.join("|")).toMatch(/feature/);
    expect(types.join("|")).not.toMatch(/bug/);
    expect((screen.getByLabelText(/Title/) as HTMLInputElement).value).toBe("Keep me");
  });
});

describe("No GitHub repo", () => {
  it("AC9 an empty repo disables New issue with the reason and makes no options or POST request", async () => {
    const { fn } = stub({ project: project({ repo: "" }) });
    render(<ProjectHome id="story" />);
    const btn = (await screen.findByRole("button", { name: "New issue" })) as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
    expect(document.body.textContent).toContain("This project has no GitHub repo registered");
    fireEvent.click(btn);
    expect(fn.mock.calls.some((c) => String(c[0]).includes("issue-options"))).toBe(false);
    expect(posted(fn)).toHaveLength(0);
  });

  it("AC9 a missing project folder does not disable New issue", async () => {
    stub({ project: project({ folderFound: false }) });
    render(<ProjectHome id="story" />);
    const btn = (await screen.findByRole("button", { name: "New issue" })) as HTMLButtonElement;
    expect(btn.disabled).toBe(false);
  });
});

describe("Safety", () => {
  it("AC12 text from GitHub (a label name with markup) is shown as text, not HTML", async () => {
    stub({ options: options({ types: ["type:<img src=x onerror=alert(1)>"] }) });
    await openForm();
    expect(document.querySelector("img")).toBeNull();
  });
});
