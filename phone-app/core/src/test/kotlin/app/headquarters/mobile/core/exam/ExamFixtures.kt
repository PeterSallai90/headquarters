package app.headquarters.mobile.core.exam

import java.io.ByteArrayInputStream
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/*
 * The interface these tests (#167) expect in app.headquarters.mobile.core.exam. The technical plan
 * names the classes; the member names it leaves open are fixed here.
 *
 * Exam: id, name, domains, cards: List<Card>, questionBank: List<Question> (the number "questions" of
 *   exam.json may use any other name). Domain: id, name, weight, skills. Skill: id, name, domain.
 * ExamItem: id, skill. Card: front, back, source. Question: pool, scenario, select, options, source.
 *   Option: text, correct, reason. Pool.Ordinary, Pool.Mock(number). SourceLink.of(text), .value.
 * ContentFiles gets paths below the content folder, such as "exams/exams.json".
 * ExamContent(files).load(): List<Exam>. Top level: problemsOf(exam), OFFICIAL_HOSTS, shares(), draw().
 * ResultStore(folder).load(examId): cards: Map<String, (rating, at)>, damaged.
 *   rate(examId, cardId, rating, at). Rating.Knew, Rating.Unsure, Rating.DidntKnow.
 * ExamModel(content, results, scope, work, random, now).state: ExamState(screen, notice, confirmLeave).
 *   Actions: open(), openCards(examId), toggleDomain(domainId), useAll(), useOwnNumber(), setNumber(text),
 *   start(), turn(), rate(cardId, rating), back(), leave(), keepGoing(), done().
 * ExamScreen.Loading, Failed(text), Home(exams: id, name),
 *   Setup(domains: id, name, ticked; allCards, number, available, roundSize, note, startEnabled),
 *   Card(cardId, position from 1, total, front, back, skill: String, source: SourceLink, turned),
 *   Result(total, ratings: rating, count, percent (all three, in the order of Rating);
 *     domains: name, ratings; weakSkills: name, known, total).
 *
 * Added for the quiz in Practice mode (#169):
 * ResultStore.load(examId) also gives questions: Map<String, QuestionResult> and
 *   mocksTaken: Map<String, Long>. ResultStore.answer(examId, questionId, right: Boolean, at).
 * ExamModel actions: openQuiz(examId), toggleDomain(domainId), usePreset(10, 20 or 40),
 *   useOwnNumber(), setNumber(text), start(), toggleOption(questionId, index in the shown order),
 *   check(questionId), showAnswer(questionId), next(questionId), review(), back(), leave(),
 *   keepGoing(), done(). Actions for a question that is not the current one are ignored.
 * ExamScreen.QuizSetup(domains: id, name, ticked; preset: Int? (null: own number), number,
 *     available, roundSize, note, startEnabled),
 *   Question(questionId, position from 1, total, scenario, select, options: text, ticked,
 *     correct: Boolean?, reason: String?; checkEnabled, explained, right: Boolean?, source: SourceLink?)
 *     where correct, reason, right and source are null until the question is explained,
 *   QuizResult(total, correct, percent, domains: name, correct, total, percent (empty with one
 *     domain); weakSkills: name, known, total),
 *   Review(questions: questionId, scenario, options as on Question (always explained), right, source).
 * Notes of QuizSetup: see QuizSetupTest. The screens are in ui/QuizScreens.kt.
 *
 * Added for Exam mode and the time limit (#170):
 * ExamModel(content, results, scope, work, random, elapsed: () -> Long, now). [elapsed] is in
 *   milliseconds, counts through sleep and never jumps (SystemClock.elapsedRealtime() on the phone);
 *   only it measures a time limit. [now] stays the wall clock of the stored results.
 * The model has no timer of its own (no delay loop): the screen calls tick() about once a second and
 *   when it returns. tick() and every other quiz action first look at the clock; at or after the
 *   deadline the action is not done and the result is shown, with the dialogs closed.
 * While a dialog is open, the actions on the question are ignored, as before.
 * enum QuizMode { Practice, Exam }, enum TimeLimit { None, ExamPace, Own }.
 * Actions: useMode(mode), useTimeLimit(limit), setMinutes(text), tick(). In Exam mode also
 *   previous(questionId) ("Back"), next(questionId) (ignored on the last question), flag(questionId)
 *   (on and off), overview(), jump(position from 1), finish() (asks), finishNow() ("Finish" in the
 *   dialog), keepGoing(). back() leaves the overview for the question. check and showAnswer do nothing
 *   in Exam mode; previous, flag, overview, finish and finishNow do nothing in Practice mode.
 *   After a quiz: showOnlyWrong(on).
 * ExamState.confirmFinish: String?, the text of the "Finish" dialog: "Unanswered: N. Flagged: M."
 *   A question is answered when it has exactly the stated number of ticks.
 * ExamScreen.QuizSetup also: mode, timeLimit, minutes (typed for "Own minutes"), limitMinutes: Int?
 *   (what "Start" will use; null for none or a wrong own number), timeNote: String?
 *   ("Enter from 1 to 240 minutes.", only for "Own minutes"; it disables "Start").
 * ExamScreen.Question also: mode, flagged, timeLeft: String? (null without a limit; "m:ss", from one
 *   hour "h:mm:ss", a started second counts as whole).
 * ExamScreen.Overview(questions: List<OverviewItem(position, answered, flagged)>, current (position),
 *   timeLeft).
 * ExamScreen.QuizResult also: timeRanOut.
 * ExamScreen.Review also: onlyWrong, total (of the quiz); ReviewedQuestion also: position (in the quiz),
 *   checkedInTime: Boolean (false only for a Practice question still open when the time ran out,
 *   not for one closed with "Check" or "Show answer"; always true in Exam mode).
 *
 * Texts of the screens (#170):
 *   setup: "Mode", "Practice", "Exam", "Time limit", "No time limit", "Exam pace", "Own minutes",
 *     "How many minutes", "Minutes for this quiz: N",
 *     "Exam mode: you see the answers and explanations after you finish."
 *   quiz: "Time left: m:ss", "Flag", "Remove flag", "Back", "Next", "Overview", "Finish"
 *   overview: "Overview", "Answered", "Unanswered", "Flagged"
 *   dialogs: "Finish the quiz?" with "Finish" and "Keep going"; "Leave the quiz?" in Exam mode says
 *     "Nothing from this quiz is stored."
 *   review: "Not checked in time, so it counts as wrong." (checkedInTime is false)
 *   result: "Time ran out."
 *   review: "Only wrong answers", "No wrong answers."
 *
 * Added for the mock exam and "Repeat my mistakes" (#173). The stored format does not change.
 * ExamModel actions: openMock(examId), startMock(number) ("Start"; ignored for a number that is not
 *   offered), openRepeat(examId), repeatQuiz(), repeatCards() (each ignored when not enabled).
 * ExamScreen.MockSetup(offers: List<MockOffer(number, seenBefore)>, info, note: String?): the lowest
 *   mock not yet taken, or, when all are taken, every mock with seenBefore. info is
 *   "70 questions, 120 minutes, no feedback until the end". Without any mock question, offers is empty
 *   and note is "No mock exam yet.".
 * A mock is an Exam mode quiz with the exam's minutes as the limit. It is in mocksTaken (key: its
 *   number) only when it ended by "Finish" or time-out; leaving stores nothing at all.
 *   ExamScreen.Question also: mock: Int? (the number; null for any other quiz).
 * ExamScreen.RepeatChoice(quiz: RepeatOption, cards: RepeatOption);
 *   RepeatOption(count, enabled, note: String?: "No mistakes to repeat" when count is 0).
 *   A miss is an item of the content whose last result is "wrong", or whose last rating is not "knew";
 *   questions of a mock not in mocksTaken are never misses.
 * repeatQuiz() gives ExamScreen.QuizSetup and repeatCards() gives ExamScreen.Setup, both over the
 *   misses only (available counts the misses of the ticked domains; note "No mistakes to repeat" and
 *   no start when that is 0). All misses are preselected: Setup.allCards, and new
 *   QuizSetup.allQuestions (true: preset is null and roundSize is available). useAll(), usePreset(n)
 *   and useOwnNumber() change it. allQuestions is false in the ordinary quiz. Mode is Practice.
 * back() leaves MockSetup and RepeatChoice for Home.
 *
 * Added for the saved round (#175, ADR 0019 section 6).
 * ExamModel(content, results, rounds: RoundStore, scope, work, random, elapsed, boot: () -> Int, now);
 *   the tests pass all of them by name. RoundStore(folder): the same folder as ResultStore, one file
 *   "<exam id>.round.json" (temporary "<file>.tmp", set aside as "<file>.bad"), keys as in the ADR.
 * internal ClockReading(elapsed, wall, boot), SavedClock(left, elapsed, at, boot),
 *   timeLeft(saved, now): Long, optionsHash(questions): String.
 * ExamEntry.saved: SavedOffer? (label "mock exam 1" or "quiz", position from 1, total,
 *   timeLeft: String?, as on a question; null without a limit).
 * ExamState.confirmDiscard: DiscardDialog? (title, text, confirm).
 * Actions: continueRound(examId), askDiscard(examId), discardNow(); keepGoing() is "Cancel".
 *   "Start" of a quiz, mock or repeat quiz with a saved round of that exam leaves the setup shown and
 *   asks; discardNow() then starts it. Card rounds do not ask.
 * A saved round whose time is over ends at open() (also of an already loaded section), continueRound,
 *   askDiscard, start, startMock and discardNow: the result is shown and the action is not done.
 *
 * Texts of the dialog:
 *   title: "Discard the saved quiz?", "Discard the saved mock exam?"
 *   confirm: "Discard" (after askDiscard), "Discard and start" (after "Start")
 *   text, the same as "Leave" says for that kind today:
 *     Practice quiz: "The questions you checked stay stored."
 *     Exam mode quiz: "Nothing from this quiz is stored."
 *     mock not taken: "The questions you have seen are then no longer new. The mock exam stays not taken."
 *     mock taken before: "Nothing from this attempt is stored. The mock exam stays taken."
 * Texts of the first screen (ui): "Continue mock exam 1", "Continue quiz", "Question 12 of 70",
 *   "Question 12 of 70, 1:32:10 left", "Continue", "Discard".
 * Notices:
 *   "The saved quiz cannot be continued because its questions changed."
 *   "The saved quiz could not be read and was set aside."
 *   "This round could not be saved." (with "This result could not be stored." both are shown)
 * docs/phone-app.md (tests/repo/phone-app-exam-resume.test.ts): "Exam practice" no longer calls a quiz
 *   or mock lost, "What is stored on the phone" names the "saved round", and there is a check
 *   "### 21." that has "swipe", "restart" and "Time ran out".
 *
 * Texts of the screens (#173):
 *   home: "Mock exam", "Repeat my mistakes"
 *   mock setup: "Start", "seen before", "No mock exam yet."
 *   leave dialog of a mock: "Leave the mock exam?" with
 *     "The questions you have seen are then no longer new. The mock exam stays not taken."
 *   repeat: "Quiz", "Cards", "No mistakes to repeat"
 *
 * Added for the history (#174, ADR 0019 section 6).
 * ExamModel(content, results, rounds, history: HistoryStore, scope, work, random, elapsed, boot, now,
 *   zone: ZoneId); the tests pass all of them by name, the app passes ZoneId.systemDefault().
 * HistoryStore(folder): the same folder, one file per exam "<exam id>.history.json" (temporary
 *   "<file>.tmp", set aside as "<file>.bad"), written like the results:
 *     {"version": 1, "rounds": [{"at": 1798099200000, "mode": "practice" | "exam", "mock": 1 | null,
 *       "seenBefore": false, "repeat": false, "timeRanOut": false,
 *       "domains": {"<domain id>": {"correct": 8, "total": 11}}}]}
 *   All keys are written; "domains" has only the domains with questions in the round. No question,
 *   answer or domain text. "at" is ended.at and identifies the round: a known "at" is not added again.
 *   Another "version" counts as damaged; an unknown key is ignored. The order in the file is free. All
 *   rounds are kept.
 * Round file: "ended" gets one more key with an empty default (the version stays 1),
 *   "score": {"<domain id>": {"correct": 8, "total": 11}}, over all questions of the round. So the
 *   history step needs no content. An ended round without it (written before) adds nothing.
 * The end of a round: (1) mark as ended, (2) results, (2b) history, (3) delete the round file.
 *   2b is tried whether 2 worked or not. With step 1 done, the file is deleted only when 2 and 2b
 *   worked; else it stays, and the next opening does 2, 2b and 3 again. Before a new round replaces the
 *   file, 2 and 2b are tried once more. When step 1 failed, a failing 2b keeps nothing back: the file
 *   must not offer the round again.
 * ExamModel actions: openHistory(examId) (from Home only), allRounds() (from History with rounds only).
 *   back(): HistoryRounds to History, History to Home.
 * ExamScreen.History(domains: List<HistoryDomain>, note: String?): every domain of the exam in the
 *   content's order, note null. Without any stored round, domains is empty and note is set.
 *   HistoryDomain(name, rounds: List<HistoryRow>, note: String?), rounds newest first; repeat rounds
 *   are left out; a domain without rounds has the note.
 * ExamScreen.HistoryRounds(rounds: List<HistoryRow>): all rounds, newest first. Domains that the
 *   content no longer has count in the totals here and have no section on History.
 * HistoryRow(date, kind, score):
 *   date: "yyyy-MM-dd HH:mm" in [zone], as for messages
 *   kind: "Practice", "Exam", "Mock exam 1", "Mock exam 1, seen before", "Repeat"
 *   score: "8 of 11 (73 %)", the percent rounded as on the result screens
 *   "time ran out" is stored and not shown.
 * Texts (ui): "History" (button below "Repeat my mistakes", and the title), "All rounds" (button below
 *   the domains, and the title of the list), "Back".
 * Texts of the model:
 *   "No history yet. It starts with quizzes and mock exams you finish from now on."
 *   "No results yet"
 * Notices:
 *   "The history could not be read. It starts empty." on the first screen (read at open(), like the
 *     results) and on both history screens
 *   "This round could not be added to the history." on the screens of a result, after "This result
 *     could not be stored." when both are shown
 * docs (tests/repo/phone-app-exam-history.test.ts): in docs/phone-app.md "Exam practice" describes
 *   "History", "All rounds" and what is stored of a round; "What is stored on the phone" names the
 *   "history"; there is a check "### 22." with "History", "All rounds" and "Repeat". ADR 0019 names
 *   ".history.json" and "score".
 *
 * Added for reporting a doubtful question or card (#176). Reports stay on the phone.
 * ExamModel(content, results, rounds, history, reports: ReportStore, scope, work, random, elapsed, boot,
 *   now, zone). ReportStore(folder): the same folder, one file per exam "<exam id>.reports.json"
 *   (temporary "<file>.tmp", set aside as "<file>.bad"), written like the results:
 *     {"version": 1, "reports": [{"id": "<card or question id>", "kind": "question" | "card",
 *       "at": 1798099200000, "note": ""}]}
 *   All keys are written; at most one entry per id. "at" is the last save. No item text. Another
 *   "version" or a file without "reports" counts as damaged; an unknown key is ignored.
 * ExamState.reportDialog: ReportDialog?(itemId, note, saved: the item had a report already, so "Remove"
 *   is offered, error: String? = null).
 * reported: Boolean (default false) on ExamScreen.Card (when turned), ExamScreen.Question (when
 *   explained) and ReviewedQuestion.
 * Actions: report(itemId) (only the turned card, the explained question shown, or a question listed in
 *   Review; else ignored), setReportNote(text) (keeps at most 500 characters and never half a
 *   character), saveReport(), cancelReport() (also back()), removeReport() (the dialog's "Remove").
 *   While the dialog is open the actions on the card or question are ignored. The clock runs on. When
 *   the time is over, the result is shown and the dialog stays with the note; "Save" still saves.
 *   A save or removal that fails keeps the dialog, with error "This report could not be saved.".
 * ExamScreen.Home also: reports: Int (default 0), over all exams. openReports() (from Home, ignored with
 *   0) gives ExamScreen.Reports(rows: List<ReportRow(examId, exam: the exam's name, kind: "Question" |
 *   "Card", id, date: "yyyy-MM-dd HH:mm" in [zone], note)>), newest first. removeFromList(examId, id)
 *   removes one; a failure keeps it, with the notice "This report could not be saved.". back() goes Home.
 * ExamModel.reportText(appVersion): String?, what "Copy all" and "Share" give; null unless Reports with
 *   rows is shown. Lines joined with "\n", no line break at the end, rows in the order of the list:
 *     App version <appVersion>
 *     (empty line)
 *     <exam id> | <item id> | question or card | <date>
 *     two spaces and then each line of the note (no line for an empty note)
 *     (empty line, then the next report)
 *   A "\r\n" in a note counts as one line break.
 * Notice on the first screen (read at open()) and on Reports: "The reports could not be read. They start
 *   empty.", after the notices about results and history.
 * Texts (ui): "Report", "Reported", "Note (optional)", "Save", "Cancel", "Remove", "Reported items (N)"
 *   (not shown with N = 0), "Reported items" (title), "Copy all", "Share" (Intent.ACTION_SEND, text only).
 * docs (tests/repo/phone-app-exam-report.test.ts): in docs/phone-app.md "Exam practice" says how to
 *   report, to paste the text into a chat with the team and that notes hold nothing private; "What is
 *   stored on the phone" names the reports; there is a check "### 23." with "Report", "Copy all" and
 *   "Share". ADR 0019 names ".reports.json".
 */

