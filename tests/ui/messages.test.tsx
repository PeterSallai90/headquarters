// #121: the Messages screens (AC1-AC6, AC8) with a stubbed fetch. Run: npx vitest run tests/ui/messages.test.tsx
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { formatDateTime } from "../../src/shared/format.ts";
import App from "../../src/ui/App.tsx";

const ID = "0123456789abcdef0123456789abcdef";
const OTHER = "fedcba9876543210fedcba9876543210";
const TIME = "2026-12-29T09:30:00.000Z";
const INTRO = "Conversations on this PC. You can answer from your phone.";
const CANNOT = "Messages can't be read right now.";
const SOME = "Some messages could not be read.";
const GONE = "This conversation no longer exists.";

const row = (over: Record<string, unknown> = {}) => ({
  id: ID,
  title: "alpha",
  account: null,
  time: TIME,
  preview: "latest words",
  openQuestion: false,
  openTask: false,
  ...over,
});
const item = (over: Record<string, unknown> = {}) => ({
  id: "m1",
  sender: "session",
  time: TIME,
  text: "hello there",
  choices: [] as string[],
  answer: null,
  cut: false,
  mark: null,
  ...over,
});
const list = (threads: unknown[] = [row()], over: Record<string, unknown> = {}) => ({
  ok: true,
  threads,
  next: null,
  someUnreadable: false,
  ...over,
});
const thread = (messages: unknown[] = [item()], over: Record<string, unknown> = {}) => ({
  ok: true,
  thread: { id: ID, title: "alpha", account: null },
  messages,
  older: null,
  reset: false,
  someUnreadable: false,
  ...over,
});
const unreadable = { ok: false, code: "unreadable" };

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
type Handler = (url: URL, call: number) => Response | Promise<Response>;
/** Stubs fetch; `calls` are the addresses of the Messages requests. */
function stub(handler: Handler) {
  const calls: URL[] = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    const url = new URL(String(input), "http://page.test");
    if (url.pathname === "/api/version") return json({ version: "1.0.0" });
    calls.push(url);
    return handler(url, calls.length);
  });
  return calls;
}
function open(path: string) {
  history.pushState({}, "", path);
  return render(<App />);
}
const openList = () => open("/messages");
const openThread = () => open(`/messages/${ID}`);
const button = (name: string) => screen.getByRole("button", { name });
const text = () => document.body.textContent ?? "";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  history.pushState({}, "", "/");
});

