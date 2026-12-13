// #64 AC1, AC2, AC3, AC7, AC9, AC12: the boards part of GET /api/projects/:id/issue-options (fake gh only).
// Run: node --test tests/server/board-read.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { type BoardCfg, type BoardWorld, boardHandler, boardNode, boardsJson } from "../helpers/board.ts";
import { done, scriptedGh } from "../helpers/gh.ts";
import { bodyOf, gqlErr, H, make, REPO } from "../helpers/write-app.ts";

type Boards = {
  state: string;
  more?: boolean;
  code?: string;
  message?: string;
  boards?: { number: number; title: string; priority: { options: string[]; more: boolean } | null; status: string }[];
};
async function read(over: Partial<BoardWorld>, total?: number) {
  const w: BoardWorld = { boards: [], items: [], ...over };
  if (total !== undefined) w.boardsRead = () => done(boardsJson(w.boards, total));
  const gh = scriptedGh(boardHandler(w));
  const res = await make(gh).app.request("/api/projects/story/issue-options", { headers: H });
  return { gh, res, j: await bodyOf(res) };
}
const boardsOf = (j: Record<string, unknown>) => j.boards as Boards;

test("AC1 AC2 one linked board: its Priority options in order, no id, no write; the existing keys stay", async () => {
  const { gh, res, j } = await read({ boards: [{ number: 4, title: "Team board" }] });
  assert.equal(res.status, 200);
  assert.equal(j.ok, true);
  assert.equal(j.repo, REPO);
  assert.deepEqual(j.types, ["type:bug", "type:chore", "type:feature"]);
  assert.deepEqual(boardsOf(j), {
    state: "ok",
    more: false,
    boards: [
      {
        number: 4,
        title: "Team board",
        priority: { options: ["High", "Medium", "Low"], more: false },
        status: "backlog",
      },
    ],
  });
  assert.doesNotMatch(JSON.stringify(j), /PVT_|PF_|PO_|SF_|SO_/);
  assert.equal(gh.mutations.length, 0);
});

test("AC2 no linked board: an ok list with no boards (the form says none linked)", async () => {
  const { j } = await read({ boards: [] });
  assert.deepEqual(boardsOf(j), { state: "ok", more: false, boards: [] });
});

test("AC2 several boards: all open ones in order, each with its own priority options; closed ones are left out", async () => {
  const { j } = await read({
    boards: [
      { number: 4, priority: ["P0", "P1"] },
      { number: 9, title: "Second", priority: ["Now", "Later", "Never"] },
      { number: 12, closed: true },
    ],
  });
  const b = boardsOf(j).boards ?? [];
  assert.deepEqual(
    b.map((x) => x.number),
    [4, 9],
  );
  assert.deepEqual(b[0]?.priority?.options, ["P0", "P1"]);
  assert.deepEqual(b[1]?.priority?.options, ["Now", "Later", "Never"]);
});

test("AC3 a board without a Priority field, or with one of another type, has priority null", async () => {
  const { j } = await read({
    boards: [
      { number: 4, priority: null },
      { number: 5, priority: "other" },
    ],
  });
  const b = boardsOf(j).boards ?? [];
  assert.equal(b[0]?.priority, null);
  assert.equal(b[1]?.priority, null);
});

const statusCases: [string, BoardCfg, string][] = [
  ["Backlog exists", { number: 4 }, "backlog"],
  ["no Status field", { number: 4, status: null }, "no-backlog"],
  ["no Backlog option", { number: 4, status: ["Todo"] }, "no-backlog"],
  ["Backlog in lower case", { number: 4, status: ["backlog"] }, "no-backlog"],
  ["the Item added to project workflow is on", { number: 4, setsStatus: true }, "board-sets-status"],
];
for (const [name, cfg, want] of statusCases) {
  test(`AC12 board part status is ${want}: ${name}`, async () => {
    const { j } = await read({ boards: [cfg] });
    assert.equal(boardsOf(j).boards?.[0]?.status, want);
  });
}

