// #43 AC1-AC4, AC7-AC13: answering a decision in the Decisions screen. fetch is always a stub.
// Run: npx vitest run tests/ui/answer-decision.test.tsx
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Decisions from "../../src/ui/Decisions.tsx";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const URL12 = "https://github.com/example-owner/example-repo/issues/12";
function waiting(over: Record<string, unknown> = {}) {
  return {
    projectId: "story",
    projectName: "Story",
    number: 12,
    title: "Pick a colour",
    createdAt: "2026-12-08T12:00:00Z",
    updatedAt: "2026-12-09T12:00:00Z",
    url: URL12,
    comments: 2,
    question: "Which colour?\nOption A: red\nB. blue\nRecommendation: Option A",
    questionRest: "",
    ...over,
  };
}
const okProj = (id: string, name: string) => ({
  id,
  name,
  ok: true,
  waitingCount: 1,
  waitingHasMore: false,
  recentCount: 0,
});
const list = (items: unknown[] = [waiting()], projects: unknown[] = [okProj("story", "Story")]) => ({
  ok: true,
  waiting: items,
  recent: [],
  projects,
});
const reviewOk = (over: Record<string, unknown> = {}) => ({
  ok: true,
  repo: "example-owner/example-repo",
  number: 12,
  url: URL12,
  title: "Pick a colour",
  answerable: true,
  ...over,
});
const sentOk = {
  ok: true,
  number: 12,
  url: URL12,
  commentUrl: `${URL12}#issuecomment-1`,
  repeated: false,
  logged: true,
};

type Posted = Record<string, unknown>;
function stub(
  opts: {
    items?: unknown[];
    projects?: unknown[];
    review?: () => Response;
    onPost?: (b: Posted) => Response | Promise<Response>;
  } = {},
) {
  const posts: Posted[] = [];
  const fn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    if (method === "POST") {
      const b = JSON.parse(String(init?.body)) as Posted;
      posts.push(b);
      expect(url).toBe("/api/projects/story/decisions/12/answer");
      return (opts.onPost ?? (() => json(sentOk)))(b);
    }
    if (url.includes("/decisions/12")) return (opts.review ?? (() => json(reviewOk())))();
    return json(list(opts.items, opts.projects));
  });
  vi.stubGlobal("fetch", fn);
  return { fn, posts };
}
const methodOf = (c: unknown[]) => String((c[1] as RequestInit | undefined)?.method ?? "GET").toUpperCase();
const field = () => screen.getByRole("textbox") as HTMLTextAreaElement;
const type = (t: string) => fireEvent.change(field(), { target: { value: t } });
async function openForm() {
  render(<Decisions />);
  fireEvent.click(await screen.findByRole("button", { name: "Answer" }));
  await screen.findByRole("textbox");
}
async function toReview(text = "Option B and more") {
  await openForm();
  type(text);
  fireEvent.click(screen.getByRole("button", { name: "Review" }));
  await screen.findByRole("button", { name: "Send answer" });
}

beforeEach(() => history.pushState({}, "", "/"));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("AC1 form", () => {
  it("each waiting item has an Answer button", async () => {
    stub({ items: [waiting(), waiting({ number: 13, title: "Other" })] });
    render(<Decisions />);
    expect(await screen.findAllByRole("button", { name: "Answer" })).toHaveLength(2);
  });
  it("the form shows the question, a multi-line field and a quick-fill per option", async () => {
    stub();
    await openForm();
    expect(screen.getByText(/Which colour\?/)).toBeTruthy();
    expect(field().tagName).toBe("TEXTAREA");
    expect(screen.getByRole("button", { name: "A" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "B" })).toBeTruthy();
  });
  it("a quick-fill puts Option B in the field and keeps the owner's text", async () => {
    stub();
    await openForm();
    fireEvent.click(screen.getByRole("button", { name: "B" }));
    expect(field().value).toMatch(/^Option B/);
    type("Option B\nmy words");
    fireEvent.click(screen.getByRole("button", { name: "A" }));
    expect(field().value).toContain("my words");
    type("my own text");
    fireEvent.click(screen.getByRole("button", { name: "B" }));
    expect(field().value).toContain("my own text");
    expect(field().value).toContain("Option B");
  });
  it("without options only the field is shown", async () => {
    stub({ items: [waiting({ question: "Free question?" })] });
    await openForm();
    expect(screen.queryByRole("button", { name: "A" })).toBeNull();
    expect(field()).toBeTruthy();
  });
  it("an item whose question was not found still allows a free answer", async () => {
    stub({ items: [waiting({ question: null })] });
    await openForm();
    expect(field()).toBeTruthy();
  });
  it("AC11 a project without a usable repo shows Answer disabled with the reason", async () => {
    stub({ projects: [{ id: "story", name: "Story", ok: false, code: "x", message: "m" }] });
    render(<Decisions />);
    const btn = (await screen.findByRole("button", { name: "Answer" })) as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
    expect(screen.getByText(/no GitHub repo registered/)).toBeTruthy();
  });
  it("AC13 a question with markup is shown as text", async () => {
    stub({ items: [waiting({ question: "<img src=x onerror=alert(1)> [a](javascript:alert(1))\nOption A" })] });
    const { container } = render(<Decisions />);
    await screen.findByRole("button", { name: "Answer" });
    expect(container.querySelector("img")).toBeNull();
  });
});

