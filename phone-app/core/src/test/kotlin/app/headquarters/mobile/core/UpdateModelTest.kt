package app.headquarters.mobile.core

import java.io.File
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.delay
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

private const val ASKING = "Checking for an update..."
private const val AVAILABLE = "Version 0.0.44 is available"
private const val NEWEST = "You have the newest version"
private const val NOT_PUBLISHED = "No update found (nothing is published on your PCs)"
private const val NO_PC = "No update found (no PC could be asked)"
private const val CANCELLED = "Cancelled. Nothing was installed."
private const val DAMAGED = "The download is damaged. Nothing was installed."
private const val NOT_NEWER = "This file is not a newer version of this app. Nothing was installed."
private const val GONE = "This version is no longer on the PC. Nothing was installed."
private const val BUSY = "The PC is busy. Nothing was installed. Try again."
private const val NOT_STORED = "The phone could not store the download. Nothing was installed."
private const val CONFIRM = "Confirm in Android's install window. If it does not show, tap \"Check for update\"."
private const val INSTALLED = "Version 0.0.44 is installed. Open the app again."

private fun updating(source: UpdateSource? = null, body: suspend UpdateRig.() -> Unit) = test {
    val rig = if (source == null) UpdateRig() else UpdateRig(source)
    rig.use {
        it.body()
        assertTrue("escaped: ${it.crashes}", it.crashes.isEmpty())
    }
}

/** The buttons "Check for update", "Update" and "Cancel". */
private fun UpdateRig.buttons(check: Boolean, update: Boolean, cancel: Boolean) = assertEquals(
    "check, update, cancel at \"$message\"",
    listOf(check, update, cancel),
    listOf(state.canCheck, state.canUpdate, state.canCancel),
)

/** Shown, one PC, checked and an offer on the screen. */
private suspend fun UpdateRig.offered(pc: AppPc = AppPc()): AppPc {
    pc(offered = pc)
    model.show()
    checked(AVAILABLE)
    return pc
}

/** Asks again when the expected text may already be on the screen: waits for the new request first. */
private suspend fun UpdateRig.checkedAgain(pc: AppPc, expected: String) {
    val asked = pc.requests("/app").size
    model.check()
    until("a new request") { pc.requests("/app").size > asked }
    says(expected)
}

/** A source that answers without a network. */
private class FixedSource(private val download: Download) : UpdateSource {
    private val bytes = apk()

    override suspend fun app(address: String, key: Secret): ReadAnswer<PublishedApp> =
        ReadAnswer.Ok(PublishedApp(APP_ID, 44, "0.0.44", bytes.size.toLong(), sha(bytes)))

    override suspend fun apk(address: String, key: Secret, size: Long, to: File, progress: (Long) -> Unit) = download
}

class UpdateModelTest {
    // ---- criterion 4: only by tapping ----

    @Test
    fun `criterion 4 at the start the version is shown and nothing is asked`() = updating {
        val pc = pc()
        model.show()
        delay(500)
        assertEquals("Version 0.0.43", state.version)
        assertNull(message)
        assertNull(state.note)
        buttons(check = true, update = false, cancel = false)
        model.hide()
        model.show()
        delay(300)
        assertTrue(pc.relay.requests.toList().toString(), pc.relay.requests.isEmpty())
    }

    @Test
    fun `criterion 4 a check downloads nothing and one tap on Update downloads and installs once`() = updating {
        val pc = offered()
        buttons(check = true, update = true, cancel = false)
        delay(500)
        assertEquals(1, pc.requests("/app").size)
        assertTrue(pc.requests("/app/apk").isEmpty())
        assertTrue(packages.installs.isEmpty())
        model.update()
        model.update()
        says(INSTALLED)
        buttons(check = true, update = false, cancel = false)
        assertEquals(1, pc.requests("/app/apk").size)
        assertEquals("Bearer $READ_KEY", pc.requests("/app/apk").single().headers["authorization"])
        assertArrayEquals(pc.bytes, packages.inspected.single())
        assertArrayEquals(pc.bytes, packages.installs.single())
        until("the file to be deleted") { files().isEmpty() }
    }

    @Test
    fun `criterion 4 Update without an offer does nothing`() = updating {
        val pc = pc()
        model.show()
        model.update()
        delay(500)
        assertTrue(pc.relay.requests.isEmpty())
        assertTrue(packages.installs.isEmpty())
    }

    @Test
    fun `criterion 4 Android gets the file only while the app is visible`() = updating {
        offered()
        model.hide()
        model.update()
        until("the download to be checked") { packages.inspected.size == 1 }
        delay(500)
        assertTrue("installed while hidden", packages.installs.isEmpty())
        model.show()
        says(INSTALLED)
        assertEquals(1, packages.installs.size)
    }

