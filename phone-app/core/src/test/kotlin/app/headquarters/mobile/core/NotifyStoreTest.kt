package app.headquarters.mobile.core

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** `notify.json` and `notified.json` (#116, ADR 0020 rules 9 and 10). */
class NotifyStoreTest {
    private fun SyncRig.json(name: String) =
        Json.parseToJsonElement(folder.resolve(name).readText()).jsonObject

    private fun SyncRig.ids(pc: String, list: String) =
        json("notified.json").getValue("pcs").jsonObject.getValue(pc).jsonObject.getValue(list).jsonArray
            .map { it.jsonPrimitive.content }

    @Test
    fun `116 the settings are stored in notify json, without names or addresses`() = syncTest {
        add("a", ONE, "Desk")
        start()
        settle()
        notify.turnOn()
        notify.setTextOnLockScreen(true)
        settle()
        val stored = json("notify.json")
        assertEquals("1", stored.getValue("version").jsonPrimitive.content)
        assertEquals("true", stored.getValue("on").jsonPrimitive.content)
        assertEquals("true", stored.getValue("textOnLockScreen").jsonPrimitive.content)
        start()
        settle()
        assertTrue(notify.state.value.on)
        assertTrue(notify.state.value.textOnLockScreen)
    }

    @Test
    fun `116 AC1 what was notified is stored per PC as ids only`() = syncTest {
        add("a", ONE, "Desk")
        one.put(openAsk("q", "Zebra session", "very private words"))
        background()
        until("the notification") { platform.posted.isNotEmpty() }
        pass(1_000)
        assertEquals(listOf("q"), ids("a", "own"))
        val text = folder.resolve("notified.json").readText()
        for (secret in listOf("private words", "Zebra", "Desk", "tailnet")) assertFalse(secret, secret in text)
    }

    @Test
    fun `116 AC3 the ids of a summary are stored as summed`() = syncTest {
        add("a", ONE, "Desk")
        one.putAll((1..200).map { openAsk("q$it", minute = it) })
        background()
        until("the summary") { platform.posted.isNotEmpty() }
        pass(1_000)
        assertEquals(200, ids("a", "summed").size)
        start()
        notify.serviceStarted()
        pass(5_000)
        assertEquals(1, platform.posted.size)
    }

    @Test
    fun `116 AC1 a file of version 1 is read, so that an app update does not notify again`() = syncTest {
        add("a", ONE, "Desk")
        folder.resolve("notify.json").writeText("""{"version":1,"on":true,"textOnLockScreen":false}""")
        folder.resolve("notified.json")
            .writeText("""{"version":1,"pcs":{"a":{"own":["q"],"summed":["r"],"keyRejected":false}}}""")
        one.put(openAsk("q"), openAsk("r", minute = 1), openAsk("new", minute = 2))
        start()
        notify.serviceStarted()
        until("the new one") { platform.posted.isNotEmpty() }
        pass(5_000)
        assertEquals(listOf("q:a:new"), platform.posted.map { it.tag })
    }

    @Test
    fun `116 AC7 a damaged notify json means off`() = syncTest {
        add("a", ONE, "Desk")
        folder.resolve("notify.json").writeText("{ not json")
        start()
        settle()
        assertFalse(notify.state.value.on)
        assertFalse(notify.wanted.value)
        notify.startIfWanted()
        assertEquals(0, platform.starts)
        notify.turnOn()
        settle()
        assertTrue(notify.state.value.on)
    }

    @Test
    fun `116 AC1 a damaged notified json means nothing notified yet`() = syncTest {
        add("a", ONE, "Desk")
        folder.resolve("notified.json").writeText("{ not json")
        one.put(openAsk("q"))
        background()
        until("the notification") { platform.posted.isNotEmpty() }
        pass(1_000)
        assertEquals(listOf("q"), ids("a", "own"))
    }

    @Test
    fun `116 AC7 switching off empties what was notified, and on again notifies the open questions`() = syncTest {
        add("a", ONE, "Desk")
        one.put(openAsk("q"))
        background()
        until("the notification") { platform.posted.isNotEmpty() }
        pass(1_000)
        notify.turnOff()
        pass(1_000)
        val file = folder.resolve("notified.json")
        assertTrue(!file.exists() || "\"q\"" !in file.readText())
        platform.shown.clear()
        notify.turnOn()
        pass(2_000)
        assertTrue("q:a:q" in platform.shown)
    }
}
