package io.nomoxcel.utxo.ui.screens

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.ContentPaste
import androidx.compose.material3.Button
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import io.nomoxcel.utxo.data.Purchase
import io.nomoxcel.utxo.data.server.decimal
import io.nomoxcel.utxo.ui.parseDateToInstant
import java.time.format.DateTimeFormatter
import java.util.UUID

@Composable
fun AddPurchaseSheet(
    onDismiss: () -> Unit,
    onSubmit: (Purchase) -> Unit,
    modifier: Modifier = Modifier
) {
    var exchange by rememberSaveable { mutableStateOf("") }
    var purchaseDate by rememberSaveable {
        mutableStateOf(DateTimeFormatter.ISO_LOCAL_DATE.format(java.time.LocalDate.now()))
    }
    var btcAmountSats by rememberSaveable { mutableStateOf("") }
    var btcPriceUsd by rememberSaveable { mutableStateOf("") }
    var referenceNumber by rememberSaveable { mutableStateOf("") }
    var error by rememberSaveable { mutableStateOf<String?>(null) }

    val clipboard = LocalClipboardManager.current

    val focusExchange = remember { FocusRequester() }
    val focusDate = remember { FocusRequester() }
    val focusSats = remember { FocusRequester() }
    val focusPrice = remember { FocusRequester() }
    val focusRef = remember { FocusRequester() }

    fun submit() {
        val exchangeTrim = exchange.trim()
        val sats = btcAmountSats.trim().toLongOrNull()
        val price = btcPriceUsd.trim().toDoubleOrNull()
        val normalizedDate = normalizeDateInput(purchaseDate.trim())
        when {
            exchangeTrim.isBlank() -> error = "Enter exchange name"
            purchaseDate.isBlank() -> error = "Enter purchase date"
            normalizedDate == null -> error = "Invalid date format (use YYYY-MM-DD)"
            sats == null || sats <= 0 -> error = "Enter a valid amount in sats"
            price == null || price < 0 -> error = "Enter a valid USD price per BTC"
            else -> {
                val purchase = Purchase(
                    id = UUID.randomUUID().toString(),
                    exchange = exchangeTrim,
                    purchaseDate = "${normalizedDate}T00:00:00Z",
                    btcAmountSats = sats,
                    btcPriceUsd = price,
                    referenceNumber = referenceNumber.trim().takeIf { it.isNotBlank() }
                )
                onSubmit(purchase)
                onDismiss()
            }
        }
    }

    LaunchedEffect(Unit) { focusExchange.requestFocus() }

    Column(
        modifier = modifier
            .padding(24.dp)
            .verticalScroll(rememberScrollState())
    ) {
        Text(
            text = "Add purchase",
            style = MaterialTheme.typography.titleLarge,
            color = MaterialTheme.colorScheme.primary
        )
        Spacer(modifier = Modifier.height(16.dp))

        OutlinedTextField(
            value = exchange,
            onValueChange = { exchange = it; error = null },
            label = { Text("Vendor/Exchange") },
            placeholder = { Text("e.g. Swan, Coinbase") },
            singleLine = true,
            keyboardOptions = KeyboardOptions(imeAction = ImeAction.Next),
            keyboardActions = KeyboardActions(onNext = { focusDate.requestFocus() }),
            modifier = Modifier.fillMaxWidth().focusRequester(focusExchange)
        )
        Spacer(modifier = Modifier.height(12.dp))

        OutlinedTextField(
            value = purchaseDate,
            onValueChange = { purchaseDate = it; error = null },
            label = { Text("Purchase date") },
            placeholder = { Text("YYYY-MM-DD") },
            singleLine = true,
            keyboardOptions = KeyboardOptions(imeAction = ImeAction.Next),
            keyboardActions = KeyboardActions(onNext = { focusSats.requestFocus() }),
            modifier = Modifier.fillMaxWidth().focusRequester(focusDate)
        )
        Spacer(modifier = Modifier.height(12.dp))

        OutlinedTextField(
            value = btcAmountSats,
            onValueChange = { btcAmountSats = it; error = null },
            label = { Text("Amount (sats)") },
            singleLine = true,
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number, imeAction = ImeAction.Next),
            keyboardActions = KeyboardActions(onNext = { focusPrice.requestFocus() }),
            modifier = Modifier.fillMaxWidth().focusRequester(focusSats)
        )
        Spacer(modifier = Modifier.height(12.dp))

        OutlinedTextField(
            value = btcPriceUsd,
            onValueChange = { btcPriceUsd = it; error = null },
            label = { Text("Price at purchase (USD per BTC)") },
            singleLine = true,
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal, imeAction = ImeAction.Next),
            keyboardActions = KeyboardActions(onNext = { focusRef.requestFocus() }),
            modifier = Modifier.fillMaxWidth().focusRequester(focusPrice)
        )
        Spacer(modifier = Modifier.height(12.dp))

        OutlinedTextField(
            value = referenceNumber,
            onValueChange = { referenceNumber = it },
            label = { Text("Reference number (optional)") },
            singleLine = true,
            keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done),
            keyboardActions = KeyboardActions(onDone = { submit() }),
            trailingIcon = {
                IconButton(
                    onClick = {
                        clipboard.getText()?.text?.let { pasted ->
                            referenceNumber = pasted.trim().lineSequence().firstOrNull().orEmpty()
                        }
                    }
                ) {
                    Icon(Icons.Default.ContentPaste, contentDescription = "Paste from clipboard")
                }
            },
            modifier = Modifier.fillMaxWidth().focusRequester(focusRef)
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
            onClick = { submit() },
            modifier = Modifier.fillMaxWidth()
        ) {
            Text("Save")
        }
    }
}