describe("navigation and list", () => {
  it("#121 the top links have Messages", () => {
    stub(() => json(list()));
    open("/");
    const link = within(screen.getByRole("navigation")).getByRole("link", { name: "Messages" });
    expect(link.getAttribute("href")).toBe("/messages");
  });

  it("#121 the page has the heading, the line, Refresh and the rows", async () => {
    const calls = stub(() => json(list()));
    openList();
    expect(screen.getByRole("heading", { name: "Messages" })).toBeTruthy();
    const link = await screen.findByRole("link", { name: "alpha" });
    expect(link.getAttribute("href")).toBe(`/messages/${ID}`);
    expect(screen.getByText(INTRO)).toBeTruthy();
    expect(button("Refresh")).toBeTruthy();
    expect(screen.getByText("latest words")).toBeTruthy();
    expect(text()).toContain(formatDateTime(TIME));
    expect(calls[0]?.pathname).toBe("/api/messages");
  });

  it("#121 AC1 the rows keep the server's order", async () => {
    stub(() => json(list([row({ title: "newest" }), row({ id: OTHER, title: "older" })])));
    openList();
    await screen.findByRole("link", { name: "newest" });
    const names = screen.getAllByRole("link", { name: /^(newest|older)$/ }).map((a) => a.textContent);
    expect(names).toEqual(["newest", "older"]);
  });

  it("#121 a row without a session is titled Any session with the account letter", async () => {
    stub(() => json(list([row({ title: null, account: "C" })])));
    openList();
    expect(await screen.findByRole("link", { name: /Any session/ })).toBeTruthy();
    expect(text()).toMatch(/account C/);
  });

  it("#121 a row without a session and account has no account", async () => {
    stub(() => json(list([row({ title: null })])));
    openList();
    await screen.findByRole("link", { name: /Any session/ });
    expect(text()).not.toMatch(/account [CPL]\b/);
  });

  it("#121 a named row shows its account letter", async () => {
    stub(() => json(list([row({ account: "P", preview: "words" })])));
    openList();
    await screen.findByRole("link", { name: "alpha" });
    expect(text()).toMatch(/account P|\bP\b/);
  });

  it.each([
    [{ openQuestion: true }, ["Waiting for your answer"], ["Not picked up yet"]],
    [{ openTask: true }, ["Not picked up yet"], ["Waiting for your answer"]],
    [{ openQuestion: true, openTask: true }, ["Waiting for your answer", "Not picked up yet"], []],
    [{}, [], ["Waiting for your answer", "Not picked up yet", "Too old to be picked up"]],
  ])("#121 AC1 list marks %j", async (flags, shown, hidden) => {
    stub(() => json(list([row(flags)])));
    openList();
    await screen.findByRole("link", { name: "alpha" });
    for (const mark of shown) expect(text()).toContain(mark);
    for (const mark of hidden) expect(text()).not.toContain(mark);
  });

  it("#121 AC3 no messages: the text and the hint", async () => {
    stub(() => json(list([])));
    openList();
    expect(await screen.findByText("No messages")).toBeTruthy();
    expect(screen.getByText("Messages appear here when a session or your phone writes one.")).toBeTruthy();
    expect(text()).not.toContain(SOME);
  });

  it("#121 AC4 skipped lines are said; with no thread there is no No messages hint", async () => {
    stub(() => json(list([], { someUnreadable: true })));
    openList();
    expect(await screen.findByText(SOME)).toBeTruthy();
    expect(screen.queryByText("No messages")).toBeNull();
  });

  it("#121 AC4 skipped lines are said above the rows too", async () => {
    stub(() => json(list([row()], { someUnreadable: true })));
    openList();
    expect(await screen.findByText(SOME)).toBeTruthy();
    expect(screen.getByRole("link", { name: "alpha" })).toBeTruthy();
  });

  it.each([
    ["an unreadable store", () => json(unreadable)],
    ["a failed request", () => Promise.reject(new Error("down"))],
    ["an error status", () => new Response("Internal error", { status: 500 })],
    ["an answer of the wrong form", () => json({ ok: true, threads: "no" })],
  ])("#121 AC4 %s: the notice with a Refresh button that reads again", async (_name, first) => {
    stub((_url, call) => (call === 1 ? (first() as Promise<Response>) : json(list())));
    openList();
    expect(await screen.findByText(CANNOT)).toBeTruthy();
    fireEvent.click(button("Refresh"));
    expect(await screen.findByRole("link", { name: "alpha" })).toBeTruthy();
    expect(screen.queryByText(CANNOT)).toBeNull();
  });

  it("#121 AC5 Show older adds the next page below and leaves out rows already shown", async () => {
    const calls = stub((url) =>
      json(
        url.searchParams.has("before")
          ? list([row({ title: "alpha" }), row({ id: OTHER, title: "beta" })])
          : list([row()], { next: `1000.${ID}` }),
      ),
    );
    openList();
    await screen.findByRole("link", { name: "alpha" });
    fireEvent.click(button("Show older"));
    await screen.findByRole("link", { name: "beta" });
    expect(screen.getAllByRole("link", { name: "alpha" }).length).toBe(1);
    expect(calls[1]?.searchParams.get("before")).toBe(`1000.${ID}`);
    expect(screen.queryByRole("button", { name: "Show older" })).toBeNull();
  });

  it("#121 a failed Show older keeps what is shown", async () => {
    stub((url) => (url.searchParams.has("before") ? json(unreadable) : json(list([row()], { next: `1000.${ID}` }))));
    openList();
    await screen.findByRole("link", { name: "alpha" });
    fireEvent.click(button("Show older"));
    expect(await screen.findByText(CANNOT)).toBeTruthy();
    expect(screen.getByRole("link", { name: "alpha" })).toBeTruthy();
  });

  it("#121 Refresh shows new messages, starting with the first page", async () => {
    const calls = stub((_url, call) => json(list([row({ preview: call === 1 ? "before" : "after" })])));
    openList();
    await screen.findByText("before");
    fireEvent.click(button("Refresh"));
    expect(await screen.findByText("after")).toBeTruthy();
    expect(calls[1]?.search).toBe("");
  });

  it("#121 a click on a row opens its thread", async () => {
    stub((url) => json(url.pathname === "/api/messages" ? list() : thread()));
    openList();
    fireEvent.click(await screen.findByRole("link", { name: "alpha" }));
    expect(window.location.pathname).toBe(`/messages/${ID}`);
    expect(await screen.findByText("hello there")).toBeTruthy();
  });
});

