package io.nomoxcel.utxo.data.server

import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import okhttp3.HttpUrl.Companion.toHttpUrl
import java.io.File
import java.net.ServerSocket
import java.nio.file.Files
import java.util.concurrent.TimeUnit
import java.util.zip.ZipFile

const val TEST_PASSWORD = "a made-up test password"

/**
 * A real NoMoXcel server for a test, in a new data folder, with the made-up household of
 * `server/tests/golden/export.zip` when [golden]. Build it first: `cargo build --locked` in `server/`.
 */
class TestServer(golden: Boolean = false, /** The owner's Nostr key, when it isn't the one in the file. */ key: String? = null) : AutoCloseable {
    private val repo = generateSequence(File("").absoluteFile) { it.parentFile }.first { File(it, "server/Cargo.toml").exists() }
    private val bin = File(System.getenv("NOMOXCEL_BIN") ?: "$repo/server/target/debug/nomoxcel")
    private val zip = File(repo, "server/tests/golden/export.zip")
    private val data: File = Files.createTempDirectory("nomoxcel-android-test-").toFile()
    private val port = ServerSocket(0).use { it.localPort }
    val url = "http://127.0.0.1:$port"
    private var process: Process? = null

    init {
        check(bin.exists()) { "no server at $bin: run cargo build --locked in server/" }
        val pubkey = key ?: ZipFile(zip).use { z -> Regex("\"pubkey\"\\s*:\\s*\"([0-9a-f]+)\"").find(z.getInputStream(z.getEntry("manifest.json")).reader().readText())!!.groupValues[1] }
        run("$TEST_PASSWORD\n", "bootstrap", "--username", "owner", "--npub", pubkey, "--password-stdin", "--household", "home", "--title", "Home")
        if (golden) run("", "import", "--household", "home", "--user", "owner", "--zip", zip.path)
        start()
    }

    private fun run(input: String, vararg args: String) {
        val p = ProcessBuilder(listOf(bin.path) + args + listOf("--data", data.path)).redirectErrorStream(true).start()
        p.outputStream.use { it.write(input.toByteArray()) }
        val out = p.inputStream.reader().readText()
        check(p.waitFor() == 0) { "${args[0]}: $out" }
    }

    private fun start() {
        process = ProcessBuilder(bin.path, "serve", "--data", data.path, "--listen", "127.0.0.1:$port", "--public-url", url)
            .redirectErrorStream(true).redirectOutput(File(data, "test.log")).apply { environment()["NOMOXCEL_BTC_PRICE"] = "off" }.start()
        repeat(100) {
            if (runCatching { java.net.Socket("127.0.0.1", port).close() }.isSuccess) return
            Thread.sleep(100)
        }
        error("the server didn't start")
    }

    fun signIn(username: String = "owner"): ServerHttp = runBlocking {
        val answer = ServerHttp(url.toHttpUrl(), { null }).send("POST", "/auth/login", json("username" to username, "password" to TEST_PASSWORD, "bearer" to true))
        val token = (answer as JsonObject).str("token")!!
        ServerHttp(url.toHttpUrl(), { token })
    }

    /** A second member, invited by [owner]. */
    fun join(owner: ServerHttp, username: String): ServerHttp = runBlocking {
        val link = (owner.send("POST", "/households/home/invitations", json("email" to "$username@example.com", "role" to "contributor")) as JsonObject).str("link")!!
        ServerHttp(url.toHttpUrl(), { null }).send("POST", "/invitations/accept",
            json("token" to link.substringAfter("#token="), "username" to username, "display_name" to username, "password" to TEST_PASSWORD))
        signIn(username)
    }

    override fun close() {
        process?.destroy()
        process?.waitFor(5, TimeUnit.SECONDS)
        data.deleteRecursively()
    }
}

fun json(vararg of: Pair<String, Any?>): JsonObject = JsonObject(of.associate { (k, v) -> k to element(v) })

private fun element(v: Any?): JsonElement = when (v) {
    null -> JsonNull
    is JsonElement -> v
    is Number -> JsonPrimitive(v)
    is Boolean -> JsonPrimitive(v)
    is List<*> -> JsonArray(v.map(::element))
    else -> JsonPrimitive(v as String)
}

/** Keeps the last written state, as the phone's disk does when the app is killed. */
class MemoryShelf(var kept: Ledger = Ledger()) : Shelf {
    override suspend fun read() = kept
    override suspend fun write(ledger: Ledger) { kept = ledger }
}

/** One phone: a store and the connection it syncs over, which a test can cut. */
class Phone(val http: ServerHttp, val shelf: MemoryShelf = MemoryShelf()) {
    val store = RecordStore(shelf)
    var before: suspend (String, String) -> Unit = { _, _ -> }
    /** Throws an answer away after the server acted on the request. */
    var dropAnswer: (String, String) -> Boolean = { _, _ -> false }
    val sent = mutableListOf<String>()

    val net = Sender { method, path, body ->
        before(method, path)
        if (method != "GET") sent += "$method ${path.substringAfter("/households/home")}"
        val answer = http.send(method, path, body)
        if (dropAnswer(method, path)) throw Unreachable(Unreachable.Reason.OFFLINE)
        answer
    }

    suspend fun enter(): Phone = apply { store.enter((http.send("GET", "/me/profile", null) as JsonObject).str("id")!!, "home") }
    suspend fun sync() = store.sync(net)
    fun offline() { before = { _, _ -> throw Unreachable(Unreachable.Reason.OFFLINE) } }
    fun online() { before = { _, _ -> }; dropAnswer = { _, _ -> false } }
    /** The app was killed and opened again. */
    fun restarted() = Phone(http, MemoryShelf(shelf.kept))
    val ledger get() = store.ledger.value
    fun rows(type: String) = ledger.records(type)
    fun only(type: String) = rows(type).single()
}
