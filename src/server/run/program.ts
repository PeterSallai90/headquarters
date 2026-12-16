// #48, ADR 0012 rule 3: which program and arguments are started for a registry command.
// Windows cannot start .cmd files without a shell, so npm and npx are started the way npm.cmd does it:
// node with npm's own cli file. Every other .cmd or .bat is refused. POSIX: unchanged.
import fs from "node:fs";
import path from "node:path";

export type ProgramResult =
  | { ok: true; file: string; args: string[] }
  | { ok: false; code: "batch-file" | "npm-missing"; message: string };

export interface ProgramContext {
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
  execPath: string;
  isFile(file: string): boolean;
  path?: typeof path.win32;
}

export function realProgramContext(): ProgramContext {
  return {
    platform: process.platform,
    env: process.env,
    execPath: process.execPath,
    isFile: (p) => fs.statSync(p, { throwIfNoEntry: false })?.isFile() === true,
  };
}

const shortName = (name: string): string =>
  [...name]
    .filter((ch) => ch.charCodeAt(0) >= 32)
    .slice(0, 200)
    .join("");

export function resolveProgram(command: string[], ctx: ProgramContext): ProgramResult {
  const [name = "", ...rest] = command;
  if (ctx.platform !== "win32") return { ok: true, file: name, args: rest };
  const p = ctx.path ?? path.win32;
  const lower = name.toLowerCase();
  const base = lower.endsWith(".cmd") ? lower.slice(0, -4) : lower;
  if (base === "npm" || base === "npx") {
    const cliName = `${base}-cli.js`;
    const cliIn = (dir: string) => p.join(dir, "node_modules", "npm", "bin", cliName);
    const pathKey = Object.keys(ctx.env).find((k) => k.toLowerCase() === "path");
    const entries = (pathKey === undefined ? "" : (ctx.env[pathKey] ?? ""))
      .split(";")
      .map((e) => e.trim().replace(/^"(.*)"$/, "$1"))
      .filter((e) => e !== "" && p.isAbsolute(e));
    for (const dir of entries) {
      if (ctx.isFile(p.join(dir, "npm.cmd")) && ctx.isFile(cliIn(dir))) {
        const nodeExe = p.join(dir, "node.exe");
        return { ok: true, file: ctx.isFile(nodeExe) ? nodeExe : "node", args: [cliIn(dir), ...rest] };
      }
    }
    const own = p.dirname(ctx.execPath);
    if (ctx.isFile(cliIn(own))) return { ok: true, file: ctx.execPath, args: [cliIn(own), ...rest] };
    return { ok: false, code: "npm-missing", message: "npm was not found on this PC." };
  }
  if (lower.endsWith(".cmd") || lower.endsWith(".bat")) {
    return {
      ok: false,
      code: "batch-file",
      message: `"${shortName(name)}" is a batch file, which needs a shell; Headquarters starts programs without a shell. Write the command with npm, npx or node.`,
    };
  }
  return { ok: true, file: name, args: rest };
}