    // ---- criterion 1: a damaged download ----

    private fun damaged(reply: (ByteArray) -> Reply) = updating {
        val pc = offered()
        pc.download = reply(pc.bytes)
        model.update()
        says(DAMAGED)
        buttons(check = true, update = false, cancel = false)
        until("the file to be deleted") { files().isEmpty() }
        assertTrue(packages.installs.isEmpty())
    }

    @Test
    fun `criterion 1 one different byte is a damaged download`() = damaged { bytes ->
        Reply(200, bytes = bytes.copyOf().also { it[100] = (it[100] + 1).toByte() })
    }

    @Test
    fun `criterion 1 a shorter file is a damaged download`() = damaged { bytes ->
        Reply(200, bytes = bytes.copyOf(bytes.size - 1))
    }

    @Test
    fun `criterion 1 a longer file is a damaged download`() = damaged { bytes ->
        Reply(200, bytes = bytes + 1.toByte())
    }

    @Test
    fun `criterion 1 a shorter file without a length is a damaged download`() = damaged { bytes ->
        Reply(200, bytes = bytes.copyOf(100), chunked = true)
    }

    @Test
    fun `criterion 1 a longer file without a length is a damaged download`() = damaged { bytes ->
        Reply(200, bytes = bytes + ByteArray(100_000), chunked = true)
    }

    @Test
    fun `criterion 1 a hash that does not fit the offer is a damaged download`() = updating {
        val pc = AppPc()
        pc.app = Reply(200, appBody(pc.bytes, sha256 = "0".repeat(64)))
        offered(pc)
        model.update()
        says(DAMAGED)
        until("the file to be deleted") { files().isEmpty() }
        assertTrue(packages.installs.isEmpty())
    }

    // ---- criterion 2: what the file itself says ----

    private fun notNewer(says: AppVersion?) = updating {
        offered()
        packages.fileSays = says
        model.update()
        says(NOT_NEWER)
        buttons(check = true, update = false, cancel = false)
        until("the file to be deleted") { files().isEmpty() }
        assertEquals(1, packages.inspected.size)
        assertTrue(packages.installs.isEmpty())
    }

    @Test
    fun `criterion 2 a file with another application ID is not installed`() =
        notNewer(AppVersion("$APP_ID.ci", 44, "0.0.44"))

    @Test
    fun `criterion 2 a file with a lower version code is not installed`() =
        notNewer(AppVersion(APP_ID, 42, "0.0.42"))

    @Test
    fun `criterion 2 a file with the installed version code is not installed`() =
        notNewer(AppVersion(APP_ID, 43, "0.0.43"))

    @Test
    fun `criterion 2 a file that is no readable APK is not installed`() = notNewer(null)

    // ---- criterion 5 and the screen flow: the check ----

    @Test
    fun `criterion 5 while the PCs are asked no button is offered`() = updating {
        val pc = pc()
        val release = java.util.concurrent.CountDownLatch(1)
        pc.relay.handler = {
            if (it.path == "/events") {
                connectedReply()
            } else {
                release.await(10, java.util.concurrent.TimeUnit.SECONDS)
                Reply(200, appBody(pc.bytes))
            }
        }
        model.check()
        says(ASKING)
        buttons(check = false, update = false, cancel = false)
        release.countDown()
        says(AVAILABLE)
    }

    @Test
    fun `criterion 5 the same and a lower version mean the newest is installed`() = updating {
        val pc = pc()
        for ((code, name) in listOf(43 to "0.0.43", 1 to "0.0.1")) {
            pc.code = code
            pc.version = name
            checkedAgain(pc, NEWEST)
            buttons(check = true, update = false, cancel = false)
            assertNull(state.note)
        }
    }

    @Test
    fun `criterion 5 nothing published or an old relay is said plainly`() = updating {
        val pc = pc()
        pc.app = Reply(404, """{"error":"not found"}""")
        checked(NOT_PUBLISHED)
        buttons(check = true, update = false, cancel = false)
        assertNull(state.note)
    }

    @Test
    fun `criterion 5 an app with another application ID counts as nothing published`() = updating {
        val pc = pc()
        pc.app = Reply(200, appBody(pc.bytes, id = "$APP_ID.ci"))
        checked(NOT_PUBLISHED)
    }

    @Test
    fun `criterion 5 without a PC nothing can be asked`() = updating {
        model.show()
        checked(NO_PC)
        buttons(check = true, update = false, cancel = false)
        assertNull(state.note)
    }

