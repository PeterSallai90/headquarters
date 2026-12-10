// Test helper: an isolated copy of a tool script, so every ledger and state write lands in a
// temporary folder and never in the real repository or the owner's folders.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

export const REAL_LEDGER = path.join(REPO, "data", "ai-usage.json");
export const guardMarker = (home: string): string => path.join(path.dirname(home), "write-guard.log");

const FILES = { "ai-stats": "collect.ts", "night-guard": "night-guard.ts" } as const;

export interface TempRoot {
  root: string;
  script: string;
  home: string;
  cleanup(): void;
}

export function makeTempRoot(tool: keyof typeof FILES): TempRoot {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), `hq-${tool}-`)));
  fs.writeFileSync(path.join(root, "package.json"), '{"type":"module"}\n');
  const dir = path.join(root, "tools", tool);
  fs.mkdirSync(dir, { recursive: true });
  const script = path.join(dir, FILES[tool]);
  fs.copyFileSync(path.join(REPO, "tools", tool, FILES[tool]), script);
  const home = path.join(root, "home");
  fs.mkdirSync(home);
  return { root, script, home, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

// Points os.homedir() at a temp folder and sets or removes CLAUDE_CONFIG_DIR; returns the restore function.
export function isolateHome(home: string, configDir?: string): () => void {
  const saved = {
    HOME: process.env.HOME,
    USERPROFILE: process.env.USERPROFILE,
    CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR,
  };
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  if (configDir === undefined) delete process.env.CLAUDE_CONFIG_DIR;
  else process.env.CLAUDE_CONFIG_DIR = configDir;
  return () => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  };
}

// Environment for a spawned copy of a script: temp home, no CLAUDE_CONFIG_DIR, no fake clock unless given.
export function isolatedEnv(home: string, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, USERPROFILE: home };
  delete env.CLAUDE_CONFIG_DIR;
  delete env.NIGHT_GUARD_NOW;
  // every child records writes to the real ledger in a marker file next to the temp home
  const preload = pathToFileURL(path.join(REPO, "tests", "tools", "helpers", "write-guard-preload.ts")).href;
  env.NODE_OPTIONS = `${env.NODE_OPTIONS ?? ""} --import ${preload}`.trim();
  env.HQ_GUARD_PATH = REAL_LEDGER;
  env.HQ_GUARD_MARKER = guardMarker(home);
  return { ...env, ...extra };
}
