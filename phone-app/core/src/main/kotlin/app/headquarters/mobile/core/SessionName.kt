package app.headquarters.mobile.core

/**
 * The name by which messages and listeners are grouped (#115, requirements section 2). The same rule
 * as normSession in tools/channel/relay.ts, which the desk uses: change both together (ADR 0017).
 */
fun sessionKey(name: String): String {
    val trimmed = name.trim(::isSpace)
    return collapsed(withoutTrailingBracket(trimmed)).lowercase()
}

/**
 * White space as JavaScript counts it. Kotlin's and Java's own tests differ from it, so the
 * characters are listed.
 */
private fun isSpace(c: Char): Boolean = when (c.code) {
    in 0x09..0x0D, 0x20, 0xA0, 0x1680, in 0x2000..0x200A, 0x2028, 0x2029, 0x202F, 0x205F, 0x3000, 0xFEFF -> true
    else -> false
}

/** As /\s*\([^)]*\)$/, in linear time; the spaces before the bracket are left to [collapse]. */
private fun withoutTrailingBracket(name: String): String {
    if (!name.endsWith(')')) return name
    val earlier = name.lastIndexOf(')', name.length - 2)
    val open = name.indexOf('(', earlier + 1)
    return if (open < 0) name else name.substring(0, open)
}

/** Each run of white space becomes one space; none stays at the ends. */
internal fun collapsed(name: String): String = buildString {
    var space = false
    for (c in name) {
        if (isSpace(c)) {
            space = isNotEmpty()
        } else {
            if (space) append(' ')
            space = false
            append(c)
        }
    }
}
