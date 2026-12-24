package io.nomoxcel.utxo.ui.screens

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.Checkbox
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import io.nomoxcel.utxo.data.Spend
import io.nomoxcel.utxo.data.Utxo
import io.nomoxcel.utxo.data.UtxoDisposal
import io.nomoxcel.utxo.ui.SatsText
import java.time.format.DateTimeFormatter
import io.nomoxcel.utxo.ui.parseDateToInstant
import androidx.compose.runtime.rememberCoroutineScope
import kotlinx.coroutines.launch

@Composable
fun AddSpendSheet(
    /** UTXOs that can be disposed (positive balance, not stuck in legacy full-spend rows). */
    availableUtxos: List<Utxo>,
    onDismiss: () -> Unit,
    /** Runs on the server. Answers with what went wrong, or null when it was done. */
    onSell: suspend (Spend) -> String?,
    modifier: Modifier = Modifier
) {
    var selectedUtxoIds by rememberSaveable { mutableStateOf<Set<String>>(emptySet()) }
    /** When a UTXO id is present here, user is spending a partial amount (otherwise full balance). */
    var partialModeIds by remember { mutableStateOf<Set<String>>(emptySet()) }
    var partialSatsInput by remember { mutableStateOf<Map<String, String>>(emptyMap()) }

    fun satsForUtxo(u: Utxo): Long {
        if (u.id !in selectedUtxoIds) return 0L
        if (u.id !in partialModeIds) return u.amountSats
        return partialSatsInput[u.id]?.trim()?.toLongOrNull() ?: 0L
    }

    val totalSats = availableUtxos.sumOf { u -> satsForUtxo(u) }

    var sellPriceUsd by rememberSaveable { mutableStateOf("") }
    var saleFeesUsd by rememberSaveable { mutableStateOf("") }
    var exchangeVendor by rememberSaveable { mutableStateOf("") }
    var referenceNumber by rememberSaveable { mutableStateOf("") }
    var spendDate by rememberSaveable {
        mutableStateOf(DateTimeFormatter.ISO_LOCAL_DATE.format(java.time.LocalDate.now()))
    }
    var memo by rememberSaveable { mutableStateOf("") }
    var error by rememberSaveable { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()
    var busy by remember { mutableStateOf(false) }

    Column(
        modifier = modifier
            .padding(24.dp)
            .verticalScroll(rememberScrollState())
    ) {
        Text(
            text = "Add spend",
            style = MaterialTheme.typography.titleLarge,
            color = MaterialTheme.colorScheme.primary
        )
        Spacer(modifier = Modifier.height(16.dp))

        Text(
            text = "Select UTXOs and how many sats you sold from each (All = entire lot). Remaining sats stay on the same UTXO row.",
            style = MaterialTheme.typography.labelMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant
        )
        Spacer(modifier = Modifier.height(8.dp))
        if (availableUtxos.isEmpty()) {
            Text(
                text = "No coins to spend. Add one on the UTXO tab first.",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant
            )
        } else {
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(340.dp)
            ) {
                LazyColumn(
                    modifier = Modifier.fillMaxWidth(),
                    verticalArrangement = androidx.compose.foundation.layout.Arrangement.spacedBy(0.dp)
                ) {
                    items(availableUtxos, key = { it.id }) { utxo ->
                        val selected = selectedUtxoIds.contains(utxo.id)
                        val label = utxo.shownName
                        val date = utxo.receivedAt?.take(10) ?: "—"
                        Column(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(vertical = 6.dp)
                        ) {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                Checkbox(
                                    checked = selected,
                                    onCheckedChange = { sel ->
                                        selectedUtxoIds = if (sel) selectedUtxoIds + utxo.id
                                        else {
                                            partialModeIds = partialModeIds - utxo.id
                                            partialSatsInput = partialSatsInput - utxo.id
                                            selectedUtxoIds - utxo.id
                                        }
                                        error = null
                                    }
                                )
                                Column(modifier = Modifier.weight(1f)) {
                                    Text(
                                        text = label,
                                        style = MaterialTheme.typography.bodyMedium,
                                        color = MaterialTheme.colorScheme.onSurface
                                    )
                                    Text(
                                        text = date,
                                        style = MaterialTheme.typography.bodySmall,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant
                                    )
                                }
                                SatsText(
                                    value = utxo.amountSats,
                                    style = MaterialTheme.typography.bodySmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant
                                )
                            }
                            if (selected) {
                                Row(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .padding(start = 48.dp, top = 4.dp),
                                    verticalAlignment = Alignment.CenterVertically
                                ) {
                                    Checkbox(
                                        checked = utxo.id !in partialModeIds,
                                        onCheckedChange = { all ->
                                            partialModeIds = if (all) partialModeIds - utxo.id
                                            else partialModeIds + utxo.id
                                            error = null
                                        }
                                    )
                                    Text(
                                        text = "All",
                                        style = MaterialTheme.typography.bodySmall,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant
                                    )
                                }
                                if (utxo.id in partialModeIds) {
                                    OutlinedTextField(
                                        value = partialSatsInput[utxo.id] ?: "",
                                        onValueChange = { v ->
                                            partialSatsInput = partialSatsInput + (utxo.id to v.filter { it.isDigit() })
                                            error = null
                                        },
                                        label = { Text("Sats sold from this UTXO") },
                                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                                        singleLine = true,
                                        modifier = Modifier
                                            .fillMaxWidth()
                                            .padding(start = 48.dp, top = 4.dp)
                                    )
                                }
                            }
                        }
                    }
                }
            }
        }
        Spacer(modifier = Modifier.height(8.dp))
        Text(
            text = "Total disposed: ",
            style = MaterialTheme.typography.bodyLarge,
            color = MaterialTheme.colorScheme.primary
        )
        SatsText(
            value = totalSats,
            style = MaterialTheme.typography.titleMedium,
            color = MaterialTheme.colorScheme.primary
        )
        Spacer(modifier = Modifier.height(16.dp))

        OutlinedTextField(
            value = sellPriceUsd,
            onValueChange = { sellPriceUsd = it; error = null },
            label = { Text("Sell price (USD per BTC)") },
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
            singleLine = true,
            modifier = Modifier.fillMaxWidth()
        )
        Spacer(modifier = Modifier.height(12.dp))

        OutlinedTextField(
            value = saleFeesUsd,
            onValueChange = { saleFeesUsd = it },
            label = { Text("Selling fees (USD, optional)") },
            placeholder = { Text("e.g. exchange fee at sale") },
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
            singleLine = true,
            modifier = Modifier.fillMaxWidth()
        )
        Spacer(modifier = Modifier.height(12.dp))

        OutlinedTextField(
            value = exchangeVendor,
            onValueChange = { exchangeVendor = it; error = null },
            label = { Text("Vendor/Exchange") },
            placeholder = { Text("e.g. Coinbase, LocalBitcoins") },
            singleLine = true,
            modifier = Modifier.fillMaxWidth()
        )
        Spacer(modifier = Modifier.height(12.dp))

        OutlinedTextField(
            value = referenceNumber,
            onValueChange = { referenceNumber = it },
            label = { Text("Reference number (optional)") },
            singleLine = true,
            modifier = Modifier.fillMaxWidth()
        )
        Spacer(modifier = Modifier.height(12.dp))

        OutlinedTextField(
            value = spendDate,
            onValueChange = { spendDate = it },
            label = { Text("Spend date") },
            placeholder = { Text("YYYY-MM-DD") },
            singleLine = true,
            modifier = Modifier.fillMaxWidth()
        )
        Spacer(modifier = Modifier.height(12.dp))

        OutlinedTextField(
            value = memo,
            onValueChange = { memo = it },
            label = { Text("Note (optional)") },
            placeholder = { Text("e.g. loan collateral, gift, batch sale") },
            modifier = Modifier.fillMaxWidth(),
            minLines = 2,
            maxLines = 4
        )

        error?.let { msg ->
            Spacer(modifier = Modifier.height(8.dp))
            Text(
                text = msg,
                color = MaterialTheme.colorScheme.error,
                style = MaterialTheme.typography.bodySmall
            )
        }
        Spacer(modifier = Modifier.height(24.dp))

        Button(
            enabled = !busy,
            onClick = {
                val price = sellPriceUsd.trim().toDoubleOrNull()
                val exchangeTrim = exchangeVendor.trim()
                when {
                    selectedUtxoIds.isEmpty() -> error = "Select at least one UTXO"
                    totalSats <= 0 -> error = "Enter valid sats for each selected UTXO"
                    price == null || price < 0 -> error = "Enter a valid sell price (USD per BTC)"
                    exchangeTrim.isBlank() -> error = "Enter exchange or vendor"
                    spendDate.isNotBlank() && parseDateToInstant(spendDate) == null -> error = "Use YYYY-MM-DD for the date"
                    saleFeesUsd.isNotBlank() && (saleFeesUsd.trim().toDoubleOrNull() ?: -1.0) < 0 -> error = "Enter valid selling fees"
                    else -> {
                        val disposals = ArrayList<UtxoDisposal>()
                        for (id in selectedUtxoIds) {
                            val u = availableUtxos.find { it.id == id } ?: continue
                            val sats = satsForUtxo(u)
                            when {
                                sats <= 0 -> {
                                    error = "Enter sats sold for ${u.shownName}"
                                    return@Button
                                }
                                sats > u.amountSats -> {
                                    error = "Cannot sell more sats than this UTXO balance"
                                    return@Button
                                }
                                else -> disposals.add(UtxoDisposal(utxoId = id, satsDisposed = sats))
                            }
                        }
                        if (disposals.isEmpty()) {
                            error = "No disposals to save"
                            return@Button
                        }
                        val feesUsd = saleFeesUsd.trim().toDoubleOrNull()?.takeIf { it >= 0 }
                        val spend = Spend(
                            id = "",
                            utxoIds = disposals.map { it.utxoId },
                            totalSats = disposals.sumOf { it.satsDisposed },
                            sellPriceUsd = price,
                            exchangeVendor = exchangeTrim,
                            referenceNumber = referenceNumber.trim().takeIf { it.isNotBlank() },
                            spendDate = spendDate.trim().takeIf { it.isNotBlank() },
                            saleFeesUsd = feesUsd,
                            utxoDisposals = disposals,
                            memo = memo.trim().takeIf { it.isNotBlank() },
                        )
                        busy = true
                        error = null
                        scope.launch {
                            error = onSell(spend)
                            busy = false
                            if (error == null) onDismiss()
                        }
                    }
                }
            },
            modifier = Modifier.fillMaxWidth()
        ) {
            Text(if (busy) "Saving…" else "Save spend")
        }
    }
}
