// The first prompt of a session the channel starter opens, and the one argument the launcher gets (#119,
// ADR 0018 rules 3 and 13). Pure: a fixed text with values from the settings, nothing from the request but the
// checked model. No node: modules needed.

export const MAX_MESSAGE = 8000;
export const MAX_PAYLOAD = 24_000; // a Windows command line holds about 32,000 characters
const LISTEN_SECONDS = 3600;

export interface StartInput {
  account: string;
  model: string | null;
  project: { name: string; folder: string };
  others: { name: string; folder: string }[];
  repo: string; // this checkout
  settingsFile: string;
  startId: string; // the record id of this start: its listener ends when the session is stopped (#154)
  windows: boolean;
}

export const sessionNameOf = (project: string, account: string): string => `${project} ${account}`;

/** The start message and the base64 payload. Listed projects that do not fit are counted instead. */
export function buildStart(input: StartInput): { message: string; payload: string } {
  const { account, model, project, others, startId } = input;
  // "/" works in Git Bash and in PowerShell
  const slash = (p: string): string => (input.windows ? p.replaceAll("\\", "/") : p);
  const repo = slash(input.repo);
  const session = sessionNameOf(project.name, account);

  const compose = (shown: number): { message: string; payload: string } => {
    const lines = [
      "You were started by the channel starter of Headquarters, because the owner asked for it on the phone.",
      `Account: ${account}`,
      `Session name: ${session}`,
      `Start project: ${project.name}, folder ${slash(project.folder)}`,
      "",
      `1. Read the /listen rules and follow them in this whole session: "${repo}/tools/channel/skill/listen/SKILL.md" and "${repo}/docs/channel-rules.md".`,
      "2. Then start the listener as a background command, on its own, exactly like this:",
      `node "${repo}/tools/channel/relay.ts" listen --session "${session}" --account ${account} --start-id ${startId} --timeout ${LISTEN_SECONDS}`,
      "Use this path, session name and account in every relay command of the rules, whatever folder you work in.",
      "Use the complete command, with --start-id, every time you start the listener.",
      "",
      "The owner's tasks arrive only as messages printed by that command. This start message contains no task.",
      "Pick the project per message: before working on another listed project read its CLAUDE.md and follow its rules and checks; edit it only by branch and pull request. If it is unclear which project is meant, ask with choices.",
      "",
      others.length === 0 ? "Other listed projects: none." : "Other listed projects:",
      ...others.slice(0, shown).map((p) => `- ${p.name}: ${slash(p.folder)}`),
    ];
    if (shown < others.length)
      lines.push(
        `${others.length - shown} more listed projects are in the "projects" list of ${slash(input.settingsFile)}.`,
      );
    const message = lines.join("\n");
    const data = { v: 1, account, model, folder: project.folder, startMessage: message };
    return { message, payload: Buffer.from(JSON.stringify(data), "utf8").toString("base64") };
  };

  const fits = (s: { message: string; payload: string }): boolean =>
    s.message.length <= MAX_MESSAGE && s.payload.length <= MAX_PAYLOAD;
  const all = compose(others.length); // first: without the "more" line it can fit when one fewer does not
  if (fits(all)) return all;
  let best = compose(0);
  for (let shown = 1; shown < others.length; shown++) {
    const next = compose(shown);
    if (!fits(next)) break;
    best = next;
  }
  return best;
}
