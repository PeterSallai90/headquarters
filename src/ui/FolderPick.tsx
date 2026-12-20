import { useState } from "react";
import type { FolderDialogAnswer } from "../shared/api.ts";
import FolderBrowser from "./FolderBrowser.tsx";

/**
 * The folder-picking buttons both backup folder sections share (#71, #73): "Choose folder" opens the folder browser,
 * "Browse..." the Windows folder window (only where the server offers it). A picked folder goes to `onPick`, which
 * answers true when the choice was taken (the browser then closes).
 */
export default function FolderPick({
  folderDialog,
  busy,
  onStart,
  onPick,
  onError,
  onDialogChange,
  target = "a folder",
}: {
  folderDialog: boolean;
  busy: boolean;
  /** Called when the owner starts picking, to clear an old message. */
  onStart: () => void;
  onPick: (folder: string, via: "browser" | "dialog") => Promise<boolean> | boolean;
  onError: (message: string) => void;
  /** Tells the section that the Windows folder window is open (its other buttons wait). */
  onDialogChange?: (open: boolean) => void;
  /** What is being picked, for the Browse button name. */
  target?: string;
}) {
  const [browsing, setBrowsing] = useState(false);
  const [dialogOpen, setDialogOpen] = useState(false);

  const setDialog = (open: boolean) => {
    setDialogOpen(open);
    onDialogChange?.(open);
  };

  async function browse() {
    onStart();
    setDialog(true);
    try {
      const res = await fetch("/api/settings/folder-dialog", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      const answer = (await res.json()) as FolderDialogAnswer;
      if (!answer.ok) onError(answer.message);
      else if (answer.folder !== null) await onPick(answer.folder, "dialog");
    } catch {
      onError("The folder window could not be opened. Check that Headquarters is still running.");
    } finally {
      setDialog(false);
    }
  }

  async function use(folder: string) {
    if (await onPick(folder, "browser")) setBrowsing(false);
  }

  return (
    <>
      <button type="button" disabled={busy || dialogOpen} onClick={() => setBrowsing(true)}>
        Choose folder
      </button>
      {folderDialog && (
        <>
          {" "}
          <button type="button" aria-label={`Browse... for ${target}`} disabled={busy || dialogOpen} onClick={browse}>
            Browse...
          </button>
        </>
      )}
      {dialogOpen && <p>A folder window opened on this PC. It may be behind your browser.</p>}
      {browsing && <FolderBrowser onUse={use} onClose={() => setBrowsing(false)} busy={busy} />}
    </>
  );
}