    @Test
    fun `criterion 5 a PC that is off is said plainly`() = updating {
        rig.add("a", offAddress(), "Desk")
        checked(NO_PC)
        buttons(check = true, update = false, cancel = false)
        assertNull(state.note)
    }

    @Test
    fun `criterion 5 an error or an invalid answer is said plainly`() = updating {
        val pc = pc()
        for (reply in listOf(
            Reply(500, """{"error":"the published app cannot be used"}"""),
            Reply(200, "not JSON"),
            Reply(200, "{}"),
            Reply(200, appBody(pc.bytes, code = -1)),
            Reply(302, headers = mapOf("Location" to "${pc.relay.address}/app")),
        )) {
            pc.app = reply
            checkedAgain(pc, NO_PC)
            assertNull(state.note)
        }
        assertTrue(rig.stored(PcId("a")).let { !it.readKeyRejected && it.lockedUntil == 0L })
    }

    @Test
    fun `criterion 5 a PC whose key is rejected or that is locked gets no app request`() = updating {
        val rejected = pc("a", "Desk")
        val locked = pc("b", "Laptop")
        rig.store.save(rig.stored(PcId("a")).copy(readKeyRejected = true))
        rig.store.save(rig.stored(PcId("b")).copy(lockedUntil = rig.time + 600_000))
        checked(NO_PC)
        assertTrue(rejected.requests("/app").isEmpty())
        assertTrue(locked.requests("/app").isEmpty())
    }

    @Test
    fun `criterion 5 a rejected key and a lockout from the app request are remembered`() = updating {
        val desk = pc("a", "Desk")
        val laptop = pc("b", "Laptop")
        desk.app = Reply(401)
        laptop.app = Reply(429, headers = mapOf("Retry-After" to "600"))
        checked(NO_PC)
        until("both to be recorded") {
            rig.stored(PcId("a")).readKeyRejected && rig.stored(PcId("b")).lockedUntil > rig.time
        }
    }

    @Test
    fun `the highest version wins and the others that could not be asked are named`() = updating {
        rig.add("a", offAddress(), "Old one")
        val low = pc("b", "Desk", AppPc(apk(seed = 2)))
        val high = pc("c", "Laptop", AppPc(apk(seed = 3), code = 45, version = "0.0.45"))
        val broken = pc("d", "Tower")
        broken.app = Reply(500)
        packages.fileSays = AppVersion(APP_ID, 45, "0.0.45")
        model.show()
        checked("Version 0.0.45 is available")
        assertEquals("Not asked: Old one, Tower", state.note)
        model.update()
        says("Version 0.0.45 is installed. Open the app again.")
        assertTrue(low.requests("/app/apk").isEmpty())
        assertEquals(1, high.requests("/app/apk").size)
    }

    @Test
    fun `on a tie the first PC of the list is used`() = updating {
        val first = pc("a", "Desk", AppPc(apk(seed = 2)))
        val second = pc("b", "Laptop", AppPc(apk(seed = 3)))
        model.show()
        checked(AVAILABLE)
        model.update()
        says(INSTALLED)
        assertEquals(1, first.requests("/app/apk").size)
        assertTrue(second.requests("/app/apk").isEmpty())
    }

    @Test
    fun `the note stays with each result while one PC could be asked`() = updating {
        rig.add("a", offAddress(), "Old one")
        val pc = pc("b", "Desk")
        pc.app = Reply(404)
        checked(NOT_PUBLISHED)
        assertEquals("Not asked: Old one", state.note)
    }

    @Test
    fun `a PC that was removed while it answered does not count`() = updating {
        val pc = pc()
        val release = java.util.concurrent.CountDownLatch(1)
        pc.relay.handler = {
            if (it.path == "/events") {
                connectedReply()
            } else {
                release.await(10, java.util.concurrent.TimeUnit.SECONDS)
                Reply(200, appBody(pc.bytes))
            }
        }
        model.check()
        until("the app request") { pc.requests("/app").size == 1 }
        rig.store.remove(PcId("a"))
        release.countDown()
        until("the check to end") { state.canCheck }
        buttons(check = true, update = false, cancel = false)
    }

    @Test
    fun `the read keys are wiped after use`() = updating {
        offered()
        model.update()
        says(INSTALLED)
        until("the keys to be wiped") { box.opened.all { key -> key.all { it == 0.toByte() } } }
        assertTrue("${box.opened.size} keys", box.opened.size >= 2)
    }

    // ---- the download ----