describe("AC2 validation", () => {
  it("empty or whitespace-only blocks Review with Enter an answer and sends no request", async () => {
    const { fn } = stub();
    await openForm();
    type("  \n ");
    fireEvent.click(screen.getByRole("button", { name: "Review" }));
    expect(await screen.findByText(/Enter an answer/)).toBeTruthy();
    expect(fn.mock.calls.some((c) => String(c[0]).includes("/decisions/12"))).toBe(false);
  });
  it("over 60,000 characters blocks Review and names the limit", async () => {
    stub();
    await openForm();
    type("x".repeat(60_001));
    fireEvent.click(screen.getByRole("button", { name: "Review" }));
    expect(await screen.findByText(/60,000/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Send answer" })).toBeNull();
  });
});

describe("AC3 AC4 confirmation", () => {
  it("shows project, repo, number, title, full text and the label line; nothing is POSTed yet", async () => {
    const { posts } = stub();
    await toReview("Option B\nsecond line");
    expect(screen.getByText(/Story/)).toBeTruthy();
    expect(screen.getByText(/example-owner\/example-repo/)).toBeTruthy();
    expect(screen.getByText(/#12/)).toBeTruthy();
    expect(screen.getByText(/Pick a colour/)).toBeTruthy();
    expect(document.querySelector("pre")?.textContent).toBe("Option B\nsecond line");
    expect(screen.getByText(/The label needs:decision will be removed/)).toBeTruthy();
    expect(posts).toHaveLength(0);
  });
  it("a not answerable issue shows the sentence and no Send button", async () => {
    stub({ review: () => json(reviewOk({ answerable: false })) });
    await openForm();
    type("hello");
    fireEvent.click(screen.getByRole("button", { name: "Review" }));
    expect(await screen.findByText(/This decision is already answered or closed/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Send answer" })).toBeNull();
  });
  it("Back returns to the form with the text kept", async () => {
    await (async () => {
      stub();
      await toReview("keep me");
    })();
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(((await screen.findByRole("textbox")) as HTMLTextAreaElement).value).toBe("keep me");
  });
  it("Cancel returns to the inbox and POSTs nothing", async () => {
    const { fn, posts } = stub();
    await toReview();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(await screen.findByRole("button", { name: "Answer" })).toBeTruthy();
    expect(posts).toHaveLength(0);
    expect(fn.mock.calls.filter((c) => methodOf(c) === "POST")).toHaveLength(0);
  });
});

describe("AC5 AC8 sending", () => {
  it("Send answer POSTs once with confirmationId, step answer and the text; no other fields", async () => {
    const { posts } = stub();
    await toReview("Option B\nbye");
    fireEvent.click(screen.getByRole("button", { name: "Send answer" }));
    expect(await screen.findByText(/Answer sent to #12/)).toBeTruthy();
    expect(posts).toHaveLength(1);
    expect(Object.keys(posts[0] as object).sort()).toEqual(["confirmationId", "step", "text"]);
    expect(posts[0]?.step).toBe("answer");
    expect(posts[0]?.text).toBe("Option B\nbye");
    const link = screen.getByRole("link", { name: /issue|GitHub|#12/i }) as HTMLAnchorElement;
    expect(link.href.startsWith("https://github.com/")).toBe(true);
  });
  it("the button is disabled while sending and a double click posts once", async () => {
    let release: (r: Response) => void = () => {};
    const { posts } = stub({ onPost: () => new Promise<Response>((r) => (release = r)) });
    await toReview();
    const btn = screen.getByRole("button", { name: "Send answer" }) as HTMLButtonElement;
    fireEvent.click(btn);
    fireEvent.click(btn);
    await waitFor(() => expect(posts).toHaveLength(1));
    expect((screen.queryByRole("button", { name: "Send answer" }) as HTMLButtonElement | null)?.disabled ?? true).toBe(
      true,
    );
    release(json(sentOk));
    await screen.findByText(/Answer sent to #12/);
    expect(posts).toHaveLength(1);
  });
  it("Back to decisions reloads the list", async () => {
    const { fn } = stub();
    await toReview();
    fireEvent.click(screen.getByRole("button", { name: "Send answer" }));
    await screen.findByText(/Answer sent to #12/);
    const before = fn.mock.calls.filter((c) => String(c[0]).includes("/api/decisions")).length;
    fireEvent.click(screen.getByRole("button", { name: "Back to decisions" }));
    await waitFor(() =>
      expect(fn.mock.calls.filter((c) => String(c[0]).includes("/api/decisions")).length).toBeGreaterThan(before),
    );
  });
});

describe("AC7 AC9 AC10 errors", () => {
  it("an error shows the plain message, keeps the text, offers Back and Try again, no stack or path", async () => {
    stub({ onPost: () => json({ ok: false, code: "offline", message: "GitHub could not be reached." }, 504) });
    await toReview("precious text");
    fireEvent.click(screen.getByRole("button", { name: "Send answer" }));
    expect(await screen.findByText(/GitHub could not be reached/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(((await screen.findByRole("textbox")) as HTMLTextAreaElement).value).toBe("precious text");
  });
  it("Try again reuses the same confirmation id", async () => {
    let n = 0;
    const { posts } = stub({
      onPost: () =>
        n++ === 0 ? json({ ok: false, code: "unknown-outcome", message: "Not confirmed." }, 504) : json(sentOk),
    });
    await toReview();
    fireEvent.click(screen.getByRole("button", { name: "Send answer" }));
    fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
    await screen.findByText(/Answer sent to #12/);
    expect(posts[1]?.confirmationId).toBe(posts[0]?.confirmationId);
  });
  it("a partial failure says so, offers the label retry, which POSTs step label with the same id and text", async () => {
    let n = 0;
    const { posts } = stub({
      onPost: () =>
        n++ === 0
          ? json(
              {
                ok: false,
                code: "rate-limited",
                posted: true,
                commentUrl: `${URL12}#issuecomment-1`,
                message: "Your answer was posted, but the label could not be removed: GitHub is limiting requests.",
              },
              503,
            )
          : json(sentOk),
    });
    await toReview("partial text");
    fireEvent.click(screen.getByRole("button", { name: "Send answer" }));
    expect(await screen.findByText(/Your answer was posted, but the label could not be removed/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Send answer" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Try removing the label again" }));
    await screen.findByText(/Answer sent to #12/);
    expect(posts[1]?.step).toBe("label");
    expect(posts[1]?.confirmationId).toBe(posts[0]?.confirmationId);
    expect(posts[1]?.text).toBe("partial text");
  });
  it("AC9 when the log could not be written the owner is told", async () => {
    stub({ onPost: () => json({ ...sentOk, logged: false }) });
    await toReview();
    fireEvent.click(screen.getByRole("button", { name: "Send answer" }));
    expect(await screen.findByText(/log/i)).toBeTruthy();
    expect(screen.getByText(/Answer sent to #12/)).toBeTruthy();
  });
});

describe("AC12 large text", () => {
  it("a 5,000-line answer is shown fully in a scrollable pre and sent whole", async () => {
    const text = Array.from({ length: 5000 }, (_, i) => `line ${i} @user \`x\``)
      .join("\n")
      .slice(0, 60_000);
    const { posts } = stub();
    await openForm();
    type(text);
    fireEvent.click(screen.getByRole("button", { name: "Review" }));
    await screen.findByRole("button", { name: "Send answer" });
    const pre = document.querySelector("pre") as HTMLElement;
    expect(pre.textContent).toBe(text);
    expect(pre.style.overflow === "auto" || pre.style.overflowY === "auto").toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Send answer" }));
    await screen.findByText(/Answer sent to #12/);
    expect(posts[0]?.text).toBe(text);
  });
});
