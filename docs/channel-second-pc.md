# Set up a second PC

Issue #120. This adds another PC to the phone channel, so the app "Headquarters mobile" shows both.
Each PC has its own relay, its own keys, its own messages and its own id. Nothing is copied or mirrored
between PCs.

Names in `<...>` are placeholders: `<repository-address>` (the address of this repository on GitHub),
`<repository>` (the folder it is cloned into), `<claude-folder>` (the Claude configuration folder of one
account, normally `.claude` in your user folder), `<home>` (your user folder), `<port>` (default 8787).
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
   How to check: it shows "task registered: yes" and "relay running: yes".
9. Let the phone reach it through Tailscale: `tailscale serve --bg --https=443 http://127.0.0.1:<port>`
   (details and the settings in the Tailscale admin console: [channel-tailscale.md](channel-tailscale.md)).
   How to check: `tailscale serve status` shows an `https://` address that points to `http://127.0.0.1:<port>`.
10. Check that nothing is open to the internet: `node tools/channel/check-tailscale.ts`
    How to check: it prints `serve on, funnel off`.

## The phone

11. In the app, tap "PCs", then "Add PC". Enter a name, this PC's `https://` address from step 9, and the
    read key and write code from step 6.
    How to check: the list shows this PC and the first PC as "connected".

## Optional: a label for this PC

12. Open the machine file: `notepad $HOME\.headquarters\channel\machine.json`
    Write a name between the quotes after `"label":`, at most 40 characters, and save. Do not change the id.
    How to check: the file still has the same `"id"` and your text after `"label":`.
13. Restart the relay, part one: `node tools/channel/autostart.ts uninstall`
    How to check: it says "Relay stopped."
14. Restart the relay, part two: `node tools/channel/autostart.ts install`
    How to check: `node tools/channel/autostart.ts status` shows two "yes". If the relay does not run, the
    file `<home>/.headquarters/channel/relay.log` says what to correct in the machine file.

## Listening from Claude Code

15. Install the `/listen` skill for one account (this copies the folder `tools/channel/skill/listen/`):
    `robocopy tools\channel\skill\listen <claude-folder>\skills\listen`
    Repeat it for each account that should listen, with that account's folder.
    How to check: `Test-Path <claude-folder>\skills\listen\SKILL.md` prints `True`.
16. Start Claude Code with that account in `<repository>` and type `/listen`. Tell it the account (C, P or L)
    if it asks.
    How to check: it reports "Listening as ..." with the project and the account.
17. Send a test message: open a second PowerShell window in `<repository>` and run
    `node tools/channel/relay.ts inbox "test"`
    How to check: the session says that a machine message arrived and shows "test". It does not act on it,
    because it did not come from the phone. Writing to this PC from the phone comes with a later app update.

The copy of the skill does not update itself. **After an update of this repository that changes the skill (this
one, #120, does), repeat step 15 on every PC, the first one too.** After an update of the relay, also restart
it on that PC (steps 13 and 14).

## Check list

- The app shows both PCs as "connected" at the same time.
- With the second PC switched off, the app shows it as "offline" and the first PC stays "connected".
- If both entries turn out to be the same PC (the machine file was copied): on the second PC delete the file
  with `Remove-Item $HOME\.headquarters\channel\machine.json`, then restart the relay (steps 13 and 14).
  How to check: the file exists again and its `"id"` differs from the one on the first PC.
