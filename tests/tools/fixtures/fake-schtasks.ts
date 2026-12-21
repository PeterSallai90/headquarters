// Fake scheduler for #132 tests (HQ_SCHTASKS_BIN). Never touches the real Task Scheduler.
// State file: FAKE_SCHTASKS_STATE = JSON {tasks: {name: {xml}}, calls: string[][], replaced: string[]}.
// FAKE_SCHTASKS_READONLY=1: anything but /Query exits 99. FAKE_SCHTASKS_FAIL_CREATE=<n>: /Create exits n.
import fs from "node:fs";

const args = process.argv.slice(2);
const stateFile = process.env.FAKE_SCHTASKS_STATE ?? "";
interface State {
  tasks: Record<string, { xml: string }>;
  calls: string[][];
  replaced: string[];
}
const st: State = fs.existsSync(stateFile)
  ? (JSON.parse(fs.readFileSync(stateFile, "utf8")) as State)
  : { tasks: {}, calls: [], replaced: [] };
st.calls.push(args);
const save = (): void => fs.writeFileSync(stateFile, JSON.stringify(st));
const done = (code: number): never => {
  save();
  process.exit(code);
};
const opt = (flag: string): string | undefined => {
  const i = args.findIndex((x) => x.toLowerCase() === flag);
  return i >= 0 ? args[i + 1] : undefined;
};
const has = (flag: string): boolean => args.some((x) => x.toLowerCase() === flag);
const verb = (args[0] ?? "").toLowerCase();
const name = opt("/tn") ?? "";

if (process.env.FAKE_SCHTASKS_READONLY === "1" && verb !== "/query") done(99);

if (verb === "/create") {
  if (process.env.FAKE_SCHTASKS_FAIL_CREATE) done(Number(process.env.FAKE_SCHTASKS_FAIL_CREATE));
  const file = opt("/xml");
  if (!name || !file) done(2);
  const buf = fs.readFileSync(file as string);
  if (buf[0] !== 0xff || buf[1] !== 0xfe) done(3); // the XML must be UTF-16 LE with a BOM
  const exists = name in st.tasks;
  if (exists && !has("/f")) done(1);
  if (exists) st.replaced.push(name);
  st.tasks[name] = { xml: buf.subarray(2).toString("utf16le") };
  done(0);
}
if (verb === "/query" || verb === "/run" || verb === "/end") done(name in st.tasks ? 0 : 1);
if (verb === "/delete") {
  if (!(name in st.tasks)) done(1);
  delete st.tasks[name];
  done(0);
}
done(98);
