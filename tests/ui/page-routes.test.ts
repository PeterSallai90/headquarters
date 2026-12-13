// #69: the server's page allow-list and the client router must not drift apart. Run: npx vitest run tests/ui/page-routes.test.ts
import { expect, it } from "vitest";
import { isPagePath } from "../../src/server/pages.ts";
import { matchRoute } from "../../src/ui/router.tsx";

const SAMPLES = [
  "/",
  "/decisions",
  "/decisions/x",
  "/settings",
  "/settings/",
  "/settings/x",
  "/projects",
  "/projects/",
  "/projects/a",
  "/projects/A_b-1",
  "/projects/a/b",
  "/projects/a/pulls",
  "/projects/a/pulls/",
  "/projects/a/pulls/0",
  "/projects/a/pulls/1",
  "/projects/a/pulls/01",
  "/projects/a/pulls/abc",
  "/projects/a/pulls/123456789",
  "/projects/a/pulls/1234567890",
  "/projects/a/files",
  "/projects/a/files/",
  "/projects/a/files/y",
  "/projects/x.y/files",
  "/projects//files",
  "/projects/a/pulls/1/x",
  "/nope",
];

it("#69 every path the router renders as a screen is a server page path, and the reverse", () => {
  for (const p of SAMPLES) expect(isPagePath(p), p).toBe(matchRoute(p).page !== "not-found");
});
