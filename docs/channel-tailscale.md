# Channel over Tailscale

How to reach the channel relay (#112) from the phone without exposing anything to the internet
(decision D22: `tailscale serve` in front of the relay, never Funnel). Names below are
placeholders: `<machine>`, `<tailnet>`, `<port>` (the relay port, `HQ_RELAY_PORT`, default 8787).
Write real names only in the terminal or in your local, gitignored settings, never in this repository.

## On the PC

1. Install Tailscale and sign in.
   How to check: `tailscale status` lists this PC and shows no login request.
2. In the Tailscale admin console, turn on MagicDNS and HTTPS certificates.
   How to check: the admin console DNS page shows both as enabled.
3. Start the relay (#112) on its loopback port (to start it automatically at logon, see
   [channel-autostart.md](channel-autostart.md)).
   How to check: in PowerShell run `curl.exe -s -o NUL -w "%{http_code}" http://127.0.0.1:<port>/messages`. It prints 401 (keys missing), not "connection refused". A 404 `{"error":"not found"}` on another path (for example the bare address `/`) also proves the relay answers.
4. Put `tailscale serve` in front of it:
   `tailscale serve --bg --https=443 http://127.0.0.1:<port>`.
   The syntax changes between versions: compare with `tailscale serve --help` of the installed version.
   How to check: `tailscale serve status` shows `https://<machine>.<tailnet>.ts.net` proxying to `http://127.0.0.1:<port>`.
5. Run the check script: `node tools/channel/check-tailscale.ts`.
   How to check: it prints `serve on, funnel off` and exits with 0. Run it again after any Tailscale change.

## Access rules

In the tailnet policy, allow the phone to reach the PCs on TCP 443 and nothing else. Only your own
devices are in the tailnet; do not share any device with other users. Example (placeholders only):

```json
{
  "tagOwners": { "tag:pc": ["<owner>"], "tag:phone": ["<owner>"] },
  "acls": [
    { "action": "accept", "src": ["tag:phone"], "dst": ["tag:pc:443"] }
  ]
}
```

How to check: from the phone, only `https://<machine>.<tailnet>.ts.net` (port 443) answers; other ports on the PC do not.

## On the phone

1. Install Tailscale and sign in to the same account as the PC.
   How to check: the app shows the PC as connected.
2. Open `https://<machine>.<tailnet>.ts.net/messages` in the phone browser.
   How to check: you see 401 (`{"error":"unauthorized"}`). The relay answers; only the keys are missing. A 404 `{"error":"not found"}` on another path, such as the bare address, also proves the relay answers.
3. In the app "Headquarters mobile", add the PC with its address, read key and write code
   ([phone-app.md](phone-app.md)).
   How to check: the list shows the PC as "connected".

## Never

> - Never run `tailscale funnel`: it opens the relay to the whole internet.
> - Never run `tailscale serve` to a target that is not loopback (`127.0.0.1`).
> - Never open the relay port in the firewall.
>
> If the check script reports a funnel: run `tailscale funnel reset`, then run the check again.

## Second PC

The laptop runs its own relay and its own `tailscale serve`, gets its own machine name in the tailnet, and the phone lists both addresses and merges the results; nothing is mirrored between PCs. The automatic start is set up there with the same steps ([channel-autostart.md](channel-autostart.md)).
