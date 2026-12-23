package app.headquarters.mobile.core.exam

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable

/** How well the owner knew a card. The order is the order of the buttons and of the result. */
@Serializable
enum class Rating(val label: String) {
    @SerialName("knew")
    Knew("Knew it"),

    @SerialName("unsure")
    Unsure("Unsure"),

    @SerialName("didnt-know")
    DidntKnow("Didn't know"),
}

/**
 * One running card round. It never changes: every step gives a new one.
 *
 * @param domains the chosen domains
 * @param ratings one per card that was rated, in the order of [cards]
 */
internal data class CardRound(
    val domains: List<Domain>,
    val cards: List<Card>,
    val ratings: List<Rating> = emptyList(),
    val turned: Boolean = false,
) {
    /** The card shown now, null when all are rated. */
    val card: Card? get() = cards.getOrNull(ratings.size)

    fun turn() = copy(turned = !turned)

    fun rate(rating: Rating) = copy(ratings = ratings + rating, turned = false)
}