@Composable
fun EditPurchaseSheet(
    purchase: Purchase,
    onDismiss: () -> Unit,
    onSubmit: (Purchase) -> Unit,
    modifier: Modifier = Modifier
) {
    var exchange by rememberSaveable(purchase.id) { mutableStateOf(purchase.exchange) }
    var purchaseDate by rememberSaveable(purchase.id) { mutableStateOf(normalizeDateInput(purchase.purchaseDate.take(10)) ?: purchase.purchaseDate.take(10)) }
    var btcAmountSats by rememberSaveable(purchase.id) { mutableStateOf(purchase.btcAmountSats.toString()) }
    var btcPriceUsd by rememberSaveable(purchase.id) { mutableStateOf(decimal(purchase.btcPriceUsd)) }
    var referenceNumber by rememberSaveable(purchase.id) { mutableStateOf(purchase.referenceNumber ?: "") }
    var error by rememberSaveable { mutableStateOf<String?>(null) }

    val clipboard = LocalClipboardManager.current

    val focusExchange = remember { FocusRequester() }
    val focusDate = remember { FocusRequester() }
    val focusSats = remember { FocusRequester() }
    val focusPrice = remember { FocusRequester() }
    val focusRef = remember { FocusRequester() }

    fun submit() {
        val exchangeTrim = exchange.trim()
        val sats = btcAmountSats.trim().toLongOrNull()
        val price = btcPriceUsd.trim().toDoubleOrNull()
        val normalizedDate = normalizeDateInput(purchaseDate.trim())
        when {
            exchangeTrim.isBlank() -> error = "Enter exchange name"
            purchaseDate.isBlank() -> error = "Enter purchase date"
            normalizedDate == null -> error = "Invalid date format (use YYYY-MM-DD)"
            sats == null || sats <= 0 -> error = "Enter a valid amount in sats"
            price == null || price < 0 -> error = "Enter a valid USD price per BTC"
            else -> {
                onSubmit(
                    purchase.copy(
                        exchange = exchangeTrim,
                        purchaseDate = "${normalizedDate}T00:00:00Z",
                        btcAmountSats = sats,
                        btcPriceUsd = price,
                        referenceNumber = referenceNumber.trim().takeIf { it.isNotBlank() }
                    )
                )
                onDismiss()
            }
        }
    }

    LaunchedEffect(Unit) { focusExchange.requestFocus() }

    Column(
        modifier = modifier
            .padding(24.dp)
            .verticalScroll(rememberScrollState())
    ) {
        Text(
            text = "Edit purchase",
            style = MaterialTheme.typography.titleLarge,
            color = MaterialTheme.colorScheme.primary
        )
        Spacer(modifier = Modifier.height(16.dp))

        OutlinedTextField(
            value = exchange,
            onValueChange = { exchange = it; error = null },
            label = { Text("Vendor/Exchange") },
            singleLine = true,
            keyboardOptions = KeyboardOptions(imeAction = ImeAction.Next),
            keyboardActions = KeyboardActions(onNext = { focusDate.requestFocus() }),
            modifier = Modifier.fillMaxWidth().focusRequester(focusExchange)
        )
        Spacer(modifier = Modifier.height(12.dp))

        OutlinedTextField(
            value = purchaseDate,
            onValueChange = { purchaseDate = it; error = null },
            label = { Text("Purchase date") },
            placeholder = { Text("YYYY-MM-DD") },
            singleLine = true,
            keyboardOptions = KeyboardOptions(imeAction = ImeAction.Next),
            keyboardActions = KeyboardActions(onNext = { focusSats.requestFocus() }),
            modifier = Modifier.fillMaxWidth().focusRequester(focusDate)
        )
        Spacer(modifier = Modifier.height(12.dp))

        OutlinedTextField(
            value = btcAmountSats,
            onValueChange = { btcAmountSats = it; error = null },
            label = { Text("Amount (sats)") },
            singleLine = true,
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number, imeAction = ImeAction.Next),
            keyboardActions = KeyboardActions(onNext = { focusPrice.requestFocus() }),
            modifier = Modifier.fillMaxWidth().focusRequester(focusSats)
        )
        Spacer(modifier = Modifier.height(12.dp))

        OutlinedTextField(
            value = btcPriceUsd,
            onValueChange = { btcPriceUsd = it; error = null },
            label = { Text("Price at purchase (USD per BTC)") },
            singleLine = true,
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal, imeAction = ImeAction.Next),
            keyboardActions = KeyboardActions(onNext = { focusRef.requestFocus() }),
            modifier = Modifier.fillMaxWidth().focusRequester(focusPrice)
        )
        Spacer(modifier = Modifier.height(12.dp))

        OutlinedTextField(
            value = referenceNumber,
            onValueChange = { referenceNumber = it },
            label = { Text("Reference number (optional)") },
            singleLine = true,
            keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done),
            keyboardActions = KeyboardActions(onDone = { submit() }),
            trailingIcon = {
                IconButton(
                    onClick = {
                        clipboard.getText()?.text?.let { pasted ->
                            referenceNumber = pasted.trim().lineSequence().firstOrNull().orEmpty()
                        }
                    }
                ) {
                    Icon(Icons.Default.ContentPaste, contentDescription = "Paste from clipboard")
                }
            },
            modifier = Modifier.fillMaxWidth().focusRequester(focusRef)
        )

        error?.let { msg ->
            Spacer(modifier = Modifier.height(8.dp))
            Text(text = msg, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall)
        }
        Spacer(modifier = Modifier.height(24.dp))

        Button(
            onClick = { submit() },
            modifier = Modifier.fillMaxWidth()
        ) {
            Text("Save")
        }
    }
}

/**
 * Normalize any supported date string to YYYY-MM-DD.
 * Accepts YYYY-MM-DD, YYYY/MM/DD, MM/DD/YYYY, M/D/YYYY, MM-DD-YYYY, M-D-YYYY, ISO-8601 timestamps.
 * Returns null if the input cannot be parsed.
 */
private fun normalizeDateInput(raw: String): String? {
    val inst = parseDateToInstant(raw) ?: return null
    return inst.atOffset(java.time.ZoneOffset.UTC).toLocalDate().toString()
}
