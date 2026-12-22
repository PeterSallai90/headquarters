// #58: quick answers for several questions in the Answer form. fetch is always a stub.
// Run: npx vitest run tests/ui/answer-multi.test.tsx
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Decisions from "../../src/ui/Decisions.tsx";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const URL12 = "https://github.com/example-owner/example-repo/issues/12";
const THREE = [
  "Owner questions (3):",
  "Q1. Which colour?",
  "a) red",
  "b) blue (recommended)",
  "Q2. Which size?",
  "a) small",
  "b) medium",
  "c) large",
  "Q3. Which name?",
  "a) Alpha",
  "b) Beta",
].join("\n");

function item(question: string | null, over: Record<string, unknown> = {}) {
  return {
    projectId: "story",
    projectName: "Story",
    number: 12,
    title: "Pick things",
    createdAt: "2026-12-08T12:00:00Z",
    updatedAt: "2026-12-09T12:00:00Z",
    url: URL12,
    comments: 2,
    question,
    questionRest: "",
    ...over,
  };
}
function stub() {
  const posts: Record<string, unknown>[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if ((init?.method ?? "GET").toUpperCase() === "POST") {
        posts.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
        return json({ ok: true, number: 12, url: URL12, commentUrl: `${URL12}#c`, repeated: false, logged: true });
      }
      if (url.includes("/decisions/12"))
        return json({
          ok: true,
          repo: "example-owner/example-repo",
          number: 12,
          url: URL12,
          title: "T",
          answerable: true,
        });
      return json({
        ok: true,
        waiting: [stub.current],
        recent: [],
        projects: [{ id: "story", name: "Story", ok: true, waitingCount: 1, waitingHasMore: false, recentCount: 0 }],
      });
    }),
  );
  return posts;
}
stub.current = item(THREE) as unknown;

const field = () => screen.getByRole("textbox") as HTMLTextAreaElement;
const type = (t: string) => fireEvent.change(field(), { target: { value: t } });
const btn = (name: string | RegExp) => screen.getByRole("button", { name });
const opt = (n: number, l: string) => btn(new RegExp(`^Question ${n}, option ${l}(,|$)`));
async function open(question: string | null = THREE, over: Record<string, unknown> = {}) {
  stub.current = item(question, over);
  const posts = stub();
  render(<Decisions />);
  fireEvent.click(await screen.findByRole("button", { name: "Answer" }));
  await screen.findByRole("textbox");
  return posts;
}

beforeEach(() => history.pushState({}, "", "/"));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("AC1 layout", () => {
  it("shows every question with its options and one Custom button each", async () => {
    await open();
    for (const t of [/Which colour\?/, /Which size\?/, /Which name\?/, /small/, /large/, /Alpha/]) {
      expect(screen.getAllByText(t).length).toBeGreaterThan(0);
    }
    expect(screen.getAllByText(/\(recommended\)/).length).toBeGreaterThan(0);
    for (const n of [1, 2, 3]) expect(btn(new RegExp(`^Question ${n}, custom`, "i"))).toBeTruthy();
    expect(screen.getAllByRole("button", { name: /^Question \d, option / })).toHaveLength(7);
  });
  it("a question without options shows only Custom", async () => {
    await open("Q1. Free text please?\nQ2. Which size?\na) small\nb) large");
    expect(btn(/^Question 1, custom/i)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Question 1, option/ })).toBeNull();
    expect(opt(2, "a")).toBeTruthy();
  });
  it("a comment with no recognisable question shows the text, one box and one Custom for 1.", async () => {
    await open("Please just tell me what you think.");
    expect(screen.getByText(/Please just tell me what you think\./)).toBeTruthy();
    expect(screen.getAllByRole("textbox")).toHaveLength(1);
    expect(screen.getAllByRole("button", { name: /custom/i })).toHaveLength(1);
    expect(btn(/^Question 1, custom/i)).toBeTruthy();
  });
});

