# Start automatically (relay at logon)

Issue #132, ADR 0015. The relay (#112) starts by itself when you log on to Windows and after every
restart, so the phone can reach it without opening a terminal first. One per-user scheduled task
"Headquarters channel relay" does it: no administrator rights, no Windows service, no window on the
desktop. Names below use placeholders: `<port>` (default 8787) and `<home>` (your user folder).
Do this on each PC that runs a relay.

## Steps

1. Create the keys once (skip if you already did).
   `node tools/channel/relay-server.ts --make-keys`
   How to check: the file `<home>/.headquarters/channel/relay-keys.json` exists. The keys are shown
   only once, so enter them in the app right away.
2. Register the task and start the relay.
   `node tools/channel/autostart.ts install`
   How to check: the last line says "Task registered, relay started" and no window stays open on the desktop.
3. Look at the status (give it a few seconds).
   `node tools/channel/autostart.ts status`
   How to check: both lines say yes ("task registered: yes", "relay running: yes") and the command ends with exit code 0.
4. Ask the relay from the PC itself.
   `curl.exe -s -o NUL -w "%{http_code}" http://127.0.0.1:<port>/messages`
   How to check: it prints 401 (the relay is there and wants keys).
5. Check Tailscale.
   `node tools/channel/check-tailscale.ts`
   How to check: it prints `serve on, funnel off`. If not, see docs/channel-tailscale.md.
6. Restart the PC and log on, without opening a terminal first. Then run steps 3 and 4 again.
   How to check: the status shows two "yes" and curl prints 401.

## Good to know

- Log: `<home>/.headquarters/channel/relay.log`. It holds start, stop and error lines only, never
  keys, the write code or message text. It is capped at 1 MiB; the previous part is kept once as
  `relay.log.1`, so it never takes more than 2 MiB.
- The relay starts only while you are logged on (the task belongs to your user). It is restarted if it
  crashes, with a growing delay (1 s up to 30 s) and a stop after 5 crashes within a minute; the
  task then tries the whole thing again a few times and gives up. The log says why.
- `tailscale serve --bg` keeps itself running across restarts; nothing here starts Tailscale.
- Stop it for a while: `node tools/channel/autostart.ts uninstall`; later run `install` again.
- Remove it for good: the same `uninstall`. It stops the relay it started and removes the task. Your
  keys, messages and log are not touched. "not installed" means there was nothing to remove.
- Second PC: follow [channel-second-pc.md](channel-second-pc.md) (each PC has its own keys, its own
  machine file and its own relay).
- Moving the repository folder: run `uninstall` first, then move the folder, then run `install` from the
  new place. Windows refuses to move the folder while the relay runs from it.
- After changes: run `uninstall`, then `install`, after Node moves to another folder (an upgrade can do
  that), or after changing the port, the host, or the keys or store location (`HQ_RELAY_PORT`,
  `HQ_RELAY_HOST`, `HQ_RELAY_KEYS`, `HQ_RELAY_MACHINE`, `HQ_CHANNEL_STORE`,
  `HQ_RELAY_LOCKOUT_SECONDS`, `HQ_RELAY_STARTER`, `HQ_RELAY_APP`). `install` alone
  does not stop a running relay. Set every setting you use in the same terminal before `install`: it saves
  only those set there (values are a port, a host or file paths, never keys) to
  `<home>/.headquarters/channel/autostart.json`.
- After an update of this repository that changes the relay (for example the phone app's self-update,
  #117), restart it: `uninstall`, then `install`. The running relay keeps the old code until then, and
  `install` alone says "A relay already answers" and leaves it running.
  How to check: `install` says "Task registered, relay started", and after a few seconds
  `node tools/channel/autostart.ts status` shows two "yes".
- If `install` says the port is used by another program, pick another `HQ_RELAY_PORT` and repeat.
