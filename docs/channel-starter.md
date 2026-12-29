# Start a listener session from the phone (channel starter)

Issues #119, #139 and #154, ADR 0018. The relay of a PC can open a Claude Code session in one of your projects, so
that a session is waiting when you write. It can also close the sessions it opened, and start one of them
fresh. On the phone this is the screen "Sessions" ([phone-app.md](phone-app.md#sessions)).

After an update of this repository restart the relay once (step 7 of "Set up"): it reads its program only when
it starts. Until then the phone says "Update the channel on this PC to use Start fresh." Copy the `/listen` skill
again as well (step 2): a started session has to keep `--start-id` when it restarts its listener.

The starter starts only what a settings file on that PC lists. The file is yours: the relay reads it and never
writes it. It is separate from the projects in Headquarters, so adding a project there never widens what the
phone can start. Whoever has the read key and the write code can open a session in a listed project, with the
permissions your launcher gives it.

Names in `<...>` are placeholders: `<repository>` (the folder of this repository), `<claude-folder>` (the Claude
configuration folder of one account), `<home>` (your user folder), `<id>` (a value the relay gave you). Write
real paths only on your own PC, never in this repository.

## The launcher

The launcher is your own program or script that opens Claude Code. It stays outside the repository. The starter
runs it without a shell, with the fixed arguments of the settings followed by exactly one more: the base64 of
this JSON object in UTF-8 (`"model"` is `null` when none was chosen):

```
{"v":1,"account":"C","model":null,"folder":"<folder>","startMessage":"<first prompt>"}
```

It must:

- open a **visible** terminal window that runs Claude Code in `folder`, for that account and model, with
  `startMessage` as the first prompt;
- end with exit code 0 within 30 seconds;
- print, as the last line of its normal output, `{"pid":1234}` with the id of the process that lives as long as
  that window;
- on any other outcome, leave nothing running. When it takes too long, the starter ends it and its children.

The starter adds no permission option. If your launcher does not fit these rules, make a small wrapper script
once that does, and put the wrapper into the settings.

Traps:

- The pid must belong to a new process that ends with the window (the shell or Claude Code in it), not to the
  terminal program. That one is often shared with other windows, and the start is then refused.
- The window must not depend on the launcher's own console, which is hidden. The launcher must not wait for the
  window.
- `startMessage` has line breaks and double quotes. Windows PowerShell 5.1 and `.cmd` files damage such
  arguments: pass it on as one item of an argument list to a real `.exe`.

## Set up

Do this on each PC that should start sessions, in PowerShell, in `<repository>`. The relay must already run
([channel-autostart.md](channel-autostart.md)).

1. Get the newest version: `git pull`
   How to check: `git status` says "Your branch is up to date".
2. Copy the `/listen` skill again for each account of this PC:
   `robocopy tools\channel\skill\listen <claude-folder>\skills\listen`
   How to check: this prints `True`:
   `(Get-FileHash tools\channel\skill\listen\SKILL.md).Hash -eq (Get-FileHash <claude-folder>\skills\listen\SKILL.md).Hash`
3. Create the settings file from the example, unless you have one:
   `Copy-Item tools\channel\starter.example.json $HOME\.headquarters\channel\starter.json`
   How to check: `Test-Path $HOME\.headquarters\channel\starter.json` prints `True`.
4. Fill it in: `notepad $HOME\.headquarters\channel\starter.json`
   - `launcher`: `program` is the full path of a program (not a `.cmd` or `.bat` file), `args` its fixed
     arguments. In this file write each `\` as `\\`.
   - `accounts`: the accounts this PC has, out of `"C"`, `"P"` and `"L"`.
   - `projects`: for each one an `id` (letters `A-Z a-z`, digits, `_`, `-`), a `name` (at most 60 letters,
     digits, spaces or `. _ ' -`) and the full path of its `folder`.
   - `models`: the model names the phone offers; the list may be empty or left out.
5. Check the file: `node tools/channel/relay-server.ts --check-starter`
   How to check: it says "The starter settings are valid" with the number of projects, accounts and models.
   Otherwise it names the field that is wrong.
6. Open each listed project once by hand with each account. Answer the question whether you trust the folder,
   and if Claude Code asks, allow the relay command (`node ".../tools/channel/relay.ts" ...`) there.
   How to check: opening the project a second time asks nothing.
7. Restart the relay: `node tools/channel/autostart.ts uninstall`, then `node tools/channel/autostart.ts install`
   How to check: `node tools/channel/autostart.ts status` shows two "yes" after a few seconds. The file is read
   on every request, so later changes of the file need no restart.

## The first start, checked once at the PC

Do this with the relay started by the autostart. It uses your keys from the keys file, so they are never typed.
Use your own port instead of 8787 if you changed it.

1. Prepare the request headers:

   ```powershell
   $k = Get-Content $HOME\.headquarters\channel\relay-keys.json -Raw | ConvertFrom-Json
   $h = @{ Authorization = "Bearer $($k.readKey)"; "X-Write-Code" = $k.writeCode }
   ```

   How to check: `Invoke-RestMethod http://127.0.0.1:8787/starter -Headers $h` shows `configured : True` and your
   projects.
2. Start a session, with one of your project ids and accounts:

   ```powershell
   Invoke-RestMethod http://127.0.0.1:8787/start -Method Post -Headers $h -ContentType application/json -Body '{"project":"example-story","account":"C"}'
   ```

   How to check: it shows an id and `starting`, and a new window opens with Claude Code in the project folder.
3. Wait until the session reports "Listening as ...".
   How to check: the request of step 1 shows the session with the state `listening`.
4. Write to it from the phone (to the session name, for example "Example Story C").
   How to check: the session confirms and answers.
5. Restart the relay (step 7 of "Set up").
   How to check: the window is still open and the request of step 1 still lists the session.
6. Stop it, with the id from the list:

   ```powershell
   Invoke-RestMethod http://127.0.0.1:8787/stop -Method Post -Headers $h -ContentType application/json -Body '{"id":"<id>"}'
   ```

   How to check: the window and its listener are gone, and the list of sessions is empty.

## Start fresh

"Start fresh" ends a session the starter opened and starts a new one with the same project, account and model,
so that it begins with an empty context. The session name and therefore the thread on the phone stay. The route
takes only the id of the session:

```powershell
Invoke-RestMethod http://127.0.0.1:8787/start-fresh -Method Post -Headers $h -ContentType application/json -Body '{"id":"<id>"}'
```

The relay looks for every reason to refuse the new start **before** it ends anything: the starter is not set
up, the project, account or model is not listed any more, the project folder is missing, it is after wrap-up
time, or a listener that is not this session's has the account (also one you started by hand under the same
session name). Then the running session stays. The old session ends through the same stop as "Stop", so a
listener it leaves behind is ended too (see "Good to know") and does not block the new session. If that listener
does not end, the answer is `already listening` with `"stopped": true`. An
error answer says with `"stopped"` whether the old session was ended: `true` means that it is gone and the new
one did not start. Nothing is tried a second time. If the phone loses the connection, the PC finishes the
action, and the list shows the result.

## Good to know

- A stop also ends the listener that the stopped session started, even when the shell that started it has already
  ended. From the answer of the stop on, it takes no message and is not shown as listening; it ends itself, and
  the relay ends no process for this. A listener you started by hand keeps running. The same happens when a stop
  comes for a session whose process has already ended (the answer is `not found`).
- A message that a listener took before the stop stays taken: it is not delivered again. Send it once more.
- A listener that does not end within the 5 seconds of the stop is left: `starter.log` has a line with
  `listener left`. It is not shown as listening, but while it lives a start for that account is still refused
  with `already listening`. A listener that hangs stops counting 90 seconds after its last heartbeat.
- Not covered: a listener left behind without any stop (you close the window at the PC, or the session crashes)
  ends at its own timeout of one hour. So does the listener of a session started before this behaviour, and one
  that a session restarted without `--start-id`. The last one counts as started by hand: "Start fresh" refuses
  while it listens; "Stop" and then "Start" work once it has ended.
- One session per account. A start is refused while that account is listening (also a listener you started by
  hand with `--account`) or while a session the starter opened for it still runs. A session you started by hand
  that is busy has no listener and is not noticed.
- States: `starting` (up to 180 seconds), `listening`, `busy` (it listened before and is working),
  `started, not listening` (it runs but never listened, for example because it waits at a question on the PC;
  look at the window, or stop it).
- On a night before a work day nothing is started from the night guard's wrap-up time on. Stopping always works.
- Refused answers: `project not listed`, `account not on this PC`, `model not valid`, `model not offered` and
  `not stopped` (both only "Start fresh"), `already listening`,
  `already starting`, `after wrap-up time`, `starter not set up` (run the check of step 5 of "Set up"; if it says
  the settings are valid, look at the relay log), `project folder missing`, `launcher failed`.
- The log `<home>\.headquarters\channel\starter.log` has one line per start and stop (time, project id, account,
  model, result), without keys or message text; a refused "Start fresh" has a line that begins with `fresh`. A
  listener that did not end gives a line with `listener left`. For `launcher failed` it says why: `exit code`, `timeout`,
  `no pid`, `process not new` or `not started`. Every successful start and stop is also announced as a notice on
  the phone.
- If the relay itself ends while the launcher runs (at most 30 seconds), a window can stay open that the phone
  cannot stop. Close it at the PC.
- `HQ_RELAY_STARTER` changes the place of the settings file (never inside the repository);
  `autostart.ts install` saves it.
