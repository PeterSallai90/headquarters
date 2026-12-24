// #167 criterion 17: writes a large test exam, to measure on the phone how fast "Exam practice" opens.
// The domains and skills are those of the shipped exam; the items are invented filler.
//
// Run: node tools/phone-app/make-exam-content.ts --out phone-app/build/exam-content --cards 1000 --questions 1000
// With --mocks it also writes two invented mock exams of 70 questions each (#173), so that "Mock exam"
// can be tried without using up the real ones.
// Then, in phone-app/: gradlew.bat assembleDebug -PciBuild -PexamContent=build/exam-content
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";

const content = path.join(import.meta.dirname, "../../phone-app/content");

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

const { values } = parseArgs({
  options: {
    out: { type: "string" },
    cards: { type: "string", default: "1000" },
    questions: { type: "string", default: "1000" },
    mocks: { type: "boolean", default: false },
  },
});
const out = path.resolve(values.out ?? fail("--out <folder> is missing"));
const inContent = path.relative(content, out);
if (!inContent.startsWith("..") && !path.isAbsolute(inContent)) {
  fail("Not into phone-app/content: that is the content the app ships with.");
}

const count = (text: string): number => (/^\d{1,4}$/.test(text) ? Number(text) : fail(`not a count: ${text}`));
const cards = count(values.cards);
const questions = count(values.questions);

type Exam = { id: string; domains: { skills: { id: string }[] }[] };

const read = (rel: string): string => fs.readFileSync(path.join(content, rel), "utf8");
const write = (rel: string, text: string): void => {
  const file = path.join(out, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};

const id = (JSON.parse(read("exams/exams.json")) as { exams: string[] }).exams[0];
const examText = read(`exams/${id}/exam.json`);
const skills = (JSON.parse(examText) as Exam).domains.flatMap((d) => d.skills.map((s) => s.id));
write("exams/exams.json", `${JSON.stringify({ exams: [id] })}\n`);
write(`exams/${id}/exam.json`, examText);

const source = "https://platform.claude.com/docs/en/build-with-claude/overview";
const sentence = "A long sentence about an invented task. ";
const long = sentence.repeat(60).trim();
const longAnswer = sentence.repeat(8).trim();
const number = (n: number): string => String(n).padStart(3, "0");

/** How many of [total] items the skill at [index] gets. */
const share = (total: number, index: number): number =>
  Math.floor(total / skills.length) + (index < total % skills.length ? 1 : 0);

skills.forEach((skill, index) => {
  const cardList = Array.from({ length: share(cards, index) }, (_, i) => ({
    id: `${skill}-c${number(i + 1)}`,
    front: `Test card ${i + 1} of ${skill}?`,
    // Every tenth back is very long, so that scrolling is tried too.
    back: i % 10 === 0 ? `${long}\n\n${long}` : `Test answer ${i + 1} of ${skill}.`,
    source,
  }));
  write(`exams/${id}/cards/${skill}.json`, JSON.stringify({ skill, cards: cardList }));

  const questionList = Array.from({ length: share(questions, index) }, (_, i) => {
    const select = i % 5 === 4 ? 2 : 1;
    // One question in ten is long all over: two in every twenty, one with one answer and one with two.
    const isLong = i % 20 === 0 || i % 20 === 4;
    const more = isLong ? ` ${longAnswer}` : "";
    return {
      id: `${skill}-q${number(i + 1)}`,
      scenario: isLong ? `Test question ${i + 1} of ${skill}. ${long}` : `Test question ${i + 1} of ${skill}?`,
      select,
      options: Array.from({ length: select === 1 ? 4 : 5 }, (_, n) => ({
        text: `Test choice ${n + 1}${more}`,
        correct: n < select,
        reason: `Test reason ${n + 1}.${more}`,
      })),
      source,
    };
  });
  write(
    `exams/${id}/questions/ordinary/${skill}.json`,
    JSON.stringify({ skill, pool: "ordinary", questions: questionList }),
  );
  if (!values.mocks) return;
  for (const mock of [1, 2]) {
    // Numbers from 101 and 201, apart from the ordinary questions.
    const mockList = Array.from({ length: share(70, index) }, (_, i) => ({
      id: `${skill}-q${number(mock * 100 + i + 1)}`,
      scenario: `Test mock ${mock} question ${i + 1} of ${skill}?`,
      select: 1,
      options: Array.from({ length: 4 }, (_, n) => ({
        text: `Test choice ${n + 1}`,
        correct: n === 0,
        reason: `Test reason ${n + 1}.`,
      })),
      source,
    }));
    write(
      `exams/${id}/questions/mock-${mock}/${skill}.json`,
      JSON.stringify({ skill, pool: `mock-${mock}`, questions: mockList }),
    );
  }
});

console.log(`${cards} cards and ${questions} questions in ${values.out}`);
