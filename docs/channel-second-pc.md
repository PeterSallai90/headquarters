# Set up a second PC

Issue #120. This adds another PC to the phone channel, so the app "Headquarters mobile" shows both.
Each PC has its own relay, its own keys, its own messages and its own id. Nothing is copied or mirrored
between PCs.

Names in `<...>` are placeholders: `<repository-address>` (the address of this repository on GitHub),
`<repository>` (the folder it is cloned into), `<claude-folder>` (the Claude configuration folder of one
account, normally `$HOME\.claude`; type it in this full form), `<home>` (your user folder), `<owner>` (the
GitHub account that owns the repository and its board), `<your-name>` (the name shown on your commits),
`<noreply-address>` (your GitHub e-mail address ending in `users.noreply.github.com`, shown on GitHub under
Settings, Emails).
Write real names and keys only on your own devices, never in this repository.

**Never copy the channel folder** (`<home>/.headquarters/channel`) from the first PC: it holds that PC's
keys, machine file and messages. If it was copied anyway, delete `machine.json`, `relay-keys.json`,
`autostart.json`, `store.jsonl` and the folder `presence` in it on the second PC, before the first start.

Do all steps on the second PC, in PowerShell.

Which steps you need:

- Only the phone channel, including listening from Claude Code: steps 1 to 19.
- Also team work with Claude Code (issues, commits, pull requests, the board): steps 20 to 22 as well. Skip
  them if you only want the channel.

Python (step 4) is needed wherever Claude Code is run in the repository, and that includes `/listen`.

## Before you start

1. Install Node 26.
   How to check: `node --version` prints a number that starts with `v26`.
2. Install Git.
   How to check: `git --version` prints a version.
3. Install Tailscale and sign in to the same account as the first PC and the phone.
   How to check: `tailscale status` lists this PC and asks for no login.
4. Install Python 3.10 or newer: `winget install --id Python.Python.3.14 -e --source winget`
   The `python.exe` shortcut to the Microsoft Store that Windows ships is not enough: it is not Python and
   does not give you the `py` command. After the installation, quit the Claude app completely and open it
   again, because a running app does not find a newly installed program.
   How to check: in a new PowerShell window, `py --version` prints a version of 3.10 or newer.

Without Python, Claude Code in this repository only shows "A hook gave no usable answer, so it didn't check
this action": the session starts without the orchestrator instructions, and `gh pr create` and `gh pr merge`
run without the review check.

After installing Node, Git, Tailscale or Python, close PowerShell and open a new window. The old window does
not find the new program.

5. Copy the repository to this PC: `git clone <repository-address> <repository>`
   How to check: the folder `<repository>` contains the folder `tools`.
6. Go into that folder: `cd <repository>`
   How to check: `git status` says "On branch". Run all following commands here.

## The relay

No `npm` step is needed for the relay.

7. Create this PC's own keys: `node tools/channel/relay-server.ts --make-keys`
   How to check: it says "Keys created." and shows a read key and a write code. They are shown only this
   once: keep the window open until step 12 is done.
8. Start the relay, now and at every logon: `node tools/channel/autostart.ts install`
   How to check: the last line says "Task registered, relay started".
9. Look at the status: `node tools/channel/autostart.ts status`
   Wait a few seconds after step 8 first.
   How to check: it shows "task registered: yes" and "relay running: yes".
10. Let the phone reach it through Tailscale:
   `tailscale serve --bg --https=443 http://127.0.0.1:8787`
   Use 8787 unless you changed the relay's port. Details and the settings in the Tailscale admin console:
   [channel-tailscale.md](channel-tailscale.md).
   How to check: `tailscale serve status` shows an `https://` address that points to `http://127.0.0.1:8787`.
11. Check that nothing is open to the internet: `node tools/channel/check-tailscale.ts`
    How to check: it prints `serve on, funnel off`.

## The phone

12. On the phone, with Tailscale on, open the app "Headquarters mobile". Tap "Add PC" below the list of PCs
    and fill in "Name" (your own word for this PC), "Address (https://...)" (the address from step 10, with
    nothing after it), "Read key" and "Write code (optional)" (both from step 7). Tap "Save", then touch the
    fingerprint sensor when asked. More in [phone-app.md](phone-app.md).
    How to check: you are back at the list, and this PC and the first PC show "connected".

## Optional: a label for this PC

13. Open the machine file: `notepad $HOME\.headquarters\channel\machine.json`
    Write a name between the quotes after `"label":`, at most 40 characters, and save. Do not change the id.
    The app shows this label only with a later app update.
    How to check: the file still has the same `"id"` and your text after `"label":`.
