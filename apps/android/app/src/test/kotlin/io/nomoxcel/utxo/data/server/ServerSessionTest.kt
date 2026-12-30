package io.nomoxcel.utxo.data.server

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.Json
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.io.File
import java.net.ServerSocket
import java.nio.file.Files
import javax.crypto.spec.SecretKeySpec
import kotlin.concurrent.thread

/** Signing in, staying signed in, sending by itself, and what is on the phone's disk, against a real server. */
class ServerSessionTest {
    private lateinit var server: TestServer
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private val folder = Files.createTempDirectory("nomoxcel-session-test-").toFile()

    @Before fun start() { server = TestServer(); server.join(server.signIn(), "alex") }
    @After fun stop() { scope.cancel(); server.close(); folder.deleteRecursively() }

    private class Saved(var text: String? = null) : AccountShelf {
        override fun read() = text
        override fun write(value: String): Boolean { text = value; return true }
    }

    /** The app on one phone, from its saved sign-in to its background sending. */
    private inner class App(val saved: Saved = Saved(), val shelf: Shelf = MemoryShelf()) {
        val store = RecordStore(shelf)
        val session = ServerSession(saved, store, allowHttp = true)
        val syncer = Syncer(session, store, scope)
        suspend fun signedIn(who: String = "owner") = apply { session.useAddress(server.url); session.signInWithPassword(who, TEST_PASSWORD); assertTrue(syncer.run()) }
        suspend fun fund(name: String) = store.create("fund", json("name" to name))
        val funds get() = store.ledger.value.records("fund").map { it.str("name") }
        suspend fun sent() = withTimeout(10_000) { store.ledger.first { it.edits.isEmpty() } }
    }

    private fun problem(work: suspend () -> Unit): String = assertThrows(SignInProblem::class.java) { runBlocking { work() } }.message!!

    @Test fun `only a NoMoXcel server over an encrypted address is taken as one`() = runBlocking<Unit> {
        val app = App()
        assertTrue(problem { app.session.useAddress("not an address") }.contains("isn't an address"))
        ServerSocket(0).use { other ->
            thread(isDaemon = true) {
                runCatching {
                    other.accept().use { c ->
                        c.getInputStream().bufferedReader().run { while (!readLine().isNullOrEmpty()) Unit }
                        c.getOutputStream().write("HTTP/1.1 200 OK\r\nContent-Length: 6\r\n\r\nrouter".toByteArray())
                    }
                }
            }
            assertTrue(problem { app.session.useAddress("http://127.0.0.1:${other.localPort}") }.contains("isn't NoMoXcel"))
        }
        assertEquals("", app.session.account.value.address)
        app.session.useAddress("${server.url}/")
        assertEquals(server.url, app.session.account.value.address)
        assertTrue(problem { ServerSession(Saved(), app.store).useAddress(server.url) }.contains("isn't an address"))
    }

    @Test fun `a password sign-in lasts until signing out, which leaves nothing behind`() = runBlocking<Unit> {
        val shelf = MemoryShelf(); val app = App(shelf = shelf)
        app.session.useAddress(server.url)
        assertEquals("That username or password is not right.", problem { app.session.signInWithPassword("owner", "wrong password here") })
        assertFalse(app.session.account.value.signedIn)
        app.session.signInWithPassword(" Owner ", TEST_PASSWORD)
        assertEquals("home", app.session.account.value.household?.slug)
        app.fund("Trip"); assertTrue(app.syncer.run())
        val again = App(app.saved, MemoryShelf(shelf.kept)); again.store.open()
        assertTrue(again.session.account.value.signedIn); assertEquals(listOf("Trip"), again.funds)
        val token = again.session.account.value.token
        again.session.signOut()
        assertEquals(Account(address = server.url), again.session.account.value); assertEquals(Ledger(), again.store.ledger.value)
        assertFalse(app.saved.text!!.contains(token!!))
        val old = ServerHttp(again.session.http()!!.address, { token })
        assertEquals(401, assertThrows(ApiError::class.java) { runBlocking { old.send("GET", "/me/profile", null) } }.status)
    }

