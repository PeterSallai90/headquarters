import { useEffect, useState } from "react";
import type { AutoBackupAnswer, SaveFolderAnswer, SettingsAnswer } from "../shared/api.ts";
import { SETTINGS_FILE_NOTICE } from "../shared/backup-rules.ts";
import AutoBackupSettings from "./AutoBackupSettings.tsx";
import EditorSettings from "./EditorSettings.tsx";
import FolderPick from "./FolderPick.tsx";
import ProjectsFolderSettings from "./ProjectsFolderSettings.tsx";

type Load = { state: "loading" } | { state: "failed" } | { state: "done"; settings: SettingsAnswer };

export default function Settings() {
  const [load, setLoad] = useState<Load>({ state: "loading" });
  const [typed, setTyped] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [dialogOpen, setDialogOpen] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/settings", { signal: controller.signal, cache: "no-store" })
      .then((res) => res.json() as Promise<SettingsAnswer>)
      .then((settings) => setLoad({ state: "done", settings }))
      .catch(() => {
        if (!controller.signal.aborted) setLoad({ state: "failed" });
      });
    return () => controller.abort();
  }, []);

  /** True when the folder was saved. */
  async function save(folder: string): Promise<boolean> {
    setSaving(true);
    setError(null);
    setSaved(false);
    try {
      const res = await fetch("/api/settings/backup-folder", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ folder }),
      });
      const answer = (await res.json()) as SaveFolderAnswer;
      if (answer.ok) {
        setSaved(true);
        setTyped("");
        setLoad((prev) =>
          prev.state === "done"
            ? {
                state: "done",
                settings: {
                  ...prev.settings,
                  backupFolder: answer.backupFolder,
                  warnings: answer.warnings,
                  problem: null,
                  notice: null,
                },
              }
            : prev,
        );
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

  const autoSaved = (autoBackup: AutoBackupAnswer) =>
    setLoad((prev) => (prev.state === "done" ? { state: "done", settings: { ...prev.settings, autoBackup } } : prev));

  if (load.state === "failed") return <div>Could not load the settings.</div>;
  if (load.state === "loading") return null;
  const { settings } = load;
  // The one notice field covers both sections; "Backup folder:" stays bare only when the manual part is the cause.
  const manualNotice = settings.notice?.includes(SETTINGS_FILE_NOTICE) ?? false;
  return (
    <section>
      <h2>Settings</h2>
      {settings.backupFolder !== null ? (
        <p>
          Backup folder: <strong>{settings.backupFolder}</strong>
        </p>
      ) : (
        <p>{manualNotice ? "Backup folder:" : "Backup folder: not set"}</p>
      )}
      {settings.notice && <p>{settings.notice}</p>}
      {settings.problem && <p>{settings.problem}</p>}
      {settings.warnings.map((w, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: a static list of text lines
        <p key={i}>{w}</p>
      ))}
      <p>
        Do not use a folder that others can read or that syncs to the internet: backups can contain secrets such as .env
        files, read keys, write codes and signing keys. Choose a private folder.
      </p>
      <label>
        Folder path <input type="text" value={typed} onChange={(e) => setTyped(e.target.value)} />
      </label>{" "}
      <button type="button" disabled={saving || dialogOpen || typed.trim() === ""} onClick={() => save(typed.trim())}>
        Save
      </button>{" "}
      <FolderPick
        folderDialog={settings.folderDialog}
        busy={saving}
        onStart={() => {
          setError(null);
          setSaved(false);
        }}
        onPick={async (folder, via) => {
          if (via === "dialog") setTyped(folder);
          return save(folder);
        }}
        onError={setError}
        onDialogChange={setDialogOpen}
      />
      {saved && <p>Saved</p>}
      {error && <p>{error}</p>}
      {/* An answer without the section (a server of an older version) shows the manual folder only. */}
      {settings.autoBackup && (
        <AutoBackupSettings auto={settings.autoBackup} folderDialog={settings.folderDialog} onSaved={autoSaved} />
      )}
      {/* An answer without the editor field (an older server) shows no editor section. */}
      {settings.editor !== undefined && (
        <EditorSettings
          editor={settings.editor}
          folderDialog={settings.folderDialog}
          onSaved={(editor) => setLoad({ state: "done", settings: { ...settings, editor } })}
        />
      )}
      {/* An answer without the section (an older server) shows no projects folder row. */}
      {settings.projectsFolder !== undefined && (
        <ProjectsFolderSettings folder={settings.projectsFolder} folderDialog={settings.folderDialog} />
      )}
    </section>
  );
}
