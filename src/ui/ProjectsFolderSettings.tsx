import { useState } from "react";
import type { ProjectsFolderAnswer, SaveProjectsFolderAnswer } from "../shared/api.ts";
import FolderPick from "./FolderPick.tsx";
import ScanPanel from "./ScanPanel.tsx";

/** The "Projects folder" row of Settings (#100, ADR 0007 rule 27, D21). The path is shown here and nowhere else. */
export default function ProjectsFolderSettings({
  folder: initial,
  folderDialog,
}: {
  folder: ProjectsFolderAnswer;
  folderDialog: boolean;
}) {
  const [folder, setFolder] = useState(initial);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  /** True when the folder was saved. */
  async function save(path: string | null): Promise<boolean> {
    setSaving(true);
    setError(null);
    try {
      const res = await fetch("/api/settings/projects-folder", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path }),
      });
      const answer = (await res.json()) as SaveProjectsFolderAnswer;
      if (answer.ok) {
        setFolder(answer.projectsFolder);
        return true;
      }
      setError(answer.message);
    } catch {
      setError("The folder could not be saved. Check that Headquarters is still running.");
    } finally {
      setSaving(false);
    }
    return false;
  }

  return (
    <div>
      <h3>Projects folder</h3>
      <p>
        <strong>{folder.path}</strong> {folder.isDefault && <span>(default)</span>}{" "}
        {!folder.found && <span>not found</span>}
      </p>
      <FolderPick
        folderDialog={folderDialog}
        busy={saving}
        target="the projects folder"
        onStart={() => setError(null)}
        onPick={(picked) => save(picked)}
        onError={setError}
      />
      {!folder.isDefault && (
        <>
          {" "}
          <button type="button" disabled={saving} onClick={() => save(null)}>
            Use default folder
          </button>
        </>
      )}
      {error && <p>{error}</p>}
      <ScanPanel />
    </div>
  );
}