describe("thread", () => {
  it("#121 a copied link opens the thread, with the title, Refresh and a link back", async () => {
    const calls = stub(() => json(thread([item()], { thread: { id: ID, title: "alpha", account: "C" } })));
    openThread();
    expect(await screen.findByText("hello there")).toBeTruthy();
    expect(calls[0]?.pathname).toBe(`/api/messages/${ID}`);
    expect(text()).toContain("alpha");
    expect(text()).toMatch(/account C|\bC\b/);
    expect(button("Refresh")).toBeTruthy();
    const back = screen.getAllByRole("link").filter((a) => a.getAttribute("href") === "/messages");
    expect(back.length).toBeGreaterThan(1); // the top link and the link back
  });

  it("#121 a thread without a session is titled Any session", async () => {
    stub(() => json(thread([item()], { thread: { id: ID, title: null, account: "L" } })));
    openThread();
    await screen.findByText("hello there");
    expect(text()).toContain("Any session");
    expect(text()).toContain("account L");
  });

  it("#121 AC2 messages keep the server's order with their time", async () => {
    stub(() => json(thread([item({ text: "first one" }), item({ id: "m2", text: "second one" })])));
    openThread();
    await screen.findByText("first one");
    expect(text().indexOf("first one")).toBeLessThan(text().indexOf("second one"));
    expect(text()).toContain(formatDateTime(TIME));
  });

  it.each([
    ["you-phone", "You (phone)"],
    ["you-voice", "You (voice)"],
    ["session", "Session"],
    ["automated", "Automated message"],
  ])("#121 AC2 sender %s is shown as %s", async (sender, label) => {
    stub(() => json(thread([item({ sender })])));
    openThread();
    await screen.findByText("hello there");
    expect(screen.getByText(label, { exact: false })).toBeTruthy();
  });

  it.each([
    ["waiting-answer", "Waiting for your answer"],
    ["not-picked-up", "Not picked up yet"],
    ["too-old", "Too old to be picked up"],
  ])("#121 AC2 mark %s", async (mark, label) => {
    stub(() => json(thread([item({ mark })])));
    openThread();
    await screen.findByText("hello there");
    expect(screen.getByText(label)).toBeTruthy();
  });

  it("#121 AC2 a notice has no mark", async () => {
    stub(() => json(thread()));
    openThread();
    await screen.findByText("hello there");
    expect(text()).not.toMatch(/Waiting for your answer|Not picked up yet|Too old/);
    expect(text()).not.toContain("Answered");
  });

  it.each([
    ["phone", "Answered from the phone"],
    ["voice", "Answered by voice"],
    ["pc", "Answered on the PC"],
  ])("#121 AC2 choices are list items and the answer by %s says %s", async (by, label) => {
    stub(() => json(thread([item({ choices: ["Red", "Blue"], answer: { text: "Blue please", by } })])));
    openThread();
    await screen.findByText("hello there");
    for (const choice of ["Red", "Blue"]) {
      expect(screen.getByText(choice).closest("li")).toBeTruthy();
      expect(screen.queryByRole("button", { name: choice })).toBeNull();
    }
    expect(screen.getByText("Blue please", { exact: false })).toBeTruthy();
    expect(screen.getByText(label, { exact: false })).toBeTruthy();
  });

  it("#121 AC4 skipped lines are said in a thread too", async () => {
    stub(() => json(thread([item()], { someUnreadable: true })));
    openThread();
    expect(await screen.findByText(SOME)).toBeTruthy();
  });

  it("#121 AC4 an unreadable store: the notice with Refresh", async () => {
    stub((_url, call) => json(call === 1 ? unreadable : thread()));
    openThread();
    expect(await screen.findByText(CANNOT)).toBeTruthy();
    fireEvent.click(button("Refresh"));
    expect(await screen.findByText("hello there")).toBeTruthy();
  });

  it("#121 AC5 Show older stands above the messages and adds the older ones before them", async () => {
    const calls = stub((url) =>
      json(
        url.searchParams.has("before")
          ? thread([item({ id: "m0", text: "from before" })])
          : thread([item()], { older: "m1" }),
      ),
    );
    openThread();
    const shown = await screen.findByText("hello there");
    const more = button("Show older");
    expect(more.compareDocumentPosition(shown) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(more);
    await screen.findByText("from before");
    expect(text().indexOf("from before")).toBeLessThan(text().indexOf("hello there"));
    expect(calls[1]?.searchParams.get("before")).toBe("m1");
    expect(screen.queryByRole("button", { name: "Show older" })).toBeNull();
  });

  it("#121 AC5 an answer with reset replaces the messages", async () => {
    stub((url) =>
      json(
        url.searchParams.has("before")
          ? thread([item({ id: "m9", text: "newest page" })], { reset: true })
          : thread([item()], { older: "m1" }),
      ),
    );
    openThread();
    await screen.findByText("hello there");
    fireEvent.click(button("Show older"));
    await screen.findByText("newest page");
    expect(screen.queryByText("hello there")).toBeNull();
  });

  it("#121 AC5 a cut message has Show all, which shows the full text, choices and answer", async () => {
    const calls = stub((url) =>
      json(
        url.pathname.endsWith("/text")
          ? { ok: true, text: "the whole long text", choices: ["whole choice"], answer: "whole answer" }
          : thread([item({ cut: true, text: "the cut", choices: ["cut ch"], answer: { text: "cut an", by: "pc" } })]),
      ),
    );
    openThread();
    await screen.findByText("the cut");
    fireEvent.click(button("Show all"));
    expect(await screen.findByText("the whole long text")).toBeTruthy();
    expect(screen.getByText("whole choice")).toBeTruthy();
    expect(screen.getByText("whole answer", { exact: false })).toBeTruthy();
    expect(calls[1]?.pathname).toBe(`/api/messages/${ID}/text`);
    expect(calls[1]?.searchParams.get("message")).toBe("m1");
    expect(screen.queryByRole("button", { name: "Show all" })).toBeNull();
  });

  it("#121 AC5 a message that is not cut has no Show all; a failed Show all keeps the text", async () => {
    stub((url) =>
      json(url.pathname.endsWith("/text") ? unreadable : thread([item({ cut: true }), item({ id: "m2", text: "b" })])),
    );
    openThread();
    await screen.findByText("hello there");
    expect(screen.getAllByRole("button", { name: "Show all" }).length).toBe(1);
    fireEvent.click(button("Show all"));
    expect(await screen.findByText(CANNOT)).toBeTruthy();
    expect(screen.getByText("hello there")).toBeTruthy();
  });

  /** Both notices' positions matter: a long conversation hides anything below the list. */
  const precedes = (a: Node, b: Node) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
  const failures: [string, () => Response | Promise<Response>][] = [
    ["an unreadable store", () => json(unreadable)],
    ["a failed request", () => Promise.reject(new Error("down"))],
  ];

  it.each(failures)("#121 AC4 Show older with %s says so next to the button, above the messages", async (_n, fail) => {
    stub((url) => (url.searchParams.has("before") ? fail() : json(thread([item()], { older: "m1" }))));
    openThread();
    await screen.findByText("hello there");
    fireEvent.click(button("Show older"));
    const notice = await screen.findByText(CANNOT);
    const messages = screen.getByRole("list");
    expect(precedes(notice, messages)).toBe(true);
    expect(messages.contains(notice)).toBe(false);
    expect(precedes(button("Refresh"), notice)).toBe(true);
    expect(button("Show older")).toBeTruthy();
  });

  it.each(failures)("#121 AC4 Show all with %s says so inside its own message only", async (_n, fail) => {
    const two = [item({ cut: true, text: "first cut" }), item({ id: "m2", cut: true, text: "second cut" })];
    stub((url) => (url.pathname.endsWith("/text") ? fail() : json(thread(two))));
    openThread();
    const first = (await screen.findByText("first cut")).closest("li") as HTMLElement;
    const second = screen.getByText("second cut").closest("li") as HTMLElement;
    fireEvent.click(within(first).getByRole("button", { name: "Show all" }));
    const notice = await screen.findByText(CANNOT);
    expect(first.contains(notice)).toBe(true);
    expect(second.contains(notice)).toBe(false);
    expect(screen.getAllByText(CANNOT).length).toBe(1);
  });

  it("#121 AC5 Show all answered with 404 loads the conversation again, without the notice", async () => {
    const calls = stub((url, call) => {
      if (url.pathname.endsWith("/text")) return new Response("Not found", { status: 404 });
      const kept = item({ id: "m2", text: "still here" });
      return json(thread(call === 1 ? [item({ cut: true, text: "removed soon" }), kept] : [kept]));
    });
    openThread();
    await screen.findByText("removed soon");
    fireEvent.click(button("Show all"));
    await waitFor(() => expect(screen.queryByText("removed soon")).toBeNull());
    expect(await screen.findByText("still here")).toBeTruthy();
    expect(screen.queryByText(CANNOT)).toBeNull();
    expect(calls[2]?.pathname).toBe(`/api/messages/${ID}`);
    expect(calls[2]?.search).toBe("");
  });

  it("#121 AC8 Show all in a conversation that was removed says it no longer exists", async () => {
    stub((_url, call) =>
      call === 1 ? json(thread([item({ cut: true })])) : new Response("Not found", { status: 404 }),
    );
    openThread();
    await screen.findByText("hello there");
    fireEvent.click(button("Show all"));
    expect(await screen.findByText(GONE)).toBeTruthy();
    expect(screen.queryByText(CANNOT)).toBeNull();
  });

  it("#121 AC6 markup, scripts and links are shown literally and are not clickable", async () => {
    const bad = '<script>window.x = 1</script> <a href="https://bad.example">go</a> <img src=x> https://bad.example';
    stub(() => json(thread([item({ text: bad, choices: [bad], answer: { text: bad, by: "phone" } })])));
    openThread();
    await waitFor(() => expect(screen.getAllByText(bad, { exact: false }).length).toBe(3));
    expect(document.querySelectorAll("script, img, iframe").length).toBe(0);
    for (const a of document.querySelectorAll("a"))
      expect(["/", "/decisions", "/restore", "/settings", "/messages"]).toContain(a.getAttribute("href"));
    for (const b of screen.getAllByRole("button")) expect(b.textContent).toBe("Refresh");
  });

  it("#121 AC6 the list shows markup literally too", async () => {
    stub(() => json(list([row({ title: "<b>bold</b>", preview: "<img src=x> https://bad.example" })])));
    openList();
    expect(await screen.findByRole("link", { name: "<b>bold</b>" })).toBeTruthy();
    expect(screen.getByText("<img src=x> https://bad.example")).toBeTruthy();
    expect(document.querySelectorAll("img, b").length).toBe(0);
  });

  it("#121 AC6 Hungarian accents and emoji are shown, line breaks are kept", async () => {
    const words = "Árvíztűrő tükörfúrógép \u{1F41F}\nsecond line";
    stub(() => json(thread([item({ text: words })])));
    openThread();
    const shown = await screen.findByText((_c, el) => el?.textContent === words && el.children.length === 0);
    expect(shown.closest<HTMLElement>('[style*="pre-wrap"]')).toBeTruthy();
  });

  it("#121 AC8 an unknown thread says it no longer exists and links back to the list", async () => {
    stub(() => new Response("Not found", { status: 404 }));
    openThread();
    const said = await screen.findByText(GONE);
    expect(said).toBeTruthy();
    const back = screen.getAllByRole("link").filter((a) => a.getAttribute("href") === "/messages");
    expect(back.length).toBeGreaterThan(1);
    expect(screen.queryByText(CANNOT)).toBeNull();
  });

  it("#121 AC8 a thread that was removed says so after Refresh", async () => {
    stub((_url, call) => (call === 1 ? json(thread()) : new Response("Not found", { status: 404 })));
    openThread();
    await screen.findByText("hello there");
    fireEvent.click(button("Refresh"));
    expect(await screen.findByText(GONE)).toBeTruthy();
  });
});
