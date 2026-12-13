// #92, ADR 0010: checks one file of a project and hands its real path to the owner's editor. No HTTP in here.
// Reads only what checkProjectItem reads (realpath, lstat); the file content is never read, nothing is written.

import type { EditorLauncher } from "./editor-launcher.ts";
import { checkEditorProgram, type EditorContext } from "./editor-program.ts";
import { checkProjectItem, err, type OpenOutcome } from "./open-item.ts";
import type { Registry } from "./registry.ts";
import type { SettingsStore } from "./settings.ts";

const NOT_A_FILE = err(400, "not-a-file", "Only files can be opened in the editor.");
const NO_EDITOR = err(409, "no-editor", "No editor is set. Choose one in Settings.");
const EDITOR_FAILED = err(409, "editor-failed", "The editor could not be started. Check it in Settings.");
const FAILED = err(500, "failed", "The item could not be opened.");

export async function openInEditor(
  registry: Registry,
  settings: SettingsStore,
  editorContext: () => Promise<EditorContext>,
  launcher: EditorLauncher,
  projectId: string,
  rel: string,
): Promise<OpenOutcome> {
  const checked = await checkProjectItem(registry, projectId, rel);
  if ("kind" in checked) return checked;
  const { last, real, stat } = checked;
  if (!stat.isFile()) return NOT_A_FILE;

  const editor = (await settings.read()).editor;
  if (editor === null) return NO_EDITOR;
  const program = await checkEditorProgram(editor, await editorContext());
  if (!program.ok) return EDITOR_FAILED;
  if (!launcher.supported) return { kind: "not-supported" };

  let outcome: Awaited<ReturnType<EditorLauncher["start"]>>;
  try {
    outcome = await launcher.start(program.real, real);
  } catch {
    return FAILED;
  }
  console.log(`Open in editor: ${outcome.kind}`);
  switch (outcome.kind) {
    case "started":
      return { kind: "opened", name: last };
    case "busy":
      return err(409, "busy", "Still opening the last file. Try again in a moment.");
    default:
      return EDITOR_FAILED;
  }
}
