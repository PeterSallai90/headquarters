package app.headquarters.mobile.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.lazy.grid.rememberLazyGridState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Checkbox
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import app.headquarters.mobile.core.exam.AnswerOption
import app.headquarters.mobile.core.exam.ExamModel
import app.headquarters.mobile.core.exam.ExamScreen
import app.headquarters.mobile.core.exam.OverviewItem
import app.headquarters.mobile.core.exam.QuizMode
import app.headquarters.mobile.core.exam.ReviewedQuestion
import app.headquarters.mobile.core.exam.SourceLink
import app.headquarters.mobile.core.exam.TimeLimit
import kotlinx.coroutines.delay

/** The domains and the number of questions of a quiz. */
@Composable
internal fun QuizSetupPage(setup: ExamScreen.QuizSetup, notice: String?, exam: ExamModel) {
    Page(if (setup.repeat) "Repeat mistakes: quiz" else "Quiz", exam::back) {
        Notice(notice)
        Heading("Domains")
        DomainTicks(setup.domains, exam::toggleDomain)
        Heading("Number of questions")
        if (setup.repeat) {
            Option("All (${setup.available})", selected = setup.allQuestions, enabled = true, onClick = exam::useAll)
        }
        listOf(10, 20, 40).forEach { number ->
            Option("$number", selected = setup.preset == number, enabled = true) { exam.usePreset(number) }
        }
        val ownNumber = setup.preset == null && !setup.allQuestions
        Option("Own number", selected = ownNumber, enabled = true, onClick = exam::useOwnNumber)
        if (ownNumber) {
            OutlinedTextField(
                value = setup.number,
                onValueChange = exam::setNumber,
                label = { Text("How many questions") },
                singleLine = true,
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                modifier = Modifier.fillMaxWidth(),
            )
        }
        setup.note?.let { Text(it) }
        Heading("Mode")
        Option("Practice", selected = setup.mode == QuizMode.Practice, enabled = true) {
            exam.useMode(QuizMode.Practice)
        }
        Option("Exam", selected = setup.mode == QuizMode.Exam, enabled = true) { exam.useMode(QuizMode.Exam) }
        Text(
            if (setup.mode == QuizMode.Practice) {
                "Practice mode: you see the answer and why right after each question."
            } else {
                "Exam mode: you see the answers and explanations after you finish."
            },
            style = MaterialTheme.typography.bodySmall,
        )
        Heading("Time limit")
        Option("No time limit", selected = setup.timeLimit == TimeLimit.None, enabled = true) {
            exam.useTimeLimit(TimeLimit.None)
        }
        Option("Exam pace", selected = setup.timeLimit == TimeLimit.ExamPace, enabled = true) {
            exam.useTimeLimit(TimeLimit.ExamPace)
        }
        Option("Own minutes", selected = setup.timeLimit == TimeLimit.Own, enabled = true) {
            exam.useTimeLimit(TimeLimit.Own)
        }
        if (setup.timeLimit == TimeLimit.Own) {
            OutlinedTextField(
                value = setup.minutes,
                onValueChange = exam::setMinutes,
                label = { Text("How many minutes") },
                singleLine = true,
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                modifier = Modifier.fillMaxWidth(),
            )
        }
        setup.limitMinutes?.let { Text("Minutes for this quiz: $it") }
        setup.timeNote?.let { Text(it) }
        Button(onClick = exam::start, enabled = setup.startEnabled, modifier = Modifier.fillMaxWidth()) {
            Text("Start")
        }
    }
}

/** Which mock exam comes next, or both again. There is nothing to set. */
@Composable
internal fun MockSetupPage(setup: ExamScreen.MockSetup, notice: String?, exam: ExamModel) {
    Page("Mock exam", exam::back) {
        Notice(notice)
        Text(setup.info)
        setup.offers.forEach { offer ->
            Heading("Mock exam ${offer.number}" + if (offer.seenBefore) ", seen before" else "")
            Button(onClick = { exam.startMock(offer.number) }, modifier = Modifier.fillMaxWidth()) { Text("Start") }
        }
        setup.note?.let { Text(it) }
    }
}

