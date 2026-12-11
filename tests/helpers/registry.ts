// A registry that points at a file that does not exist: for tests that only need createApp to run.
import os from "node:os";
import path from "node:path";
import { createRegistry } from "../../src/server/registry.ts";

export function stubRegistry() {
  return createRegistry(path.join(os.tmpdir(), "hq-no-such-registry", "projects.json"));
}
