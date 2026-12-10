import { join, resolve } from "node:path";
import { StartupError } from "./errors.ts";

/** The server only ever listens on this address. It is a constant, never read from the environment. */
export const HOST = "127.0.0.1";
export const DEFAULT_PORT = 5180;

/** Project root: the same folder whether this runs from src/server or dist/server. */
export const ROOT = resolve(import.meta.dirname, "..", "..");
export const UI_DIST = join(ROOT, "dist", "ui");
export const UI_SRC = join(ROOT, "src", "ui");

/** Reads HQ_PORT (whole number 1 to 65535); the default applies when it is not set. */
export function readPort(env: NodeJS.ProcessEnv): number {
  const raw = env.HQ_PORT;
  if (raw === undefined) return DEFAULT_PORT;
  const port = /^\d+$/.test(raw) ? Number(raw) : Number.NaN;
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new StartupError("HQ_PORT must be a whole number from 1 to 65535.");
  }
  return port;
}
