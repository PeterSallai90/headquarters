import { useState } from "react";
import type { EditorDialogAnswer, SaveEditorAnswer } from "../shared/api.ts";

/** The editor program section of the Settings page (#92, ADR 0010). The path is shown here and nowhere else. */
export default function EditorSettings({
  editor,
  folderDialog,
  onSaved,
}: {
  editor: string | null;
  folderDialog: boolean;
  onSaved: (editor: string) => void;
}) {
  const [typed, setTyped] = useState("");
  const [saving, setSaving] = useState(false);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  async function save(path: string) {
    setSaving(true);
    setError(null);
    setSaved(false);
    try {
      const res = await fetch("/api/settings/editor", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path }),
      });
      const answer = (await res.json()) as SaveEditorAnswer;
      if (answer.ok) {
        setSaved(true);
        setTyped("");
        onSaved(answer.editor);
      } else setError(answer.message);
    } catch {
      setError("The editor could not be saved. Check that Headquarters is still running.");
    } finally {
      setSaving(false);
    }
  }

  async function browse() {
    setError(null);
    setSaved(false);
    setDialogOpen(true);
    try {
      const res = await fetch("/api/settings/editor-dialog", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      const answer = (await res.json()) as EditorDialogAnswer;
      if (!answer.ok) setError(answer.message);
      else if (answer.path !== null) {
        setTyped(answer.path);
        await save(answer.path);
      }
    } catch {
      setError("The file window could not be opened. Check that Headquarters is still running.");
    } finally {
      setDialogOpen(false);
    }
  }

  return (
    <div>
      <h3>Editor</h3>
      <p>{editor !== null ? `Editor: ${editor}` : "Editor: not set"}</p>
      <p>The program that "Open in editor" starts on the Files page. Choose a text editor, for example Notepad.</p>
      <label>
        Program path <input type="text" value={typed} onChange={(e) => setTyped(e.target.value)} />
      </label>{" "}
      <button type="button" disabled={saving || dialogOpen || typed.trim() === ""} onClick={() => save(typed.trim())}>
        Save editor
      </button>
      {folderDialog && (
        <>
          {" "}
          <button type="button" disabled={saving || dialogOpen} onClick={browse}>
            Browse...
          </button>
        </>
      )}
      {dialogOpen && <p>A file window opened on this PC. It may be behind your browser.</p>}
      {saved && <p>Editor saved</p>}
      {error && <p>{error}</p>}
    </div>
  );
}
