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

  it("AC6 has exactly one plain-words paragraph", () => {
    const { container } = render(<App />);
    const paragraphs = container.querySelectorAll("p");
    expect(paragraphs.length).toBe(1);
    expect((paragraphs[0].textContent ?? "").trim().length).toBeGreaterThan(10);
  });

  it("AC6 has no navigation, links or buttons", () => {
    render(<App />);
    expect(screen.queryAllByRole("link")).toEqual([]);
    expect(screen.queryAllByRole("button")).toEqual([]);
    expect(screen.queryAllByRole("navigation")).toEqual([]);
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

  it("#4 shows No projects registered. for an empty list", async () => {
    mockFetch({ ok: true, message: "No projects registered.", problems: [], notices: [], projectCount: 0 });
    render(<App />);
    expect(await screen.findByText("No projects registered.")).toBeTruthy();
  });

  it("#4 shows notices of a valid list", async () => {
    mockFetch({
      ok: true,
      message: "2 projects registered.",
      problems: [],
      notices: ['Folder not found for project "x".'],
      projectCount: 2,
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