describe("AC1 layout: question, answers as text, then the buttons", () => {
  const lettersOf = (n: number) =>
    screen.getAllByRole("button", { name: new RegExp(`^Question ${n}, `) }).map((b) => b.textContent);
  it("buttons show only the letter, plus Custom", async () => {
    await open();
    expect(lettersOf(1)).toEqual(["a", "b", "Custom"]);
    expect(lettersOf(2)).toEqual(["a", "b", "c", "Custom"]);
    expect(lettersOf(3)).toEqual(["a", "b", "Custom"]);
  });
  it("options are listed as text (letter, text, recommended) outside the buttons, before the buttons", async () => {
    await open();
    const textNode = (re: RegExp) => {
      const hits = screen.getAllByText(re).filter((e) => !e.closest("button") && !e.closest("textarea"));
      expect(hits.length).toBeGreaterThan(0);
      return hits[0] as HTMLElement;
    };
    const blue = textNode(/blue/);
    expect(blue.textContent).toMatch(/b\)?\s*.*blue/);
    expect(blue.textContent).toMatch(/\(recommended\)/);
    const large = textNode(/large/);
    expect(large.textContent).toMatch(/c\)?\s*.*large/);
    const firstBtn = opt(1, "a");
    expect(blue.compareDocumentPosition(firstBtn) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(blue.contains(firstBtn)).toBe(false);
  });
  it("the buttons of one question sit together in one row under its answers", async () => {
    await open();
    const row = opt(2, "a").parentElement;
    expect(row).toBeTruthy();
    for (const b of [opt(2, "b"), opt(2, "c"), btn(/^Question 2, custom/i)]) expect(b.parentElement).toBe(row);
    expect(row?.contains(opt(1, "a"))).toBe(false);
  });
  it("(recommended) is shown once per option even when the option text already contains it", async () => {
    await open("Q1. Which colour?\na) red\nb) blue (recommended)");
    const shown = screen.getAllByText(/\(recommended\)/).filter((e) => !e.closest("button") && !e.closest("textarea"));
    expect(shown).toHaveLength(1);
    expect((shown[0]?.textContent ?? "").match(/\(recommended\)/g)).toHaveLength(1);
  });
});

describe("AC2 buttons write into the box", () => {
  it("a quick button writes `n. x`", async () => {
    await open();
    fireEvent.click(opt(2, "b"));
    expect(field().value).toBe("2. b");
  });
  it("Custom writes `n. CUSTOM RESPONSE `, puts the cursor at the end of the line and focuses the box", async () => {
    await open();
    fireEvent.click(opt(2, "b"));
    fireEvent.click(btn(/^Question 1, custom/i));
    expect(field().value).toBe("1. CUSTOM RESPONSE \n2. b");
    await waitFor(() => expect(document.activeElement).toBe(field()));
    const end = "1. CUSTOM RESPONSE ".length;
    expect(field().selectionStart).toBe(end);
    expect(field().selectionEnd).toBe(end);
  });
});

describe("AC3-AC5 order and replacement", () => {
  it("answering 3, 1, 2 gives numeric order", async () => {
    await open();
    fireEvent.click(opt(3, "a"));
    fireEvent.click(opt(1, "a"));
    fireEvent.click(opt(2, "b"));
    expect(field().value).toBe("1. a\n2. b\n3. a");
  });
  it("changing an answer replaces only that block and keeps the owner's typing", async () => {
    await open();
    type("Intro words\n\n1. a\n2. b\nmy note\n3. CUSTOM RESPONSE keep it short");
    fireEvent.click(opt(2, "c"));
    expect(field().value).toBe("Intro words\n\n1. a\n2. c\n3. CUSTOM RESPONSE keep it short");
    fireEvent.click(opt(2, "c"));
    expect(field().value).toBe("Intro words\n\n1. a\n2. c\n3. CUSTOM RESPONSE keep it short");
    fireEvent.click(opt(3, "b"));
    expect(field().value).toBe("Intro words\n\n1. a\n2. c\n3. b");
  });
  it("a hand-typed block is replaced by a click", async () => {
    await open();
    type("2. a");
    fireEvent.click(opt(2, "c"));
    expect(field().value).toBe("2. c");
  });
});