internal const val SOURCE = "https://platform.claude.com/docs/en/build-with-claude/overview"

internal fun str(value: String) = JsonPrimitive(value)

internal fun num(value: Int) = JsonPrimitive(value)

internal fun bool(value: Boolean) = JsonPrimitive(value)

internal fun obj(vararg entries: Pair<String, kotlinx.serialization.json.JsonElement>) = JsonObject(mapOf(*entries))

internal fun arr(items: List<kotlinx.serialization.json.JsonElement>) = JsonArray(items)

internal fun JsonObject.with(key: String, value: kotlinx.serialization.json.JsonElement) = JsonObject(this + (key to value))

internal fun JsonObject.without(key: String) = JsonObject(this - key)

internal class FixtureDomain(val id: String, val weight: Int, val skills: List<String>)

/** The six real weights, with invented ids. */
internal fun sixDomains(skillsPerDomain: Int = 2): List<FixtureDomain> =
    listOf(15, 20, 15, 18, 15, 17).mapIndexed { i, weight ->
        FixtureDomain("domain-${i + 1}", weight, (1..skillsPerDomain).map { "skill-${i + 1}-$it" })
    }

internal fun cardId(skill: String, n: Int) = "$skill-c%03d".format(n)

internal fun questionId(skill: String, n: Int) = "$skill-q%03d".format(n)

