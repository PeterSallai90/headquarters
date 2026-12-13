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

type Fn = (buf: Buffer) => number;
const wide = (s: string): Buffer => Buffer.from(`${s}\0`, "utf16le");

/** Windows only. null when node:ffi cannot be loaded (the browser then lists everything). */
export async function loadHiddenCheck(platform: NodeJS.Platform = process.platform): Promise<HiddenCheck | null> {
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
    return (absPath: string): boolean => {
      try {
        // Network and optical drives are not asked: the calls are synchronous and a slow share would stall the server.
        const root = path.win32.parse(absPath).root;
        if (!LOCAL_DRIVE_TYPES.has(driveType(wide(root)))) return false;
        return isHiddenSystemAttr(attributes(wide(path.win32.toNamespacedPath(absPath))));
      } catch {
        return false;
      }
    };
  } catch {
    console.warn("Hidden system folders cannot be detected; they are listed.");
    return null;
  }
}