/** "Repeat my mistakes": each way names how many there are. */
@Composable
internal fun RepeatPage(choice: ExamScreen.RepeatChoice, notice: String?, exam: ExamModel) {
    Page("Repeat my mistakes", exam::back) {
        Notice(notice)
        Button(onClick = exam::repeatQuiz, enabled = choice.quiz.enabled, modifier = Modifier.fillMaxWidth()) {
            Text("Quiz")
        }
        Text(choice.quiz.note ?: "Questions to repeat: ${choice.quiz.count}")
        Button(onClick = exam::repeatCards, enabled = choice.cards.enabled, modifier = Modifier.fillMaxWidth()) {
            Text("Cards")
        }
        Text(choice.cards.note ?: "Cards to repeat: ${choice.cards.count}")
    }
}

/**
 * One question: the options, and below them the actions of the mode. In Practice mode "Show answer"
 * and "Check", after that the explanation and "Next"; in Exam mode moving, flagging and finishing.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun QuestionPage(
    question: ExamScreen.Question,
    notice: String?,
    confirmLeave: Boolean,
    confirmFinish: String?,
    exam: ExamModel,
) {
    BackHandler(onBack = exam::back)
    if (question.timeLeft != null) Clock(exam)
    val id = question.questionId
    Column(
        Modifier.fillMaxSize().safeDrawingPadding().padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        // With a large font the buttons move below, so no word of the title is broken.
        FlowRow(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
            Column(Modifier.align(Alignment.CenterVertically)) {
                Text(
                    "Question ${question.position} of ${question.total}",
                    style = MaterialTheme.typography.titleMedium,
                )
                TimeLeft(question.timeLeft)
            }
            Row(Modifier.align(Alignment.CenterVertically), verticalAlignment = Alignment.CenterVertically) {
                if (question.explained) ReportButton(id, question.reported, exam)
                TextButton(onClick = exam::back) { Text("Leave") }
            }
        }
        Notice(notice)
        // Each question starts at its top.
        val scroll = remember(id) { ScrollState(0) }
        Column(
            Modifier.weight(1f).fillMaxWidth().verticalScroll(scroll),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Text(question.scenario, style = MaterialTheme.typography.bodyLarge)
            Text(
                if (question.select == 1) "Select 1 answer." else "Select ${question.select} answers.",
                style = MaterialTheme.typography.titleSmall,
            )
            question.options.forEachIndexed { index, option ->
                OptionRow(option, single = question.select == 1, enabled = !question.explained) {
                    exam.toggleOption(id, index)
                }
            }
            question.right?.let { Verdict(it) }
            question.source?.let { Source(it) }
        }
        if (question.mode == QuizMode.Exam) {
            // Each button keeps its label on one line; what does not fit goes to the next line.
            FlowRow(
                Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.CenterHorizontally),
            ) {
                OutlinedButton(onClick = { exam.previous(id) }, enabled = question.position > 1) { Text("Back") }
                Button(onClick = { exam.next(id) }, enabled = question.position < question.total) { Text("Next") }
                OutlinedButton(onClick = { exam.flag(id) }) {
                    Text(if (question.flagged) "Remove flag" else "Flag")
                }
                OutlinedButton(onClick = exam::overview) { Text("Overview") }
                OutlinedButton(onClick = exam::finish) { Text("Finish") }
            }
        } else {
            // Side by side, so the question keeps its height in landscape. A long label wraps.
            Row(
                Modifier.fillMaxWidth().height(IntrinsicSize.Min),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                if (question.explained) {
                    Action("Next", enabled = true) { exam.next(id) }
                } else {
                    Action("Show answer", enabled = true) { exam.showAnswer(id) }
                    Action("Check", enabled = question.checkEnabled) { exam.check(id) }
                }
            }
        }
    }
    if (confirmLeave) {
        AlertDialog(
            onDismissRequest = exam::keepGoing,
            title = { Text(if (question.mock == null) "Leave the quiz?" else "Leave the mock exam?") },
            text = {
                // Scrolls, so the buttons stay reachable with the phone sideways and a large font.
                Text(
                    when {
                        question.mockTaken -> "Nothing from this attempt is stored. The mock exam stays taken."
                        question.mock != null ->
                            "The questions you have seen are then no longer new. The mock exam stays not taken."
                        question.mode == QuizMode.Exam -> "Nothing from this quiz is stored."
                        else -> "The questions you checked stay stored."
                    },
                    Modifier.verticalScroll(rememberScrollState()),
                )
            },
            confirmButton = { TextButton(onClick = exam::leave) { Text("Leave") } },
            dismissButton = { TextButton(onClick = exam::keepGoing) { Text("Keep going") } },
        )
    }
    FinishDialog(confirmFinish, exam)
}

/** All questions of a running Exam mode quiz. Only what is on the screen is built. */
@Composable
internal fun OverviewPage(
    overview: ExamScreen.Overview,
    notice: String?,
    confirmFinish: String?,
    exam: ExamModel,
) {
    BackHandler(onBack = exam::back)
    if (overview.timeLeft != null) Clock(exam)
    Column(
        Modifier.fillMaxSize().safeDrawingPadding().padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Text("Overview", style = MaterialTheme.typography.titleMedium)
                TimeLeft(overview.timeLeft)
            }
            TextButton(onClick = exam::back) { Text("Back") }
        }
        Notice(notice)
        // Wider cells for a larger font, so no word breaks.
        val cell = 96.dp * LocalDensity.current.fontScale.coerceAtLeast(1f)
        LazyVerticalGrid(
            state = rememberLazyGridState(initialFirstVisibleItemIndex = overview.current - 1),
            columns = GridCells.Adaptive(cell),
            modifier = Modifier.weight(1f).fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            items(overview.questions, key = { it.position }) { item ->
                OverviewCell(item, current = item.position == overview.current) { exam.jump(item.position) }
            }
        }
        Button(onClick = exam::finish, modifier = Modifier.fillMaxWidth()) { Text("Finish") }
    }
    FinishDialog(confirmFinish, exam)
}