internal fun card(skill: String, n: Int): JsonObject = obj(
    "id" to str(cardId(skill, n)),
    "front" to str("Front $n of $skill?"),
    "back" to str("Back $n of $skill.\n\nExample: more."),
    "source" to str(SOURCE),
)

internal fun option(text: String, correct: Boolean): JsonObject =
    obj("text" to str(text), "correct" to bool(correct), "reason" to str("Because of $text."))

internal fun question(skill: String, n: Int, select: Int = 1): JsonObject = obj(
    "id" to str(questionId(skill, n)),
    "scenario" to str("Scenario $n of $skill. What do you do?"),
    "select" to num(select),
    "options" to arr((1..if (select == 1) 4 else 5).map { option("Choice $it", it <= select) }),
    "source" to str(SOURCE),
)

/** Content files in memory, as the app would find them below its content folder. */
internal class Fixture : ContentFiles {
    val files = mutableMapOf<String, String>()
    var opened = 0

    override fun open(path: String) = files[path].also { opened++ }?.let { ByteArrayInputStream(it.encodeToByteArray()) }

    fun exams(vararg ids: String) {
        files["exams/exams.json"] = obj("exams" to arr(ids.map(::str))).toString()
    }

    fun exam(id: String, domains: List<FixtureDomain>, name: String = "Exam $id") {
        files["exams/$id/exam.json"] = obj(
            "id" to str(id),
            "name" to str(name),
            "questions" to num(70),
            "minutes" to num(120),
            "mocks" to num(2),
            "domains" to arr(
                domains.map { d ->
                    obj(
                        "id" to str(d.id),
                        "name" to str("Name of ${d.id}"),
                        "weight" to num(d.weight),
                        "skills" to arr(d.skills.map { obj("id" to str(it), "name" to str("Name of $it")) }),
                    )
                },
            ),
        ).toString()
    }