    @Test fun `a change is sent by itself, and waits when the server is gone`() = runBlocking<Unit> {
        val app = App().signedIn()
        app.syncer.start()
        app.fund("Trip"); app.sent()
        assertEquals(listOf("Trip"), App().signedIn("alex").funds)
        server.close()
        app.fund("House")
        withTimeout(10_000) { app.syncer.state.first { it.problem != null } }
        assertTrue(app.syncer.state.value.problem!!.startsWith("Your server didn't answer")); assertEquals(false, app.syncer.state.value.reached)
        assertEquals(1, app.store.ledger.value.edits.size); assertTrue("still signed in", app.session.account.value.signedIn)
        assertEquals(setOf("Trip", "House"), app.funds.toSet())
        assertFalse("not while something is unsent", app.store.forget()); assertEquals(2, app.funds.size)
    }

    @Test fun `when the server ends a sign-in, unsent changes wait for the same person`() = runBlocking<Unit> {
        val app = App().signedIn()
        app.session.http()!!.send("POST", "/auth/logout", null)
        app.fund("Trip"); app.syncer.run()
        assertFalse(app.session.account.value.signedIn); assertEquals(1, app.store.ledger.value.edits.size)
        app.signedIn(); assertEquals(0, app.store.ledger.value.edits.size)
        app.session.expired(); app.store.create("fund", json("name" to "Not alex's"))
        // Someone else is asked before those are dropped, and isn't signed in until they answer.
        fun ask() = assertThrows(OtherPersonsChanges::class.java) { runBlocking { app.session.signInWithPassword("alex", TEST_PASSWORD) } }
        val asked = ask()
        assertEquals(1, asked.count); assertFalse(app.session.account.value.signedIn)
        app.session.decline(asked)
        assertEquals(401, assertThrows(ApiError::class.java) { runBlocking { app.session.signInAnyway(asked) } }.status)
        assertEquals(setOf("Trip", "Not alex's"), app.funds.toSet())
        app.session.signInAnyway(ask()); assertTrue(app.syncer.run())
        assertEquals("alex", app.session.account.value.username); assertEquals(listOf("Trip"), app.funds)
    }

    @Test fun `another address asks for the password again and loses nothing`() = runBlocking<Unit> {
        val app = App().signedIn(); app.fund("Trip")
        val token = app.session.account.value.token
        app.session.useAddress(server.url)
        assertEquals("the same address changes nothing", token, app.session.account.value.token)
        // The same server by another name, as .local and StartTunnel are.
        val other = server.url.replace("127.0.0.1", "localhost")
        assertThrows(Unreachable::class.java) { runBlocking { app.session.useAddress("http://127.0.0.1:1") } }
        assertTrue("still signed in while the new one doesn't answer", app.session.account.value.signedIn)
        app.session.useAddress(other)
        app.session.account.value.let { assertEquals(other, it.address); assertNull(it.token); assertEquals("", it.trying) }
        assertFalse(app.saved.text!!.contains(token!!))
        assertEquals(1, app.store.ledger.value.edits.size); assertEquals(listOf("Trip"), app.funds)
    }

    @Test fun `an address that didn't answer yet is remembered, and nothing is signed in there`() = runBlocking<Unit> {
        val app = App()
        assertThrows(Unreachable::class.java) { runBlocking { app.session.useAddress("http://127.0.0.1:1/app") } }
        val again = App(app.saved)
        assertEquals("", again.session.account.value.address); assertEquals("http://127.0.0.1:1", again.session.account.value.trying)
        assertTrue(problem { again.session.useAddress("[Interface]\nPrivateKey = not-a-real-key") }.contains("WireGuard"))
        assertFalse(app.saved.text!!.contains("Interface"))
        again.session.useAddress(server.url)
        assertEquals("", again.session.account.value.trying)
    }

    @Test fun `the copy on disk is sealed, can be removed, and starts over when its key is lost`() = runBlocking<Unit> {
        val file = File(folder, "records.sealed"); var key = SecretKeySpec(ByteArray(32) { 7 }, "AES")
        val app = App(shelf = SealedFileShelf(file) { key }).signedIn()
        app.fund("A name to look for"); assertTrue(app.syncer.run())
        assertFalse(file.readBytes().decodeToString().contains("A name"))
        val again = App(app.saved, SealedFileShelf(file) { key }); again.store.open(); assertEquals(listOf("A name to look for"), again.funds)
        assertTrue(again.store.forget()); assertEquals(0, again.funds.size)
        assertTrue(again.syncer.run()); assertEquals(1, again.funds.size)
        key = SecretKeySpec(ByteArray(32) { 8 }, "AES")
        val lost = App(app.saved, SealedFileShelf(file) { key }); lost.syncer.start()
        withTimeout(10_000) { lost.syncer.opened.first { it } }
        lost.fund("Made after"); lost.sent()
        assertEquals(setOf("A name to look for", "Made after"), lost.funds.toSet())
    }

