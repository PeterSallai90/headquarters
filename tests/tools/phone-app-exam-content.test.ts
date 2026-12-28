// #167 criterion 17: the tool that writes a large test exam for the phone.
// Run: node --test tests/tools/phone-app-exam-content.test.ts
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { REPO } from "./helpers/temp-root.ts";

const tool = path.join(REPO, "tools/phone-app/make-exam-content.ts");

const run = (out: string) => {
  assert.ok(fs.existsSync(tool), "missing file: tools/phone-app/make-exam-content.ts");
  return spawnSync(process.execPath, [tool, "--out", out, "--cards", "1000", "--questions", "1000"], {
    cwd: REPO,
    encoding: "utf8",
  });
};

type Option = { text: string; correct: boolean; reason: string };
type Item = { id: string; front?: string; back?: string; scenario?: string; select?: number; options?: Option[] };

function jsonFiles(dir: string): string[] {
  return fs
    .readdirSync(dir, { recursive: true, encoding: "utf8" })
    .filter((f) => f.endsWith(".json"))
    .map((f) => path.join(dir, f));
}

test("#167 AC17 the tool writes 1000 cards and 1000 questions that fit the format", () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), "hq-exam-content-"));
  try {
    const r = run(out);
    assert.equal(r.status, 0, r.stderr);
    const exams = JSON.parse(fs.readFileSync(path.join(out, "exams/exams.json"), "utf8")).exams as string[];
    // With more exams shipped, the tool still writes one: the first, the Associate exam (#178).
    assert.deepEqual(exams, ["claude-associate-foundations"]);
    const root = path.join(out, "exams", exams[0]);
    const exam = JSON.parse(fs.readFileSync(path.join(root, "exam.json"), "utf8"));
    assert.equal(exam.id, exams[0]);
    assert.equal(
      exam.domains.reduce((sum: number, d: { weight: number }) => sum + d.weight, 0),
      100,
    );
    const cards: Item[] = [];
    const questions: Item[] = [];
    for (const file of jsonFiles(root)) {
      const data = JSON.parse(fs.readFileSync(file, "utf8"));
      cards.push(...(data.cards ?? []));
      // In exam.json "questions" is the number of questions in an exam, not a list.
      if (path.basename(file) !== "exam.json") questions.push(...(data.questions ?? []));
    }
    assert.equal(cards.length, 1000);
    assert.equal(questions.length, 1000);
    assert.equal(new Set([...cards, ...questions].map((x) => x.id)).size, 2000);
    assert.equal(new Set(cards.map((c) => c.front)).size, 1000);
    assert.equal(new Set(questions.map((q) => q.scenario)).size, 1000);
    for (const q of questions) {
      assert.equal(q.options?.length, q.select === 1 ? 4 : 5, q.id);
      assert.equal(q.options?.filter((o) => o.correct).length, q.select, q.id);
    }
    assert.ok(
      cards.some((c) => (c.back ?? "").length > 2000),
      "no very long text",
    );
    // So that the quiz screens have to scroll too: long options and reasons, with one and with two answers.
    const longQuestions = questions.filter((q) =>
      q.options?.every((o) => o.text.length >= 300 && o.reason.length >= 300),
    );
    assert.ok(
      longQuestions.length >= questions.length / 10,
      `every tenth question needs long option texts and reasons, got ${longQuestions.length} of ${questions.length}`,
    );
    assert.deepEqual(
      [...new Set(longQuestions.map((q) => q.select))].sort(),
      [1, 2],
      "one-answer and two-answer questions among the long ones",
    );
  } finally {
    fs.rmSync(out, { recursive: true, force: true });
  }
});

test("#167 AC17 the tool refuses to write into phone-app/content", () => {
  const out = path.join(REPO, "phone-app/content/refused-by-test");
  try {
    const r = run(out);
    assert.notEqual(r.status, 0);
    assert.ok(!fs.existsSync(out), "the tool wrote into phone-app/content");
  } finally {
    fs.rmSync(out, { recursive: true, force: true });
  }
});
