package app.headquarters.mobile.core

import kotlinx.serialization.Serializable

/** Message text: never part of a text made from an object that holds it (ADR 0017, rule 16). */
@JvmInline
@Serializable
value class PrivateText(val value: String) {
    override fun toString(): String = "***"
}

@Serializable
data class Answer(val text: PrivateText, val from: String, val at: String)

/** One message as the relay sends it. */
@Serializable
data class Message(
    val id: String,
    val session: String,
    val account: String?,
    val text: PrivateText,
    val choices: List<PrivateText>,
    val from: String,
    val created: String,
    val state: String,
    val kind: String?,
    val answer: Answer?,
)