    @Test
    fun `the download shows whole percent rounded down and can be cancelled`() = updating {
        val pc = AppPc(apk(300_000))
        offered(pc)
        val stalled = Stalled(pc.bytes, 100_000)
        pc.download = stalled.reply
        model.update()
        says("Downloading version 0.0.44... 33 %")
        buttons(check = false, update = false, cancel = true)
        model.cancel()
        says(CANCELLED)
        buttons(check = true, update = true, cancel = false)
        stalled.release()
        until("the file to be deleted") { files().isEmpty() }
        assertTrue(packages.installs.isEmpty())
        pc.download = null
        model.update()
        says(INSTALLED)
    }

    @Test
    fun `the download goes on while the app is not visible`() = updating {
        val pc = AppPc(apk(300_000))
        offered(pc)
        val stalled = Stalled(pc.bytes, 100_000)
        pc.download = stalled.reply
        model.update()
        says("Downloading version 0.0.44... 33 %")
        model.hide()
        stalled.release()
        until("the download to be checked") { packages.inspected.size == 1 }
        assertTrue(packages.installs.isEmpty())
        model.show()
        says(INSTALLED)
    }

    @Test
    fun `a large download arrives complete`() = updating {
        val pc = offered(AppPc(apk(8 * 1024 * 1024)))
        model.update()
        says(INSTALLED)
        assertArrayEquals(pc.bytes, packages.installs.single())
    }

    @Test
    fun `an ended connection names the status and offers Update again`() = updating {
        val pc = offered()
        pc.download = Reply(200, bytes = pc.bytes.copyOf(100), declared = pc.bytes.size.toLong())
        model.update()
        says("The download stopped: offline. Nothing was installed.")
        buttons(check = true, update = true, cancel = false)
        until("the file to be deleted") { files().isEmpty() }
        pc.download = Reply(401)
        model.update()
        says("The download stopped: key rejected. Nothing was installed.")
        assertTrue(packages.installs.isEmpty())
    }

    @Test
    fun `a version that is gone is said plainly`() = updating {
        val pc = offered()
        pc.download = Reply(404, """{"error":"not found"}""")
        model.update()
        says(GONE)
        buttons(check = true, update = false, cancel = false)
    }

    @Test
    fun `a busy PC offers Update again`() = updating {
        val pc = offered()
        pc.download = Reply(503, """{"error":"busy"}""")
        model.update()
        says(BUSY)
        buttons(check = true, update = true, cancel = false)
    }

    @Test
    fun `a download that cannot be stored is said plainly`() = updating(FixedSource(Download.NotStored)) {
        val pc = pc()
        model.show()
        checked(AVAILABLE)
        model.update()
        says(NOT_STORED)
        buttons(check = true, update = false, cancel = false)
        assertTrue(packages.installs.isEmpty())
        assertTrue(pc.requests("/app/apk").isEmpty())
    }

    @Test
    fun `leftovers in the folder are deleted when the model is created and before a download`() = updating {
        folder.mkdirs()
        File(folder, "left.apk").writeText("x")
        offered()
        until("the old file to be deleted") { files().isEmpty() }
        File(folder, "later.apk").writeText("x")
        packages.gate = CompletableDeferred()
        model.update()
        says(CONFIRM)
        assertTrue(files().toString(), files().none { it.name == "later.apk" })
        assertTrue(files().size <= 1)
    }

    // ---- what Android answers ----

    @Test
    fun `while Android asks, a new check gives the session up`() = updating {
        offered()
        packages.gate = CompletableDeferred()
        model.update()
        says(CONFIRM)
        buttons(check = true, update = false, cancel = false)
        model.check()
        says(AVAILABLE)
        until("the session to be given up") { packages.givenUp.size == 1 }
        until("the file to be deleted") { files().isEmpty() }
    }

    @Test
    fun `each answer of Android has its text and buttons and the file is deleted`() = updating {
        val pc = offered()
        val cases = listOf(
            Triple(InstallResult.Cancelled, "Not installed. You still have version 0.0.43.", true),
            Triple(
                InstallResult.OtherSignature,
                "Android refused this version: it was signed with another key. Nothing was changed.",
                false,
            ),
            Triple(InstallResult.NoSpace, "Not enough free space on the phone. Nothing was installed.", false),
            Triple(InstallResult.Refused, "Android did not install this version. Nothing was changed.", false),
            Triple(InstallResult.Installed, INSTALLED, false),
        )
        for ((result, text, again) in cases) {
            checkedAgain(pc, AVAILABLE)
            packages.result = result
            model.update()
            says(text)
            buttons(check = true, update = again, cancel = false)
            until("the file to be deleted") { files().isEmpty() }
        }
        assertEquals(cases.size, packages.installs.size)
    }
}
