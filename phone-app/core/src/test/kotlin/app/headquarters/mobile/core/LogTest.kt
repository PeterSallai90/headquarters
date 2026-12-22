package app.headquarters.mobile.core

import java.io.ByteArrayOutputStream
import java.io.PrintStream
import java.time.ZoneOffset
import java.util.logging.Handler
import java.util.logging.LogRecord
import java.util.logging.Logger
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

private const val NAME = "Zephyr-Desk"
private const val HOST = "zephyr-hidden-host"

class LogTest {
    /** Everything written to the system log while [block] runs. */
    private suspend fun captured(block: suspend () -> Unit): String {
        val bytes = ByteArrayOutputStream()
        val stream = PrintStream(bytes, true)
        val records = StringBuffer()
        val handler = object : Handler() {
            override fun publish(record: LogRecord) {
                records.append(record.message).append(record.parameters?.joinToString()).append(record.thrown?.stackTraceToString())
            }

            override fun flush() {}

            override fun close() {}
        }
        val out = System.out
        val err = System.err
        System.setOut(stream)
        System.setErr(stream)
        Logger.getLogger("").addHandler(handler)
        try {
            block()
        } finally {
            System.setOut(out)
            System.setErr(err)
            Logger.getLogger("").removeHandler(handler)
        }
        return bytes.toString() + records
    }

    @Test
    fun `AC9 failed requests leave no key, address or name in the log or in error messages`() = test {
        val certificate = FakeRelay(TestCerts.expired) { connectedReply() }
        val rejecting = FakeRelay { Reply(401, "unauthorized $READ_KEY") }
        val garbage = FakeRelay { Reply(200, "$READ_KEY $WRITE_CODE") }
        val dropping = FakeRelay { Reply(0, drop = true) }
        val relays = listOf(certificate, rejecting, garbage, dropping)
        val addresses = relays.map { it.address } + "https://$HOST.invalid"
        val messages = mutableListOf<String>()
        try {
            val log = captured {
                Rig().use { rig ->
                    val ids = addresses.mapIndexed { i, address -> rig.add("id-$i", address, name = "$NAME-$i") }
                    val model = rig.model()
                    model.open()
                    model.await("all checked") { s ->
                        val done = setOf("certificate error", "key rejected", "not a channel relay", "offline")
                        s.pcs.size == ids.size && s.pcs.all { it.status in done }
                    }
                    messages += model.state.value.pcs.flatMap { listOfNotNull(it.status, it.note) }
                    for (id in ids) {
                        model.editPc(id)
                        model.await("the PC screen") { it.editor?.id == id }
                        model.checkWriteCode()
                        val state = model.await("a result") { it.editor?.result != null }
                        messages += listOfNotNull(state.editor?.result, state.message)
                        messages += state.editor?.errors?.values.orEmpty()
                        model.close()
                        model.await("the list") { it.editor == null }
                    }
                    assertTrue("crashed: ${rig.crashes}", rig.crashes.isEmpty())
                }
            }
            val secrets = listOf(READ_KEY, WRITE_CODE, NAME, HOST) + addresses.map { it.removePrefix("https://") }
            for (secret in secrets) {
                assertFalse("$secret in the log", secret in log)
                for (message in messages) assertFalse("$secret in $message", secret in message)
            }
        } finally {
            relays.forEach { it.close() }
        }
    }

    @Test
    fun `AC8 message text is in no log and in no toString of the screens`() = test {
        val words = "secret-words-Pq8Lm3"
        val fake = ChannelFake()
        fake.put(
            message(
                "x", "Project C", "$words text", kind = "question", choices = listOf("$words choice"),
            ),
            message(
                "y", "Project C", "$words more", kind = "question", state = "answered",
                answer = Answer(PrivateText("$words answer"), "phone", created(1)),
            ),
        )
        var broken = false
        val relay = FakeRelay { request -> if (broken) Reply(200, "$words not json") else fake.http(request) }
        val texts = mutableListOf<String>()
        val log = captured {
            Rig().use { rig ->
                rig.add("a", relay.address, name = "Desk")
                val main = Dispatchers.Default.limitedParallelism(1)
                val scope = CoroutineScope(SupervisorJob() + main)
                try {
                    val sync = MessageSync(
                        rig.store, rig.box, rig.checker, rig.cache, RelayHttp(TestCerts.trust), scope, Dispatchers.IO,
                    ) { rig.time }
                    val model = MessagesModel(rig.store, sync, scope, Dispatchers.IO, ZoneOffset.UTC)
                    withContext(main) { model.show() }
                    val list = withTimeout(30_000) { model.state.first { it.threads.isNotEmpty() } }
                    withContext(main) { model.openThread(list.threads.single().key) }
                    val open = withTimeout(30_000) { model.state.first { it.thread != null } }
                    texts += list.toString()
                    texts += open.toString()
                    texts += fake.all.toString()
                    withContext(main) { model.hide() }
                    broken = true
                    withContext(main) { model.show() }
                    withContext(main) { model.refresh() }
                    val failed = withTimeout(30_000) {
                        model.state.first { s -> s.notices.any { "not a channel relay" in it } }
                    }
                    texts += failed.toString()
                    withContext(main) { model.hide() }
                } finally {
                    scope.cancel()
                }
            }
        }
        relay.close()
        assertFalse("message text in the log", words in log)
        assertFalse("key in the log", READ_KEY in log)
        for (text in texts) {
            assertFalse("message text in $text", words in text)
            assertFalse("key in $text", READ_KEY in text)
        }
    }
}
