// #48: the harmless command that all process tests of the run feature start.
// Usage: node fake-command.ts <mode> [args]. Modes: print <n>, long <bytes>, mixed, serve,
// tree <pidfile>, ignore-term, exit <n>, listen <port>, quiet, env, child <pidfile>.
import { spawn } from "node:child_process";
import net from "node:net";

const [mode = "quiet", arg = ""] = process.argv.slice(2);
const sleepForever = () => setInterval(() => {}, 1000);

if (mode === "print") {
  const n = Number(arg);
  let i = 0;
  const step = () => {
    let chunk = "";
    for (let k = 0; k < 1000 && i < n; k++, i++) chunk += `line ${i + 1}\n`;
    if (chunk) process.stdout.write(chunk, () => (i < n ? step() : process.stdout.write("done\n")));
  };
  step();
  sleepForever();
} else if (mode === "long") {
  const total = Number(arg);
  const piece = "x".repeat(65536);
  let sent = 0;
  const step = () => {
    while (sent < total) {
      const n = Math.min(piece.length, total - sent);
      sent += n;
      if (!process.stdout.write(piece.slice(0, n))) return void process.stdout.once("drain", step);
    }
    process.stdout.write("\nend-of-long\n");
  };
  step();
  sleepForever();
} else if (mode === "mixed") {
  for (let i = 1; i <= 6; i++) (i % 2 ? process.stdout : process.stderr).write(`${i % 2 ? "out" : "err"} ${i}\n`);
  sleepForever();
} else if (mode === "serve") {
  const server = net.createServer((s) => {
    s.on("error", () => {});
    s.end("HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok");
  });
  server.listen(0, "127.0.0.1", () => {
    const { port } = server.address() as net.AddressInfo;
    console.log(`Local: http://127.0.0.1:\x1b[1m${port}\x1b[22m/`);
  });
} else if (mode === "tree") {
  const child = spawn(
    process.execPath,
    ["-e", `require("fs").writeFileSync(${JSON.stringify(arg)}, String(process.pid)); setInterval(()=>{},1000)`],
    { stdio: "ignore" },
  );
  child.on("error", () => {});
  console.log("tree-started");
  sleepForever();
} else if (mode === "ignore-term") {
  process.on("SIGTERM", () => {});
  process.on("SIGHUP", () => {});
  console.log("ignoring-term");
  sleepForever();
} else if (mode === "exit") {
  console.log("about to exit");
  process.exitCode = Number(arg);
} else if (mode === "listen") {
  const server = net.createServer();
  server.on("error", (e: NodeJS.ErrnoException) => {
    console.error(`Error: listen ${e.code} 127.0.0.1:${arg}`);
    process.exit(1);
  });
  server.listen(Number(arg), "127.0.0.1", () => {
    console.log("listening");
    sleepForever();
  });
} else if (mode === "env") {
  const set = (k: string) => (process.env[k] === undefined ? "absent" : "present");
  console.log(`npm_lifecycle_event=${set("npm_lifecycle_event")}`);
  console.log(`HQ_PORT=${set("HQ_PORT")}`);
  console.log(`NODE_OPTIONS=${set("NODE_OPTIONS")}`);
  console.log(`NO_COLOR=${process.env.NO_COLOR ?? "absent"}`);
  console.log(`PATH=${set("PATH") === "present" || set("Path") === "present" ? "present" : "absent"}`);
  sleepForever();
} else {
  // quiet: prints nothing
  sleepForever();
}
