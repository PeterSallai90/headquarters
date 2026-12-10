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
