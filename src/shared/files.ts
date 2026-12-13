// #45: helpers of the Files page that the server and the page share.
import type { FileTypeWord } from "./api.ts";

export const PAGE_SIZE = 500;

const IMAGE = new Set("png jpg jpeg gif webp svg bmp ico tif tiff avif".split(" "));
const TEXT = new Set(
  (
    "txt md markdown json jsonc ts tsx js jsx mjs cjs css html htm xml yml yaml toml ini cfg conf csv tsv log ink po pot " +
    "gd gdshader tscn tres godot import cs py sh ps1 bat cmd gitignore gitattributes editorconfig"
  ).split(" "),
);

/** A plain word from the extension (the text after the last dot; ".gitignore" has the extension "gitignore"). */
export function fileType(name: string): Exclude<FileTypeWord, "Folder" | "Link"> {
  const dot = name.lastIndexOf(".");
  if (dot < 0 || dot === name.length - 1) return "Other";
  const ext = name.slice(dot + 1).toLowerCase();
  if (IMAGE.has(ext)) return "Image";
  if (TEXT.has(ext)) return "Text";
  return "Other";
}

export function showingText(first: number, last: number, total: number): string {
  return `Showing ${first}-${last} of ${total.toLocaleString("en-US")}`;
}

/** The one address builder of the page; path is omitted at the top, page 1 and hidden off are omitted. */
export function filesHref(id: string, opts: { path: string[]; page: number; hidden: boolean }): string {
  const q = new URLSearchParams();
  if (opts.path.length > 0) q.set("path", opts.path.join("/"));
  if (opts.page > 1) q.set("page", String(opts.page));
  if (opts.hidden) q.set("hidden", "1");
  const s = q.toString();
  return `/projects/${encodeURIComponent(id)}/files${s === "" ? "" : `?${s}`}`;
}