14. Restart the relay, part one: `node tools/channel/autostart.ts uninstall`
    How to check: it says "Relay stopped."
15. Restart the relay, part two: `node tools/channel/autostart.ts install`
    How to check: it says "Task registered, relay started". Wait a few seconds, then
    `node tools/channel/autostart.ts status` shows two "yes". If `install` says that the machine file is
    invalid, correct the file as the message says and repeat this step. If something else fails, look at
    `<home>/.headquarters/channel/relay.log`.

## Listening from Claude Code

16. Get the newest version of the repository: `git pull`
    How to check: `git status` says "On branch develop" and "Your branch is up to date".
17. Install the `/listen` skill for one account (this copies the folder `tools/channel/skill/listen/`):
    `robocopy tools\channel\skill\listen <claude-folder>\skills\listen`
    Repeat it for each account that should listen, with that account's folder.
    How to check: this prints `True`, which means the installed file is the same as the one in the repository:
    `(Get-FileHash tools\channel\skill\listen\SKILL.md).Hash -eq (Get-FileHash <claude-folder>\skills\listen\SKILL.md).Hash`
18. Start Claude Code with that account in `<repository>` and type `/listen`. Tell it the account (C, P or L)
    if it asks.
    How to check: it reports "Listening as ..." with the project and the account.
19. Send a test message: open a second PowerShell window in `<repository>` and run
    `node tools/channel/relay.ts inbox "test"`
    How to check: the session says that a machine message arrived and shows "test". It does not act on it,
    because it did not come from the phone. Writing to this PC from the phone comes with a later app update.

The copy of the skill does not update itself. **After an update of this repository that changes the skill, repeat
steps 16 and 17 on every PC, the first one too.** After an update of the relay, also restart it on that PC
(steps 14 and 15).

**Once, with the update that adds the shutdown signal (#140):** a session that still has the old skill would
start its listener again and again from wrap-up time on. So on each PC, before wrap-up time:

1. Stop the listening sessions.
2. Get the newest version (step 16: `git pull`).
3. Copy the skill again for each account that listens there (step 17).
4. Type `/listen` again in each session.

**Once, with the update that lets a listener pick up waiting tasks (#128):** a new listener takes open tasks of
the last 24 hours, also ones you already had done at the PC. So on each PC, before the first `/listen` after
that update:

1. Get the newest version (step 16), then run `node tools/channel/relay.ts list --open`.
2. For every line with `"kind":"task"` that is already done, run `node tools/channel/relay.ts delete <id>` with
   the `id` from that line.
   How to check: `list --open` shows only tasks that still have to be done.
3. Copy the skill again for each account (step 17).

## Optional: start sessions from the phone

To let the phone start a listener session on this PC, follow [channel-starter.md](channel-starter.md). Each PC
has its own starter settings file. **Once, with the update that adds the channel starter (#119):** get the newest
version (step 16), copy the skill again for each account (step 17) and restart the relay (steps 14 and 15).

## Team work with Claude Code

Only for team work. The channel does not need these steps.

20. Install GitHub CLI: `winget install --id GitHub.cli -e --source winget`
    Open a new PowerShell window in `<repository>`, then sign in with `gh auth login` and follow the
    questions. Afterwards quit the Claude app completely and open it again.
    How to check: `gh auth status` shows a signed-in account.
21. Allow GitHub CLI to use the project board: `gh auth refresh -s project`
    Follow the questions.
    How to check: `gh project item-list 5 --owner <owner>` lists items of the board, without the message
    "missing required scopes".
22. Set the name and address for your commits, and keep line endings unchanged. Do this before the first
    commit on this PC. Run these commands in `<repository>`:

    ```powershell
    git config user.name "<your-name>"
    git config user.email "<noreply-address>"
    git config core.autocrlf false
    ```

    They apply only to this repository. Repeat them in each other repository where the team commits.
    How to check: in `<repository>`, `git config user.name`, `git config user.email` and
    `git config core.autocrlf` print your name, your noreply address and `false`.

## Check list

- In the app, tap "Check connection": both PCs show "connected" at the same time.
- Switch the second PC off and tap "Check connection" again: it shows "offline" and the first PC stays
  "connected".
- If the machine file was copied from the first PC (the app cannot show this yet): on the second PC delete it
  with `Remove-Item $HOME\.headquarters\channel\machine.json`, then restart the relay (steps 14 and 15).
  How to check: the file exists again and its `"id"` differs from the one on the first PC (show it on each PC
  with `Get-Content $HOME\.headquarters\channel\machine.json`).
