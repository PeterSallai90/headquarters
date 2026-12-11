// #38 AC5-AC7: issue list on the project home. Run: npx vitest run tests/ui/issues.test.tsx
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { safeGithubUrl } from "../../src/ui/github-url.ts";
import IssueList from "../../src/ui/IssueList.tsx";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
function issue(n: number, over: Record<string, unknown> = {}) {
  return {
    number: n,
    title: `Issue title ${n}`,
    labels: [],
    milestone: null,
    author: "example-user",
    createdAt: "2026-12-01T09:00:00Z",
    updatedAt: "2026-12-02T09:00:00Z",
    url: `https://github.com/example-owner/example-repo/issues/${n}`,
    ...over,
  };
}
const ok = (issues: unknown[], hasMore = false) => json({ ok: true, issues, hasMore });
function stub(handler: (url: string) => Response | Promise<Response>) {
  const fn = vi.fn(async (input: RequestInfo | URL) => handler(String(input)));
  vi.stubGlobal("fetch", fn);
  return fn;
}
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("safeGithubUrl", () => {
  it("accepts https on github.com only", () => {
    expect(safeGithubUrl("https://github.com/a/b/issues/1")).toBe("https://github.com/a/b/issues/1");
    for (const bad of [
      "javascript:alert(1)",
      "http://github.com/a",
      "https://evil.example/x",
      "https://github.com.evil.example/x",
      "not a url",
      "",
    ]) {
      expect(safeGithubUrl(bad)).toBeUndefined();
    }
  });
});

describe("IssueList", () => {
  it("AC6 shows the loading text, then loads when the page opens", async () => {
    const fn = stub(() => ok([issue(1)]));
    render(<IssueList projectId="story" />);
    expect(screen.getByText("Loading issues...")).toBeTruthy();
    await screen.findByText(/Issue title 1/);
    expect(String(fn.mock.calls[0]?.[0])).toContain("/api/projects/story/issues");
  });

  it("AC5 an empty list says No open issues", async () => {
    stub(() => ok([]));
    render(<IssueList projectId="story" />);
    expect(await screen.findByText("No open issues")).toBeTruthy();
    expect(screen.queryByText("Showing the first 100")).toBeNull();
  });

  it("AC5 hasMore shows Showing the first 100", async () => {
    stub(() => ok([issue(1)], true));
    render(<IssueList projectId="story" />);
    expect(await screen.findByText("Showing the first 100")).toBeTruthy();
  });

  it("AC6 a row shows number, title, labels, milestone and an Open on GitHub link in a new tab", async () => {
    stub(() => ok([issue(5, { labels: ["bug", "ui"], milestone: "M1 Cockpit" })]));
    render(<IssueList projectId="story" />);
    expect(await screen.findByText(/#5\s+Issue title 5/)).toBeTruthy();
    expect(screen.getAllByText("bug").length).toBeGreaterThan(0);
    expect(screen.getByText(/M1 Cockpit/)).toBeTruthy();
    const link = screen.getByRole("link", { name: /Open on GitHub/ });
    expect(link.getAttribute("href")).toBe("https://github.com/example-owner/example-repo/issues/5");
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toContain("noopener");
  });

  it("AC6 the dropdown lists the labels present; choosing one fetches ?label=", async () => {
    const fn = stub((url) =>
      url.includes("label=bug")
        ? ok([issue(2, { labels: ["bug"] })])
        : ok([issue(1, { labels: ["ui"] }), issue(2, { labels: ["bug"] })]),
    );
    render(<IssueList projectId="story" />);
    await screen.findByText(/Issue title 1/);
    const select = screen.getByLabelText("Label") as HTMLSelectElement;
    const options = Array.from(select.options).map((o) => o.textContent);
    expect(options).toEqual(["All labels", "bug", "ui"]);
    fireEvent.change(select, { target: { value: "bug" } });
    await waitFor(() => expect(screen.queryByText(/Issue title 1/)).toBeNull());
    expect(fn.mock.calls.some((c) => String(c[0]).includes("label=bug"))).toBe(true);
    // a filtered answer does not shrink the options
    expect(Array.from((screen.getByLabelText("Label") as HTMLSelectElement).options).map((o) => o.textContent)).toEqual(
      ["All labels", "bug", "ui"],
    );
  });

  it("AC6 Refresh loads again", async () => {
    const fn = stub(() => ok([issue(1)]));
    render(<IssueList projectId="story" />);
    await screen.findByText(/Issue title 1/);
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await waitFor(() => expect(fn).toHaveBeenCalledTimes(2));
  });

  it("AC6 an error body shows its message and Try again reloads", async () => {
    let fail = true;
    const fn = stub(() =>
      fail
        ? json(
            {
              ok: false,
              code: "not-logged-in",
              message: "The GitHub CLI is not logged in. Run gh auth login in a terminal, then try again.",
            },
            503,
          )
        : ok([issue(1)]),
    );
    render(<IssueList projectId="story" />);
    expect(await screen.findByText(/Run gh auth login in a terminal/)).toBeTruthy();
    fail = false;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await screen.findByText(/Issue title 1/);
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it("AC6 a network failure shows the generic sentence and Try again", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Promise.reject(new TypeError("down"))),
    );
    render(<IssueList projectId="story" />);
    expect(await screen.findByText("Could not load the issues.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });

  it("AC6 a registry problem (ok:false, 200) shows its message", async () => {
    stub(() => json({ ok: false, message: "The project list could not be read.", problems: [] }));
    render(<IssueList projectId="story" />);
    expect(await screen.findByText("The project list could not be read.")).toBeTruthy();
  });

  it("AC7 a non-GitHub URL gives no link", async () => {
    stub(() => ok([issue(1, { url: "javascript:alert(1)" }), issue(2, { url: "http://evil.example/x" })]));
    render(<IssueList projectId="story" />);
    await screen.findByText(/Issue title 2/);
    expect(screen.queryByRole("link", { name: /Open on GitHub/ })).toBeNull();
  });

  it("AC7 GitHub text is shown literally: no element is created from a title, label or author", async () => {
    const evil = "<img src=x onerror=alert(1)>";
    stub(() => ok([issue(1, { title: evil, labels: ["<b>bold</b>"], milestone: "<i>m</i>", author: "<u>a</u>" })]));
    const { container } = render(<IssueList projectId="story" />);
    expect(await screen.findByText(new RegExp(evil.replace(/[()]/g, "\\$&")))).toBeTruthy();
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("b, i, u")).toBeNull();
  });

  it("AC7 the UI source never uses dangerouslySetInnerHTML", async () => {
    const fs = await import("node:fs");
    const text = fs.readFileSync(new URL("../../src/ui/IssueList.tsx", import.meta.url), "utf8");
    expect(text).not.toContain("dangerouslySetInnerHTML");
  });
});
