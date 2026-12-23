package app.headquarters.mobile.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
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
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Checkbox
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import app.headquarters.mobile.core.exam.AnswerOption
import app.headquarters.mobile.core.exam.ExamModel
import app.headquarters.mobile.core.exam.ExamScreen
import app.headquarters.mobile.core.exam.ReviewedQuestion
import app.headquarters.mobile.core.exam.SourceLink

/** The domains and the number of questions of a quiz. */
@Composable
internal fun QuizSetupPage(setup: ExamScreen.QuizSetup, notice: String?, exam: ExamModel) {
    Page("Quiz", exam::back) {
        Notice(notice)
        Text(
            "Practice mode: you see the answer and why right after each question.",
            style = MaterialTheme.typography.bodySmall,
        )
        Heading("Domains")
        DomainTicks(setup.domains, exam::toggleDomain)
        Heading("Number of questions")
        listOf(10, 20, 40).forEach { number ->
            Option("$number", selected = setup.preset == number, enabled = true) { exam.usePreset(number) }
        }
        Option("Own number", selected = setup.preset == null, enabled = true, onClick = exam::useOwnNumber)
        if (setup.preset == null) {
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
        Button(onClick = exam::start, enabled = setup.startEnabled, modifier = Modifier.fillMaxWidth()) {
            Text("Start")
        }
    }
}

/** One question: the options, then "Show answer" and "Check", and after that the explanation and "Next". */
@Composable
internal fun QuestionPage(
    question: ExamScreen.Question,
    notice: String?,
    confirmLeave: Boolean,
    exam: ExamModel,
) {
    BackHandler(onBack = exam::back)
    val id = question.questionId
    Column(
        Modifier.fillMaxSize().safeDrawingPadding().padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(
                "Question ${question.position} of ${question.total}",
                style = MaterialTheme.typography.titleMedium,
                modifier = Modifier.weight(1f),
            )
            TextButton(onClick = exam::back) { Text("Leave") }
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
    if (confirmLeave) {
        AlertDialog(
            onDismissRequest = exam::keepGoing,
            title = { Text("Leave the quiz?") },
            text = { Text("The questions you checked stay stored.") },
            confirmButton = { TextButton(onClick = exam::leave) { Text("Leave") } },
            dismissButton = { TextButton(onClick = exam::keepGoing) { Text("Keep going") } },
        )
    }
}

/** The result of a quiz: in total, per domain and the weak skills. */
@Composable
internal fun QuizResultPage(result: ExamScreen.QuizResult, notice: String?, exam: ExamModel) {
    Page("Result", exam::back) {
        Notice(notice)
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

/** All questions of the quiz with the owner's answer. Only what is on the screen is built. */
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
        }
        itemsIndexed(review.questions, key = { _, question -> question.questionId }) { index, question ->
            Reviewed(question, index + 1, review.questions.size)
        }
        item {
            Button(onClick = exam::done, modifier = Modifier.fillMaxWidth()) { Text("Done") }
        }
    }
}

@Composable
private fun Reviewed(question: ReviewedQuestion, position: Int, total: Int) {
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        HorizontalDivider()
        Text("Question $position of $total", style = MaterialTheme.typography.titleMedium)
        Text(question.scenario, style = MaterialTheme.typography.bodyLarge)
        Verdict(question.right)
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
