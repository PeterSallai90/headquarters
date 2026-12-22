package app.headquarters.mobile.core

/** A key or write code. Anyone can create one; only :core can read it. */
class Secret(internal val bytes: ByteArray) {
    override fun toString(): String = TODO()
}
