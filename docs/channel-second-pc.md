# Set up a second PC

Issue #120. This adds another PC to the phone channel, so the app "Headquarters mobile" shows both.
Each PC has its own relay, its own keys, its own messages and its own id. Nothing is copied or mirrored
between PCs.

Names in `<...>` are placeholders: `<repository-address>` (the address of this repository on GitHub),
`<repository>` (the folder it is cloned into), `<claude-folder>` (the Claude configuration folder of one
account, normally `$HOME\.claude`; type it in this full form), `<home>` (your user folder).
Write real names and keys only on your own devices, never in this repository.

**Never copy the channel folder** (`<home>/.headquarters/channel`) from the first PC: it holds that PC's
keys, machine file and messages. If it was copied anyway, delete `machine.json`, `relay-keys.json`,
`autostart.json`, `store.jsonl` and the folder `presence` in it on the second PC, before the first start.

Do all steps on the second PC, in PowerShell.

## Before you start

1. Install Node 26.
   How to check: `node --version` prints a number that starts with `v26`.
2. Install Git.
   How to check: `git --version` prints a version.
3. Install Tailscale and sign in to the same account as the first PC and the phone.
   How to check: `tailscale status` lists this PC and asks for no login.

After installing Node, Git or Tailscale, close PowerShell and open a new window. The old window does not
find the new program.

4. Copy the repository to this PC: `git clone <repository-address> <repository>`
   How to check: the folder `<repository>` contains the folder `tools`.
5. Go into that folder: `cd <repository>`
   How to check: `git status` says "On branch". Run all following commands here.

## The relay

No `npm` step is needed for the relay.

6. Create this PC's own keys: `node tools/channel/relay-server.ts --make-keys`
   How to check: it says "Keys created." and shows a read key and a write code. They are shown only this
   once: keep the window open until step 11 is done.
7. Start the relay, now and at every logon: `node tools/channel/autostart.ts install`
   How to check: the last line says "Task registered, relay started".
8. Look at the status: `node tools/channel/autostart.ts status`
   Wait a few seconds after step 7 first.
   How to check: it shows "task registered: yes" and "relay running: yes".
9. Let the phone reach it through Tailscale:
   `tailscale serve --bg --https=443 http://127.0.0.1:8787`
   Use 8787 unless you changed the relay's port. Details and the settings in the Tailscale admin console:
   [channel-tailscale.md](channel-tailscale.md).
   How to check: `tailscale serve status` shows an `https://` address that points to `http://127.0.0.1:8787`.
10. Check that nothing is open to the internet: `node tools/channel/check-tailscale.ts`
    How to check: it prints `serve on, funnel off`.

## The phone

11. On the phone, with Tailscale on, open the app "Headquarters mobile". Tap "Add PC" below the list of PCs
    and fill in "Name" (your own word for this PC), "Address (https://...)" (the address from step 9, with
    nothing after it), "Read key" and "Write code (optional)" (both from step 6). Tap "Save", then touch the
    fingerprint sensor when asked. More in [phone-app.md](phone-app.md).
    How to check: you are back at the list, and this PC and the first PC show "connected".

## Optional: a label for this PC

12. Open the machine file: `notepad $HOME\.headquarters\channel\machine.json`
    Write a name between the quotes after `"label":`, at most 40 characters, and save. Do not change the id.
    The app shows this label only with a later app update.
    How to check: the file still has the same `"id"` and your text after `"label":`.
13. Restart the relay, part one: `node tools/channel/autostart.ts uninstall`
    How to check: it says "Relay stopped."
14. Restart the relay, part two: `node tools/channel/autostart.ts install`
    How to check: it says "Task registered, relay started". Wait a few seconds, then
    `node tools/channel/autostart.ts status` shows two "yes". If `install` says that the machine file is
    invalid, correct the file as the message says and repeat this step. If something else fails, look at
    `<home>/.headquarters/channel/relay.log`.

## Listening from Claude Code

15. Get the newest version of the repository: `git pull`
    How to check: `git status` says "On branch develop" and "Your branch is up to date".
16. Install the `/listen` skill for one account (this copies the folder `tools/channel/skill/listen/`):
    `robocopy tools\channel\skill\listen <claude-folder>\skills\listen`
    Repeat it for each account that should listen, with that account's folder.
    How to check: this prints `True`, which means the installed file is the same as the one in the repository:
    `(Get-FileHash tools\channel\skill\listen\SKILL.md).Hash -eq (Get-FileHash <claude-folder>\skills\listen\SKILL.md).Hash`
17. Start Claude Code with that account in `<repository>` and type `/listen`. Tell it the account (C, P or L)
    if it asks.
    How to check: it reports "Listening as ..." with the project and the account.
18. Send a test message: open a second PowerShell window in `<repository>` and run
    `node tools/channel/relay.ts inbox "test"`
    How to check: the session says that a machine message arrived and shows "test". It does not act on it,
    because it did not come from the phone. Writing to this PC from the phone comes with a later app update.

The copy of the skill does not update itself. **After an update of this repository that changes the skill (this
one, #120, does), repeat steps 15 and 16 on every PC, the first one too.** After an update of the relay, also
restart it on that PC (steps 13 and 14).

## Check list

- In the app, tap "Check connection": both PCs show "connected" at the same time.
- Switch the second PC off and tap "Check connection" again: it shows "offline" and the first PC stays
  "connected".
- If the machine file was copied from the first PC (the app cannot show this yet): on the second PC delete it
  with `Remove-Item $HOME\.headquarters\channel\machine.json`, then restart the relay (steps 13 and 14).
  How to check: the file exists again and its `"id"` differs from the one on the first PC (show it on each PC
  with `Get-Content $HOME\.headquarters\channel\machine.json`).
