// Shared helpers for the #100 scan screen tests. The API is a stub; nothing here touches a real folder.
import { render } from "@testing-library/react";
import { vi } from "vitest";
import type { ScanRow } from "../../src/shared/api.ts";
import * as appModule from "../../src/ui/App.tsx";

export const App = ((appModule as Record<string, unknown>).default ??
  (appModule as Record<string, unknown>).App) as () => React.JSX.Element;
export const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
export const projectsBody = (over: Record<string, unknown> = {}) => ({
  ok: true,
  message: "0 projects registered.",
  problems: [],
  notices: [],
  projectCount: 0,
  canAdd: true,
  projects: [],
  ...over,
});
export const settingsBody = (over: Record<string, unknown> = {}) => ({
  backupFolder: null,
  problem: null,
  warnings: [],
  notice: null,
  folderDialog: true,
  editor: null,
  autoBackup: { enabled: false, frequency: "daily", folder: null, keep: 7, problem: null, warnings: [] },
  projectsFolder: { path: "D:\\Work", isDefault: true, found: true },
  ...over,
});
export const row = (n: number, over: Partial<ScanRow> = {}): ScanRow => ({
  rowId: `r${n}`,
  folderName: `folder-${n}`,
  group: "addable",
  ticked: true,
  name: `Project ${n}`,
  id: `project-${n}`,
  repo: `example-owner/project-${n}`,
  defaultBranch: "main",
  stack: "node",
  aiTeam: true,
  run: { words: ["npm", "run", "dev"], opens: "web" },
  translations: "none",
  ...over,
});
export const scanOk = (rows: ScanRow[], over: Record<string, unknown> = {}) => ({
  ok: true,
  reviewId: "rev1",
  rows,
  examined: rows.length,
  truncated: false,
  notEntered: 0,
  ...over,
});
export type Handler = (url: URL, init: RequestInit | undefined) => Response | Promise<Response>;
export function stub(handler: Handler) {
  const fn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
    handler(new URL(String(input), "http://localhost"), init),
  );
  vi.stubGlobal("fetch", fn);
  return fn;
}
export const posts = (fn: ReturnType<typeof stub>, pathname: string) =>
  fn.mock.calls.filter(
    (c) =>
      (c[1] as RequestInit | undefined)?.method === "POST" &&
      new URL(String(c[0]), "http://localhost").pathname === pathname,
  );
export const bodyOf = (call: unknown[]) => JSON.parse(String((call[1] as RequestInit).body));
export const openAt = (path: string) => {
  history.pushState({}, "", path);
  return render(<App />);
};
