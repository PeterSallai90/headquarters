import { useEffect, useState } from "react";
import type { FolderDialogAnswer, SaveFolderAnswer, SettingsAnswer } from "../shared/api.ts";
import FolderBrowser from "./FolderBrowser.tsx";

type Load = { state: "loading" } | { state: "failed" } | { state: "done"; settings: SettingsAnswer };

export default function Settings() {
  const [load, setLoad] = useState<Load>({ state: "loading" });
  const [typed, setTyped] = useState("");
  const [browsing, setBrowsing] = useState(false);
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

  async function save(folder: string) {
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
        setBrowsing(false);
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
      } else {
        setError(answer.message);
      }
    } catch {
      setError("The folder could not be saved. Check that Headquarters is still running.");
    } finally {
      setSaving(false);
    }
  }

  async function browse() {
    setError(null);
    setSaved(false);
    setDialogOpen(true);
    try {
      const res = await fetch("/api/settings/folder-dialog", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      const answer = (await res.json()) as FolderDialogAnswer;
      if (!answer.ok) setError(answer.message);
      else if (answer.folder !== null) {
        setTyped(answer.folder);
        await save(answer.folder);
      }
    } catch {
      setError("The folder window could not be opened. Check that Headquarters is still running.");
    } finally {
      setDialogOpen(false);
    }
  }

  if (load.state === "failed") return <div>Could not load the settings.</div>;
  if (load.state === "loading") return null;
  const { settings } = load;
  return (
    <section>
      <h2>Settings</h2>
      {settings.backupFolder !== null ? (
        <p>
          Backup folder: <strong>{settings.backupFolder}</strong>
        </p>
      ) : (
        <p>{settings.notice ? "Backup folder:" : "Backup folder: not set"}</p>
      )}
      {settings.notice && <p>{settings.notice}</p>}
      {settings.problem && <p>{settings.problem}</p>}
      {settings.warnings.map((w, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: a static list of text lines
        <p key={i}>{w}</p>
      ))}
      <p>
        Do not use a folder that others can read or that syncs to the internet: backups can contain secrets such as .env
        files. Choose a private folder.
      </p>
      <label>
        Folder path <input type="text" value={typed} onChange={(e) => setTyped(e.target.value)} />
      </label>{" "}
      <button type="button" disabled={saving || dialogOpen || typed.trim() === ""} onClick={() => save(typed.trim())}>
        Save
      </button>{" "}
      <button type="button" disabled={saving || dialogOpen} onClick={() => setBrowsing(true)}>
        Choose folder
      </button>
      {settings.folderDialog && (
        <>
          {" "}
          <button type="button" disabled={saving || dialogOpen} onClick={browse}>
            Browse...
          </button>
        </>
      )}
      {dialogOpen && <p>A folder window opened on this PC. It may be behind your browser.</p>}
      {saved && <p>Saved</p>}
      {error && <p>{error}</p>}
      {browsing && <FolderBrowser onUse={save} onClose={() => setBrowsing(false)} busy={saving} />}
    </section>
  );
}
