// #154: a fake listener of a started session that does not end when its start is stopped. It only writes and
// beats a presence file, as `listen` does, and never looks for a stop. Arguments: <presence folder> <session>
// <account> <start id>. The test that started it ends it; it also ends itself after a minute, or when the
// folder above the presence folder is gone.
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const [dir, session, account, startId] = process.argv.slice(2);
const file = path.join(dir, `${randomUUID()}.json`);
const t0 = Date.now();
let beat = 0;
const write = (): void => {
  if (Date.now() - t0 > 60_000 || !fs.existsSync(path.dirname(dir))) process.exit(0);
  beat += 1;
  try {
    fs.mkdirSync(dir, { recursive: true });
    const data = { v: 1, session, account, pid: process.pid, beat, at: new Date().toISOString(), startId };
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(data));
    fs.renameSync(`${file}.tmp`, file);
  } catch {
    // busy: the next beat writes it
  }
};
write();
setInterval(write, 200);