/** The number of a question and its marks. The question shown before is filled. */
@Composable
private fun OverviewCell(item: OverviewItem, current: Boolean, onClick: () -> Unit) {
    val content: @Composable RowScope.() -> Unit = {
        Column(horizontalAlignment = Alignment.CenterHorizontally) {
            Text("${item.position}", style = MaterialTheme.typography.titleMedium)
            Text(if (item.answered) "Answered" else "Unanswered")
            // Always there, so all cells are equally high.
            Text(if (item.flagged) "Flagged" else "")
        }
    }
    val modifier = Modifier.fillMaxWidth().semantics { selected = current }
    val shape = MaterialTheme.shapes.small
    val padding = PaddingValues(4.dp)
    if (current) {
        Button(onClick, modifier, shape = shape, contentPadding = padding, content = content)
    } else {
        OutlinedButton(onClick, modifier, shape = shape, contentPadding = padding, content = content)
    }
}

/** The remaining time. A screen reader can read it; it is no live region, so no second is announced. */
@Composable
private fun TimeLeft(timeLeft: String?) {
    timeLeft?.let { Text("Time left: $it", style = MaterialTheme.typography.titleSmall, maxLines = 1) }
}

/**
 * Lets the model look at the clock while the quiz is on the screen, and at once when the app returns.
 * The model has no timer of its own.
 */
@Composable
private fun Clock(exam: ExamModel) {
    val owner = LocalLifecycleOwner.current
    LaunchedEffect(exam, owner) {
        owner.repeatOnLifecycle(Lifecycle.State.STARTED) {
            while (true) {
                exam.tick()
                // Shorter than a second, so no second is skipped.
                delay(250)
            }
        }
    }
}

@Composable
private fun FinishDialog(text: String?, exam: ExamModel) {
    text ?: return
    AlertDialog(
        onDismissRequest = exam::keepGoing,
        title = { Text("Finish the quiz?") },
        text = { Text(text) },
        confirmButton = { TextButton(onClick = exam::finishNow) { Text("Finish") } },
        dismissButton = { TextButton(onClick = exam::keepGoing) { Text("Keep going") } },
    )
}

/** The result of a quiz: in total, per domain and the weak skills. */
@Composable
internal fun QuizResultPage(result: ExamScreen.QuizResult, notice: String?, exam: ExamModel) {
    Page("Result", exam::back) {
        Notice(notice)
        if (result.timeRanOut) Text("Time ran out.", style = MaterialTheme.typography.titleMedium)
        Text(
            "${result.correct} of ${result.total} correct (${result.percent} %)",
            style = MaterialTheme.typography.titleLarge,
        )
        if (result.domains.isNotEmpty()) {
            Heading("By domain")
            result.domains.forEach { domain ->
                Text(domain.name, style = MaterialTheme.typography.titleSmall)
                Text("${domain.correct} of ${domain.total} correct (${domain.percent} %)")
            }
        }
        Heading("Weak skills")
        if (result.weakSkills.isEmpty()) {
            Text("No weak skills: every skill has at least 70 % correct.")
        } else {
            Text("Less than 70 % correct.", style = MaterialTheme.typography.bodySmall)
            result.weakSkills.forEach { Text("${it.name}: ${it.known} of ${it.total}") }
        }
        Button(onClick = exam::review, modifier = Modifier.fillMaxWidth()) { Text("Review") }
        Button(onClick = exam::done, modifier = Modifier.fillMaxWidth()) { Text("Done") }
    }
}