    fun cardFile(skill: String, cards: List<JsonObject>, exam: String = EXAM, fileSkill: String = skill) {
        files["exams/$exam/cards/$fileSkill.json"] = obj("skill" to str(skill), "cards" to arr(cards)).toString()
    }

    fun cards(skill: String, count: Int, exam: String = EXAM) =
        cardFile(skill, (1..count).map { card(skill, it) }, exam)

    fun questionFile(
        skill: String,
        questions: List<JsonObject>,
        pool: String = "ordinary",
        folder: String = pool,
    ) {
        files["exams/$EXAM/questions/$folder/$skill.json"] =
            obj("skill" to str(skill), "pool" to str(pool), "questions" to arr(questions)).toString()
    }

    fun load(): Exam = ExamContent(this).load().single()

    companion object {
        const val EXAM = "test-exam"
    }
}

/** One exam with [perDomain] cards in each of six domains, all in the first skill of the domain. */
internal fun fixture(perDomain: List<Int> = List(6) { 3 }, skillsPerDomain: Int = 2): Fixture {
    val f = Fixture()
    val domains = sixDomains(skillsPerDomain)
    f.exams(Fixture.EXAM)
    f.exam(Fixture.EXAM, domains)
    domains.forEachIndexed { i, d -> if (perDomain[i] > 0) f.cards(d.skills.first(), perDomain[i]) }
    return f
}

