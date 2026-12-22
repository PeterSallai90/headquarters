// #120: the relay creates machine.json under the home folder unless HQ_RELAY_MACHINE says otherwise.
// Point the home folder of this test process, and so of every process it starts, at a temp folder: no
// test can then reach the owner's real channel folder, not even when a variable is forgotten.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export function isolateChannelHome(root: string): string {
  const home = path.join(root, "home");
  fs.mkdirSync(home, { recursive: true });
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  if (os.homedir() !== home) throw new Error("the home folder is not the temp folder: refusing to run the relay");
  return home;
}