describe("AC6 buttons show the current choice", () => {
  it("the chosen option is pressed, read from the box text, including hand edits", async () => {
    await open();
    expect(opt(2, "b").getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(opt(2, "b"));
    expect(opt(2, "b").getAttribute("aria-pressed")).toBe("true");
    expect(opt(2, "a").getAttribute("aria-pressed")).toBe("false");
    type("2. c");
    expect(opt(2, "c").getAttribute("aria-pressed")).toBe("true");
    expect(opt(2, "b").getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(btn(/^Question 2, custom/i));
    expect(btn(/^Question 2, custom/i).getAttribute("aria-pressed")).toBe("true");
    expect(opt(2, "c").getAttribute("aria-pressed")).toBe("false");
  });
});

describe("AC7 review notice", () => {
  async function review() {
    fireEvent.click(btn("Review"));
    await screen.findByRole("button", { name: "Send answer" });
  }
  it("lists the questions without a block, and sending is still allowed", async () => {
    const posts = await open();
    fireEvent.click(opt(1, "a"));
    await review();
    expect(screen.getByText("Not answered: 2, 3")).toBeTruthy();
    expect(document.querySelector("pre")?.textContent).toBe("1. a");
    fireEvent.click(btn("Send answer"));
    await screen.findByText(/Answer sent to #12/);
    expect(posts).toHaveLength(1);
    expect(posts[0]?.text).toBe("1. a");
  });
  it("shows no notice when the comment has no recognisable question", async () => {
    await open("Please just tell me what you think.");
    type("my thoughts");
    await review();
    expect(screen.queryByText(/Not answered/)).toBeNull();
  });
  it("shows no notice when every question has a block", async () => {
    await open();
    for (const n of [1, 2, 3]) fireEvent.click(opt(n, "a"));
    await review();
    expect(screen.queryByText(/Not answered/)).toBeNull();
  });
  it("an empty box is still refused (#43 rule)", async () => {
    await open();
    fireEvent.click(btn("Review"));
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Send answer" })).toBeNull();
  });
});

describe("AC8 large data", () => {
  it("50 questions with 26 options respond to a click under 100 ms", async () => {
    const letters = "abcdefghijklmnopqrstuvwxyz".split("");
    const q = Array.from({ length: 50 }, (_, i) =>
      [`Q${i + 1}. Question number ${i + 1}?`, ...letters.map((l) => `${l}) choice ${l}`)].join("\n"),
    ).join("\n");
    await open(q, { questionRest: "" });
    const options = screen.getAllByRole("button", { name: /^Question \d+, option / });
    expect(options).toHaveLength(1300);
    // Role lookups over 1300 buttons are slow (#130): the buttons and the box are looked up once.
    const byName = new Map(options.map((b) => [b.getAttribute("aria-label"), b]));
    const box = field();
    // The criterion is the time of one button click. The button lookup is kept out of the
    // timing: it is test-library cost, not click cost. Both paths
    // are timed: a first answer on several questions, and changed answers on one question.
    const times: number[] = [];
    const click = (n: number, l: string) => {
      const button = byName.get(`Question ${n}, option ${l}`) as HTMLElement;
      const t0 = performance.now();
      fireEvent.click(button);
      times.push(performance.now() - t0);
    };
    for (const n of [1, 25, 50]) {
      click(n, "z");
      expect(box.value).toContain(`${n}. z`);
    }
    for (const l of ["y", "x", "w", "v", "u"]) {
      click(50, l);
      expect(box.value).toContain(`50. ${l}`);
    }
    expect(Math.max(...times)).toBeLessThan(100);
  });
  it("a 60,000-character box is edited by a click without loss", async () => {
    await open();
    const head = `${"x".repeat(59_900)}\n`;
    type(`${head}1. a`);
    fireEvent.click(opt(1, "b"));
    expect(field().value).toBe(`${head}1. b`);
  });
});

describe("AC9 and AC11 accessibility and highlight", () => {
  it("names include the question number, and the recommended option says so", async () => {
    await open();
    expect(btn("Question 2, option b")).toBeTruthy();
    expect(btn("Question 1, option b, recommended")).toBeTruthy();
    expect(btn("Question 1, option a")).toBeTruthy();
  });
  it("only the recommended option is highlighted (bold)", async () => {
    await open();
    const bold = (e: HTMLElement) => ["bold", "700", "800", "900"].includes(e.style.fontWeight);
    expect(bold(btn("Question 1, option b, recommended"))).toBe(true);
    expect(bold(btn("Question 1, option a"))).toBe(false);
    expect(bold(btn("Question 2, option b"))).toBe(false);
  });
  it("a question without a recommended option has no highlight or 'recommended' name", async () => {
    await open("Q1. Which size?\na) small\nb) large");
    expect(screen.queryByRole("button", { name: /recommended/ })).toBeNull();
  });
  it("buttons are real, tabbable buttons", async () => {
    await open();
    for (const b of screen.getAllByRole("button", { name: /^Question \d/ })) {
      expect(b.tagName).toBe("BUTTON");
      expect(b.getAttribute("tabindex")).not.toBe("-1");
      expect((b as HTMLButtonElement).disabled).toBe(false);
    }
  });
});

describe("#62 free-form fallback shows no duplicate number", () => {
  it("AC3 intro once, question text without 1., and no 1. anywhere on screen", async () => {
    await open("Some intro\n1. Which colour?\na) Red\nb) Blue");
    expect(screen.getAllByText(/Some intro/)).toHaveLength(1);
    expect(screen.getByText(/Which colour\?/).textContent).not.toMatch(/Some intro/);
    expect(document.body.textContent ?? "").not.toMatch(/(^|[\s>])1\.(\s|$)/);
    expect(document.body.textContent ?? "").toMatch(/Question 1/);
    expect(opt(1, "a")).toBeTruthy();
  });
  it("AC4 the weak markers 1), **1.** and Question 1: are not shown", async () => {
    for (const head of ["1)", "**1.**", "Question 1:"]) {
      await open(`Some intro\n${head} Which colour?\na) Red\nb) Blue`);
      expect(screen.getByText(/Which colour\?/).textContent).not.toMatch(/1\)|\*\*|Question 1:|1\./);
      cleanup();
    }
  });
  it("AC7 a marker without text is shown as written, so the question is not blank", async () => {
    await open("Some intro\n1.\na) Red\nb) Blue");
    expect(screen.getAllByText(/1\./).length).toBeGreaterThan(0);
  });
  it("AC8 the answer text still uses the question numbers", async () => {
    await open("Some intro\n1. Which colour?\na) Red\nb) Blue");
    fireEvent.click(opt(1, "b"));
    expect(field().value).toBe("1. b");
  });
  it("AC4 two free-form questions: no marker in either text, Question N labels, intro once", async () => {
    await open("Some intro\n1. Which colour?\na) Red\nb) Blue\n2. Which size?\na) Small\nb) Large");
    expect(screen.getAllByText(/Some intro/)).toHaveLength(1);
    expect(screen.getByText(/Which size\?/).textContent).not.toMatch(/2\./);
    expect(screen.getByText(/Which colour\?/).textContent).not.toMatch(/1\./);
    expect(document.body.textContent ?? "").toMatch(/Question 2/);
    expect(opt(2, "b")).toBeTruthy();
  });
  it("AC5 standard format still shows 1. before the question text", async () => {
    await open("Owner questions (1):\nQ1. Which colour?\na) red\nb) blue");
    expect(screen.getByText(/^1\. Which colour\?/)).toBeTruthy();
  });
});