/** The questions of the quiz, all or the wrong ones, with the owner's answer. Only what is on the screen is built. */
@Composable
internal fun ReviewPage(review: ExamScreen.Review, notice: String?, exam: ExamModel) {
    BackHandler(onBack = exam::back)
    LazyColumn(
        Modifier.fillMaxSize().safeDrawingPadding(),
        contentPadding = PaddingValues(16.dp),
        verticalArrangement = Arrangement.spacedBy(16.dp),
    ) {
        item {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text("Review", style = MaterialTheme.typography.headlineSmall, modifier = Modifier.weight(1f))
                TextButton(onClick = exam::back) { Text("Back") }
            }
            Notice(notice)
            Row(
                Modifier.fillMaxWidth()
                    .toggleable(review.onlyWrong, role = Role.Checkbox) { exam.showOnlyWrong(it) }
                    .heightIn(min = 48.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Checkbox(checked = review.onlyWrong, onCheckedChange = null)
                Text("Only wrong answers")
            }
            if (review.questions.isEmpty()) Text("No wrong answers.")
        }
        items(review.questions, key = { it.questionId }) { question ->
            Reviewed(question, review.total, exam)
        }
        item {
            Button(onClick = exam::done, modifier = Modifier.fillMaxWidth()) { Text("Done") }
        }
    }
}

@Composable
private fun Reviewed(question: ReviewedQuestion, total: Int, exam: ExamModel) {
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        HorizontalDivider()
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(
                "Question ${question.position} of $total",
                style = MaterialTheme.typography.titleMedium,
                modifier = Modifier.weight(1f),
            )
            ReportButton(question.questionId, question.reported, exam)
        }
        Text(question.scenario, style = MaterialTheme.typography.bodyLarge)
        if (question.checkedInTime) {
            Verdict(question.right)
        } else {
            Text("Not checked in time, so it counts as wrong.", style = MaterialTheme.typography.titleMedium)
        }
        if (question.options.none { it.ticked }) Text("You chose no answer.")
        question.options.forEach { option ->
            Column {
                Text(option.text)
                if (option.ticked) Text("Your choice", style = MaterialTheme.typography.labelLarge)
                Explanation(option)
            }
        }
        Source(question.source)
    }
}

/** An option with its tick; a dot when only one can be chosen. */
@Composable
private fun OptionRow(option: AnswerOption, single: Boolean, enabled: Boolean, onClick: () -> Unit) {
    val row = Modifier.fillMaxWidth()
    Row(
        (if (single) {
            row.selectable(option.ticked, enabled, Role.RadioButton, onClick = onClick)
        } else {
            row.toggleable(option.ticked, enabled = enabled, role = Role.Checkbox) { onClick() }
        }).heightIn(min = 48.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (single) {
            RadioButton(selected = option.ticked, onClick = null, enabled = enabled)
        } else {
            Checkbox(checked = option.ticked, onCheckedChange = null, enabled = enabled)
        }
        Column(Modifier.weight(1f)) {
            Text(option.text)
            Explanation(option)
        }
    }
}

/** Whether the option is right and why; nothing before the question is explained. */
@Composable
private fun Explanation(option: AnswerOption) {
    val correct = option.correct ?: return
    Text(
        if (correct) "Right answer" else "Wrong answer",
        style = MaterialTheme.typography.labelLarge,
        color = if (correct) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.error,
    )
    option.reason?.let { Text(it, style = MaterialTheme.typography.bodyMedium) }
}

@Composable
private fun Verdict(right: Boolean) {
    Text(
        if (right) "You got it right." else "You did not get it right.",
        style = MaterialTheme.typography.titleMedium,
    )
}

@Composable
private fun Source(source: SourceLink) {
    val context = LocalContext.current
    TextButton(onClick = { openSource(context, source) }) { Text("Open the source") }
    Text(source.value, style = MaterialTheme.typography.bodySmall)
}

@Composable
private fun RowScope.Action(label: String, enabled: Boolean, onClick: () -> Unit) {
    Button(
        onClick = onClick,
        enabled = enabled,
        modifier = Modifier.weight(1f).fillMaxHeight().heightIn(min = 48.dp),
        contentPadding = PaddingValues(8.dp),
    ) {
        Text(label, textAlign = TextAlign.Center)
    }
}
