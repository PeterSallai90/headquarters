// When a process the tests wait for has ended: the same end that the channel starter sees (#182). On Windows
// process.kill(pid, 0) says "gone" a few milliseconds earlier, as soon as the exit code is set.
import { openProcess } from "../../../tools/channel/processes.ts";

export function hasEnded(pid: number): boolean {
  const ref = openProcess(pid);
  ref?.close();
  return ref === null;
}
