// AC6: the home page. Vitest component test. Run: npx vitest run
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import * as appModule from "../../src/ui/App.tsx";

const App = ((appModule as Record<string, unknown>).default ??
  (appModule as Record<string, unknown>).App) as () => React.JSX.Element;

afterEach(cleanup);

describe("home page", () => {
  it("AC6 has the heading Headquarters", () => {
    render(<App />);
    expect(screen.getByRole("heading", { level: 1, name: "Headquarters" })).toBeTruthy();
  });

  it("AC6 has a plain-words intro paragraph", () => {
    const { container } = render(<App />);
    const first = container.querySelector("p");
    expect(first).not.toBeNull();
    expect((first?.textContent ?? "").trim().length).toBeGreaterThan(10);
  });

  it("#37 has no buttons; #40 the only navigation landmark holds the Decisions link", () => {
    render(<App />);
    expect(screen.queryAllByRole("button")).toEqual([]);
    expect(screen.getAllByRole("navigation").length).toBe(1);
    expect(screen.getByRole("link", { name: "Decisions" })).toBeTruthy();
  });
});

// #4: the home page shows the registry message.
import { vi } from "vitest";

function mockFetch(body: unknown, fail = false) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      if (fail) throw new Error("down");
      return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
    }),
  );
}

describe("home page registry message", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("#4 shows the message and the problems of an invalid list", async () => {
    mockFetch({
      ok: false,
      message: "The project list has errors.",
      problems: ['Project "x" (repo): must look like owner/name.'],
      notices: [],
      projectCount: 0,
      projects: [],
    });
    render(<App />);
    expect(await screen.findByText("The project list has errors.")).toBeTruthy();
    expect(await screen.findByText(/must look like owner\/name/)).toBeTruthy();
  });

  it("#4 shows markup in a message as literal text", async () => {
    mockFetch({ ok: false, message: "Bad <b>x</b> here", problems: [], notices: [], projectCount: 0 });
    const { container } = render(<App />);
    expect(await screen.findByText("Bad <b>x</b> here")).toBeTruthy();
    expect(container.querySelector("b")).toBeNull();
  });

  it("#4 shows No projects registered yet. for an empty list", async () => {
    mockFetch({
      ok: true,
      message: "No projects registered yet.",
      problems: [],
      notices: [],
      projectCount: 0,
      projects: [],
    });
    render(<App />);
    expect(await screen.findByText("No projects registered yet.")).toBeTruthy();
  });

  it("#4 shows notices of a valid list", async () => {
    mockFetch({
      ok: true,
      message: "2 projects registered.",
      problems: [],
      notices: ['Folder not found for project "x".'],
      projectCount: 2,
      projects: [],
    });
    render(<App />);
    expect(await screen.findByText(/Folder not found for project/)).toBeTruthy();
  });

  it("#4 shows a fallback line when the request fails", async () => {
    mockFetch({}, true);
    render(<App />);
    expect(await screen.findByText("Could not load the project list.")).toBeTruthy();
  });
});
