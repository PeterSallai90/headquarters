// #39 AC7-AC9: pull request list and detail on the project home. Run: npx vitest run tests/ui/pulls.test.tsx
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import ProjectHome from "../../src/ui/ProjectHome.tsx";
import PullDetail from "../../src/ui/PullDetail.tsx";
import PullList from "../../src/ui/PullList.tsx";
import { matchRoute } from "../../src/ui/router.tsx";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
function pull(n: number, over: Record<string, unknown> = {}) {
  return {
    number: n,
    title: `Pull title ${n}`,
    headBranch: `${n}-branch`,
    author: "example-user",
    state: "open",
    createdAt: "2026-12-01T09:00:00Z",
    updatedAt: "2026-12-02T09:00:00Z",
    mergedAt: null,
    labels: [],
    checks: "passing",
    review: "approved",
    url: `https://github.com/example-owner/example-repo/pull/${n}`,
    ...over,
  };
}
const ok = (pulls: unknown[], hasMore = false) => json({ ok: true, pulls, hasMore });
function detail(over: Record<string, unknown> = {}) {
  return {
    ...pull(7),
    body: "Plain description",
    truncated: false,
    baseBranch: "develop",
    changedFiles: 3,
    additions: 10,
    deletions: 2,
    checkRuns: [
      { name: "build", result: "passing", url: "https://github.com/example-owner/example-repo/actions/runs/1" },
      { name: "lint", result: "failing", url: "https://github.com/example-owner/example-repo/actions/runs/2" },
    ],
    ...over,
  };
}
function stub(handler: (url: string) => Response | Promise<Response>) {
  const fn = vi.fn(async (input: RequestInfo | URL) => handler(String(input)));
  vi.stubGlobal("fetch", fn);
  return fn;
}
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  history.pushState({}, "", "/");
});

describe("route", () => {
  it("AC8 /projects/<id>/pulls/<n> has its own address", () => {
    expect(matchRoute("/projects/story/pulls/7")).toEqual({ page: "pull", id: "story", number: 7 });
    expect(matchRoute("/projects/story/pulls/abc").page).toBe("not-found");
    expect(matchRoute("/projects/story").page).toBe("project");
  });
});

