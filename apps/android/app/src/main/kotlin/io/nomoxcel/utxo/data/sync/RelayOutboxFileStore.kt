package io.nomoxcel.utxo.data.sync

import android.content.Context
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import java.io.File
import java.util.UUID

object RelayOutboxAuthModes {
    const val NSec = "NSec"
    const val Amber = "Amber"
}

object RelayOutboxStates {
    const val Pending = "pending"
    const val Dead = "dead"
}

@Serializable
data class RelayOutboxRecord(
    val id: String,
    val relayUrl: String,
    val signedEventJson: String,
    val authMode: String,
    val state: String = RelayOutboxStates.Pending,
    val attemptCount: Int = 0,
    val nextAttemptAtMillis: Long = 0L,
    val lastError: String? = null,
    val createdAtMillis: Long = System.currentTimeMillis(),
)

@Serializable
internal data class RelayOutboxFile(val items: List<RelayOutboxRecord> = emptyList())

/**
 * Persists only signed Nostr EVENT JSON (kind 30078 ciphertext), not decrypted app data.
 */
class RelayOutboxFileStore(context: Context) {

    private val file = File(context.filesDir, "relay_publish_outbox.json")
    private val json = Json { ignoreUnknownKeys = true; prettyPrint = false }
    private val lock = Any()

    fun readAll(): MutableList<RelayOutboxRecord> = synchronized(lock) {
        if (!file.exists()) return mutableListOf()
        runCatching {
            json.decodeFromString(RelayOutboxFile.serializer(), file.readText()).items.toMutableList()
        }.getOrElse { mutableListOf() }
    }

    fun writeAll(items: List<RelayOutboxRecord>) = synchronized(lock) {
        file.parentFile?.mkdirs()
        file.writeText(json.encodeToString(RelayOutboxFile.serializer(), RelayOutboxFile(items)))
    }

    fun newId(): String = UUID.randomUUID().toString()
}
