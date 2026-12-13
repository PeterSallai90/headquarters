// The native Windows file windows (#73, ADR 0007 rule 6; #92, ADR 0010 rule 9): a folder window and a program window.
// One of the places that start a process: one fixed PowerShell script per mode, a fixed argument array, no request data
// on the command line.
import { type ChildProcess, execFile } from "node:child_process";
import path from "node:path";

export type DialogMode = "folder" | "program";
export type DialogOutcome =
  | { kind: "chosen"; path: string } // still untrusted text
  | { kind: "cancelled" }
  | { kind: "busy" }
  | { kind: "timeout" }
  | { kind: "failed" };

export interface FolderDialog {
  supported: boolean;
  open(mode?: DialogMode): Promise<DialogOutcome>;
  close(): void;
}

export const DIALOG_TIMEOUT_MS = 300_000;
const MAX_STDOUT_BYTES = 64 * 1024;
const MAX_BASE64 = 8192;

// Explorer-style folder picker (IFileOpenDialog with FOS_PICKFOLDERS); the old tree dialog of WinForms is not used.
// The output is one ASCII line: HQ-DIALOG OK <base64 of the UTF-8 path>, HQ-DIALOG CANCEL or HQ-DIALOG ERROR.
const CSHARP = `
using System;
using System.Runtime.InteropServices;
public static class HqPicker {
  [ComImport, Guid("DC1C5A9C-E88A-4DDE-A5A1-60F82A20AEF7")] class FileOpenDialogCom {}
  [ComImport, Guid("43826D1E-E718-42EE-BC55-A1E261C37BFE"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IShellItem {
    void BindToHandler(IntPtr pbc, ref Guid bhid, ref Guid riid, out IntPtr ppv);
    void GetParent(out IShellItem ppsi);
    void GetDisplayName(uint sigdnName, out IntPtr ppszName);
    void GetAttributes(uint sfgaoMask, out uint psfgaoAttribs);
    void Compare(IShellItem psi, uint hint, out int piOrder);
  }
  [ComImport, Guid("D57C7288-D4AD-4768-BE02-9D969532D960"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IFileOpenDialog {
    [PreserveSig] int Show(IntPtr hwndOwner);
    void SetFileTypes(uint cFileTypes, IntPtr rgFilterSpec);
    void SetFileTypeIndex(uint iFileType);
    void GetFileTypeIndex(out uint piFileType);
    void Advise(IntPtr pfde, out uint pdwCookie);
    void Unadvise(uint dwCookie);
    void SetOptions(uint fos);
    void GetOptions(out uint pfos);
    void SetDefaultFolder(IShellItem psi);
    void SetFolder(IShellItem psi);
    void GetFolder(out IShellItem ppsi);
    void GetCurrentSelection(out IShellItem ppsi);
    void SetFileName([MarshalAs(UnmanagedType.LPWStr)] string pszName);
    void GetFileName([MarshalAs(UnmanagedType.LPWStr)] out string pszName);
    void SetTitle([MarshalAs(UnmanagedType.LPWStr)] string pszTitle);
    void SetOkButtonLabel([MarshalAs(UnmanagedType.LPWStr)] string pszText);
    void SetFileNameLabel([MarshalAs(UnmanagedType.LPWStr)] string pszLabel);
    void GetResult(out IShellItem ppsi);
    void AddPlace(IShellItem psi, uint fdap);
    void SetDefaultExtension([MarshalAs(UnmanagedType.LPWStr)] string pszDefaultExtension);
    void Close(int hr);
    void SetClientGuid(ref Guid guid);
    void ClearClientData();
    void SetFilter(IntPtr pFilter);
    void GetResults(out IntPtr ppenum);
    void GetSelectedItems(out IntPtr ppsai);
  }
  [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr value);
  public static void TryDpi() { try { SetProcessDpiAwarenessContext(new IntPtr(-4)); } catch (Exception) { } }
  // The folder, or null when the owner cancelled. Anything else throws.
  // program: a program file (*.exe) instead of a folder.
  public static string Pick(IntPtr owner, string title, bool program) {
    IFileOpenDialog dlg = (IFileOpenDialog)new FileOpenDialogCom();
    uint options;
    dlg.GetOptions(out options);
    IntPtr spec = IntPtr.Zero;
    if (program) {
      // FOS_FORCEFILESYSTEM | FOS_PATHMUSTEXIST | FOS_FILEMUSTEXIST | FOS_NOCHANGEDIR
      dlg.SetOptions(options | 0x40 | 0x800 | 0x1000 | 0x8);
      // One COMDLG_FILTERSPEC: two pointers to wide strings.
      spec = Marshal.AllocCoTaskMem(2 * IntPtr.Size);
      Marshal.WriteIntPtr(spec, 0, Marshal.StringToCoTaskMemUni("Programs (*.exe)"));
      Marshal.WriteIntPtr(spec, IntPtr.Size, Marshal.StringToCoTaskMemUni("*.exe"));
      dlg.SetFileTypes(1, spec);
      dlg.SetFileTypeIndex(1);
    } else {
      // FOS_PICKFOLDERS | FOS_FORCEFILESYSTEM | FOS_PATHMUSTEXIST | FOS_NOCHANGEDIR
      dlg.SetOptions(options | 0x20 | 0x40 | 0x800 | 0x8);
    }
    dlg.SetTitle(title);
    int hr = dlg.Show(owner);
    if (hr == unchecked((int)0x800704C7)) return null;
    if (hr != 0) Marshal.ThrowExceptionForHR(hr);
    IShellItem item;
    dlg.GetResult(out item);
    IntPtr ptr;
    item.GetDisplayName(0x80058000, out ptr);
    try { return Marshal.PtrToStringUni(ptr); } finally { Marshal.FreeCoTaskMem(ptr); }
  }
}
`;

