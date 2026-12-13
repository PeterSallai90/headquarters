// #46: a late answer to an open request must not show on a same-named row in another folder.
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as appModule from "../../src/ui/App.tsx";

const App = ((appModule as Record<string, unknown>).default ??
  (appModule as Record<string, unknown>).App) as () => React.JSX.Element;

const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
const file = { name: "a.txt", type: "Other", note: null, opens: false, size: 1, modified: null };
const listing = (path: string[], rows: unknown[]) => ({
  ok: true,
  project: { id: "alpha", name: "Alpha" },
  path,
  hidden: false,
  total: rows.length,
  page: 1,
  pageCount: 1,
  pageSize: 500,
  rows,
});

beforeEach(() => history.pushState({}, "", "/"));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("ignores a late open answer after moving to another folder", async () => {
  let answer: (r: Response) => void = () => {};
  const pending = new Promise<Response>((res) => {
    answer = res;
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), "http://localhost");
      if (url.pathname.endsWith("/open")) return pending;
      if (url.pathname.endsWith("/files")) {
        const sub = url.searchParams.get("path") === "sub";
        return json(
          sub
            ? listing(["sub"], [file])
            : listing([], [{ name: "sub", type: "Folder", note: null, opens: true, size: null, modified: null }, file]),
        );
      }
      return json({ ok: true, projects: [] });
    }),
  );
  history.pushState({}, "", "/projects/alpha/files");
  render(<App />);
  await screen.findByText("a.txt");
  const buttons = screen.getAllByRole("button", { name: "Open" });
  fireEvent.click(buttons[buttons.length - 1] as HTMLElement);
  fireEvent.click(screen.getByRole("link", { name: "sub" }));
  await waitFor(() => expect(location.search).toContain("sub"));
  await screen.findByText("Up one folder");
  await act(async () => {
    answer(json({ ok: true, name: "a.txt" }));
    await pending;
  });
  expect(screen.queryByText(/Opened a\.txt/)).toBeNull();
});
