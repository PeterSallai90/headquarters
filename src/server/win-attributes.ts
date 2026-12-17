// Windows file attributes for the folder browser (#73). The only file that imports node:ffi (experimental in
// Node 26). Two read-only kernel32 calls with fixed signatures; nothing is kept, no callbacks.
import path from "node:path";

export type HiddenCheck = (absPath: string) => boolean;

const HIDDEN = 0x2;
const SYSTEM = 0x4;
const INVALID = 0xffffffff;
const LOCAL_DRIVE_TYPES = new Set([2, 3, 6]); // removable, fixed, RAM disk

/** Both Hidden and System, as Explorer's "protected operating system files". */
export const isHiddenSystemAttr = (a: number): boolean =>
  a !== INVALID && (a & (HIDDEN | SYSTEM)) === (HIDDEN | SYSTEM);

/** Either Hidden or System: the project scan does not enter such folders (ADR 0013 rule 2). */
export const isHiddenOrSystemAttr = (a: number): boolean => a !== INVALID && (a & (HIDDEN | SYSTEM)) !== 0;

type Fn = (buf: Buffer) => number;
const wide = (s: string): Buffer => Buffer.from(`${s}\0`, "utf16le");

/**
 * Windows only. null when node:ffi cannot be loaded (the browser then lists everything).
 * mode "both" (the folder browser): Hidden and System. mode "any" (the project scan): Hidden or System.
 */
export async function loadHiddenCheck(
  platform: NodeJS.Platform = process.platform,
  mode: "both" | "any" = "both",
): Promise<HiddenCheck | null> {
  if (platform !== "win32") return null;
  try {
    const specifier = "node:ffi";
    const ffi = (await import(specifier)) as {
      dlopen: (lib: string, defs: Record<string, unknown>) => { functions: Record<string, Fn> };
    };
    const { functions } = ffi.dlopen("kernel32.dll", {
      GetFileAttributesW: { arguments: ["buffer"], return: "uint32" },
      GetDriveTypeW: { arguments: ["buffer"], return: "uint32" },
    });
    const attributes = functions.GetFileAttributesW as Fn;
    const driveType = functions.GetDriveTypeW as Fn;
    // The drive type is asked once per root and kept for 2 seconds (one listing), not once per entry.
    const local = new Map<string, { local: boolean; at: number }>();
    const isLocal = (root: string): boolean => {
      const known = local.get(root);
      if (known && Date.now() - known.at < 2000) return known.local;
      const value = LOCAL_DRIVE_TYPES.has(driveType(wide(root)));
      local.set(root, { local: value, at: Date.now() });
      return value;
    };
    return (absPath: string): boolean => {
      try {
        // Network and optical drives are not asked: the calls are synchronous and a slow share would stall the server.
        if (!isLocal(path.win32.parse(absPath).root)) return false;
        const attr = attributes(wide(path.win32.toNamespacedPath(absPath)));
        return mode === "any" ? isHiddenOrSystemAttr(attr) : isHiddenSystemAttr(attr);
      } catch {
        return false;
      }
    };
  } catch {
    console.warn("Hidden system folders cannot be detected; they are listed.");
    return null;
  }
}
