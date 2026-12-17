// #98 AC8: the footer shows "Version x.y.z" on every page, "Version unknown" when it cannot be read.
// Run: npx vitest run tests/ui/version-footer.test.tsx
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as appModule from "../../src/ui/App.tsx";

const App = ((appModule as Record<string, unknown>).default ??
  (appModule as Record<string, unknown>).App) as () => React.JSX.Element;
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

function stub(version: () => Response | Promise<Response>) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const u = new URL(String(input), "http://localhost");
      if (u.pathname === "/api/version") return version();
      return json({ ok: true, projects: [], problems: [], message: null });
    }),
  );
}
const footerText = () => document.querySelector("footer")?.textContent ?? "";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.history.pushState({}, "", "/");
});

describe("version footer", () => {
  it("AC8 shows Version x.y.z in a footer", async () => {
    stub(() => json({ version: "0.1.0" }));
    render(<App />);
    await waitFor(() => expect(footerText()).toContain("Version 0.1.0"));
  });

  it("AC8 is there on other pages too", async () => {
    stub(() => json({ version: "0.1.0" }));
    window.history.pushState({}, "", "/settings");
    render(<App />);
    await waitFor(() => expect(footerText()).toContain("Version 0.1.0"));
  });

  it("AC8 shows Version unknown when the request fails", async () => {
    stub(() => {
      throw new Error("down");
    });
    render(<App />);
    await waitFor(() => expect(footerText()).toContain("Version unknown"));
    expect(screen.queryByText(/page not found|something went wrong/i)).toBeNull();
  });

  it("AC8 shows Version unknown for an error status, a broken answer or an odd version", async () => {
    for (const make of [
      () => json({}, 500),
      () => new Response("<html>", { status: 200 }),
      () => json({ version: 5 }),
      () => json({ version: "1.2.3-beta" }),
    ]) {
      stub(make);
      const { unmount } = render(<App />);
      await waitFor(() => expect(footerText()).toContain("Version unknown"));
      unmount();
      vi.unstubAllGlobals();
    }
  });

  it("AC8 shows the version only: no path, no branch", async () => {
    stub(() => json({ version: "0.1.0", path: "/fake/project", branch: "develop" }));
    render(<App />);
    await waitFor(() => expect(footerText()).toContain("Version 0.1.0"));
    expect(footerText().trim()).toBe("Version 0.1.0");
  });

  for (const path of ["/", "/settings"]) {
    it(`AC8a footer is fixed to the bottom-right corner above content on ${path}`, async () => {
      stub(() => json({ version: "0.1.0" }));
      window.history.pushState({}, "", path);
      render(<App />);
      await waitFor(() => expect(footerText()).toContain("Version 0.1.0"));
      const footer = document.querySelector("footer") as HTMLElement;
      const cs = window.getComputedStyle(footer);
      const has = (prop: string, inline: string) => (cs.getPropertyValue(prop) || inline).trim();
      expect(has("position", footer.style.position)).toBe("fixed");
      for (const [prop, inline] of [
        ["right", footer.style.right],
        ["bottom", footer.style.bottom],
        ["z-index", footer.style.zIndex],
      ]) {
        const v = has(prop, inline);
        expect(v, prop).not.toBe("");
        expect(v, prop).not.toBe("auto");
      }
      expect(Number(has("z-index", footer.style.zIndex))).toBeGreaterThan(0);
    });
  }
});
