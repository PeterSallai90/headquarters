// #46, ADR 0009: which items of a project may be opened in the PC's default app. One list, used by the server
// (the decision) and the UI (whether a button is shown). Extending the list takes an issue.

/** Lower-case extensions: images, text, pdf, audio, video. Folders are allowed separately. */
export const OPEN_EXTENSIONS: ReadonlySet<string> = new Set(
  "png jpg jpeg gif webp svg bmp txt md json ink po pot csv log pdf mp3 wav ogg flac mp4 webm mkv".split(" "),
);

/** Longest relative path (in characters) the open route looks at. */
export const MAX_OPEN_PATH = 4096;

const EXTENSION = /^[A-Za-z0-9]{1,10}$/;

/**
 * The lower-cased last extension of the name, or null. The extension must be 1 to 10 ASCII letters or digits
 * before lower-casing, so no extension, a trailing dot or space, "a.png:x" and Unicode look-alikes give null.
 */
export function lastExtension(name: string): string | null {
  const dot = name.lastIndexOf(".");
  if (dot < 0) return null;
  const ext = name.slice(dot + 1);
  return EXTENSION.test(ext) ? ext.toLowerCase() : null;
}

/** True when the last extension of the name is on the list (see lastExtension for the shape rule). */
export function openableName(name: string): boolean {
  const ext = lastExtension(name);
  return ext !== null && OPEN_EXTENSIONS.has(ext);
}

/** A shell namespace folder such as "x.{GUID}": Explorer would open something else than a folder. */
export function isNamespaceFolderName(name: string): boolean {
  return /\.\{[^{}]*\}$/.test(name);
}