describe("PullList", () => {
  it("AC7 loads on opening, shows loading, then rows with number, title, branch, author", async () => {
    const fn = stub(() => ok([pull(5)]));
    render(<PullList projectId="story" />);
    expect(screen.getByText("Loading pull requests...")).toBeTruthy();
    expect(await screen.findByText(/#5\s+Pull title 5/)).toBeTruthy();
    expect(screen.getByText(/5-branch/)).toBeTruthy();
    expect(screen.getByText(/example-user/)).toBeTruthy();
    expect(String(fn.mock.calls[0]?.[0])).toContain("/api/projects/story/pulls");
  });

  it("AC7 shows draft and merged badges, checks state and review state", async () => {
    stub(() =>
      ok([
        pull(1, { state: "draft", checks: "failing", review: "changes-requested" }),
        pull(2, { state: "merged", checks: "pending", review: "review-required" }),
      ]),
    );
    render(<PullList projectId="story" />);
    await screen.findByText(/Pull title 1/);
    expect(screen.getAllByText(/draft/i).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/merged/i).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/failing/i).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/pending/i).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/changes requested/i).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/review required/i).length).toBeGreaterThan(0);
  });

  it("AC7 needs:owner and needs:decision pull requests are listed first within their group", async () => {
    stub(() =>
      ok([
        pull(1),
        pull(2, { labels: ["needs:decision"] }),
        pull(3, { labels: ["needs:owner"] }),
        pull(4, { state: "merged" }),
        pull(5, { state: "merged", labels: ["needs:owner"] }),
      ]),
    );
    const { container } = render(<PullList projectId="story" />);
    await screen.findByText(/Pull title 1/);
    const order = Array.from(container.querySelectorAll("li, tr"))
      .map((el) => /Pull title (\d)/.exec(el.textContent ?? "")?.[1])
      .filter(Boolean);
    expect(order.indexOf("1")).toBeGreaterThan(order.indexOf("2"));
    expect(order.indexOf("1")).toBeGreaterThan(order.indexOf("3"));
    expect(order.indexOf("4")).toBeGreaterThan(order.indexOf("5"));
    // open group stays before the merged group
    expect(order.indexOf("1")).toBeLessThan(order.indexOf("5"));
  });

  it("AC7 an empty list says No open pull requests", async () => {
    stub(() => ok([]));
    render(<PullList projectId="story" />);
    expect(await screen.findByText("No open pull requests")).toBeTruthy();
  });

  it("AC7 an ok answer without a pulls array shows the error state, not the empty state", async () => {
    stub(() => json({ ok: true }));
    render(<PullList projectId="story" />);
    expect(await screen.findByText("Could not load the pull requests.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    expect(screen.queryByText("No open pull requests")).toBeNull();
  });

  it("AC7 the label dropdown lists labels present and narrows the list", async () => {
    stub(() => ok([pull(1, { labels: ["ui"] }), pull(2, { labels: ["bug"] })]));
    render(<PullList projectId="story" />);
    await screen.findByText(/Pull title 1/);
    const select = screen.getByLabelText("Label") as HTMLSelectElement;
    expect(Array.from(select.options).map((o) => o.textContent)).toEqual(["All labels", "bug", "ui"]);
    fireEvent.change(select, { target: { value: "bug" } });
    await waitFor(() => expect(screen.queryByText(/Pull title 1/)).toBeNull());
    expect(screen.getByText(/Pull title 2/)).toBeTruthy();
  });

  it("AC7 Refresh loads again", async () => {
    const fn = stub(() => ok([pull(1)]));
    render(<PullList projectId="story" />);
    await screen.findByText(/Pull title 1/);
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await waitFor(() => expect(fn).toHaveBeenCalledTimes(2));
  });

  it("AC7 an error shows its message and Try again reloads", async () => {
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
        : ok([pull(1)]),
    );
    render(<PullList projectId="story" />);
    expect(await screen.findByText(/Run gh auth login in a terminal/)).toBeTruthy();
    fail = false;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await screen.findByText(/Pull title 1/);
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it("AC7 a network failure shows a plain sentence and Try again", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Promise.reject(new TypeError("down"))),
    );
    render(<PullList projectId="story" />);
    expect(await screen.findByText("Could not load the pull requests.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });

  it("AC8 clicking a row goes to its own address", async () => {
    stub(() => ok([pull(5)]));
    render(<PullList projectId="story" />);
    const link = await screen.findByRole("link", { name: /Pull title 5/ });
    expect(link.getAttribute("href")).toBe("/projects/story/pulls/5");
  });

  it("AC9 GitHub text is shown literally: no element is created from title, branch, author or label", async () => {
    const evil = "<img src=x onerror=alert(1)>";
    stub(() => ok([pull(1, { title: evil, headBranch: "<b>b</b>", author: "<u>a</u>", labels: ["<i>l</i>"] })]));
    const { container } = render(<PullList projectId="story" />);
    expect(await screen.findByText(/<img src=x onerror=alert\(1\)>/)).toBeTruthy();
    expect(container.querySelector("img, b, u, i")).toBeNull();
  });

  it("AC9 the sources never use dangerouslySetInnerHTML", async () => {
    const fs = await import("node:fs");
    for (const f of ["PullList", "PullDetail"]) {
      expect(fs.readFileSync(`${process.cwd()}/src/ui/${f}.tsx`, "utf8")).not.toContain("dangerouslySetInnerHTML");
    }
  });
});

describe("ProjectHome", () => {
  it("AC7 the section shows a Pull requests list next to the issue list", async () => {
    stub((url) => {
      if (url.includes("/pulls")) return ok([pull(5)]);
      if (url.includes("/issues")) return json({ ok: true, issues: [], hasMore: false });
      return json({
        ok: true,
        project: { id: "story", name: "Story", repo: "example-owner/example-repo", runKind: "none", folderFound: true },
      });
    });
    render(<ProjectHome id="story" />);
    expect(await screen.findByText(/Pull title 5/)).toBeTruthy();
    expect(screen.getAllByText("Pull requests").length).toBeGreaterThan(0);
  });
});

describe("PullDetail", () => {
  it("AC8 shows title, number, badges, branch into base, author, times, description, checks and links", async () => {
    stub(() => json({ ok: true, pull: detail({ state: "draft" }) }));
    render(<PullDetail projectId="story" number={7} />);
    expect(await screen.findByText(/Pull title 7/)).toBeTruthy();
    expect(screen.getAllByText(/#7/).length).toBeGreaterThan(0);
    expect(screen.getByText(/draft/i)).toBeTruthy();
    expect(screen.getByText(/7-branch.*develop/)).toBeTruthy();
    expect(screen.getByText(/example-user/)).toBeTruthy();
    expect(screen.getByText("Plain description")).toBeTruthy();
    expect(screen.getByText("build")).toBeTruthy();
    expect(screen.getByText("lint")).toBeTruthy();
    const gh = screen.getByRole("link", { name: /Open on GitHub/ });
    expect(gh.getAttribute("href")).toBe("https://github.com/example-owner/example-repo/pull/7");
    expect(gh.getAttribute("target")).toBe("_blank");
    expect(gh.getAttribute("rel")).toContain("noopener");
    expect(screen.getByRole("link", { name: /Back to list/ }).getAttribute("href")).toBe("/projects/story");
  });

  it("AC6 a truncated description shows the shortened notice, an untruncated one does not", async () => {
    stub(() => json({ ok: true, pull: detail({ truncated: true }) }));
    render(<PullDetail projectId="story" number={7} />);
    expect(await screen.findByText("Description shortened. Open on GitHub for the rest.")).toBeTruthy();
    cleanup();
    stub(() => json({ ok: true, pull: detail() }));
    render(<PullDetail projectId="story" number={7} />);
    await screen.findByText("Plain description");
    expect(screen.queryByText(/Description shortened/)).toBeNull();
  });

  it("AC8 a 404 shows a plain not-found sentence and Back to list", async () => {
    stub(() => new Response("Pull request not found", { status: 404 }));
    render(<PullDetail projectId="story" number={7} />);
    expect(await screen.findByRole("link", { name: /Back to list/ })).toBeTruthy();
  });

  it("AC8 an error shows its message and Try again", async () => {
    stub(() => json({ ok: false, code: "offline", message: "GitHub could not be reached (offline)." }, 504));
    render(<PullDetail projectId="story" number={7} />);
    expect(await screen.findByText(/GitHub could not be reached/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });

  it("AC9 title and description are literal text; no img, script or link from Markdown", async () => {
    const body = "<script>alert(1)</script> [x](javascript:alert(1))";
    stub(() => json({ ok: true, pull: detail({ title: "<img src=x onerror=alert(1)>", body }) }));
    const { container } = render(<PullDetail projectId="story" number={7} />);
    expect(await screen.findByText(/<img src=x onerror=alert\(1\)>/)).toBeTruthy();
    expect(container.textContent).toContain("<script>alert(1)</script>");
    expect(container.textContent).toContain("[x](javascript:alert(1))");
    expect(container.querySelector("img, script")).toBeNull();
    expect(container.querySelector('a[href^="javascript"]')).toBeNull();
  });

  it("AC9 a non-https or non-github URL gives no Open on GitHub link and no check link", async () => {
    stub(() =>
      json({
        ok: true,
        pull: detail({
          url: "javascript:alert(1)",
          checkRuns: [{ name: "evil", result: "failing", url: "http://evil.example/x" }],
        }),
      }),
    );
    const { container } = render(<PullDetail projectId="story" number={7} />);
    await screen.findByText("evil");
    expect(screen.queryByRole("link", { name: /Open on GitHub/ })).toBeNull();
    expect(container.querySelector('a[href*="evil.example"], a[href^="javascript"]')).toBeNull();
  });
});
