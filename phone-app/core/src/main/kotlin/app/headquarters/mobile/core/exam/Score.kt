package app.headquarters.mobile.core.exam

/** One answered item. [known] is "Knew it" for a card and correct for a question. */
internal class Outcome(val skill: Skill, val known: Boolean)

data class SkillResult(val name: String, val known: Int, val total: Int)

/** Rounded, a half up. */
internal fun percent(part: Int, total: Int): Int = if (total == 0) 0 else (100 * part + total / 2) / total

/** The skills below 70 percent known, weakest first, ties in the order of the exam. */
internal fun weakSkills(outcomes: List<Outcome>, domains: List<Domain>): List<SkillResult> {
    val bySkill = outcomes.groupBy { it.skill.id }
    return domains.flatMap { it.skills }
        .mapNotNull { skill ->
            bySkill[skill.id]?.let { own -> SkillResult(skill.name, own.count { it.known }, own.size) }
        }
        // Exact, not from the rounded percentage.
        .filter { it.known * 100 < 70 * it.total }
        .sortedBy { it.known.toDouble() / it.total }
}

/**
 * The items of each domain of a round, in the order of the exam. Empty when only one domain was
 * chosen; a domain without an item is left out.
 */
internal fun <T> perDomain(items: List<T>, chosen: List<Domain>, skillOf: (T) -> Skill): List<Pair<Domain, List<T>>> {
    if (chosen.size < 2) return emptyList()
    val byDomain = items.groupBy { skillOf(it).domain.id }
    return chosen.mapNotNull { domain -> byDomain[domain.id]?.let { domain to it } }
}