/** One exam with [perDomain] ordinary questions in each of six domains, all in the first skill. */
internal fun quizFixture(perDomain: List<Int> = List(6) { 10 }, select: Int = 1): Fixture {
    val f = fixture(List(6) { 0 })
    sixDomains().forEachIndexed { i, d ->
        val skill = d.skills.first()
        if (perDomain[i] > 0) f.questionFile(skill, (1..perDomain[i]).map { question(skill, it, select) })
    }
    return f
}

/** The number of the domain (1 to 6) in the id of a fixture card or question. */
internal fun domainOf(cardId: String): Int = cardId.split('-')[1].toInt()

/** Questions per domain of the two fixture mocks; each has 70. */
internal val MOCK_COUNTS = listOf(listOf(11, 14, 10, 13, 10, 12), listOf(10, 14, 11, 12, 11, 12))

/** The ids of a fixture mock's questions; mock 1 has q101 on, mock 2 q201 on, as the shipped content. */
internal fun mockIds(number: Int): Set<String> = sixDomains().flatMapIndexed { i, d ->
    (1..MOCK_COUNTS[number - 1][i]).map { questionId(d.skills.first(), number * 100 + it) }
}.toSet()

/** 10 ordinary questions and 3 cards per domain, and two mocks; a domain's first mock question is "select 2". */
internal fun mockFixture(): Fixture {
    val f = quizFixture()
    sixDomains().forEachIndexed { i, d ->
        val skill = d.skills.first()
        f.cards(skill, 3)
        for (mock in 1..2) {
            val questions = (1..MOCK_COUNTS[mock - 1][i]).map { question(skill, mock * 100 + it, if (it == 1) 2 else 1) }
            f.questionFile(skill, questions, pool = "mock-$mock")
        }
    }
    return f
}
