package io.nomoxcel.utxo.data.server

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import java.io.File
import javax.crypto.Cipher
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * The phone's copy of the records, in one file sealed with AES-256-GCM. A file that can't be opened,
 * because its key was lost or it was damaged, is an empty one: the server has the records.
 */
class SealedFileShelf(private val file: File, private val key: () -> SecretKey) : Shelf {
    override suspend fun read(): Ledger = withContext(Dispatchers.IO) {
        runCatching {
            val bytes = file.readBytes()
            val cipher = Cipher.getInstance(CIPHER).apply { init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, bytes, 0, IV)) }
            Json.decodeFromString(Ledger.serializer(), cipher.doFinal(bytes, IV, bytes.size - IV).decodeToString())
        }.getOrDefault(Ledger())
    }

    override suspend fun write(ledger: Ledger) = withContext(Dispatchers.IO) {
        val cipher = Cipher.getInstance(CIPHER).apply { init(Cipher.ENCRYPT_MODE, key()) }
        val sealed = cipher.iv + cipher.doFinal(Json.encodeToString(Ledger.serializer(), ledger).toByteArray())
        val part = File(file.path + ".part")
        part.outputStream().use { it.write(sealed); it.fd.sync() }
        check(part.renameTo(file)) { "the copy couldn't be saved" }
    }

    private companion object { const val CIPHER = "AES/GCM/NoPadding"; const val IV = 12 }
}
