package app.headquarters.mobile.core.exam

/**
 * Markdown and formatting HTML. Other tags, such as <document>, are plain text that a prompt may
 * contain.
 */
private val MARKUP = Regex(
    """\*\*[^*]+\*\*|(?m:^#{1,6}\s)|\[[^\]]*]\([^)]*\)|""" +
        """</?(?i:a|b|br|code|div|em|h[1-6]|i|img|li|ol|p|pre|span|strong|sub|sup|table|td|th|tr|u|ul)(\s[^<>]*)?/?>""",
)

/** Options are shuffled, so a text cannot point at one by its place. */
private val POINTS_AT_AN_OPTION =
    Regex("""(?i:\b(all|none) of the above\b)|\b(?i:option|answer)s? [A-E]\b""")

private val SPACES = Regex("""\s+""")

/** What is wrong with an exam, one line per problem. Empty when nothing is. */
fun problemsOf(exam: Exam): List<String> {
    val problems = mutableListOf<String>()

    fun text(where: String, value: String) {
        if (value.isEmpty() || value != value.trim()) problems += "$where is empty or has spaces at an end"
        if (MARKUP.containsMatchIn(value)) problems += "$where has Markdown or HTML"
    }

    fun unique(what: String, values: List<String>) {
        values.groupingBy { it }.eachCount().filterValues { it > 1 }.keys.forEach { problems += "$what twice: $it" }
    }

    fun id(item: ExamItem, kind: String) {
        if (!Regex(Regex.escape(item.skill.id) + "-$kind\\d{3}").matches(item.id)) problems += "${item.id}: wrong id"
    }

    val skills = exam.domains.flatMap { it.skills }
    text("the exam name", exam.name)
    for (domain in exam.domains) {
        text("domain ${domain.id}", domain.name)
        if (domain.weight <= 0) problems += "domain ${domain.id}: no weight"
    }
    for (skill in skills) text("skill ${skill.id}", skill.name)
    unique("domain id", exam.domains.map { it.id })
    unique("skill id", skills.map { it.id })
    val weights = exam.domains.sumOf { it.weight }
    if (weights != 100) problems += "the weights sum to $weights, not 100"

    unique("id", exam.cards.map { it.id } + exam.questionBank.map { it.id })
    unique("card front", exam.cards.map { normal(it.front) })
    unique("scenario", exam.questionBank.map { normal(it.scenario) })
    for (card in exam.cards) {
        id(card, "c")
        text("${card.id} front", card.front)
        text("${card.id} back", card.back)
    }
    for (question in exam.questionBank) {
        id(question, "q")
        text("${question.id} scenario", question.scenario)
        val wanted = when (question.select) {
            1 -> 4
            2 -> 5
            else -> null
        }
        if (wanted == null) problems += "${question.id}: select is neither 1 nor 2"
        if (wanted != null && question.options.size != wanted) problems += "${question.id}: not $wanted options"
        if (question.options.count { it.correct } != question.select) {
            problems += "${question.id}: wrong number of correct options"
        }
        for (option in question.options) {
            text("${question.id} option", option.text)
            text("${question.id} reason", option.reason)
        }
        val texts = listOf(question.scenario) + question.options.flatMap { listOf(it.text, it.reason) }
        if (texts.any(POINTS_AT_AN_OPTION::containsMatchIn)) problems += "${question.id}: points at an option"
    }
    return problems
}

private fun normal(text: String) = text.trim().lowercase().replace(SPACES, " ")
