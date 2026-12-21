import { useState } from "react";
import type { AutoBackupAnswer, SaveAutoBackupAnswer, SaveAutoBackupRequest } from "../shared/api.ts";
import { AUTO_FREQUENCIES, AUTO_KEEP_MAX, AUTO_KEEP_MIN } from "../shared/backup-rules.ts";
import FolderPick from "./FolderPick.tsx";

/** The "Automatic backup" section of Settings (#68). The folder pickers only fill the field; Save sends everything. */
export default function AutoBackupSettings({
  auto,
  folderDialog,
  onSaved,
}: {
  auto: AutoBackupAnswer;
  folderDialog: boolean;
  onSaved: (saved: AutoBackupAnswer) => void;
}) {
  const [enabled, setEnabled] = useState(auto.enabled);
  const [frequency, setFrequency] = useState<string>(auto.frequency);
  const [folder, setFolder] = useState(auto.folder ?? "");
  const [keepText, setKeepText] = useState(String(auto.keep));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [dialogOpen, setDialogOpen] = useState(false);

  const keepNumber = keepText.trim() === "" ? Number.NaN : Number(keepText);
  const lowered = Number.isInteger(keepNumber) && keepNumber >= AUTO_KEEP_MIN && keepNumber < auto.keep;

  async function save() {
    setSaving(true);
    setError(null);
    setSaved(false);
    const body = {
      enabled,
      frequency,
      folder: folder.trim() === "" ? null : folder.trim(),
      // An empty field is sent as null, so the server words the refusal.
      keep: keepText.trim() === "" ? null : Number(keepText),
    } as SaveAutoBackupRequest;
    try {
      const res = await fetch("/api/settings/auto-backup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const answer = (await res.json()) as SaveAutoBackupAnswer;
      if (answer.ok) {
        setSaved(true);
        setEnabled(answer.autoBackup.enabled);
        setFrequency(answer.autoBackup.frequency);
        setFolder(answer.autoBackup.folder ?? "");
        setKeepText(String(answer.autoBackup.keep));
        onSaved({ ...answer.autoBackup, warnings: answer.warnings });
      } else {
        setError(answer.message);
      }
    } catch {
      setError("The automatic backup settings could not be saved. Check that Headquarters is still running.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <section>
      <h3>Automatic backup</h3>
      <p>
        <label>
          <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} /> Back up
          automatically
        </label>
      </p>
      <p>
        <label>
          How often{" "}
          <select value={frequency} onChange={(e) => setFrequency(e.target.value)}>
            {AUTO_FREQUENCIES.map((f) => (
              <option key={f.value} value={f.value}>
                {f.label}
              </option>
            ))}
          </select>
        </label>
      </p>
      <p>
        <label>
          Versions to keep per project{" "}
          <input
            type="number"
            min={AUTO_KEEP_MIN}
            max={AUTO_KEEP_MAX}
            value={keepText}
            onChange={(e) => setKeepText(e.target.value)}
          />
        </label>
      </p>
      {lowered && (
        <p>
          The next automatic backup deletes the oldest automatic backups beyond {keepNumber} for each project, without
          asking.
        </p>
      )}
      {auto.folder !== null ? (
        <p>
          Folder: <strong>{auto.folder}</strong>
        </p>
      ) : (
        <p>Folder: none chosen</p>
      )}
      {auto.problem && <p>{auto.problem}</p>}
      {auto.warnings.map((w, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: a static list of text lines
        <p key={i}>{w}</p>
      ))}
      <p>
        Do not use a folder that others can read or that syncs to the internet: backups can contain secrets such as .env
        files, read keys, write codes and signing keys. Choose a private folder.
      </p>
      <label>
        Folder path <input type="text" value={folder} onChange={(e) => setFolder(e.target.value)} />
      </label>{" "}
      <FolderPick
        folderDialog={folderDialog}
        busy={saving}
        onStart={() => {
          setError(null);
          setSaved(false);
        }}
        onPick={(picked) => {
          setFolder(picked);
          return true;
        }}
        onError={setError}
        onDialogChange={setDialogOpen}
      />
      <p>Automatic backups run only while Headquarters is running.</p>
      <p>
        <button type="button" disabled={saving || dialogOpen} onClick={save}>
          Save
        </button>
      </p>
      {saved && <p>Saved</p>}
      {error && <p>{error}</p>}
    </section>
  );
}