    @Test fun `prices come from the server and stay when it is gone`() = runBlocking<Unit> {
        val file = File(folder, "prices.json"); val asked = mutableListOf<String>()
        val days = listOf("2024-01-01" to "40000.5", "2024-01-02" to "50000", "2024-01-03" to "45000")
        var up = true
        val net = Sender { _, path, _ ->
            asked += path
            if (!up) throw Unreachable(Unreachable.Reason.OFFLINE)
            if (path == "/btc/price") json("usd" to "61000.25") else json("days" to days.filter { it.first >= path.substringAfter("from=", "") }.map { json("date" to it.first, "usd" to it.second) })
        }
        val p = Prices(file) { net }
        assertNull(p.spot.value); p.refresh(); assertEquals(61000.25, p.spot.value)
        assertEquals(3, p.history(0)!!.size); assertEquals(50000.0 to "2024-01-02", p.highest()!!.let { it.usd to it.day.toString() })
        assertEquals("only what is new", "/btc/history?from=2024-01-03", asked.last())
        up = false
        val later = Prices(file) { net }; later.refresh()
        assertEquals(61000.25, later.spot.value); assertEquals(listOf(40000.5, 45000.0), later.history(0, maxPoints = 2)!!.map { it.priceUsdPerBtc })
        assertNull(Prices(File(folder, "none.json")) { null }.history(0))
    }

    private class KeyHere(val key: ByteArray) : NostrSigner {
        override val pubkeyHex = NostrEvent.pubkeyOf(key)
        override suspend fun signEvent(unsignedEventJson: String): String {
            val e = Json.decodeFromString(NostrEvent.serializer(), unsignedEventJson)
            assertEquals("only ever a sign-in", 27235, e.kind)
            return Json { encodeDefaults = true }.encodeToString(NostrEvent.serializer(), NostrEvent.create(key, e.kind, e.content, e.tags))
        }
    }
    private fun newKey() = ByteArray(32).also { java.security.SecureRandom().nextBytes(it) }

    @Test fun `a Nostr key signs in to its own account and no other`() = runBlocking<Unit> {
        val mine = KeyHere(newKey())
        TestServer(key = mine.pubkeyHex).use { s ->
            val app = App(); app.session.useAddress(s.url)
            app.session.signInWithNostr(mine)
            assertEquals("owner", app.session.account.value.username); assertEquals("home", app.session.account.value.household?.slug)
            assertEquals(listOf(mine.pubkeyHex), app.session.account.value.npubs.map(::amberPubkeyToHex))
            val other = App(); other.session.useAddress(s.url)
            assertTrue(problem { other.session.signInWithNostr(KeyHere(newKey())) }.contains("has no account here"))
            assertFalse(other.session.account.value.signedIn)
            assertEquals("The signer didn't sign. Try again and approve the request.", problem {
                other.session.signInWithNostr(object : NostrSigner { override val pubkeyHex = mine.pubkeyHex; override suspend fun signEvent(unsignedEventJson: String) = null })
            })
        }
    }

    @Test fun `a signer link that can't work is refused before anything is sent`() {
        val key = KeyHere(newKey()).pubkeyHex
        for (link in listOf("", "https://example.com", "bunker://abc?relay=wss://relay.example.com", "bunker://$key", "bunker://$key?relay=ws://relay.example.com"))
            assertThrows(link, RemoteSignerException::class.java) { runBlocking { RemoteSigner.use(link, {}) { } } }
        // Both ends of a conversation come to the same key.
        val a = newKey(); val b = newKey()
        assertEquals(Nip44.conversationKey(a, NostrEvent.pubkeyOf(b).hexToByteArray()).toHex(), Nip44.conversationKey(b, NostrEvent.pubkeyOf(a).hexToByteArray()).toHex())
    }
}