test("AC9 150 priority options: the first 100 are kept and more is true", async () => {
  const names = Array.from({ length: 150 }, (_, i) => `P${i}`);
  const { j } = await read({ boards: [{ number: 4, priority: names }] });
  const p = boardsOf(j).boards?.[0]?.priority;
  assert.equal(p?.options.length, 100);
  assert.equal(p?.options[0], "P0");
  assert.equal(p?.more, true);
});

test("AC9 exactly 100 priority options: more is false", async () => {
  const names = Array.from({ length: 100 }, (_, i) => `P${i}`);
  const { j } = await read({ boards: [{ number: 4, priority: names }] });
  assert.equal(boardsOf(j).boards?.[0]?.priority?.more, false);
});

test("AC9 101 linked boards (100 delivered): the first 100 are listed and more is true", async () => {
  const list = Array.from({ length: 100 }, (_, i) => ({ number: i + 1 }));
  const { j } = await read({ boards: list }, 101);
  assert.equal(boardsOf(j).boards?.length, 100);
  assert.equal(boardsOf(j).more, true);
});

test("AC7 a missing project scope: boards unavailable with missing-scope and a hint, the rest still loads", async () => {
  const { res, j } = await read({ boardsRead: () => gqlErr("INSUFFICIENT_SCOPES") });
  assert.equal(res.status, 200);
  assert.equal(j.ok, true);
  assert.deepEqual(j.types, ["type:bug", "type:chore", "type:feature"]);
  const b = boardsOf(j);
  assert.equal(b.state, "unavailable");
  assert.equal(b.code, "missing-scope");
  assert.match(String(b.message), /gh auth refresh -s project/);
  assert.doesNotMatch(JSON.stringify(j), /SENTINEL|ghp_|C:\\/);
});

test("AC7 GitHub offline for the boards read only: unavailable with the offline code, the form still loads", async () => {
  const { res, j } = await read({ boardsRead: () => ({ kind: "timeout" }) });
  assert.equal(res.status, 200);
  assert.equal(boardsOf(j).state, "unavailable");
  assert.equal(typeof boardsOf(j).code, "string");
});

test("AC7 an unreadable boards answer is unavailable with bad-output", async () => {
  const { j } = await read({ boardsRead: () => done(JSON.stringify({ data: { repository: { projectsV2: 5 } } })) });
  assert.equal(boardsOf(j).state, "unavailable");
  assert.equal(boardsOf(j).code, "bad-output");
});

test("AC7 the repository read fails: the whole answer fails as today, boards are not shown", async () => {
  const { res, j } = await read({ options: () => ({ kind: "timeout" }) });
  assert.notEqual(res.status, 200);
  assert.equal(j.ok, false);
  assert.equal(j.boards, undefined);
});

test("AC2 a board title or option name that is too long or holds a control character is bad-output", async () => {
  const long = await read({ boards: [{ number: 4, title: "t".repeat(257) }] });
  assert.equal(boardsOf(long.j).state, "unavailable");
  assert.equal(boardsOf(long.j).code, "bad-output");
  const ctl = await read({ boards: [{ number: 4, priority: ["Hi\u0007gh"] }] });
  assert.equal(boardsOf(ctl.j).code, "bad-output");
  const longOpt = await read({ boards: [{ number: 4, priority: ["o".repeat(101)] }] });
  assert.equal(boardsOf(longOpt.j).code, "bad-output");
});

test("AC2 two open boards with the same number is bad-output", async () => {
  const { j } = await read({
    boardsRead: () =>
      done(
        JSON.stringify({
          data: {
            repository: { projectsV2: { totalCount: 2, nodes: [boardNode({ number: 4 }), boardNode({ number: 4 })] } },
          },
        }),
      ),
  });
  assert.equal(boardsOf(j).code, "bad-output");
});

test("AC2 the boards read is a constant query with the field names as variables, no double quote, no board number", async () => {
  const { gh } = await read({ boards: [{ number: 4 }] });
  const r = gh.reads.find((c) => c.args.join(" ").includes("projectsV2"));
  assert.ok(r, "boards read was made");
  const query = r.args.find((a) => a.startsWith("query=")) ?? "";
  assert.doesNotMatch(query, /"/);
  assert.match(r.args.join(" "), /field=Priority/);
  assert.match(r.args.join(" "), /statusField=Status/);
  assert.doesNotMatch(query, /\b4\b/);
});
