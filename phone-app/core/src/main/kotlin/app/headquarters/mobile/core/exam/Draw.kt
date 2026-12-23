package app.headquarters.mobile.core.exam

import kotlin.random.Random

/** @param cut a domain had fewer items than its share, so others gave more */
private class Shares(val counts: List<Int>, val cut: Boolean)

/**
 * How many items each domain gives, by the weights: rounded down, then one each to the largest
 * remainders (on a tie the earlier domain). What a domain cannot give is shared again among the
 * others. The sum is min(number, sum of room).
 */
internal fun shares(number: Int, weights: List<Int>, room: List<Int>): List<Int> =
    sharesOf(number, weights, room).counts

private fun sharesOf(number: Int, weights: List<Int>, room: List<Int>): Shares {
    val counts = IntArray(weights.size)
    var left = minOf(number, room.sum())
    var cut = false
    var first = true
    while (left > 0) {
        val open = weights.indices.filter { counts[it] < room[it] }
        val total = open.sumOf { weights[it] }
        if (total <= 0) break
        val share = open.associateWith { left * weights[it] / total }.toMutableMap()
        val missing = left - share.values.sum()
        // A stable sort: on a tie the earlier domain stays first.
        for (i in open.sortedByDescending { left * weights[it] % total }.take(missing)) {
            share[i] = share.getValue(i) + 1
        }
        for (i in open) {
            val given = minOf(share.getValue(i), room[i] - counts[i])
            if (first && given < share.getValue(i)) cut = true
            counts[i] += given
            left -= given
        }
        first = false
    }
    return Shares(counts.toList(), cut)
}

class Drawn<T>(val items: List<T>, val filledUp: Boolean)

/** A random draw from the chosen [domains]; in each domain the items of a lower [rank] come first. */
fun <T : ExamItem> draw(
    items: List<T>,
    domains: List<Domain>,
    number: Int,
    random: Random,
    rank: (T) -> Int = { 0 },
): Drawn<T> {
    // A stable sort, so equal ranks stay in random order.
    val byDomain = items.shuffled(random).sortedBy(rank).groupBy { it.skill.domain.id }
    val pools = domains.map { byDomain[it.id].orEmpty() }
    val shares = sharesOf(number, domains.map { it.weight }, pools.map { it.size })
    val taken = pools.flatMapIndexed { i, pool -> pool.take(shares.counts[i]) }
    return Drawn(taken.shuffled(random), shares.cut)
}