const script = (title: string, program: boolean) =>
  `$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
try {
  Add-Type -AssemblyName System.Windows.Forms
  Add-Type -TypeDefinition @'${CSHARP}'@
  [HqPicker]::TryDpi()
  $title = '${title}'
  $form = New-Object System.Windows.Forms.Form
  $form.Text = $title
  $form.TopMost = $true
  $form.ShowInTaskbar = $true
  $form.Opacity = 0
  $form.StartPosition = 'Manual'
  $form.Location = New-Object System.Drawing.Point(-32000, -32000)
  $form.Size = New-Object System.Drawing.Size(1, 1)
  $form.Show()
  try { $picked = [HqPicker]::Pick($form.Handle, $title, ${program ? "$true" : "$false"}) } finally { $form.Close() }
  if ($null -eq $picked) { 'HQ-DIALOG CANCEL' }
  else { 'HQ-DIALOG OK ' + [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($picked)) }
} catch {
  'HQ-DIALOG ERROR'
  exit 1
}
`.replace(/\r?\n/g, "\r\n");

export const POWERSHELL_PATH = path.win32.join(
  process.env.SystemRoot ?? "C:\\Windows",
  "System32",
  "WindowsPowerShell",
  "v1.0",
  "powershell.exe",
);
const SCRIPT = script("Headquarters: choose the backup folder", false);
const PROGRAM_SCRIPT = script("Headquarters: choose the editor program", true);
const argsFor = (text: string): readonly string[] =>
  Object.freeze([
    "-NoLogo",
    "-NoProfile",
    "-NonInteractive",
    "-Sta",
    "-EncodedCommand",
    Buffer.from(text, "utf16le").toString("base64"),
  ]);
export const DIALOG_ARGS: readonly string[] = argsFor(SCRIPT);
export const PROGRAM_DIALOG_ARGS: readonly string[] = argsFor(PROGRAM_SCRIPT);
export const DIALOG_SCRIPT = SCRIPT;

/** Reads the one marker line the script writes. Anything unexpected is failed. */
export function parseDialogOutput(stdout: string, exitCode: number): DialogOutcome {
  const lines = stdout
    .split(/\r?\n/)
    .map((l) => l.trimEnd())
    .filter((l) => l.startsWith("HQ-DIALOG"));
  if (lines.length !== 1 || exitCode !== 0) return { kind: "failed" };
  const line = lines[0] as string;
  if (line === "HQ-DIALOG CANCEL") return { kind: "cancelled" };
  const m = /^HQ-DIALOG OK ([A-Za-z0-9+/]+={0,2})$/.exec(line);
  const b64 = m?.[1];
  if (!b64 || b64.length > MAX_BASE64) return { kind: "failed" };
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.from(b64, "base64"));
    return text === "" ? { kind: "failed" } : { kind: "chosen", path: text };
  } catch {
    return { kind: "failed" };
  }
}

export function createFolderDialog(
  opts: {
    platform?: NodeJS.Platform;
    command?: string;
    args?: readonly string[];
    programArgs?: readonly string[];
    timeoutMs?: number;
  } = {},
): FolderDialog {
  const supported = (opts.platform ?? process.platform) === "win32";
  const command = opts.command ?? POWERSHELL_PATH;
  const folderArgs = opts.args ?? DIALOG_ARGS;
  const programArgs = opts.programArgs ?? PROGRAM_DIALOG_ARGS;
  const timeoutMs = opts.timeoutMs ?? DIALOG_TIMEOUT_MS;
  let running = false;
  let child: ChildProcess | null = null;
  let closed = false;

  function open(mode: DialogMode = "folder"): Promise<DialogOutcome> {
    const args = mode === "program" ? programArgs : folderArgs;
    if (!supported) return Promise.resolve({ kind: "failed" });
    if (running) return Promise.resolve({ kind: "busy" });
    running = true;
    closed = false;
    return new Promise<DialogOutcome>((resolve) => {
      const done = (o: DialogOutcome) => {
        running = false;
        child = null;
        resolve(o);
      };
      try {
        child = execFile(
          command,
          [...args],
          { shell: false, windowsHide: true, encoding: "utf8", timeout: timeoutMs, maxBuffer: MAX_STDOUT_BYTES },
          (err, stdout) => {
            if (!err) return done(parseDialogOutput(stdout, 0));
            const e = err as NodeJS.ErrnoException & { killed?: boolean };
            if (e.killed && !closed) return done({ kind: "timeout" });
            done({ kind: "failed" });
          },
        );
        child.stdin?.on("error", () => {});
        child.stdin?.end();
      } catch {
        done({ kind: "failed" });
      }
    });
  }

  return {
    supported,
    open,
    close() {
      closed = true;
      child?.kill();
    },
  };
}
