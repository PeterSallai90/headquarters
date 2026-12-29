# Developer setup

How to run Headquarters on your own PC. Everything runs locally; the app is only reachable from
this computer.

## What you need

- **Node 26.** Get it from https://nodejs.org (the current release is fine). Check with
  `node -v`: it should start with `v26`. If you use nvm, `nvm use` reads the version from `.nvmrc`.
- Git.

## First time

```
npm ci
```

This installs exactly the versions in `package-lock.json`. Run it again only when the lockfile
changes.

## The phone app

The Android app in `phone-app/` has its own tools (a JDK and the Android SDK). You only need them to
build it: see [phone-app.md](phone-app.md).

## Run the app

```
npm run dev
```

The terminal prints the address, normally `http://127.0.0.1:5190`. Open it in your browser: you
see a page with the heading "Headquarters". Changes to the page in `src/ui` show up in the browser
by themselves. After a change in `src/server`, stop the app with Ctrl+C and start it again.
Ctrl+C also stops the app when you are done.

The app listens on `127.0.0.1` only, so nobody else on your network can reach it. Requests that
come with a different host name are refused.

## Check your work

```
npm run check
```

This runs the style check (Biome), the type check and all tests. It does not stop at the first
problem: it prints every failure first, then one line per part (`ok` or `FAIL`). Exit code 0
means everything passed.

The time limits are not part of `npm run check`, because a busy PC would fail them. Measure them on an
otherwise idle PC:

```
npm run test:perf
```

It runs the measurements one at a time, prints each value with its limit and exits with an error when a
limit is exceeded.

## Build and start the finished app

```
npm run build
npm start
```

`npm run build` puts the page into `dist/ui` and the server into `dist/src/server` (with the channel
store code it uses in `dist/tools`). `npm start` serves the built page from `dist/ui` at the same address.
A `dist/server` folder left from an earlier build is no longer used and can be deleted. If `dist/ui` is missing, `npm start` says
"run npm run build first". To also test the built app, run `npm run test:build` after the build.

## The port is in use

If the terminal says that port 5190 is already in use, another program (maybe a second copy of
Headquarters) is using it. Stop that program, or start on another port by setting `HQ_PORT`:

```
HQ_PORT=5191 npm run dev
```

On Windows PowerShell: `$env:HQ_PORT = "5191"; npm run dev`. The port must be a whole number from 1
to 65535. The address (`127.0.0.1`) cannot be changed.
